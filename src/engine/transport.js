'use strict';

const { REGIONS } = require('../data/regions');
const { ordered, departureOrdered, commandClauses } = require('./command-intent');

// Fictional road network: a common outbound road with two branches. Calibrate
// each region to its existing clear-road ETA ranges and typical road speeds.
const ROAD_MPH = {
  URBAN_DENSE: 24, URBAN_SPRAWL: 36, SUBURBAN: 36, RURAL_TEMPERATE: 48,
  RURAL_REMOTE: 48, NORTHERN_URBAN: 30, TROPICAL_ISLAND: 24,
  INTERNATIONAL_DEVELOPING: 24, CALIFORNIA_Urban: 30,
};
const WEATHER_SPEED = {
  rain: .8, fog: .7, wind: .9, snow: .65, black_ice: .55, smoke: .85,
  flood: .6, blizzard: .45, tornado: .55, dust: .5,
};

function baseline(eta) {
  const match = (eta || '').match(/(\d+)(?:\s*[-–]\s*(\d+))?\s*min/i);
  return match ? (Number(match[1]) + Number(match[2] || match[1])) / 2 : null;
}

function roadNetwork(seed) {
  const region = REGIONS.find(r => r.id === seed.region);
  const speed = (ROAD_MPH[seed.region] || 36) / 60;
  const near = (baseline(region?.nearest_hospital_min) || 12) * speed;
  const far = (baseline(region?.major_hospital_min) || 24) * speed;
  const shared = Math.min(near, far) * .65;
  return {
    length: { shared, nearest: near - shared, major: far - shared },
    speed: speed * (WEATHER_SPEED[seed.weather_id] || 1),
    ground: { nearest: true, major: seed.region !== 'TROPICAL_ISLAND' },
    weather: Object.hasOwn(WEATHER_SPEED, seed.weather_id) ? seed.weather_id : null,
  };
}

const origin = () => ({ road: 'shared', miles: 0 });

function distanceTo(network, position, destination) {
  const { road, miles } = position;
  if (road === destination) return Math.max(0, network.length[road] - miles);
  const toJunction = road === 'shared' ? network.length.shared - miles : miles;
  return toJunction + network.length[destination];
}

function drive(network, position, destination, minutes) {
  const miles = Math.max(0, minutes) * network.speed;
  const remaining = distanceTo(network, position, destination);
  if (miles >= remaining - 1e-8) return { road: destination, miles: network.length[destination] };
  if (position.road === destination) return { road: destination, miles: position.miles + miles };
  const toJunction = position.road === 'shared' ? network.length.shared - position.miles : position.miles;
  if (miles >= toJunction) return { road: destination, miles: miles - toJunction };
  return { road: position.road, miles: position.miles + (position.road === 'shared' ? miles : -miles) };
}

function travelSeconds(network, position, dest) {
  return Math.max(0, Math.ceil(distanceTo(network, position, dest) / network.speed * 60 - 1e-8));
}

function legacyEta(seed, dest) {
  const region = REGIONS.find(r => r.id === seed.region);
  return baseline(dest === 'major' ? region?.major_hospital_min : region?.nearest_hospital_min) || 12;
}

function orderedDestination(seed, text) {
  const region = REGIONS.find(r => r.id === seed.region);
  const hospitals = seed.hospitals || region?.hospitals;
  const order = text.toLowerCase();
  const matches = ['nearest', 'major'].filter(key => {
    const name = hospitals?.[key]?.name?.toLowerCase();
    if (!name) return false;
    if (order.includes(name)) return true;
    // Players commonly use "Lakeview" rather than the full CAD name. Only
    // accept a distinctive whole first word; ambiguous names stay ambiguous.
    const first = name.split(/\s+/)[0];
    if (first === 'university' && /\buni\b/i.test(text)) return true;
    return first.length >= 4 && !['saint', 'mount', 'medical', 'general'].includes(first)
      && new RegExp(`\\b${first.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i').test(text);
  });
  if (matches.length === 1) return matches[0];
  if (matches.length > 1) return null;
  const near = /\b(?:nearest|closer|community|local)\s+(?:hospital|ed|er|facility)\b/i.test(text);
  const far = /\b(?:major|farther|referral)\s+(?:hospital|ed|er|facility)\b/i.test(text);
  return near === far ? null : near ? 'nearest' : 'major';
}

function correctedDestination(session, text) {
  if (!session.transportDest || session.arrivedAtHospital) return null;
  return ordered(text, /^(?:i\s+)?meant(?:\s+to\s+(?:type|say))?\b|^correction\b/i)
    ? orderedDestination(session.seed, text) : null;
}

function destinationDepartureOrdered(seed, text) {
  return departureOrdered(text) || commandClauses(text).some(clause => orderedDestination(seed, clause.text)
    && /^(?:please\s+)?(?:let'?s\s+)?(?:redirect|reroute|divert|switch|change|depart|drive|transport|head|go|leave|roll|take (?:him|her|them|the patient))\b/i.test(clause.text));
}

function departureConfirmation(session, text) {
  if (session.closed || session.arrivedAtHospital
      || /\b(?:wait|hold off|once|when|until)\b/i.test(text)
      || ordered(text, /\b(?:pull over|park (?:the )?(?:rig|ambulance|unit)|stop (?:the )?(?:rig|ambulance|unit|driving|transport))\b/i)) return null;
  if (!destinationDepartureOrdered(session.seed, text) && !correctedDestination(session, text)) return null;
  const destination = orderedDestination(session.seed, text) || session.transportDest || 'nearest';
  if (session.moving && destination === session.transportDest) return null;
  const hospitals = session.seed.hospitals || REGIONS.find(r => r.id === session.seed.region)?.hospitals;
  return { key: `depart_transport|${destination}`, procedure_id: 'depart_transport', destination,
    label: `DEPART FOR ${hospitals?.[destination]?.name || 'THE HOSPITAL'}`.toUpperCase(),
    matched: null, reason: null, sentence: text };
}

function hospitalReportDestination(session, text, reportMode) {
  if (/\b(?:medical control|dispatch|backup)\b/i.test(text)) return null;
  const dest = orderedDestination(session.seed, text);
  if (reportMode) return dest || session.transportDest || 'nearest';
  const contact = ordered(text, /\b(?:call|contact|radio|patch|notify)\b/i);
  const receiving = /\b(?:hospital|receiving|call ahead|report|university|uni)\b/i.test(text);
  return contact && (dest || receiving) ? dest || session.transportDest || 'nearest' : null;
}

function transportContext(session) {
  if (!session.hasLoaded && !session.transportDest) return '';
  const network = roadNetwork(session.seed);
  const position = session.transportPosition || origin();
  const at = ['nearest', 'major'].find(key => network.ground[key]
    && position.road === key && travelSeconds(network, position, key) === 0);
  const hospitals = session.seed.hospitals || REGIONS.find(r => r.id === session.seed.region)?.hospitals;
  const routes = ['nearest', 'major'].filter(key => network.ground[key]).map(key => {
    const seconds = travelSeconds(network, position, key);
    return { key, name: hospitals?.[key]?.name || key, seconds };
  });
  const location = at ? `at ${hospitals?.[at]?.name || at}`
    : session.hasLoaded && !session.transportDest ? 'patient secured inside the parked ambulance on scene'
    : 'on the established road network';
  const choices = routes.map(r => `${r.key} / ${r.name}: ${Math.floor(r.seconds / 60)}:${String(r.seconds % 60).padStart(2, '0')}`).join('; ');
  return `[CAD ROUTE STATE: T+${session.sceneMinute.toFixed(2)}; location=${location}; selected=${session.transportDest || 'none'}; moving=${session.moving}; arrived=${session.arrivedAtHospital}. Ground travel from this exact position (minutes:seconds): ${choices}. These times include the current road/weather conditions and any backtracking between hospitals. Use them for every ETA, comparison and reroute, including during a diversion. Hospital availability does not change distance. Do not invent a shortcut, reset to the scene, or arrive/transfer care before the drive is complete.]`;
}

function transportOrder(text) {
  return text.trim().toLowerCase().replace(/’/g, "'").replace(/\s+/g, ' ')
    .replace(/[.!]+$/, '').replace(/,? (?:please|man|bro|brah|dude)$/, '');
}

function arrivalEndpoint(session, phrase) {
  const endpoint = phrase.replace(/^(?:we|you) (?:reach|get to|arrive at) /, '');
  const destination = session.transportDest;
  const hospital = session.seed.hospitals?.[destination]
    || REGIONS.find(r => r.id === session.seed.region)?.hospitals?.[destination];
  const name = hospital?.name?.toLowerCase();
  const generic = /^(?:(?:the )?(?:hospital|er|ed|emergency department|ambulance bay|(?:hospital|ed) bay|arrival|hospital arrival|end of transport)|(?:we|you) (?:arrive|get there))$/;
  return generic.test(endpoint) || Boolean(name && (endpoint === name || endpoint === name.split(' ')[0]));
}

function typedTransportSkip(session, text) {
  if (session.arrivedAtHospital) return null;
  const order = transportOrder(text);
  const explicit = /^(?:can we (?:just )?)?(?:please )?(?:skip(?: ahead)?|fast[ -]forward|jump(?: ahead)?) (?:to|until|til|till|'til) (.+)$/.exec(order);
  const ongoing = /^(?:please )?(?:continue(?:(?: with)? (?:current care(?: and monitoring)?|care|monitoring|acls|cpr|transport|driving))?|keep (?:going|driving|monitoring|doing (?:acls|cpr))|wait) (?:until|til|till|'til) (.+)$/.exec(order);
  const endpoint = (explicit || ongoing)?.[1];
  if (!endpoint || !arrivalEndpoint(session, endpoint)) return null;
  // Monitoring on a modeled drive must allow an event to interrupt the trip.
  if (ongoing && order.includes('monitoring') && session.moving
      && roadNetwork(session.seed).ground[session.transportDest]) return null;
  if (session.transportDest) return 'to_arrival';
  return explicit ? 'to_hospital' : null;
}

// Continuation is an observation interval, with a chance to stop for a clinical
// event. It must never swallow a bundled treatment, report, question or stop.
function monitoringTransport(session, text) {
  if (!session.moving || session.arrivedAtHospital || !session.transportPosition
      || !session.transportDest || (session.incident && !session.incident.resolved)) return false;
  const order = transportOrder(text)
    .replace(/^(?:ok(?:ay)?|works for me)[,.!] +/, '')
    .replace(/^(?:please|(?:i|we)(?:'ll| will)?) /, '');
  const interval = /^(.+?) (?:until|til|till|'til|unless) (.+)$/.exec(order);
  const action = interval ? interval[1] : order;
  const continuation = /^(?:continue(?: (?:with )?(?:transport(?: and monitoring)?|monitoring(?: and transport)?|current care(?: and monitoring)?))?|keep (?:going|driving|monitoring))$/;
  // A bare "monitor" can refer to equipment. Require an explicit endpoint.
  const monitor = /^monitor(?: (?:him|her|them|(?:the )?patient))?$/;
  if (!continuation.test(action) && !(interval && monitor.test(action))) return false;
  if (!interval) return true;
  const endpoint = interval[2];
  if (/^(?:something (?:(?:significant|bad) )?happens|something changes|(?:the )?need for intervention arises|(?:an? )?(?:intervention|significant change) (?:is needed|occurs))$/.test(endpoint)) return true;
  return arrivalEndpoint(session, endpoint.replace(/,? (?:or|unless) something (?:(?:(?:significant|bad) )?happens|changes)$/, ''));
}

function hospitalArrivals(seed, text) {
  const hospitals = seed.hospitals || REGIONS.find(r => r.id === seed.region)?.hospitals;
  const escape = value => value.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&');
  const names = Object.values(hospitals || {}).map(h => escape(h.name));
  const place = '(?:' + [...names, '(?:(?:receiving|nearest|closer|community|major|referral) )?hospital',
    'emergency department', '(?:(?:ambulance|ed|hospital|resuscitation) )?bay(?: doors?)?', 'ED', 'ER'].join('|') + ')';
  const ownUnit = '(?:(?:the|our) (?:ambulance|rig|unit|crew)|'
    + (seed.unit_name ? escape(seed.unit_name) : 'medic\\s*\\d+') + '|we|you)';
  const location = '(?:(?:the|a|an) )?(?:covered )?(?<place>' + place + ')'
    + '\\b(?!\\s+(?:exit|sign|turnoff|turn-off|route|road|campus exit|on-ramp|off-ramp|in \\d))';
  // Tie the destination to our unit's movement. A radio report, another rig
  // arriving, or reaching for equipment near a named hospital proves nothing.
  const movement = '(?:arriv(?:e|es|ed) (?:at|in)|reach(?:es|ed)?|pull(?:s|ed)? (?:in to|into|up to|under)|'
    + '(?:turns?|makes? the final turn) into|(?:stop(?:s|ped)?|comes? to a (?:halt|stop)) at)';
  const arrival = new RegExp('(?:^|[,:;"“]|\\b(?:and|then)\\s)\\s*'
    + '(?:(?:' + ownUnit + "\\s+|we['’]ve\\s+)(?:(?:finally|now|has|have|just)\\s+)*" + movement
    + "|we(?:['’]re| are) (?:now )?(?:here,? )?at"
    + '|(?:the )?(?:stretcher|patient) is (?:wheeled|moved|transferred) (?:in to|into|onto))\\s+' + location, 'i');
  const prose = text.replace(/\[[^\]]*\]/g, '');
  let nextOffset = 0;
  return prose.split(/(?<=[.!?])(?:["”])?\s+|\n/).flatMap(sentence => {
    const offset = prose.indexOf(sentence, nextOffset);
    nextOffset = offset + sentence.length;
    if (/\?\s*["”]?$|\b(?:will|would|could|should|not|never|before|once|when|if|previously|earlier|minutes? ago)\b/i.test(sentence)) return [];
    const match = arrival.exec(sentence);
    if (!match) return [];
    const ending = sentence.slice(match.index + match[0].length);
    if (/^\s+(?:in|after|within)\s+(?:(?:another|about|roughly)\s+)?[\w-]+\s+(?:more\s+)?(?:minutes?|seconds?)\b/i.test(ending)) return [];
    const speaker = /^([^:]+):\s*["“]/.exec(sentence);
    if (speaker && /\bwe(?:\b|['’])/i.test(match[0])
        && ![seed.crew_partner, seed.crew_transport_driver, seed.crew_captain].includes(speaker[1].trim())) return [];
    const atNamedHospital = /^\s+at\s+(?:the\s+)?([^,!.?]+)/i.exec(ending);
    const destination = orderedDestination(seed, match.groups.place)
      || (atNamedHospital ? orderedDestination(seed, atNamedHospital[1]) : null);
    return [{ destination, after: prose.slice(offset + match.index + match[0].length) }];
  });
}

function hospitalArrival(seed, text) {
  return hospitalArrivals(seed, text).length > 0;
}

function significantTransportChange(before, after, text) {
  if (/\[TRANSPORT_EVENT\]/i.test(text)) return true;
  const value = (v) => v && typeof v === 'object' ? v.value : v;
  const changed = (key, amount, direction) => {
    const a = Number(value(before?.[key])), b = Number(value(after?.[key]));
    return Number.isFinite(a) && Number.isFinite(b) && direction * (b - a) >= amount;
  };
  // Fallback for a model that narrates deterioration but misses the checkpoint
  // tag. Never silently carry on to the ED past these observed changes.
  return changed('GCS', 2, -1) || changed('HR', 20, 1) || changed('HR', 25, -1)
    || changed('RR', 10, 1) || changed('RR', 8, -1)
    || changed('TrueSpO2', 5, -1) || changed('SpO2', 5, -1)
    || /\b(?:becomes?|becoming|suddenly|now)\s+(?:\w+\s+){0,3}(?:unresponsive|unconscious|apneic|pulseless|confused|restless|seiz(?:ing|es)|vomit(?:s|ing))\b/i.test(text);
}

function transportStatus(session) {
  const dest = session.transportDest;
  const incident = session.incident;
  if (session.closed || (!dest && !(incident?.id === 'er_divert' && !incident.resolved))) return null;
  const blocked = incident && !incident.resolved;
  const network = roadNetwork(session.seed);
  const phase = blocked && incident.id === 'er_divert' ? 'diverted'
    : blocked && incident.bedAvailableMinute ? 'waiting'
    : session.arrivedAtHospital ? 'arrived'
    : blocked || !session.moving ? 'paused'
    : !network.ground[dest] ? 'unavailable' : 'en_route';
  const active = phase === 'en_route' || (phase === 'paused' && !blocked);
  const position = session.transportPosition;
  const hasEstimate = active && position && network.ground[dest];
  const hospital = session.seed.hospitals?.[dest || incident?.divertedDest]
    || REGIONS.find(r => r.id === session.seed.region)?.hospitals?.[dest || incident?.divertedDest];
  return {
    phase, destination: hospital?.name || 'Receiving hospital',
    distance_mi: hasEstimate ? distanceTo(network, position, dest) : null,
    eta_seconds: hasEstimate ? travelSeconds(network, position, dest) : null,
    weather: hasEstimate ? network.weather : null,
  };
}

module.exports = { roadNetwork, origin, drive, travelSeconds, legacyEta, orderedDestination, correctedDestination,
  destinationDepartureOrdered, departureConfirmation, hospitalReportDestination, transportContext, typedTransportSkip,
  monitoringTransport, hospitalArrival, hospitalArrivals, significantTransportChange, transportStatus };
