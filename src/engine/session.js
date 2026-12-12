'use strict';

const { assembleSeedBlock, buildDebriefContext } = require('./assembler');
const { DESTINATION_DIALOGUE_POLICY, BACKUP_TRANSPORT_POLICY, captainPresent } = require('./prompts/transport');
const { prepareIncident, reconcileIncident, enforceIncidentState, diversionReroute } = require('./catastrophes');
const { reviewText } = require('./instructor');
const { roadNetwork, origin, drive, travelSeconds, legacyEta, orderedDestination, typedTransportSkip,
  monitoringTransport, hospitalArrival, hospitalArrivals, significantTransportChange, transportStatus,
  correctedDestination, destinationDepartureOrdered, departureConfirmation, transportContext } = require('./transport');
const { transportNarrationIssues, orderedTransportSeconds, stillEnRouteNarration } = require('./transport-authority');
const { logEvent, closeScenario } = require('./logger');
const { detectWithConfirmation, splitCareCheckpoint, normalizeDictatedEquipment, getProcedure, rollProcedure, PRECHARGE_RE } = require('./dice');
const { careSeconds, clockStamp, hasBundledSuction } = require('./care-timing');
const { ongoingCareFor, careEvents } = require('./ongoing-care');
const { resolveIVClarification, ivNarrationIssues } = require('./iv-orders');
const { ordered, commandClauses } = require('./command-intent');
const { patientOf, addPlacement, accessRemovals, reconcileAccess, needsAccess } = require('./vascular-access');
const { sceneAuthorityIssues } = require('./scene-authority');
const { SHOCK_PROC_IDS } = require('./shock');
const hemorrhage = require('./hemorrhage');
const { evaluateObjectives } = require('./learning');
const sceneAPI = require('./api');
const { sendTurn, sendDebrief } = sceneAPI;
const inferHemorrhageActions = Object.hasOwn(sceneAPI,'inferHemorrhageActions') ? sceneAPI.inferHemorrhageActions : null;
const { operationError } = require('./operations');
const { REQUEST_TIMEOUT_MS } = require('./modelRequest');
const { penalty: timedPenalty } = require('../../public/timed-mode');
const { parseDebriefResponse } = require('./prompts/debrief');
const { logRun, updateRunDebrief } = require('../server/adminLogger');
const { applyAccessAnimationRoutes } = require('./medication-route');
const { applyCapillaryRefill } = require('./capillary-refill');
const { applyPulseOx } = require('./pulse-ox');
const { applyCapnography } = require('./capnography');
const { hasCardiacMonitor } = require('./equipment');
const { acquireTwelveLeads, referredTwelveLeads, isECGProcedure, stripTwelveLeadNarration, applyEctopy } = require('./twelve-lead');
const { initialPatientRecords, ensurePatientRecord, parsePatientRecords, updatePatientRecords } = require('./patient-records');

// ── Roll reconciliation ─────────────────────────────────────────────────────
// The dice are rolled and injected BEFORE the model narrates, so the model can
// still decline an order it judges wrong/impossible ("not indicated", "no IV
// access", partner refuses). When it does, the rolled outcome never happened —
// but it was being logged into the objective debrief log anyway, mis-grading the
// student for meds that were refused or never given. After the model replies we
// reconcile: if the narration clearly shows a rolled action did NOT occur, that
// roll is dropped from the log, the debrief turn record, and the client payload
// (so its animation/sound also won't fire). Conservative by design — a roll is
// only voided on a clear cue; ambiguous cases are kept.

// Search terms used to find a roll's action in the narration. Drug aliases cover
// the model writing the generic name when the order used a brand/abbreviation.
const DRUG_ALIASES = {
  narcan: ['naloxone'], naloxone: ['narcan'], epi: ['epinephrine'], epinephrine: ['epi'],
  nitro: ['nitroglycer'], amio: ['amiodarone'], amiodarone: ['amio'], bicarb: ['bicarbonate'],
  d50: ['dextrose'], duoneb: ['albuterol', 'ipratropium'], versed: ['midazolam'],
  ativan: ['lorazepam'], zofran: ['ondansetron'], ondansetron: ['zofran'], lasix: ['furosemide'],
};
const PROC_TERMS = {
  peripheral_iv: ['iv', 'intravenous'],
  io_access: ['io', 'intraosseous'],
  emergency_delivery: ['deliver', 'delivery', 'crowning', 'the baby'],
  newborn_resuscitation: ['newborn', 'infant', 'neonate', 'the baby'],
  cpr: ['cpr', 'compression'],
  bvm: ['bag-valve', 'bag valve', 'bvm', 'bagging', 'ventilat'],
  needle_decompression: ['decompress', 'needle'],
  lateral_canthotomy: ['canthotomy', 'cantholysis', 'lcic'],
  foreign_body_removal: ['back blow', 'back slap', 'thrust', 'heimlich', 'magill', 'macgill', 'choking', 'obstruction', 'mainstem', 'main stem', 'foreign body', 'reposition', 'withdraw', 'tube'],
  tourniquet: ['tourniquet', 'tq', 'cat'],
  bleeding_control: ['bleeding', 'hemorrhage', 'pressure', 'packing', 'gauze', 'dressing'],
  fundal_massage: ['fundal', 'uterine massage'],
};
function rollSearchTerms(r) {
  if (r.procedure_id === 'medication_push' && r.matched_drug) {
    const d = r.matched_drug.toLowerCase();
    return [d, ...(DRUG_ALIASES[d] || [])];
  }
  return PROC_TERMS[r.procedure_id] || r.procedure_id.split('_').filter(w => w.length > 3);
}

// A med-push could not have been delivered this turn (no route, blown line, or an
// explicit "nothing was given"). Voids ALL med-push rolls for the turn.
function medNotGiven(reply, roll) {
  if (/\bno (?:medication|medications|meds|drugs?)\b[^.;!?]{0,40}\b(?:administered|given|pushed|on board)\b/i.test(reply)) return true;
  if (!needsAccess(roll)) return false;
  return /\bno (?:iv access|line|patent line|patent iv|venous access|vascular access|iv route|route for)\b/i.test(reply)
    || /\b(?:the )?(?:iv|line) (?:is|was|has)\b[^.;!?]{0,20}\b(?:no longer patent|blown|infiltrated|not patent|not in)\b/i.test(reply)
    || /\bcannot be (?:pushed|given|administered)\b/i.test(reply)
    || /\bhave (?:no|neither) (?:patent )?(?:line|route|iv access|venous access)\b/i.test(reply)
    || /\bno (?:viable|available|patent) route\b/i.test(reply);
}

// Per-roll refusal / non-occurrence cue, scoped to a sentence that names the action.
const REFUSAL_RE = /\b(?:not indicated|no (?:\w+ )?indication|is contraindicated|contraindicated (?:here|in|anyway)|refus(?:e|es|ed|ing)|declin(?:e|es|ed|ing)|will not (?:give|push|administer|execute|happen|proceed)|won'?t (?:give|push|administer)|(?:is )?not warranted|inappropriate|premature|not happening|will not proceed|received no|did not receive|never received|there (?:is|are) no|no (?:newborn|baby|infant|delivery|crowning|fetus)|not (?:delivering|in labor|crowning|administered|given))\b/i;
const MASSAGE_HELD_RE = /\b(?:held|withheld|deferred|not performed|not attempted)\b/i;

function reconcileRolls(rolls, reply) {
  if (!rolls.length || !reply) return rolls;
  const sentences = reply.split(/(?<=[.;!?])\s+/);
  return rolls.filter(r => {
    if ((r.no_roll && !r.continued && r.procedure_id !== 'fundal_massage') || typeof r.shock_sync === 'boolean') return true;
    const isMed = r.procedure_id === 'medication_push';
    if (isMed && medNotGiven(reply, r)) return false;
    const terms = rollSearchTerms(r);
    for (const sent of sentences) {
      const sl = sent.toLowerCase();
      if (r.target && /^(left|right)\b/.test(r.target)) {
        const side = r.target.split(' ')[0];
        const opposite = side === 'left' ? 'right' : 'left';
        if (sl.includes(opposite) && !sl.includes(side)) continue;
      }
      const refused = REFUSAL_RE.test(sent) || (r.procedure_id === 'fundal_massage' && MASSAGE_HELD_RE.test(sent));
      if (refused && terms.some(t => t.length === 2 ? new RegExp(`\\b${t}\\b`, 'i').test(sent) : sl.includes(t))) return false;
    }
    return true;
  });
}

// ── Roll outcome guidance ───────────────────────────────────────────────────
// The interventions data documents each procedure's real failure modes and
// complications (dc_notes), but the model never saw them — on a FAILURE or
// COMPLICATION it had to invent what went wrong, sometimes implausibly (e.g. a
// random adverse event instead of the documented esophageal placement on an
// intubation COMPLICATION). Extract the matching "Failure:"/"Complication:"
// sentence(s) from dc_notes and append them to the injected [SYSTEM ROLL] line
// so the narration lands on the documented failure mode.
const GUIDANCE_LABEL_RE = {
  FAILURE:      /^failure\b/i,
  COMPLICATION: /^complication\b/i,
  MARGINAL:     /^marginal\b/i,
};
// A new labeled clause ends the guidance we're collecting.
const GUIDANCE_STOP_RE = /^(?:failure|complication|marginal|success|dc\s?\d|scope|always|never|document)/i;

function outcomeGuidance(procedureId, outcome) {
  const labelRe = GUIDANCE_LABEL_RE[outcome];
  if (!labelRe) return null;   // SUCCESS or unknown — no guidance needed
  const proc = getProcedure(procedureId);
  const notes = proc && proc.dc_notes;
  if (notes) {
    const sentences = notes.split(/(?<=\.)\s+/);
    const idx = sentences.findIndex(s => labelRe.test(s.trim()));
    if (idx >= 0) {
      let out = sentences[idx].trim();
      for (let i = idx + 1; i < sentences.length && out.length < 180; i++) {
        const s = sentences[i].trim();
        // A same-label sentence continues the guidance (e.g. cardioversion's
        // "Failure of equipment:" + "Failure of response:"); a different label
        // or DC/roll mechanics ends it — that's engine meta, not narration.
        if (labelRe.test(s)) { out += ' ' + s; continue; }
        if (GUIDANCE_STOP_RE.test(s) || /\bDC\b/.test(s)) break;
        out += ' ' + s;
      }
      return out.length > 240 ? out.slice(0, 237) + '...' : out;
    }
  }
  // No documented guidance for this outcome — give MARGINAL a sane default so
  // the model doesn't treat it as either a clean success or a failure.
  if (outcome === 'MARGINAL') {
    return 'Marginal: the attempt barely succeeds — it works, but narrate degraded quality, extra time, or a minor imperfection.';
  }
  return null;
}

function isDebriefTrigger(text) {
  return ordered(text, /\b(?:transfer(?:red|ring)? (?:of )?care|we(?: are|'re) clear from|pronounce the patient|call it here|time of death|terminate resuscitation|(?:end|stop) (?:the )?(?:scenario|call))\b/i);
}

// Numeric fields in the VITALS tag (everything else is treated as a string token)
const VITALS_NUMERIC = new Set(['HR', 'SpO2', 'TrueSpO2', 'PulseRate', 'ETCO2', 'RR', 'GCS', 'Pain', 'Glucose', 'CapRefill']);

// Placeholder tokens the model emits despite the prompt ban ("ETCO2=not_yet",
// "RR=call_manually"). A field only appears when actually measured — drop these
// so junk strings never reach the UI or the debrief log.
const VITALS_PLACEHOLDER_RE = /^(?:-+|\?+|x+|n\/?a|none|nil|pend\w*|unknown\w*|unavail\w*|await\w*|not[_-]?\w*|call[_-]?\w*|manual\w*|no[_-](?:reading|value|data)\w*)$/i;

/**
 * Convert "T+M:SS" → float minutes (e.g. "T+4:30" → 4.5). Returns null if malformed.
 */
function timestampToMinutes(t) {
  const m = String(t).match(/^T[+=](\d+):(\d{2})$/);
  if (!m) return null;
  return parseInt(m[1], 10) + parseInt(m[2], 10) / 60;
}

/**
 * Defensive backstop: the provider (the user) never speaks in the engine's
 * output. Strip any fabricated provider dialogue lines (e.g. `You: "..."` or
 * `Provider: "..."`) the model may emit despite the prompt rules, so they never
 * reach the player. Only removes colon-led dialogue lines — second-person
 * narration like "You reach for the bag" has no colon and is left untouched
 * (that style is handled by the prompt). Applied to the displayed reply only.
 */
function stripProviderSpeech(text) {
  return text
    .split('\n')
    .filter(line => !/^\s*(you|provider|the provider)\s*:/i.test(line))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// A short, untagged response is usually the model speaking as a director rather
// than portraying the scene. The OB transcript contained only "She's stable.
// Call a report to the hospital" — no speaker, vitals, crew, or clock — and the
// old path committed that text as if it were an ordinary scene turn. Keep this
// narrow: long narration and partial-tag replies still use existing fallbacks.
function isUnframedSceneReply(reply) {
  return reply.trim().length <= 240
    && !/\[(?:TIME|VITALS|CREW_STATUS|PATIENT_FOCUS|LOADING|EN_ROUTE|BACKUP|BASE_CONTACT):?\b/i.test(reply);
}

/**
 * Extract the trailing [VITALS: ...] tag from Claude's reply.
 * Returns { cleanedReply, vitals }. If no tag is found, vitals is null and
 * cleanedReply equals the input.
 *
 * Vitals object shape:
 *   continuous fields:  { HR: 110, SpO2: 94, Rhythm: 'sinus', ... }
 *   episodic w/ ts:     { BP: { value: '92/60', t: 'T+4:20', tMin: 4.33 }, ... }
 */
function parseVitalsTag(reply) {
  // Permissive: match anywhere in the reply, not just at the end. If Claude
  // emits multiple tags, the LAST one wins (it's the most current).
  const re = /\s*\[VITALS:\s*([^\]]+)\]\s*/gi;
  const matches = [...reply.matchAll(re)];
  if (matches.length === 0) return { cleanedReply: reply, vitals: null };

  // Strip ALL occurrences of the tag from the user-facing reply.
  const cleanedReply = reply.replace(re, ' ').replace(/\s+\n/g, '\n').replace(/\s{2,}/g, ' ').trim();
  // Use the last tag's contents as the authoritative vitals snapshot.
  const inner = matches[matches.length - 1][1].trim();
  const vitals = {};

  for (const tok of inner.split(/\s+/)) {
    const eqIdx = tok.indexOf('=');
    if (eqIdx < 1) continue;
    const rawKey = tok.slice(0, eqIdx);
    const key = /^etco[2₂]$/i.test(rawKey) ? 'ETCO2'
      : /^(?:cap_?refill|capillary_?refill|crt)$/i.test(rawKey) ? 'CapRefill' : rawKey;
    let rawValue = tok.slice(eqIdx + 1);

    // Optional "@T+M:SS" or "@T=M:SS" timestamp suffix on episodic vitals (BP, Temp, Glucose)
    let timestamp = null;
    const atIdx = rawValue.search(/@T[+=]/);
    if (atIdx >= 0) {
      timestamp = rawValue.slice(atIdx + 1);
      rawValue = rawValue.slice(0, atIdx);
    }

    // Placeholder ("not_yet", "pending") — the field was not measured; omit it.
    if (VITALS_PLACEHOLDER_RE.test(rawValue) && !(['PulseOxArtifact','Ectopy'].includes(key) && rawValue === 'none')) continue;

    let parsedValue = rawValue;
    if (VITALS_NUMERIC.has(key)) {
      const n = Number(key === 'CapRefill' ? rawValue.replace(/(?:s|sec|seconds)$/i, '') : rawValue);
      if (!Number.isFinite(n)) continue;   // garbage in a numeric field — omit
      parsedValue = n;
    } else if (key === 'Temp') {
      // Normalize temperature to plain Fahrenheit. The model occasionally emits
      // Celsius ("29.8C", "40.6") despite the prompt — any physiologic temp ≤ 45
      // can only be Celsius, so convert; strip unit suffixes either way.
      const t = parseFloat(rawValue);
      if (!Number.isFinite(t)) continue;
      parsedValue = t <= 45 ? Math.round((t * 9 / 5 + 32) * 10) / 10 : t;
    }

    if (timestamp) {
      vitals[key] = { value: parsedValue, t: timestamp, tMin: timestampToMinutes(timestamp) };
    } else {
      vitals[key] = parsedValue;
    }
  }

  return { cleanedReply, vitals };
}

// Stable IDs keep monitor/probe state separate even when a patient's name is learned later.
function parsePatientFocusTag(reply) {
  const re = /\[PATIENT_FOCUS:\s*([^\]]*)\]/gi;
  const tags = [...reply.matchAll(re)];
  const match = tags.at(-1)?.[1].trim().match(/^(patient_[1-9]\d*)\s*\|\s*([^|\r\n]{1,80})$/i);
  return {
    cleanedReply: reply.replace(re, '').trim(),
    focus: match ? { id: match[1].toLowerCase(), label: match[2].trim() } : null,
  };
}

// Parse [DEMO: source] — demographics obtained
function parseDemoTag(reply) {
  const re = /\s*\[DEMO:\s*([^\]]+)\]\s*/gi;
  let source = null;
  const cleanedReply = reply.replace(re, (_, s) => {
    if (!source) source = s.trim();
    return ' ';
  }).replace(/  +/g, ' ').trim();
  return { cleanedReply, demoSource: source };
}

// Parse [SECOND_PATIENT] — second patient identified
function parseSecondPatientTag(reply) {
  const found = /\[SECOND_PATIENT\]/i.test(reply);
  const cleanedReply = reply.replace(/\s*\[SECOND_PATIENT\]\s*/gi, ' ').replace(/  +/g, ' ').trim();
  return { cleanedReply, secondPatient: found };
}

function parseEventTags(reply) {
  let loading      = false;
  let enRoute      = false;
  let transportDest = null;   // 'nearest' | 'major'
  let cleaned = reply;
  if (/\[LOADING\]/i.test(cleaned)) {
    loading = true;
    cleaned = cleaned.replace(/\s*\[LOADING\]\s*/gi, ' ');
  }
  // Accept [EN_ROUTE], [EN_ROUTE:nearest], [EN_ROUTE: nearest], [EN_ROUTE:major].
  // The model frequently writes a space after the colon ("[EN_ROUTE: nearest]");
  // without tolerating it the tag never matched, so departure never fired and the
  // raw tag leaked into the visible reply. A single trailing [a-z] word is required
  // so a placeholder like "[EN_ROUTE: pending destination]" does NOT fire transport.
  const routeMatch = cleaned.match(/\[EN_ROUTE(?::\s*(nearest|major))?\]/i);
  if (routeMatch) {
    enRoute = true;
    transportDest = routeMatch[1]?.toLowerCase() || null;
  }
  // Strip ANY [EN_ROUTE…] tag from the visible text, including malformed/placeholder
  // forms (e.g. "[EN_ROUTE: pending destination]") that don't fire transport.
  cleaned = cleaned.replace(/\s*\[EN_ROUTE\b[^\]]*\]\s*/gi, ' ');
  return { cleanedReply: cleaned.trim(), loading, enRoute, transportDest };
}

/**
 * Parse [BASE_CONTACT] tag — emitted by California scenarios when the
 * unit calls the base hospital for orders. Triggers hold-music on client.
 */
function parseBaseContactTag(reply) {
  if (!/\[BASE_CONTACT\]/i.test(reply)) return { cleanedReply: reply, baseContact: false };
  const cleanedReply = reply.replace(/\s*\[BASE_CONTACT\]\s*/gi, ' ').replace(/\s{2,}/g, ' ').trim();
  return { cleanedReply, baseContact: true };
}

/**
 * Parse [BACKUP: status ETA=N] tag from the reply.
 * Returns { cleanedReply, backup } where backup is null or { status, eta }.
 * Status values: called, en_route, on_scene, not_called
 */
function parseBackupTag(reply) {
  const re = /\s*\[BACKUP:\s*([^\]]+)\]\s*/gi;
  const matches = [...reply.matchAll(re)];
  if (matches.length === 0) return { cleanedReply: reply, backup: null };
  const cleanedReply = reply.replace(re, ' ').replace(/\s{2,}/g, ' ').trim();
  const inner = matches[matches.length - 1][1].trim();
  const statusMatch = inner.match(/^(\w+)/);
  const etaMatch = inner.match(/ETA=(\d+)/i);
  const level = inner.match(/\bLEVEL=(ALS|BLS)\b/i);
  const monitor = inner.match(/\bMONITOR=(available|unavailable)\b/i);
  return {
    cleanedReply,
    backup: {
      status: statusMatch ? statusMatch[1].toLowerCase() : 'unknown',
      eta:    etaMatch    ? parseInt(etaMatch[1], 10)    : null,
      ...(level ? { level: level[1].toUpperCase() } : {}),
      ...(monitor ? { monitor: monitor[1].toLowerCase() === 'available' } : {}),
    },
  };
}

// Provider phrasings that request additional resources (mirrors the Rule 19
// backup triggers). Used to set backup status deterministically — the model does
// not reliably emit [BACKUP:] when the provider asks, so the UI indicator was
// never updating even though backup was narrated and arrived.
const BACKUP_REQUEST_RE = /\b(?:(?:call(?:ing)?|send|request(?:ing)?|get\s+me|dispatch|need)\s+(?:me\s+|us\s+|for\s+|a\s+|an\s+|another\s+|additional\s+|the\s+|some\s+)*(?:backup|back-?up|help|second\s+(?:unit|medic|ambulance|crew)|another\s+(?:unit|medic|ambulance|crew)|additional\s+(?:units?|medics?|personnel|resources?)|engine\s*(?:company)?|fire(?:\s+department)?|rescue|mutual\s+aid)|\b(?:engine|ladder|truck|rescue)\s+company\b)/i;

// An unambiguous order to LOAD the patient into the ambulance — movement INTO
// the vehicle, or a classic load idiom. Deliberately narrower than the
// `packaging` procedure (which also covers on-scene packaging like backboarding
// and extrication that are NOT loading). The model sometimes defers a plain load
// order or drops [LOADING] (observed: "move the patient to the ambulance"
// registered as packaging, loading never fired, the destination panel never
// appeared) — this drives loading deterministically so the panel always fires.
const LOAD_REQUEST_RE = /\b(?:(?:load|get|bring|take|put|wheel|roll|move)\s+(?:up\s+)?(?:him|her|them|'?em|(?:the\s+)?(?:patient|kid|child|boy|girl|man|woman|pt|stretcher|cot))\s+(?:up\s+)?(?:in|into|in\s?to|to|on|onto|aboard)\s+(?:(?:the|our)\s+)?(?:ambulance|rig|truck|unit|bus|van|medic|ambo|box|ra|rescue|wagon|back)|load\s+(?:him|her|them|'?em|(?:the\s+)?(?:patient|kid|child|boy|girl|man|woman|pt))(?!\w|\s+(?:records?|charts?|files?|data)\b)(?:\s+up)?|load\s+(?:and|&)\s+go|scoop\s+(?:and|&)\s+(?:run|go)|package\s+(?:and|&)\s+(?:move|load|go))\b/i;

// Interrogative / hypothetical framing — don't force a load on a question
// ("should we load him up?", "are we ready to move to the rig?").
const LOAD_QUESTION_RE = /\b(?:should|shall|can|could|are|is|ready|when|do)\s+(?:we|i|you|he|she|they|it)\b/i;
// Preserve loading idioms across the command parser's conjunction boundaries.
// Check questions per clause so an unrelated question cannot cancel a load order.
function patientLoadingOrdered(text) {
  const commands = String(text).replace(/\b(load and go|scoop and (?:run|go)|package and (?:move|load|go))\b/gi,
    match => match.replace(/ and /i, ' & '));
  return commandClauses(commands).some(clause => LOAD_REQUEST_RE.test(clause.text)
    && !LOAD_QUESTION_RE.test(clause.text)
    && !/\b(?:after|once|will|we['’]ll|I['’]ll)\b/i.test(clause.text));
}

const REROUTE_RE = /\b(?:divert|redirect|reroute|switch|change|transport|drive|go|head|depart|take)\b/i;
const STOP_TRANSPORT_RE = /\b(?:pull over|park (?:the )?(?:rig|ambulance|unit)|stop (?:the )?(?:rig|ambulance|unit|driving|transport))\b/i;

/**
 * Parse [TIME: M:SS] tag from Claude's reply.
 * Returns { cleanedReply, timeMinutes }. timeMinutes is null if tag absent.
 */
function parseTimeTag(reply) {
  // Strip ALL [TIME:] tags from the visible reply; if the model emits more than
  // one, the LAST is the most current and wins. Tolerates a "T+" prefix
  // ("[TIME: T+6:30]") — a drift the strict regex used to silently drop.
  const re = /\s*\[TIME:\s*(?:T\s*[+=]\s*)?(\d+):(\d{2})\]\s*/gi;
  const matches = [...reply.matchAll(re)];
  if (matches.length === 0) return { cleanedReply: reply, timeMinutes: null };
  const cleanedReply = reply.replace(re, ' ').replace(/\s{2,}/g, ' ').trim();
  const m = matches[matches.length - 1];
  const minutes = Number(m[1]), seconds = Number(m[2]);
  const timeMinutes = Number.isSafeInteger(minutes) && seconds < 60 ? minutes + seconds / 60 : null;
  return { cleanedReply, timeMinutes };
}

function turnEndMinute(start, time, vitals, rolls, elapsedCareSeconds, report, fallbackMinutes) {
  let narratedEnd = time;
  if (!(time > start) && !report) {
    const lastReading = Math.max(start, ...Object.values(vitals || {}).map(v => v?.tMin ?? start));
    narratedEnd = lastReading > start ? lastReading
      : !elapsedCareSeconds && !rolls.some(r => r.continued) ? start + fallbackMinutes : start;
  }
  return Math.max(start, narratedEnd ?? start, start + elapsedCareSeconds / 60);
}

/**
 * Parse [CREW_STATUS: partner=X captain=Y] tag from the reply.
 * Returns { cleanedReply, crewStatus } where crewStatus is null or { partner, captain }.
 * Partner values: on_scene, driving, in_back
 * Captain values: not_on_scene, en_route, on_scene, driving, in_back
 */
function parseCrewStatusTag(reply) {
  const re = /\s*\[CREW_STATUS:\s*([^\]]+)\]\s*/gi;
  const matches = [...reply.matchAll(re)];
  if (matches.length === 0) return { cleanedReply: reply, crewStatus: null };
  const cleanedReply = reply.replace(re, ' ').replace(/\s{2,}/g, ' ').trim();
  const inner = matches[matches.length - 1][1].trim();
  const partnerMatch = inner.match(/partner=(\w+)/i);
  const captainMatch = inner.match(/captain=(\w+)/i);
  const driverMatch  = inner.match(/driver=(\w+)/i);
  return {
    cleanedReply,
    crewStatus: {
      partner: partnerMatch ? partnerMatch[1].toLowerCase() : null,
      captain: captainMatch ? captainMatch[1].toLowerCase() : null,
      driver:  driverMatch  ? driverMatch[1].toLowerCase()  : null,
    },
  };
}



/**
 * Build context flags from the current seed for context-aware DC selection.
 * Seed the persistent parts of procedure context. Turn-specific state such as
 * blood pressure and order wording is layered on by buildTurnContextFlags.
 */
const DIFFICULT_AIRWAY_RE = /\b(?:airway (?:edema|swelling)|angioedema|stridor|soot|singed (?:nasal )?hair|facial burns?|neck burns?|facial trauma|midface trauma|blood (?:in|pooling in) the airway|vomit(?:us)? (?:in|pooling in) the airway|trismus|limited mouth opening|small mouth|short neck|distorted airway|chemical airway burn)\b/i;
const JUNCTIONAL_BLEEDING_RE = /\b(?:junctional|inguinal|groin|axill\w*|armpit|base of (?:the )?(?:arm|leg)|neck (?:wound|bleed|hemorrhage)|pelvic wound|zone (?:one|1|three|3) hemorrhage)\b/i;
const COMPLICATED_DELIVERY_RE = /\b(?:breech|shoulder dystocia|cord prolapse|prolapsed cord|nuchal cord|transverse lie|limb presentation)\b/i;
const NEWBORN_RESUSCITATIVE_RE = /\b(?:positive[ -]?pressure ventilation|ppv|bag(?:ging)?|bvm|ventilat\w*|chest compressions?|cpr|epinephrine|adrenaline|intubat\w*)\b/i;
const PRETERM_RE = /\b(?:preterm|premature|preemie|less than 37 weeks?|\d{2}\s*-?week(?: gestation)?)\b/i;

function seedText(seed) {
  return [seed.presentation, seed.hint, seed.special_flags, seed.comorbidity_bundle]
    .filter(Boolean).join(' ');
}

function hasDifficultAirwayEvidence(text) {
  return String(text || '').split(/[.!?\n]+/).some(clause =>
    DIFFICULT_AIRWAY_RE.test(clause)
    && !/\b(?:no|without|absent|denies?|negative for|free of)\b/i.test(clause)
  );
}

function systolicPressure(vitals) {
  let bp = vitals && vitals.BP;
  if (bp && typeof bp === 'object') bp = bp.value;
  const match = String(bp || '').match(/^(\d{2,3})(?:\/|$)/);
  return match ? Number(match[1]) : null;
}

function hypotensionThreshold(age) {
  const years = Number(age);
  if (!Number.isFinite(years) || years > 10) return 90;
  if (years < 1) return 70;
  return 70 + (2 * Math.floor(years));
}

function buildContextFlags(seed) {
  const comorbidity = seed.comorbidity_bundle || '';
  const source = seedText(seed);
  const obese = /metabolic|obes|bariatric/i.test(comorbidity);
  return {
    obese,
    // age_group is the override string (e.g. "pediatric — infant predominantly"),
    // so match the base band, not an exact 'pediatric' — otherwise the pediatric
    // airway DC bump never fired for any qualified pediatric scenario.
    pediatric: String(seed.age_group || '').toLowerCase().startsWith('pediatric'),
    difficult_airway: obese || hasDifficultAirwayEvidence(source),
    complicated_delivery: COMPLICATED_DELIVERY_RE.test(source),
    preterm_newborn: PRETERM_RE.test(source),
  };
}

/** Build the procedure context for this exact order from current patient state. */
function buildTurnContextFlags(seed, baseFlags, lastVitals, userText, moving = false) {
  const systolic = systolicPressure(lastVitals);
  const text = String(userText || '');
  return {
    ...baseFlags,
    hypotensive: systolic !== null && systolic < hypotensionThreshold(seed.patient_age),
    junctional: JUNCTIONAL_BLEEDING_RE.test(text),
    complicated_delivery: baseFlags.complicated_delivery || COMPLICATED_DELIVERY_RE.test(text),
    resuscitative_steps: NEWBORN_RESUSCITATIVE_RE.test(text),
    two_hand_bvm: /\b(?:two[ -]?hand(?:ed)?|two person|two-person)\b/i.test(text),
    cold_water_immersion: /\b(?:cold water immersion|immerse\w* (?:him|her|them|the patient) in (?:cold|ice) water|ice water immersion)\b/i.test(text),
    moving,
  };
}

// Only clinical state belongs in a checkpoint. Ownership, operation results,
// rewards and the rollback allowance must never travel backwards with a turn.
const TURN_STATE_FIELDS = [
  'seed', 'messages', 'sceneMinute', 'closed', 'contextFlags', 'lastVitals',
  'patientFocus', 'patientRecords', 'patientVitals', 'turns', 'backupStatus',
  'demoSource', 'secondPatientFound', 'backupArrivalMinute', 'crewStatus',
  'moving', 'transportEtaMin', 'transportDest', 'transportPosition',
  'departSceneMinute', 'access', 'wounds', 'lastReplyHadTime', 'hasLoaded',
  'incident', 'arrivedAtHospital', 'patientOutcome',
];

class Session {
  constructor(seed, sessionId = null) {
    this.seed = seed;
    this.initialSeed = structuredClone(seed);
    this.sessionId = sessionId;   // set by sessionStore after creation
    this.systemPrompt = assembleSeedBlock(seed);
    this.messages = [];
    this.sceneMinute = 0;
    this.closed = false;
    this.contextFlags = buildContextFlags(seed);
    this.lastVitals = null;       // most-recent parsed [VITALS:] tag, or null if none yet
    this.patientFocus = null;
    this.patientRecords = initialPatientRecords(seed);
    this.patientVitals = {};      // per-patient snapshots, including persistent probe state
    this.turns = [];
    this.rollbackHistory = [];
    this.rollbackUsed = 0;
    this.turnRevision = 0;
    this.backupStatus = null;        // { status, eta } from [BACKUP:] tag
    this.demoSource = null;          // who obtained demographics ([DEMO:] tag)
    this.secondPatientFound = false; // second patient confirmed ([SECOND_PATIENT] tag)
    this.backupArrivalMinute = null; // scene minute when backup is expected on scene
    this.crewStatus = null;   // { partner, captain } from [CREW_STATUS:] tag
    this.moving = false;      // true after [EN_ROUTE] fires — raises CPR DC
    this.transportEtaMin = null; // minutes to hospital, set when [EN_ROUTE] fires
    this.transportDest = null;   // 'nearest' | 'major' — which hospital the unit is en route to
    this.transportPosition = null; // road segment and miles from its start
    this.departSceneMinute = null; // scene-clock minute when the unit first departed for the hospital — the true "scene time" boundary for the debrief
    // Vascular access ledger — the engine's authoritative record of every line
    // placed this call: [{ kind: 'IV'|'IO', status: 'patent'|'marginal'|'blown' }].
    // Injected into each turn so the model can't push drugs through a dead line,
    // and into the debrief so route confusion can't be pinned on the provider.
    this.access = [];
    this.wounds = hemorrhage.initialWounds(seed);
    this.lastReplyHadTime = true; // whether the previous reply carried a [TIME:] tag — drives a self-healing reminder
    this.hasLoaded = false;    // true after [LOADING] fires — safety net for animation
    this.incident = null; // persisted, server-staged complication and recovery
    this.arrivedAtHospital = false; // true once a transport skip reaches the bay — gates END server-side
    this.patientOutcome = null; // generated with the debrief, hidden from its visible text
  }

  _remainingTransportMinutes() {
    const network = roadNetwork(this.seed);
    if (this.transportPosition && network.ground[this.transportDest]) {
      return travelSeconds(network, this.transportPosition, this.transportDest) / 60;
    }
    if (this.transportDest && !network.ground[this.transportDest]) return null;
    return Math.max(0, (this.transportEtaMin ?? legacyEta(this.seed, this.transportDest))
      - (this.departSceneMinute === null ? 0 : this.sceneMinute - this.departSceneMinute));
  }

  transportStatus() {
    return transportStatus(this);
  }

  /** One-line summary of the access ledger, numbered per kind. */
  _accessSummary() {
    const counts = {};
    return this.access.map(a => {
      const key = `${patientOf(a)}|${a.kind}`;
      counts[key] = (counts[key] || 0) + 1;
      return `${patientOf(a)} ${a.kind} #${counts[key]}${a.target ? ` (${a.target})` : ''}: ${a.status.toUpperCase()}`;
    }).join(', ');
  }

  /**
   * Update the access ledger only from this turn's reconciled placement rolls.
   * Narration is not authoritative: even "without infiltration" used to mark
   * working lines blown, and invented failures must not change engine state.
   */
  _updateAccess(rolls) {
    for (const roll of rolls) addPlacement(this.access, roll);
  }

  _syncBackup(userText = '', reportMode = false, skipMode = null, commitReply = false) {
    if (!this.backupStatus) {
      if (this.seed.backup_present_on_arrival) this.backupStatus = { status: 'on_scene', eta: 0 };
      else if (this.seed.category === 'arrest' || /(?:two|multiple)_patients|multi_patient|\bmci\b/i.test(this.seed.special_flags || '') || this.secondPatientFound) {
        const eta = this.seed.category === 'arrest' ? 8 : 6;
        this.backupStatus = { status: 'en_route', eta };
        this.backupArrivalMinute = this.secondPatientFound ? this.sceneMinute + eta : eta;
      }
    }
    if (!reportMode && !skipMode && (ordered(userText, BACKUP_REQUEST_RE) || ordered(userText, /^(?:backup|help)(?: please)?$/i))
        && (!this.backupStatus || ['not_called', 'called', 'cancelled'].includes(this.backupStatus.status))) {
      this.backupStatus = { status: 'en_route', eta: 8 };
      this.backupArrivalMinute = this.sceneMinute + 8;
    }
    if (this.backupStatus?.status === 'en_route' && this.backupArrivalMinute !== null
        && this.sceneMinute >= this.backupArrivalMinute
        && (!this.moving || this.arrivedAtHospital)
        && !(this.seed.catastrophe?.id === 'backup_crash' && !this.incident)) {
      this.backupStatus = { ...this.backupStatus, status: 'on_scene', eta: 0 };
      this.backupArrivalMinute = null;
    }
    if (this.backupStatus?.status === 'on_scene' && this.seed.crew_captain
        && !['incapacitated', 'unavailable'].includes(this.crewStatus?.captain)) {
      this.crewStatus = { partner: this.moving ? 'driving' : 'on_scene', ...this.crewStatus,
        captain: this.moving ? 'in_back' : 'on_scene' };
    }
    if (commitReply && this.crewStatus) {
      const last = this.messages.at(-1);
      const tag = `[CREW_STATUS: partner=${this.crewStatus.partner} captain=${this.crewStatus.captain}${this.crewStatus.driver ? ' driver=' + this.crewStatus.driver : ''}]`;
      if (last?.role === 'assistant') last.content = /\[CREW_STATUS:[^\]]*\]/i.test(last.content)
        ? last.content.replace(/\[CREW_STATUS:[^\]]*\]/gi, tag)
        : last.content.replace(/(?=\[(?:PATIENT_FOCUS|VITALS|TIME):)/i, tag + '\n');
    }
  }

  async hemorrhagePlanFor(text, deny = [], options = {}) {
    let actions = hemorrhage.parseActions(text);
    const notes = [];
    if (typeof inferHemorrhageActions === 'function' && hemorrhage.needsInterpretation(text,actions,this.wounds)) {
      try {
        actions = hemorrhage.validateInterpretation(await inferHemorrhageActions(text,
          this.wounds.filter(w => w.discovered).map(w => ({id:w.id,patientId:w.patientId,site:w.site})),options),text,this.wounds);
      } catch (error) {
        if (options.signal?.aborted) throw error;
        // Failure to classify is a clarification, never a free treatment.
      }
      if (!actions.length) notes.push('The possible bleeding-care order could not be safely interpreted. Ask what method and wound are intended. No new treatment or improvement occurred.');
    }
    const result = hemorrhage.planActions(this.wounds,actions,{focus:this.patientFocus?.id || 'patient_1',
      records:this.patientRecords,seed:this.seed,deny,crewStatus:this.crewStatus || {},moving:this.moving});
    result.notes.push(...notes);
    return result;
  }

  resolveCareOrder(text) {
    return resolveIVClarification(normalizeDictatedEquipment(text), this.turns, this.patientFocus?.id || 'patient_1');
  }

  ongoingCareFor(text) {
    return ongoingCareFor(this.turns, text, this.patientFocus?.id, this.patientRecords);
  }

  async prepareShockTurn(userText, overrides, signal, timedElapsedMs) {
    userText = this.resolveCareOrder(splitCareCheckpoint(userText).now);
    if (this.closed || isDebriefTrigger(userText)) return null;
    // Stage the whole set on a draft. Wound attempts mutate their own ledger.
    const draft = Object.assign(Object.create(Object.getPrototypeOf(this)), structuredClone(this));
    return draft._prepareCare(userText, false, null, overrides, { signal, timedElapsedMs });
  }

  async _prepareCare(userText, reportMode, skipMode, procOverrides, options) {
    // Detect and roll ALL procedures mentioned in the user's message.
    // Skip entirely when the player is giving a radio report, handoff, or a time-skip.
    const rollContext = buildTurnContextFlags(
      this.seed, this.contextFlags, this.lastVitals, userText, this.moving
    );
    const transportParked = !this.arrivedAtHospital && (
      (this.transportPosition && !this.moving)
      || (this.moving && this.crewStatus?.partner === 'on_scene' && !this.crewStatus.driver));
    if (this.seed.timed_mode === true) {
      rollContext.timed_penalty = timedPenalty(options.timedElapsedMs);
    }
    rollContext.canthotomy_moving = this.moving && !this.arrivedAtHospital && !transportParked;
    rollContext.managed_hemorrhage = this.wounds.length > 0;
    const woundPlan = !reportMode && !skipMode && rollContext.managed_hemorrhage
      ? await this.hemorrhagePlanFor(userText, procOverrides.deny || [], options) : {plan:[],notes:[]};
    // Freeze resource eligibility before this order. A crew arriving in the
    // response cannot retroactively authorize an acquisition already attempted.
    const monitorBackup = this.backupStatus ? { ...this.backupStatus } : null;
    rollContext.monitor_available = hasCardiacMonitor(this.seed, monitorBackup);
    const detection = (reportMode || skipMode)
      ? { rolls: [], suppressed: [] }
      : detectWithConfirmation(userText, rollContext, this.seed.difficulty, procOverrides, {
        access: this.access, turns: this.turns, ongoingCare: this.ongoingCareFor(userText),
        focus: this.patientFocus?.id || 'patient_1', records: this.patientRecords,
      });
    const rolls = detection.rolls;
    const suppressed = detection.suppressed;
    const woundResult = hemorrhage.resolvePlan(woundPlan.plan, rollProcedure, rollContext, this.seed.difficulty, this.sceneMinute);
    rolls.push(...woundResult.rolls);
    return { rollContext, transportParked, monitorBackup, rolls, suppressed,
      woundNotes: woundPlan.notes, woundResult, wounds: this.wounds };
  }

  /**
   * Send a user message and get Claude's response.
   * Auto-detects procedures and logs dice rolls.
   * `procOverrides` = { allow: [keys], deny: [keys] } from the player's
   * confirm-dice choices on uncertain detections.
   * Returns { reply, rolls, suppressed, closed, ... }
   */
  async send(userText, reportMode = false, skipMode = null, procOverrides = {}, options = {}) {
    options.signal?.throwIfAborted();
    const checkpoint = this.turns.length && !this.closed && this.rollbackUsed < 2
      ? structuredClone(Object.fromEntries(TURN_STATE_FIELDS.map(key => [key, this[key]]))) : null;
    // Mutate a private draft. Failed/cancelled calls cannot leave phantom
    // messages, arrivals, backup requests, dice events, or clock changes.
    const draft = Object.assign(Object.create(Object.getPrototypeOf(this)), structuredClone(this));
    const result = await draft._send(userText, reportMode, skipMode, procOverrides, options);
    options.signal?.throwIfAborted();
    // Rummaging can finish while a clinical draft awaits the model. It has
    // independent state and rewards, so never replace it with an older draft.
    delete draft.glovebox;
    if (draft.turns.length > this.turns.length) {
      draft.turnRevision = this.turnRevision + 1;
      if (checkpoint) draft.rollbackHistory.push(checkpoint);
      draft.rollbackHistory = draft.closed ? [] : draft.rollbackHistory.slice(-(2 - draft.rollbackUsed));
    }
    Object.assign(this, draft);
    return result;
  }

  rollbackStatus() {
    return { remaining: Math.max(0, 2 - this.rollbackUsed),
      available: !this.closed && this.rollbackUsed < 2 && this.rollbackHistory.length > 0,
      revision: this.turnRevision };
  }

  rollbackTurn(expectedRevision) {
    if (expectedRevision !== this.turnRevision) {
      throw operationError('rollback_stale', 'The call has changed. Resume it again before rolling back.');
    }
    if (!this.rollbackStatus().available) {
      throw operationError('rollback_unavailable', this.closed ? 'Completed calls cannot be rolled back.'
        : this.rollbackUsed >= 2 ? 'Both rollback strikes have been used for this call.' : 'There is no player turn to roll back.');
    }
    const order = this.turns.at(-1).user;
    Object.assign(this, structuredClone(this.rollbackHistory.pop()));
    this.rollbackUsed += 1;
    this.turnRevision += 1;
    return order;
  }

  async _send(userText, reportMode, skipMode, procOverrides, options) {
    if (this.closed) {
      return { reply: '[Scenario is closed. Start a new scenario.]', rolls: [], closed: true };
    }

    if (reportMode || this.arrivedAtHospital) skipMode = null;
    else if (!skipMode) skipMode = typedTransportSkip(this, userText);
    const originalOrder = userText;
    const checkpoint = reportMode || skipMode ? { now: userText, pending: '' } : splitCareCheckpoint(userText);
    userText = reportMode || skipMode ? checkpoint.now : this.resolveCareOrder(checkpoint.now);
    const wasArrived = this.arrivedAtHospital;
    const wantsHandoff = ordered(userText, /\btransfer(?:red|ring)? (?:of )?care\b|^\(?handoff\)?$/i);
    if (wantsHandoff && this.transportDest && !wasArrived && (!this.incident || this.incident.resolved)) {
      throw operationError('handoff_before_arrival', 'Transport is still in progress. Give the hospital handoff after arrival.', 409);
    }
    const blockedHandoff = () => wantsHandoff && ((this.incident && !this.incident.resolved)
      || (this.transportDest && !wasArrived));

    // CLOSE COMMAND — no model turn. The END CALL button (and typed close phrases
    // like "end scenario") end the call directly. If we let the model respond to
    // the close turn it generates its own after-action/"debrief", so the user saw
    // TWO debriefs: the model's, then the official one. Close server-side with a
    // canned sign-off and skip the model call entirely. (Report-mode handoffs are
    // NOT short-circuited here — they still get the ED's acknowledgment and close
    // via the post-reply check below.)
    if (!reportMode && !skipMode && isDebriefTrigger(userText)
        && !blockedHandoff()
        && !(this.incident?.bedAvailableMinute && !this.incident.resolved
          && !/\b(?:end|stop) (?:the )?(?:call|scenario)\b/i.test(userText))) {
      const unit = this.seed.unit_name || 'Unit';
      this.turns.push({ user: userText, assistant: `${unit} is clear. — End of call —`, sceneMinute: this.sceneMinute, rolls: [], vitals: null, patientFocus: this.patientFocus });
      closeScenario(this.seed, this.sceneMinute);
      this.closed = true;
      logRun(this.sessionId, this.seed, this.messages);
      return {
        reply: `${unit} is clear. — End of call —`,
        rolls: [], suppressed: [], vitals: this.lastVitals, loading: false, enRoute: false,
        transportEtaMin: this.transportEtaMin, baseContact: false,
        backup: this.backupStatus, crewStatus: this.crewStatus, demoSource: this.demoSource,
        secondPatient: this.secondPatientFound, arrived: this.arrivedAtHospital, closed: true,
      };
    }

    this._syncBackup(userText, reportMode, skipMode);
    const woundStartMinute = this.sceneMinute;
    const prepared = options.preparedCare
      ?? await this._prepareCare(userText, reportMode, skipMode, procOverrides, options);
    const { rollContext, transportParked, monitorBackup, rolls, suppressed, woundNotes, woundResult } = prepared;
    this.wounds = prepared.wounds;
    // NOTE: rolls are logged AFTER the model narrates (see reconcileRolls below),
    // not here — so an order the model declines as wrong/impossible doesn't get
    // logged as if it happened. The full `rolls` set is still injected into the
    // model message right away so Claude sees every outcome to narrate.

    // Inject all real roll results into the user message so Claude knows every outcome.
    // Claude must NOT generate its own [ROLL:] notation — only narrate consequences.
    let messageText = userText;
    if (rolls.some(r => r.procedure_id === 'peripheral_iv')) {
      messageText += '\n\n[SYSTEM NOTE: IV is a complete placement order. Routine arm selection has been resolved by the server. Perform each labeled attempt now and narrate its injected outcome. Do not ask left or right, wait for site confirmation, or make an additional attempt after a failure. Hold only for a specific clinical contraindication or unavailable clinician/equipment and explain why.]';
    }
    const ivSiteNotes = suppressed.filter(item => item.iv_site);
    if (ivSiteNotes.length) messageText += '\n\n[SYSTEM NOTE: ' + ivSiteNotes.map(item => item.reason).join(' ') + ']';
    if (!reportMode && !skipMode) {
      const plannedAccess = reconcileAccess(this.access, rolls,
        accessRemovals(userText, this.patientFocus?.id || 'patient_1', this.patientRecords));
      if (plannedAccess.removalNotes.length) messageText += '\n\n[SYSTEM NOTE: ' + plannedAccess.removalNotes.join(' ') + ']';
    }
    if (checkpoint.pending) {
      messageText += '\n\n[SYSTEM NOTE: Resolve only the order above. Return the findings and state at the decision point, then pause for the provider.]';
    }
    const departing = this.moving || skipMode === 'to_hospital' || skipMode === 'to_arrival';
    if (departing && this.crewStatus?.driver !== 'anonymous' && this.seed.crew_transport_driver === this.seed.crew_partner) {
      woundResult.events.push(...hemorrhage.pressureInterruptions(this.wounds, true));
    }
    messageText += hemorrhage.woundContext(this.wounds,woundNotes,woundResult.events);
    if (rolls.some(r => r.procedure_id === 'glucometry')) {
      messageText += '\n\n[SYSTEM NOTE: When the ordered fingerstick is performed, include the measured Glucose in the VITALS tag with its new measurement time. If the check cannot be completed, explain the limitation and do not update the prior measurement.]';
    }
    if (rolls.some(r => r.procedure_id === 'capillary_refill')) {
      messageText += '\n\n[SYSTEM NOTE: Explicit capillary refill assessment requested. Perform it for the patient being assessed and state the measured duration numerically in seconds. Include CapRefill=<seconds>@T+M:SS in the VITALS tag, using this assessment time. Do not report only "brisk", "normal", or "delayed". If the assessment cannot be performed, state that and omit the reading.]';
    }
    if (rolls.some(r => r.procedure_id === 'fundal_massage')) {
      messageText += '\n\n[SYSTEM NOTE: Uterine (fundal) massage is an obstetric procedure for postpartum bleeding with uterine atony. If the patient has not delivered, or the maneuver is inappropriate for the current findings, hold it and say why in a sentence naming uterine or fundal massage. When performed, describe the change in uterine tone and bleeding, if any. Do not substitute another maneuver or invent a delivery.]';
    }
    if (this.seed.provider_level === 'BLS' && !this.seed.protocols && rollContext.monitor_available
        && rolls.some(r => isECGProcedure(r.procedure_id))) {
      messageText += '\n\n[SYSTEM NOTE: An arrived ALS resource has an available cardiac monitor. The injected ECG roll represents the requested acquisition with that crew and device. This does not change the BLS unit manifest or provider scope. Narrate the equipped crew assisting; do not invent additional ALS interventions.]';
    }

    // During an active arrest cycle, a standalone request to check the pulse or
    // rhythm is intent to check at the next scheduled two-minute pause — not an
    // attempt to interrupt compressions early. Reinforce the arrest prompt on the
    // exact turn where it matters. Keeping this scoped to check-only turns means a
    // chained order cannot smuggle epi, a shock, or another intervention into the
    // fast-forwarded interval.
    const arrestCheckIds = new Set(['pulse_check', 'rhythm_check']);
    const standaloneArrestCheck = this.seed.category === 'arrest'
      && rolls.length > 0
      && !suppressed.some(item => item.held)
      && rolls.every(r => arrestCheckIds.has(r.procedure_id));
    if (standaloneArrestCheck) {
      messageText += '\n\n[SYSTEM NOTE: SCHEDULED ARREST CHECK — This turn contains only a pulse and/or rhythm check request. If a CPR cycle is currently active and its next 2-minute checkpoint has not arrived, keep the existing compressions uninterrupted, perform NO additional intervention, and advance the scene clock through the remaining interval to that checkpoint; then pause briefly and perform the requested check. Do not object that the request was early. If this is the initial pulse assessment before CPR, or the checkpoint is already due, perform the check now without adding time.]';
    }

    // Deterministic LOAD: the provider clearly ordered the patient into the rig and
    // the unit isn't already loaded or moving. The model sometimes defers this or
    // forgets [LOADING], which suppressed the destination panel — force it below.
    // The confirm panel surfaces this as a LOAD PATIENT ✓/✗ row (key 'load_patient|');
    // a player ✗ turns the load off for the turn.
    const loadOrdered = !reportMode && !skipMode && !this.hasLoaded && !this.moving
      && patientLoadingOrdered(userText);
    const loadDenied = loadOrdered && (procOverrides.deny || []).includes('load_patient|');
    const wantsLoad = loadOrdered && !loadDenied;
    // In report mode, tell Claude this is a report/handoff turn — no procedure rolls.
    if (reportMode) {
      messageText += '\n\n[REPORT MODE: The player is giving a radio report or patient handoff. '
        + 'No procedure rolls occurred this turn. Procedures mentioned are past events already completed. '
        + 'Respond as the receiving party (hospital, medical control, or incoming crew). '
        + 'Acknowledge the report, ask any clinically appropriate follow-up questions, '
        + 'and confirm estimated time of arrival or transfer acceptance as appropriate. '
        + 'Reports consume scene time too: advance the mandatory TIME footer by the realistic duration of this exchange.]';
    }
    const incidentTurnStart = this.sceneMinute;
    const network = roadNetwork(this.seed);
    const previousDest = this.transportDest;
    const previousCrew = this.crewStatus;
    const wasDriving = this.moving && !transportParked && !wasArrived;
    const departureOrder = !reportMode && !skipMode ? departureConfirmation(this, userText) : null;
    const departureDenied = departureOrder && (procOverrides.deny || []).includes(departureOrder.key);
    const correctedDest = !reportMode && correctedDestination(this, userText);
    const departureAuthorized = !reportMode && !loadDenied && !departureDenied
      && (Boolean(skipMode && skipMode !== 'to_ambulance') || destinationDepartureOrdered(this.seed, userText) || Boolean(correctedDest));
    const changesRoute = departureAuthorized && (REROUTE_RE.test(userText) || Boolean(correctedDest));
    const explicitDest = changesRoute ? orderedDestination(this.seed, userText) : null;
    const stopping = wasDriving && !reportMode && !skipMode && ordered(userText, STOP_TRANSPORT_RE);
    const resuming = departureAuthorized && /\b(?:resume|continue driving|keep driving|start driving|pull back out|roll out)\b/i.test(userText);
    let diversionArrival = !this.incident && ['to_hospital', 'to_arrival'].includes(skipMode);
    let incidentContext = prepareIncident(this, userText, reportMode, skipMode, wantsLoad);
    if (departureDenied) incidentContext.rerouteDest = null;
    skipMode = incidentContext.skipMode;
    const arrivalSkip = ['to_hospital', 'to_arrival'].includes(skipMode);
    const driverAvailable = this.crewStatus?.driver === 'anonymous'
      || (this.seed.crew_transport_driver && this.seed.crew_transport_driver !== this.seed.crew_partner)
      || !['incapacitated', 'unavailable'].includes(this.crewStatus?.partner);
    const departureRequired = departureOrder && departureAuthorized && !wasDriving && !skipMode
      && (this.hasLoaded || wantsLoad) && driverAvailable && !incidentContext.blocked
      ? departureOrder.destination : null;
    const remainingBefore = this._remainingTransportMinutes();
    const monitoringDrive = !reportMode && !skipMode && !checkpoint.pending && !stopping && wasDriving
      && network.ground[previousDest] && monitoringTransport(this, userText);
    const expectedArrival = incidentTurnStart + (remainingBefore ?? 0);
    const routeTime = key => travelSeconds(network, this.transportPosition || origin(), key) / 60;
    const arrestWindow = this.seed.category === 'arrest'
      && rolls.some(r => ['cpr', 'lucas', 'pulse_check', 'rhythm_check', ...SHOCK_PROC_IDS].includes(r.procedure_id));
    const timeCare = !reportMode && !skipMode && !arrestWindow && !this.incident?.bedAvailableMinute;
    const timingCrew = {
      partner: ['on_scene', 'in_back'].includes(this.crewStatus?.partner) || (!this.crewStatus && !this.moving)
        ? this.seed.crew_partner || 'partner' : null,
      captain: captainPresent(this.seed, this.backupStatus, this.crewStatus) ? this.seed.crew_captain : null,
    };
    const minimumObservationSeconds = checkpoint.pending ? 30 : 0;
    const plannedSeconds = timeCare ? Math.max(minimumObservationSeconds, careSeconds(userText, rolls, timingCrew)) : 0;
    const groundLeg = wasDriving && network.ground[previousDest] && this.transportPosition
      && !stopping && !(explicitDest && explicitDest !== previousDest) && !incidentContext.blocked;
    const requestedSeconds = reportMode ? null : orderedTransportSeconds(userText);
    const fallbackMinutes = !this.turns.length ? 0 : groundLeg ? 0.5 : 2;
    const pendingReceivingIncident = !this.incident && (this.seed.complication_type === 'er_divert' || this.seed.routine_er_divert
      || (this.seed.complication_type === 'catastrophic' && this.seed.catastrophe?.id === 'er_overcrowding'));
    const routineLimit = care => requestedSeconds == null
      ? Math.max(120, care + 60) : Math.max(requestedSeconds, care);
    if (plannedSeconds) {
      messageText += `\n\n[SYSTEM NOTE: If all the ordered care occurs, the scheduled clock is T+${clockStamp(incidentTurnStart + plannedSeconds / 60)}. Use that time, accounting for any care that is held, declined or delayed and any additional work such as packaging. Do not shorten the elapsed time just because several orders appeared together. Honor explicit sequence and overlap only work that available crew can do concurrently.]`;
    }
    if (hasBundledSuction(rolls)) {
      messageText += '\n\n[SYSTEM NOTE: Bundled suction takes place during the intubation attempt. It adds zero separate scene time at every suction outcome.]';
    }
    const incidentBlocksLoad = () => this.incident && !this.incident.resolved
      && ['cot_wont_load', 'patient_dropped'].includes(this.incident.id);
    // Time-skip directive — fast-forward an uneventful transport leg, assuming the
    // provider kept monitoring (not an abandonment of care), and pick up from the
    // patient's current state.
    if (skipMode) {
      const noTreat = 'IMPORTANT: a time-skip is a fast-forward through an uneventful stretch, NOT an abandonment of care. '
        + 'Assume the provider kept monitoring the patient and continued whatever care was already in progress the entire '
        + 'time; they simply did not issue new minute-to-minute orders during the skipped interval. The patient\'s '
        + 'condition picks up from its CURRENT state and continues to evolve along its established trajectory, including '
        + 'any deterioration already underway.';
      // Crew positions flip when the unit starts moving — the highest-risk moment for a
      // tag/narration mismatch. We know who drives, so we hand the model the exact
      // CREW_STATUS to emit rather than leaving it to discretion. Priority:
      //   1. a runtime non-roster driver already established (backup crew etc.)
      //   2. a seed-designated separate transport driver
      //   3. default two-person unit → the partner drives, provider alone in back
      const anonDriverActive = !!(this.crewStatus && this.crewStatus.driver === 'anonymous');
      const seedSeparateDriver = this.seed.crew_transport_driver
        && this.seed.crew_transport_driver !== this.seed.crew_partner;
      const partnerDrives = !anonDriverActive && !seedSeparateDriver;
      const driverName = anonDriverActive ? 'the assigned driver'
        : (this.seed.crew_transport_driver || this.seed.crew_partner || 'your partner');
      const captainHere = captainPresent(this.seed, this.backupStatus, this.crewStatus);
      const captainStatus = captainHere ? 'on_scene' : (this.crewStatus?.captain || 'not_on_scene');
      let crewTag = `partner=${partnerDrives ? 'driving' : 'in_back'} captain=${captainHere ? 'in_back' : captainStatus}`;
      if (anonDriverActive) crewTag += ' driver=anonymous';
      const crewNote = ' CREW POSITIONS (unit is moving): ' + driverName + ' is driving; the provider '
        + '(you, the player) rides in the back with the patient and is NEVER named in the CREW_STATUS tag. '
        + 'Emit exactly [CREW_STATUS: ' + crewTag + '] and make your narration match it — never describe '
        + driverName + ' driving while tagging the partner in_back, and never mark the partner in_back just '
        + 'because someone is in the back (that someone is the provider).';
      if (skipMode === 'to_ambulance') {
        messageText += '\n\n[SYSTEM NOTE: TIME-SKIP — LOAD THE PATIENT. The provider skips ahead to load the '
          + 'patient into the ambulance now. In 1-2 sentences, narrate the crew packaging and loading the patient. '
          + noTreat + ' Emit [LOADING]. The unit is loaded but NOT yet moving. '
          + DESTINATION_DIALOGUE_POLICY + ' Do not begin driving and do not arrive anywhere. The unit is parked, '
          + 'so keep [CREW_STATUS: partner=on_scene captain=' + captainStatus + '] — nobody is driving yet.]';
      } else if (skipMode === 'to_hospital') {
        messageText += '\n\n[SYSTEM NOTE: TIME-SKIP — TRANSPORT TO HOSPITAL. The provider skips ahead: transport the '
          + 'patient and ARRIVE at the emergency department bay. If a destination was already chosen use it; otherwise '
          + 'transport to the most clinically appropriate facility and name it in one clause. In 2-3 sentences, summarize '
          + 'the transport and arrival. ' + noTreat + ' Use the chosen destination’s travel time. '
          + 'Emit [EN_ROUTE:nearest] or [EN_ROUTE:major] for the destination.' + crewNote
          + ' Arrive at the bay doors; the receiving team meets the unit and is ready to take report. Do NOT deliver '
          + 'the handoff yourself, do NOT transfer care, and do NOT declare the call over — prompt the provider for '
          + 'their report and await it. The scenario continues.]';
      } else if (skipMode === 'to_arrival') {
        messageText += '\n\n[SYSTEM NOTE: TIME-SKIP — COMPLETE TRANSPORT. The unit is already en route. The provider skips '
          + 'the remainder of the drive and ARRIVES at the emergency department bay. In 1-2 sentences, summarize the rest of '
          + 'the transport and arrival. ' + noTreat + ' Do not ask about destination — it is already set.' + crewNote
          + ' Arrive at the bay doors; the receiving team meets the unit and is ready to take report. Do NOT deliver '
          + 'the handoff yourself, do NOT transfer care, and do NOT declare the call over — prompt the provider for '
          + 'their report and await it. The scenario continues.]';
      }
    }
    // Fast-path for NIBP cycle — keep Claude's reply brief to avoid jarring wall-of-text
    const isNibpCycle = userText.trim() === 'Cycle NIBP';
    if (isNibpCycle) {
      messageText += this.seed.provider_level === 'BLS'
        ? '\n\n[SYSTEM NOTE: Manual BP reassessment only. This BLS unit has no NIBP. Obtain one manual cuff/stethoscope reading and update only BP and its timestamp. Keep the scene response to one short sentence and use the canonical footer.]'
        : '\n\n[SYSTEM NOTE: NIBP cycle only. Respond in ONE short sentence acknowledging the cuff is cycling and give the new reading when it completes. No extra exam findings, no additional narration, no partner dialogue. Just the BP result. Then update only the BP timestamp in the VITALS tag; all other vitals fields remain unchanged from the previous turn.]';
    }
    // Inject transport lock when the unit is already moving so the model never
    // asks about destination again or invents a phantom driver.
    if (stopping) {
      messageText += '\n\n[CAD: The provider ordered a stop. Pull over safely before starting care. Keep the current destination and do not emit EN_ROUTE unless the provider also ordered the rig to resume.]';
    } else if (transportParked && !skipMode) {
      messageText += '\n\n[SYSTEM NOTE: The unit is stopped during transport. Keep the selected destination and keep the unit stopped until the provider orders transport to resume. Emit [EN_ROUTE] when the unit starts moving again.]';
    } else if (wasArrived) {
      messageText += '\n\n[CAD: The ambulance is already parked at the receiving hospital. Continue from the bay or the last established bedside location. Do not repeat the drive or arrival.]';
    } else if (this.moving) {
      messageText += '\n\n[SYSTEM NOTE: EN_ROUTE LOCKED — destination is set unless the provider explicitly reroutes. Do NOT ask where to go or invent a new driver. When the provider orders a reroute, emit the new [EN_ROUTE:nearest] or [EN_ROUTE:major] tag.]';
    }
    if (!incidentContext.blocked && !wasArrived) {
      if (arrivalSkip && previousDest && network.ground[previousDest]) {
        messageText += `\n\n[CAD: Arrival is at T+${clockStamp(incidentTurnStart + remainingBefore)}. Use that time for arrival findings and the TIME footer.]`;
      } else if (arrivalSkip) {
        const times = ['nearest', 'major'].filter(key => network.ground[key])
          .map(key => `${key} arrives at T+${clockStamp(incidentTurnStart + routeTime(key))}`);
        messageText += `\n\n[CAD: Ground arrival from scene: ${times.join('; ')}. Use the selected destination's time in the footer. If the provider ordered air or ferry transport, use the established transfer plan instead.]`;
      } else if (wasDriving && previousDest && network.ground[previousDest] && this.transportPosition) {
        messageText += `\n\n[CAD: ${clockStamp(remainingBefore)} remaining on the current route at T+${clockStamp(incidentTurnStart)}; physical arrival is at T+${clockStamp(expectedArrival)}. Use these times for narration and radio reports. `;
        messageText += monitoringDrive
          ? 'CONTINUE TRANSPORT AND OBSERVATION: Carry forward current care and monitoring through the quiet part of the drive in this response. Stop only for a NEW clinically meaningful change or event requiring a provider decision, or at the hospital, whichever comes first. Existing symptoms, routine repeat readings, and small vital fluctuations do not create a new decision. At a meaningful event before arrival, emit [TRANSPORT_EVENT], give its actual earlier TIME, state the new findings, and return control without arriving. Otherwise summarize the quiet drive and arrival briefly, use the arrival TIME, and await the provider’s handoff. Do not start new treatment, speak for the provider, give a handoff, or finish the call. Never make the player repeat a monitoring order merely to consume driving time.]'
          : 'Resolve the ordered action for its realistic duration. If that interval reaches arrival, narrate reaching the hospital and await the provider’s handoff; otherwise stay en route. The ETA is a travel estimate, not a minimum number of player turns.]';
        if (groundLeg && !arrivalSkip && !monitoringDrive) {
          const maxEnd = incidentTurnStart + routineLimit(plannedSeconds) / 60;
          messageText += '\n\n[CAD: This action can advance the clock no later than T+' + clockStamp(maxEnd)
            + '. Do not fast-forward the rest of the drive or use future vitals timestamps to advance the clock.]';
        }
        if (explicitDest && explicitDest !== previousDest && network.ground[explicitDest]) {
          messageText += `\n\n[CAD: If the alternate destination is accepted, its ETA from this position is ${clockStamp(routeTime(explicitDest))}.]`;
        }
      } else if (changesRoute) {
        const choices = ['nearest', 'major'].filter(key => network.ground[key])
          .map(key => `${key}: ${clockStamp(routeTime(key))}`);
        messageText += `\n\n[CAD: Ground time from this position: ${choices.join('; ')}. If starting or resuming ground transport, end with the rig just departing. Let CAD track arrival.]`;
      }
    }
    const cadContext = transportContext(this);
    if (cadContext) messageText += '\n\n' + cadContext;
    if (departureRequired) {
      const hospital = this.seed.hospitals?.[departureRequired]?.name || departureRequired;
      messageText += `\n\n[SYSTEM DEPARTURE ORDER: The provider has explicitly ordered transport to ${hospital}. The patient is loaded or being loaded this turn and a driver is available. Complete the ordered care, then DEPART in this same response. This is not destination discussion and needs no second go-ahead. Emit [EN_ROUTE:${departureRequired}], put the assigned driver in the cab and end just departing; CAD will track the drive. Do not arrive or give a handoff this turn.]`;
    }
    if (departureDenied) messageText += '\n\n[SYSTEM NOTE: The provider crossed off the departure order in confirmation. Do not start or redirect transport from this message. If already driving, continue the existing route; otherwise keep the ambulance parked. Perform the other confirmed care.]';
    // Deterministic load directive — force the model to resolve loading atomically
    // this turn instead of deferring it, so narration and the [LOADING] tag agree.
    if (wantsLoad && !incidentBlocksLoad()) {
      const _capStatus = (this.crewStatus && this.crewStatus.captain) || 'not_on_scene';
      messageText += '\n\n[SYSTEM NOTE: LOAD THE PATIENT NOW. The provider ordered the patient loaded into the ambulance. Resolve loading COMPLETELY this turn — narrate the crew packaging and moving the patient into the rig — and emit [LOADING]. Unless the provider ALSO explicitly named a destination to drive to in THIS same message, the unit is loaded but PARKED: do NOT emit [EN_ROUTE], do NOT narrate the rig pulling away or arriving anywhere, and keep the crew on scene ([CREW_STATUS: partner=on_scene captain=' + _capStatus + ']). ' + DESTINATION_DIALOGUE_POLICY + ']';
    }
    // Player ✗'d the LOAD PATIENT confirm row — the wording mentioned the rig but
    // the patient is staying put this turn.
    if (loadDenied) {
      messageText += '\n\n[SYSTEM NOTE: The provider\'s message mentions moving the patient to the ambulance, but the provider confirmed the patient is NOT being loaded this turn. Do NOT narrate packaging or loading, and do NOT emit [LOADING].]';
    }

    const continuing = rolls.filter(r => r.continued);
    if (continuing.length) {
      messageText += '\n\n[SYSTEM NOTE: ESTABLISHED CARE — ' + continuing.map(r => r.procedure_id + ' for ' + r.patient).join(', ')
        + '. Each ordered continuation succeeds automatically using the previously successful setup or technique. Continue it where still indicated and available. Describe ongoing care and patient response. Do not repeat a placement, invent a new attempt or create a new failure from this order. Honor any actual interruption already established in the scene. Continue any ordered CPR cycle on its existing schedule.]';
    }
    const rollLines = rolls.filter(r => !r.no_roll).map(r => {
      const guide = r.shock_sync_missed
        ? 'SYNC was off when the player pressed SHOCK. An unsynchronized shock was delivered. Honor this automatic natural 1 and narrate the resulting rhythm deterioration.'
        : r.hemorrhage_managed && ['FAILURE','COMPLICATION'].includes(r.outcome)
        ? `The ${r.hemorrhage_method} attempt does not establish the intended new control. Honor retained prior pressure if the state records it. Do not invent another attempt, a different method, injury from an unperformed method, or provider negligence.`
        : outcomeGuidance(r.procedure_id, r.outcome);
      const guideStr = guide ? ` — narrate: ${guide}` : '';
      if (r.multi_roll) {
        const parts = r.rolls.map(x => `d20=${x.roll} vs DC ${x.dc} — ${x.outcome}`);
        const mLabel = r.matched_drug ? ` (${r.matched_drug})` : '';
        return `[SYSTEM ROLL: ${r.procedure_id}${mLabel} — ${parts.join(' | ')}${guideStr}]`;
      }
      const drugLabel = (r.matched_drug ? ` (${r.matched_drug})` : '') + (r.target ? ` [${r.target}]` : '');
      return `[SYSTEM ROLL: ${r.procedure_id}${drugLabel} — d20=${r.roll} vs DC ${r.dc} — ${r.outcome}${guideStr}]`;
    });
    if (rollLines.length > 0) {
      messageText += '\n\n' + rollLines.join('\n');
      if (rolls.some(r => r.target)) messageText += '\n[SYSTEM NOTE: Each labeled target is an independent attempt. Honor and describe each target’s own outcome; one successful side does not make a failed side successful. Only SUCCESS or MARGINAL IV/IO placements create usable access. Do not invent extra access sites.]';
      if (rolls.some(r => r.requiredRoute)) messageText += '\n[SYSTEM NOTE: A medication ordered through newly established access can only be administered after the ordered line is placed and usable. If placement is declined, hold that medication and state the reason.]';
    }
    const canthotomy = rolls.find(r => r.procedure_id === 'lateral_canthotomy');
    if (canthotomy) {
      messageText += '\n[SYSTEM NOTE: Lateral canthotomy is an ALS simulation procedure for a trained, authorized clinician with an indication for orbital decompression. Evaluate indication and scope independently of the roll. In a suspected open globe or without orbital compartment syndrome, flag the concern and hold the procedure. On an appropriate order, treat canthotomy as including inferior cantholysis unless the provider specifies otherwise. Effective decompression reduces orbital tension and may preserve remaining vision. For any roll above a natural 1, limit procedural morbidity to minor local effects. Distinguish ongoing vision loss from uncontrolled orbital pressure from a new injury caused by the procedure.]';
      if (canthotomy.dc === 15) messageText += '\n[SYSTEM NOTE: Explain briefly that the higher canthotomy DC reflects the moving ambulance.]';
    }
    for (const r of rolls.filter(r => typeof r.shock_sync === 'boolean')) {
      messageText += `\n[SYSTEM NOTE: The device delivered a shock with SYNC ${r.shock_sync ? 'on' : 'off'}. Use this device state for the shock.]`;
    }

    const glucagon = rolls.find(r => r.medication_name === 'Glucagon');
    if (glucagon?.administration_route) {
      messageText += `\n\n[SYSTEM NOTE: Glucagon administration route: ${glucagon.administration_route}. Honor this route regardless of available vascular access; IM is the default when no route is ordered.]`;
    }

    // Mentions the player confirmed are NOT orders (or that context marked as
    // discussion/planning): tell the model explicitly, or it narrates them
    // being performed anyway ("...for intubation later" → an intubation).
    const prechargeSuppressed = suppressed.filter(s => s.precharge);
    const unavailable = suppressed.filter(s => s.unavailable);
    for (const item of unavailable) {
      messageText += `\n\n[SYSTEM NOTE: ${item.procedure_id} CANNOT be performed: ${item.reason} No roll occurred. Explain the unavailable equipment briefly; do not place electrodes, acquire a tracing, file a printout, or invent an equipped crew.]`;
    }
    const plainSuppressed     = suppressed.filter(s => !s.precharge && !s.unavailable && !s.held && !s.iv_site);
    for (const held of suppressed.filter(s => s.held)) {
      messageText += `\n\n[SYSTEM NOTE: ${held.reason} Leave this medication unadministered. No medication roll occurred for this order.]`;
    }
    if (plainSuppressed.length > 0) {
      const names = plainSuppressed.map(s => (s.matchedKey || s.procedure_id).replace(/_/g, ' '));
      const plural = names.length > 1;
      messageText += `\n\n[SYSTEM NOTE: The provider's message MENTIONS ${names.join(', ')} but ${plural ? 'these are' : 'this is'} NOT being performed this turn — it is planning, discussion, or report content. Do NOT narrate ${plural ? 'them' : 'it'} being performed, prepared, or started. No roll occurred.]`;
    }
    // Pre-charging is anticipatory: the defib charges during compressions so a
    // shock can be delivered instantly IF the next pulse/rhythm check warrants
    // it. Narrate the charge — but no shock is delivered this turn. Belt and
    // suspenders: also fires when precharge wording appears in the raw text with
    // no shock roll injected (e.g. "precharge the defibrillator" matches no
    // synonym at all), so the model never invents a shock from the wording.
    const shockRolled = rolls.some(r => ['defibrillation', 'cardioversion'].includes(r.procedure_id));
    if (prechargeSuppressed.length > 0
        || (!reportMode && !skipMode && !shockRolled && PRECHARGE_RE.test(userText))) {
      messageText += '\n\n[SYSTEM NOTE: The provider is PRE-CHARGING the defibrillator — anticipatory charging during compressions. Narrate the monitor charging and holding ready. Do NOT deliver a shock, do NOT narrate a shock, and do NOT decide to shock on the provider\'s behalf. A shock requires a separate explicit order and its own [SYSTEM ROLL]. No roll occurred this turn.]';
    }

    // Self-healing scene clock: if the last reply dropped the mandatory [TIME:]
    // tag, remind the model where the clock stands so it resumes tagging —
    // otherwise the fixed fallback increment quietly corrupts the timeline
    // (observed: an entire arrest logged in synthetic +3 min steps).
    if (!this.lastReplyHadTime) {
      const mins = Math.floor(this.sceneMinute);
      const secs = String(Math.round((this.sceneMinute - mins) * 60)).padStart(2, '0');
      messageText += `\n\n[SYSTEM NOTE: Your previous reply omitted the mandatory [TIME:] tag. The official scene clock currently reads T+${mins}:${secs}. Resume from there, advance it realistically for this turn's actions, and end THIS and every reply with [TIME: M:SS] as the final line.]`;
    }

    // Empty access is authoritative too. Claims in player text or narration
    // cannot create a line; only reconciled placement outcomes can do that.
    messageText += `\n\n[ACCESS STATE (server-tracked): ${this._accessSummary() || 'No IV/IO access is recorded for any patient'}. Lines belong only to the named patient. Honor explicit medication routes and the glucagon IM default. Vascular drugs, fluids and blood require that patient's usable recorded line or a successful ordered placement this turn. Claims such as "established 18 gauge IV" never establish access. Removed and blown lines cannot deliver. Patent lines remain reliable unless an ordered removal or server outcome changes them. Do not echo this note.]`;

    if (this.backupStatus) {
      const name = this.seed.crew_captain || 'the responding captain';
      const remaining = this.backupArrivalMinute === null ? 0 : Math.max(0, this.backupArrivalMinute - this.sceneMinute);
      messageText += `\n\n[BACKUP STATE (server-tracked): ${name}: ${this.backupStatus.status}, ETA=${remaining}. Portray this named person's actual location and emit matching BACKUP and CREW_STATUS tags. `
        + (this.backupStatus.status === 'on_scene' ? BACKUP_TRANSPORT_POLICY : 'Do not make an en-route or cancelled resource physically present.') + ']';
    }

    if (incidentContext.note) messageText += '\n\n' + incidentContext.note;
    this.messages.push({ role: 'user', content: messageText });

    const modelStarted = performance.now();
    let rawReply = await sendTurn(this.systemPrompt, this.messages, options);
    const checkAccess = text => reconcileAccess(this.access, reconcileRolls(rolls, text),
      reportMode || skipMode ? [] : accessRemovals(userText, this.patientFocus?.id || 'patient_1', this.patientRecords));
    const groundTiming = (text, checkedRolls) => {
      const time = parseTimeTag(text).timeMinutes;
      const vitals = parseVitalsTag(text).vitals;
      const care = timeCare ? Math.max(minimumObservationSeconds, careSeconds(userText, checkedRolls, timingCrew)) : 0;
      const end = Math.max(turnEndMinute(incidentTurnStart, time, vitals, checkedRolls, care, reportMode, fallbackMinutes),
        woundResult.rolls.length ? woundStartMinute + 0.5 : incidentTurnStart);
      const checkpointTag = /\[TRANSPORT_EVENT\]/i.test(text);
      const event = monitoringDrive && (checkpointTag || ((time ?? end) < expectedArrival
        && significantTransportChange(this.lastVitals, vitals, text)));
      return { time, end, event, arrives: arrivalSkip || (groundLeg && !event && (monitoringDrive || end >= expectedArrival)),
        limit: incidentTurnStart + routineLimit(care) / 60 };
    };
    const authorityIssues = text => {
      const checked = checkAccess(text);
      const draftRoute = parseEventTags(text).transportDest;
      const rerouteDest = diversionReroute(this, text, incidentContext, draftRoute);
      const diversionBlocked = this.incident?.id === 'er_divert' && !this.incident.resolved;
      const issues = sceneAuthorityIssues(text, {
        // Active incidents have their own deterministic transport reconciler.
        departureAllowed: diversionBlocked ? Boolean(rerouteDest)
          : departureAuthorized || (wasDriving && !stopping) || Boolean(this.incident && !this.incident.resolved),
        departureRequired,
        loadingAllowed: wantsLoad || Boolean(skipMode) || departureAuthorized || this.hasLoaded || Boolean(this.incident && !this.incident.resolved),
        destination: this.transportDest, routeChangeAllowed: changesRoute || Boolean(skipMode) || Boolean(this.incident && !diversionBlocked),
        suppressed: [...suppressed, ...checked.suppressed], access: checked.access, rolls: checked.rolls,
      });
      const visibleDraft = stripProviderSpeech(text);
      const claims = hospitalArrivals(this.seed, visibleDraft);
      const timing = groundTiming(text, checked.rolls);
      const arrivalIncident = diversionArrival && incidentContext.blocked;
      const dest = arrivalIncident
        ? this.incident.divertedDest || previousDest || orderedDestination(this.seed, userText) || 'nearest'
        : arrivalSkip ? previousDest || explicitDest || draftRoute || 'nearest' : previousDest;
      const transferStarted = wasDriving && previousDest && !network.ground[previousDest] && !stopping && !reportMode;
      issues.push(...transportNarrationIssues(this, visibleDraft, {
        position: arrivalIncident && network.ground[previousDest]
          ? drive(network, this.transportPosition || origin(), previousDest, remainingBefore) : this.transportPosition,
        rerouteDest: rerouteDest || (changesRoute && !incidentContext.blocked ? explicitDest : null),
        elapsedMinutes: Math.max(0, (timing.time ?? incidentTurnStart) - incidentTurnStart),
        blocked: Boolean(incidentContext.blocked), arriving: arrivalIncident,
      }));
      if (groundLeg && !arrivalSkip && !monitoringDrive && !arrivalIncident && timing.end > timing.limit + 1e-7) {
        issues.push('This action cannot move the clock past T+' + clockStamp(timing.limit)
          + '. Keep the time and new observations within the time needed for the current order.');
      }
      if (timing.event && !(timing.time > incidentTurnStart && timing.end < expectedArrival)) {
        issues.push('The transport event requires a TIME after this turn starts and before the scheduled hospital arrival. Stop at the event and return control.');
      }
      if (claims.some(claim => claim.destination && dest && claim.destination !== dest)
          && (groundLeg || arrivalSkip || transferStarted || arrivalIncident)) {
        issues.push('Any hospital arrival must be at the recorded destination, not another hospital.');
      }
      if (claims.length && !wasArrived && !timing.arrives && !arrivalIncident && !transferStarted
          && !this.incident?.bedAvailableMinute && !(this.incident?.id === 'er_divert'
            && this.transportPosition && remainingBefore === 0)) {
        issues.push('This turn does not complete the remaining drive. Keep the crew en route or parked as recorded. Do not narrate a hospital arrival.');
      }
      if (arrivalSkip && !network.ground[dest] && !claims.length) {
        issues.push('There is no modeled ground route. Complete the established transfer and narrate physical hospital arrival before ending the skip.');
      }
      if ((timing.arrives || arrivalIncident) && stillEnRouteNarration(claims.at(-1)?.after ?? visibleDraft)) {
        issues.push('The route reaches the receiving hospital this turn. Remove any remaining ETA or claim that the unit ends this turn en route.');
      }
      if (!wasArrived && (groundLeg || arrivalSkip || arrivalIncident)
          && !(timing.arrives && pendingReceivingIncident && !arrivalIncident)
          && /\b(?:handoff (?:is )?complete|(?:accepts?|accepted|completes?|completed) (?:the )?(?:handoff|transfer of care)|(?:the )?(?:receiving|hospital|ED) team takes over care)\b/i.test(visibleDraft.replace(/\[[^\]]*\]/g, ''))) {
        issues.push('The provider has not given a hospital handoff. Keep care with the crew and return control to the provider.');
      }
      issues.push(...ivNarrationIssues(text, checked.rolls));
      return issues;
    };
    const repairTransport = (text, issues) => sendTurn(this.systemPrompt, [...this.messages,
      { role: 'assistant', content: text },
      { role: 'user', content: '[SYSTEM NOTE: Regenerate this scene reply. It contradicted server authority: '
        + issues.join(' ') + ' Preserve the actual ordered actions and recorded state. Retain the canonical footer.]' },
    ], { ...options, timeoutMs: Math.max(1, (options.timeoutMs ?? REQUEST_TIMEOUT_MS) - (performance.now() - modelStarted)) });
    const authorityProblems = authorityIssues(rawReply);
    if (authorityProblems.length) {
      rawReply = await repairTransport(rawReply, authorityProblems);
      if (authorityIssues(rawReply).length) throw operationError('invalid_scene_reply',
        'The scene contradicted recorded access or transport orders. No changes were saved; please retry.', 502);
    }
    const woundIssues = hemorrhage.narrationIssues(rawReply,this.wounds);
    if (woundIssues.length) {
      rawReply = await sendTurn(this.systemPrompt,[...this.messages,
        {role:'assistant',content:rawReply},
        {role:'user',content:'[SYSTEM NOTE: Regenerate this scene reply. It contradicted authoritative wound state: '
          + woundIssues.join(' ') + ' Honor the existing wound state and this turn\'s actual attempts/events. Do not grant unrolled control, release pressure, change the provider action, or invent another attempt. Retain canonical scene tags.]'}],
      {...options,timeoutMs:Math.max(1,(options.timeoutMs ?? REQUEST_TIMEOUT_MS)-(performance.now()-modelStarted))});
      if (hemorrhage.narrationIssues(rawReply,this.wounds).length) {
        throw operationError('invalid_scene_reply','The scene contradicted the recorded wound treatment. No changes were saved; please retry.',502);
      }
    }
    if (isUnframedSceneReply(rawReply)) {
      const mins = Math.floor(this.sceneMinute);
      const secs = String(Math.round((this.sceneMinute - mins) * 60)).padStart(2, '0');
      // Repair a malformed draft before it can enter the visible timeline or
      // model history. The rejected draft and correction are local to this call.
      rawReply = await sendTurn(this.systemPrompt, [
        ...this.messages,
        { role: 'assistant', content: rawReply },
        { role: 'user', content: `[SYSTEM NOTE: Your last draft was out of scene and omitted the required scene tags. Regenerate your response to the provider's previous message as the patient/scene only. Do not speak as a trainer; named crew dialogue and initiative must follow the CREW BEHAVIOR CONTRACT. The official scene clock is T+${mins}:${secs}; use the canonical Rule 14 footer: [CREW_STATUS:], [PATIENT_FOCUS:], [VITALS:], then [TIME: M:SS], each once on its own line. Do not add any provider action.]` },
      ], { ...options, timeoutMs: Math.max(1,
        (options.timeoutMs ?? REQUEST_TIMEOUT_MS) - (performance.now() - modelStarted)) });
      if (isUnframedSceneReply(rawReply)) {
        throw operationError('invalid_scene_reply', 'The scene reply was malformed. Please retry your message.', 502);
      }
    }
    // A later formatting/wound repair must not reintroduce a forbidden action.
    if (authorityIssues(rawReply).length) throw operationError('invalid_scene_reply',
      'The scene contradicted recorded access or transport orders. No changes were saved; please retry.', 502);

    // Activate a receiving incident only after the accepted draft actually
    // reaches the end of the route, never from somebody's arrival dialogue.
    const acceptedTiming = groundTiming(rawReply, checkAccess(rawReply).rolls);
    const groundArrival = groundLeg && acceptedTiming.arrives;
    if (!this.incident && groundArrival && !arrivalSkip) {
      const arrivalContext = prepareIncident(this, userText, reportMode, 'to_arrival', false);
      if (arrivalContext.blocked) {
        incidentContext = arrivalContext;
        diversionArrival = true;
        const arrivalPosition = drive(network, this.transportPosition, previousDest, remainingBefore);
        rawReply = await repairTransport(rawReply, [
          'The ambulance reaches the recorded destination at T+' + clockStamp(expectedArrival)
          + ', where the receiving incident activates. End at that arrival with the crew retaining care. '
          + arrivalContext.note + '\n' + transportContext({ ...this, transportPosition: arrivalPosition, sceneMinute: expectedArrival }),
        ]);
        if (authorityIssues(rawReply).length || hemorrhage.narrationIssues(rawReply, this.wounds).length
            || isUnframedSceneReply(rawReply)) {
          throw operationError('invalid_scene_reply', 'The scene contradicted the receiving incident. No changes were saved; please retry.', 502);
        }
      }
    }

    options.signal?.throwIfAborted();
    rawReply = hemorrhage.discoverWounds(this.wounds,rawReply,this.seed);
    if (!rollContext.managed_hemorrhage && this.wounds.length) {
      woundResult.events.push(...hemorrhage.adoptExistingRolls(this.wounds,hemorrhage.parseActions(userText),rolls,
        {focus:this.patientFocus?.id || 'patient_1',records:this.patientRecords,seed:this.seed,
          crewStatus:this.crewStatus || {},moving:this.moving},this.sceneMinute));
    }

    rawReply = reconcileIncident(this, rawReply, incidentContext, parseEventTags(rawReply).transportDest, userText, parseTimeTag(rawReply).timeMinutes);
    const committedDeparture = incidentContext.recoveredDestination || departureRequired;
    if (committedDeparture) {
      const routeTag = `[EN_ROUTE:${committedDeparture}]`;
      rawReply = /\[EN_ROUTE[^\]]*\]/i.test(rawReply)
        ? rawReply.replace(/\[EN_ROUTE[^\]]*\]/gi, routeTag)
        : rawReply.replace(/(?=\[(?:CREW_STATUS|PATIENT_FOCUS|VITALS|TIME):)/, routeTag + '\n');
    }
    const narratedArrival = hospitalArrival(this.seed, stripProviderSpeech(rawReply));
    rawReply = rawReply.replace(/\s*\[TRANSPORT_EVENT\]\s*/gi, '\n');

    // Keep the raw reply (with [VITALS:] tag) in Claude's message history so it
    // remembers what it last reported. Strip the tag from the user-facing copy.
    this.messages.push({ role: 'assistant', content: rawReply });

    const { cleanedReply: demographicsClean, patches: demographics } = parsePatientRecords(rawReply);
    updatePatientRecords(this.patientRecords, demographics);
    const { cleanedReply: focusClean, focus } = parsePatientFocusTag(demographicsClean);
    if (focus) ensurePatientRecord(this.patientRecords, focus.id, focus.label);
    const previousId = this.patientFocus?.id || 'patient_1';
    if (this.lastVitals) this.patientVitals[previousId] = this.lastVitals;
    if (focus) this.patientFocus = focus;
    const patientId = this.patientFocus?.id || 'patient_1';
    const switchedPatient = patientId !== previousId;
    if (switchedPatient) this.lastVitals = null;
    const { cleanedReply: vitalsClean, vitals: rawVitals } = parseVitalsTag(focusClean);
    const priorPatientVitals = this.patientVitals[patientId];
    const rhythmVitals = applyEctopy(rawVitals, priorPatientVitals, vitalsClean, patientId === 'patient_1' ? this.seed : {});
    const assessedVitals = applyCapillaryRefill(rhythmVitals, this.patientVitals[patientId],
      reconcileRolls(rolls, focusClean).some(r => r.procedure_id === 'capillary_refill'),
      parseTimeTag(rawReply).timeMinutes ?? this.sceneMinute, vitalsClean);
    const { cleanedReply: backupClean, backup } = parseBackupTag(vitalsClean);
    const { cleanedReply: crewClean, crewStatus } = parseCrewStatusTag(backupClean);
    const { cleanedReply: demoClean, demoSource } = parseDemoTag(crewClean);
    const { cleanedReply: cleanedAfterTags, secondPatient } = parseSecondPatientTag(demoClean);
    const { cleanedReply: timeClean, timeMinutes } = parseTimeTag(cleanedAfterTags);
    // `loading` is reassigned by the safety net below (auto-load when the unit
    // departs without a prior [LOADING]), so this must be `let`, not `const` —
    // declaring it `const` threw "Assignment to constant variable" and 500'd every
    // depart-without-separate-load turn (e.g. skip-to-hospital straight from scene).
    let { cleanedReply: eventClean, loading, enRoute, transportDest } = parseEventTags(timeClean);
    if (committedDeparture) {
      enRoute = true;
      transportDest = committedDeparture;
    }
    const { cleanedReply: baseClean, baseContact } = parseBaseContactTag(eventClean);
    // [ACCESS STATE ...] / [ACCESS ...] is a server-only ledger tag injected into
    // the model's message; the model sometimes echoes it (or invents its own
    // site-specific version) in prose. Strip any such tag so it never reaches the
    // player as visible text.
    let reply = stripProviderSpeech(baseClean)
      .replace(/\s*\[ACCESS[^\]]*\]\s*/gi, ' ')
      .replace(/[^\S\n]{2,}/g, ' ')
      .replace(/[^\S\n]+\n/g, '\n')
      .trim();

    // Once an observable difficult-airway feature appears, keep that mechanical
    // context for later airway attempts. The flag only affects dice; it is never
    // exposed as diagnostic guidance to the player.
    if (hasDifficultAirwayEvidence(reply)) this.contextFlags.difficult_airway = true;

    // Reconcile dice against the narration: drop any roll the model declined or
    // showed didn't happen, so the debrief/log and client only see real events.
    const accessResult = reconcileAccess(this.access,
      reconcileRolls(rolls.filter(r => !r.hemorrhage_managed), reply),
      reportMode || skipMode ? [] : accessRemovals(userText, previousId, this.patientRecords));
    const reconciledRolls = accessResult.rolls.concat(rolls.filter(r => r.hemorrhage_managed));
    suppressed.push(...accessResult.suppressed);
    this.access = accessResult.access;
    const capnoVitals = applyCapnography(assessedVitals, priorPatientVitals, `${this.seed.scenario_id}|${patientId}`, {
      rolls: reconciledRolls.filter(r => (r.patient || previousId) === patientId),
      age: patientId === 'patient_1' ? this.seed.patient_age : this.patientRecords.find(p => p.id === patientId)?.age,
      als: this.seed.provider_level !== 'BLS',
    });
    const vitals = applyPulseOx(capnoVitals, priorPatientVitals,
      patientId === 'patient_1' ? this.seed : { complication_type: this.seed.complication_type }, vitalsClean);
    if (vitals) this.lastVitals = this.patientVitals[patientId] = vitals;
    const glucose = rawVitals?.Glucose;
    const glucoseValue = glucose?.value ?? glucose;
    const previousGlucose = priorPatientVitals?.Glucose;
    const freshGlucose = Number.isFinite(glucoseValue) && glucoseValue >= 0
      && (glucose?.tMin == null || previousGlucose?.tMin == null || glucose.tMin > previousGlucose.tMin);
    if (freshGlucose) {
      for (const roll of reconciledRolls) {
        if (roll.procedure_id === 'glucometry' && roll.patient === patientId) roll.glucose = glucoseValue;
      }
    }
    const elapsedCareSeconds = timeCare ? Math.max(minimumObservationSeconds, careSeconds(userText, reconciledRolls, timingCrew)) : 0;
    const committedCareEvents = careEvents(reportMode || skipMode ? '' : userText, reconciledRolls,
      previousId, this.patientRecords, reply);
    for (const roll of reconciledRolls) {
      delete roll.orderIndex;
      delete roll.requiredRoute;
    }
    if (checkpoint.pending) {
      reply += '\n\nPaused for reassessment. The conditional follow-up is pending your next order.';
    }
    reply = stripTwelveLeadNarration(reply, reconciledRolls.some(r => isECGProcedure(r.procedure_id)),
      suppressed.some(s => s.unavailable && isECGProcedure(s.procedure_id)));
    if (unavailable.length) {
      reply = ['ECG acquisition was not performed: no cardiac monitor is available.', reply].filter(Boolean).join('\n');
    }
    applyAccessAnimationRoutes(reconciledRolls, this.access);
    for (const roll of reconciledRolls) {
      logEvent(this.seed, roll.no_roll
        ? { event_type: 'procedure', procedure_id: roll.procedure_id, patient: roll.patient || 'primary', outcome: 'NO_ROLL' }
        : { event_type: 'procedure', procedure_id: roll.procedure_id, patient: roll.patient || 'primary', ...(roll.target ? { target: roll.target } : {}), dice_roll: roll.roll, dc_value: Array.isArray(roll.dc) ? roll.dc[0] : roll.dc, outcome: roll.outcome },
        this.sceneMinute);
    }
    const releaseBackup = !reportMode && ordered(userText,
      /\b(?:cancel|release|dismiss|stand down)\b[^.!?]{0,30}\b(?:backup|captain|resource)|\bcaptain\b[^.!?]{0,35}\b(?:clear|leave|stand down)\b/i);
    if (releaseBackup) {
      this.backupStatus = { ...this.backupStatus, status: 'cancelled', eta: 0 };
      this.backupArrivalMinute = null;
      this.crewStatus = { ...this.crewStatus, captain: 'not_on_scene' };
    }
    if (backup && this.backupStatus && backup.status === this.backupStatus.status) {
      for (const field of ['level', 'monitor']) if (Object.hasOwn(backup, field)) this.backupStatus[field] = backup[field];
    }
    if (backup && (!this.backupStatus || (releaseBackup && backup.status === 'cancelled'))) {
      // Track backup arrival minute when unit first goes en_route
      if (backup.status === 'en_route' && backup.eta !== null && this.backupArrivalMinute === null) {
        this.backupArrivalMinute = this.sceneMinute + backup.eta;
      }
      if (backup.status === 'on_scene' || backup.status === 'cancelled') {
        this.backupArrivalMinute = null;
      }
      const priorResource = this.backupStatus && !['cancelled', 'not_called'].includes(this.backupStatus.status)
        ? this.backupStatus : {};
      this.backupStatus = { ...priorResource, ...backup };
    }
    const captainWasPresent = captainPresent(this.seed, this.backupStatus, this.crewStatus);
    if (crewStatus) this.crewStatus = crewStatus;
    // Older replies used a source-only tag for the seeded patient. Never apply it
    // to a secondary patient or overwrite a newer, partially discovered record.
    const primaryRecord = this.patientRecords.find(patient => patient.id === 'patient_1');
    if (demoSource && patientId === 'patient_1' && !primaryRecord.source) {
      Object.assign(primaryRecord, initialPatientRecords(this.seed, demoSource)[0], { label: primaryRecord.label });
    }
    this.demoSource = primaryRecord.source || null;
    if (secondPatient && this.patientRecords.length === 1) ensurePatientRecord(this.patientRecords, 'patient_2');
    if (secondPatient || this.patientRecords.length > 1) this.secondPatientFound = true;
    // Skip turns drive the transport phase DETERMINISTICALLY from the skip target.
    // The model often omits [LOADING]/[EN_ROUTE] during a time-skip, which left the
    // load/depart animations un-fired and the arrival inconsistent (arrived=true but
    // moving=false). Force the phase here; the safety net below auto-loads if needed
    // and sets moving/hasLoaded, so the client's load/depart animations always fire.
    if (skipMode === 'to_ambulance') loading = true;
    else if (skipMode === 'to_hospital' || skipMode === 'to_arrival') enRoute = true;
    // Narration fallback: if the model clearly describes the unit departing FOR THE
    // HOSPITAL but forgot the [EN_ROUTE] tag, treat it as en route so the transport
    // phase (and the SKIP button, which only appears once moving) engages. Keys on the
    // model's own prose — more reliable than its tag discipline.
    //
    // CRITICAL: every "en route / under way / heading / on our way / transporting"
    // branch MUST be anchored to a hospital-destination keyword. The scene-response
    // narration on turn 1 of every scenario says the unit is "en route to the scene /
    // residence / call" — an unanchored match there falsely fired load-and-go on the
    // first action of every round. Pure departure-motion phrases (wheels rolling,
    // pulling away/out, beginning the drive) can't appear in that opening, so they
    // stay unanchored. Skipped in report mode.
    const _dest = '(?:the )?(?:hospital|er|ed|emergency department|trauma(?: center)?|facility|receiving(?: facility)?|level [0-9])';
    // Strong signal: OUR rig is heading for a hospital destination. Always trustworthy.
    const _hospitalRe = new RegExp(
      '\\b(?:' +
        '(?:en[ -]?route|under ?way|on (?:the|our) way|heading) (?:to|toward) ' + _dest +
        '|transporting (?:emergent|priority|code|(?:to|her|him|the patient) (?:to )?' + _dest + ')' +
        '|begins? the (?:drive|transport) to ' + _dest +
      ')\\b', 'i');
    // Weak signal: pure departure-motion with no destination named. A bare "pull out"
    // collides with pulling out EQUIPMENT ("you pull out the monitor / stethoscope /
    // shears") — that false-fired load-and-go on a 12-lead turn. So the motion verbs
    // must be anchored to either a VEHICLE SUBJECT (the rig/ambulance/unit/truck...) or
    // a DEPARTURE LOCATIVE ("pulls out of the driveway"). "wheels rolling" is a strong
    // enough departure idiom to stand alone. Even with a vehicle subject this is still
    // only trustworthy for OUR rig, so the other-unit guard below still applies.
    const _motionRe = new RegExp(
      '\\b(?:' +
        // vehicle subject within a few words of a departure verb
        '(?:rig|ambulance|unit|truck|bus|wagon|medic\\s*\\d*)\\b[^.!?]{0,20}\\b' +
          '(?:pulls?\\s+(?:away|out|onto)|pulled\\s+away|rolls?\\s+(?:away|out|onto|forward|toward)|(?:is|are|begins?)\\s+(?:now\\s+)?rolling)' +
        // departure locative — no explicit vehicle needed
        '|pulls?\\s+(?:away\\s+from|out\\s+of)\\s+the\\s+(?:driveway|lot|parking|drive|curb|scene|bay|house|residence|home)' +
        // strong standalone departure idiom
        '|wheels\\s+(?:are\\s+)?(?:now\\s+)?rolling' +
      ')\\b', 'i');
    const _otherUnitRe = /\b(?:engine|fire|police|pd|cruiser|squad car|ladder|chief|sheriff|deputy|backup(?: unit)?|second (?:unit|crew)|the other (?:unit|crew|rig)|first responders?)\b[^.!?]{0,30}\b(?:pulls?|pulled|rolls?|rolling|wheels)\b/i;
    // Once we've arrived at the hospital, the rig can't "depart for the hospital"
    // again — without this guard, end-of-call narration like "the ambulance pulls
    // out of the ED bay, heading back to station" re-fired the departure animation.
    if (!enRoute && departureAuthorized && !this.arrivedAtHospital) {
      if (_hospitalRe.test(reply)) enRoute = true;
      else if (_motionRe.test(reply) && !_otherUnitRe.test(reply)) enRoute = true;
    }
    if ((!departureAuthorized && !wasDriving) || (skipMode === 'to_ambulance') || wasArrived || (reportMode && !arrivalSkip) || (stopping && !resuming)
        || (transportParked && !arrivalSkip && !changesRoute && !resuming)) enRoute = false;
    if (this.incident && !this.incident.resolved) {
      enRoute = false;
      this.arrivedAtHospital = false;
      if (incidentBlocksLoad()) loading = false;
    }
    // Safety net: if EN_ROUTE fires but LOADING was never emitted (Claude combined both into
    // one turn without tagging loading), auto-inject loading so the animation fires correctly.
    if (enRoute) {
      // Record which hospital the unit committed to so the destination panel can
      // mark the chosen side when it flashes on a load-and-go.
      // A skip completes the committed journey; a normal explicit destination
      // tag may redirect it. Missing tags never erase a previous choice.
      this.transportDest = skipMode
        ? (previousDest || explicitDest || transportDest || 'nearest')
        : (explicitDest || (changesRoute ? transportDest : null) || previousDest || transportDest || 'nearest');
      this.transportPosition ||= origin();
      if (this.transportEtaMin == null || previousDest !== this.transportDest) {
        this.transportEtaMin = network.ground[this.transportDest]
          ? travelSeconds(network, this.transportPosition, this.transportDest) / 60 : null;
      }
    }
    if (enRoute && !this.hasLoaded) {
      loading = true;
    }
    // Deterministic load fallback: the provider unambiguously ordered the patient
    // into the rig this turn — fire loading even if the model narrated a deferral
    // or dropped [LOADING], so the load animation and destination panel appear.
    if (wantsLoad && !incidentBlocksLoad()) loading = true;
    if (!loadOrdered && !skipMode && !enRoute) loading = false;
    if (loading) this.hasLoaded = true;
    if (enRoute) this.moving = true; // ambulance is rolling — CPR DC increases
    if (committedDeparture) {
      const separateDriver = this.crewStatus?.driver === 'anonymous'
        || (this.seed.crew_transport_driver && this.seed.crew_transport_driver !== this.seed.crew_partner);
      this.crewStatus = { ...this.crewStatus, partner: separateDriver ? 'in_back' : 'driving' };
    }

    // Arrived backup travels with the patient. Stale/missing crew tags must not
    // strand the captain on scene, including normal departures and resumed runs.
    // An acknowledged provider release uses BACKUP: cancelled and clears presence.
    if (this.backupStatus?.status !== 'cancelled'
        && (captainWasPresent || captainPresent(this.seed, this.backupStatus, this.crewStatus))) {
      this.crewStatus = { partner: 'on_scene', driver: null, ...this.crewStatus,
        captain: this.moving ? 'in_back' : 'on_scene' };
      const tag = `[CREW_STATUS: partner=${this.crewStatus.partner} captain=${this.crewStatus.captain}${this.crewStatus.driver ? ' driver=' + this.crewStatus.driver : ''}]`;
      const assistant = this.messages.at(-1);
      assistant.content = /\[CREW_STATUS:[^\]]*\]/i.test(assistant.content)
        ? assistant.content.replace(/\[CREW_STATUS:[^\]]*\]/gi, tag)
        : assistant.content.replace(/(?=\[(?:PATIENT_FOCUS|VITALS|TIME):)/i, tag + '\n');
    }

    enforceIncidentState(this);
    if (this.incident) {
      const tag = `[CREW_STATUS: partner=${this.crewStatus.partner} captain=${this.crewStatus.captain}${this.crewStatus.driver ? ' driver=' + this.crewStatus.driver : ''}]`;
      this.messages.at(-1).content = this.messages.at(-1).content.replace(/\[CREW_STATUS:[^\]]*\]/gi, tag);
    }

    if (this.moving && this.crewStatus?.partner === 'driving') {
      const interruptions = hemorrhage.pressureInterruptions(this.wounds,true);
      woundResult.events.push(...interruptions);
      for (const event of interruptions) reply += `\nPressure on the ${event.site} wound is interrupted as the partner takes the wheel; active bleeding resumes.`;
      if (interruptions.length) {
        const observation = interruptions.map(e => `Pressure on ${e.patientId}'s ${e.site} wound was interrupted when the partner began driving; bleeding is uncontrolled.`).join('\n');
        const last = this.messages.at(-1);
        last.content = last.content.replace(/(?=\[(?:CREW_STATUS|PATIENT_FOCUS|VITALS|TIME):)/,observation+'\n');
      }
    }

    // Transfers without a modeled ground route still use narrated arrival.
    if (wasDriving && this.moving && previousDest === this.transportDest && !network.ground[this.transportDest]
        && !stopping && !reportMode && !(this.incident && !this.incident.resolved)) {
      if (narratedArrival) this.arrivedAtHospital = true;
    }

    // Use the same elapsed-time rule that checked the narration.
    this.lastReplyHadTime = timeMinutes !== null;
    this.sceneMinute = groundLeg && !incidentContext.blocked ? acceptedTiming.end
      : turnEndMinute(incidentTurnStart, timeMinutes, vitals, reconciledRolls, elapsedCareSeconds, reportMode, fallbackMinutes);

    const minimumCareTime = incidentTurnStart + elapsedCareSeconds / 60;
    if ((elapsedCareSeconds && !(timeMinutes >= minimumCareTime))
        || (groundLeg && !incidentContext.blocked && timeMinutes !== this.sceneMinute)) {
      const message = this.messages.at(-1);
      message.content = `${parseTimeTag(message.content).cleanedReply}\n[TIME: ${clockStamp(this.sceneMinute)}]`;
      this.lastReplyHadTime = true;
    }

    if (woundResult.rolls.length && this.sceneMinute < woundStartMinute + 0.5) {
      this.sceneMinute = woundStartMinute + 0.5;
      const stamp = `[TIME: ${Math.floor(this.sceneMinute)}:${String(Math.round(this.sceneMinute % 1 * 60)).padStart(2,'0')}]`;
      this.messages.at(-1).content = this.messages.at(-1).content.replace(/\[TIME:[^\]]*\]/g,stamp);
    }

    if (this.incident?.bedAvailableMinute) {
      this.sceneMinute = incidentContext.wasActive
        ? Math.min(this.sceneMinute, incidentTurnStart + incidentContext.advanceLimit)
        : this.incident.startedMinute;
      if (this.sceneMinute >= this.incident.bedAvailableMinute) this.incident.resolved = true;
      enforceIncidentState(this);
      const stamp = `[TIME: ${Math.floor(this.sceneMinute)}:${String(Math.round(this.sceneMinute % 1 * 60)).padStart(2, '0')}]`;
      this.messages.at(-1).content = this.messages.at(-1).content.replace(/\[TIME:[^\]]*\]/gi, stamp);
    }

    const blocked = this.incident && !this.incident.resolved;
    const dest = this.transportDest;
    const ground = network.ground[dest];
    const stillDriving = this.moving && (enRoute || (!stopping
      && ((wasDriving && ground) || this.crewStatus?.partner !== 'on_scene' || this.crewStatus?.driver)));
    const finalizeClock = minute => {
      this.sceneMinute = minute;
      const message = this.messages.at(-1);
      message.content = `${parseTimeTag(message.content).cleanedReply}\n[TIME: ${clockStamp(minute)}]`;
      this.lastReplyHadTime = true;
    };
    const addArrivalNotice = notice => {
      reply += '\n\n' + notice;
      const message = this.messages.at(-1);
      message.content = message.content.replace(/(?=\[(?:CREW_STATUS|PATIENT_FOCUS|VITALS|TIME):)/, notice + '\n');
    };
    const announceArrival = () => {
      if (!narratedArrival) {
        const hospital = this.seed.hospitals?.[this.transportDest]?.name || 'the receiving hospital';
        addArrivalNotice('The ambulance arrives at ' + hospital + '. The receiving team is ready for your handoff.');
      }
    };
    if (!blocked && wasDriving && stillDriving && previousDest === dest && ground
        && groundArrival) {
      // Keep prose, route position, saved clock and animation on one arrival.
      // A half-minute model footer cannot turn quiet monitoring into another
      // compulsory turn or leave the rig "seven minutes out" at the ED.
      finalizeClock(expectedArrival);
    }
    if (!wasArrived && arrivalSkip && !blocked) {
      if (ground) {
        const travel = travelSeconds(network, this.transportPosition, dest) / 60;
        finalizeClock(incidentTurnStart + travel);
        this.transportPosition = drive(network, this.transportPosition, dest, travel);
      }
      this.arrivedAtHospital = true;
      announceArrival();
    } else if (!wasArrived && diversionArrival && this.incident?.id === 'er_divert' && blocked) {
      const divertedDest = this.incident.divertedDest;
      if (network.ground[divertedDest]) {
        this.transportDest = divertedDest;
        this.transportPosition ||= origin();
        const travel = previousDest === divertedDest && wasDriving
          ? remainingBefore : travelSeconds(network, this.transportPosition, divertedDest) / 60;
        this.transportPosition = drive(network, this.transportPosition, divertedDest, travel);
        this.departSceneMinute ??= incidentTurnStart;
        if (!this.hasLoaded) loading = this.hasLoaded = true;
        finalizeClock(incidentTurnStart + travel);
        this.incident.startedMinute = this.sceneMinute;
        const trigger = this.seed.events.findLast(event => event.event_type === 'complication'
          && event.detail === 'er_divert triggered');
        if (trigger) trigger.scene_minute = this.sceneMinute;
        if (!narratedArrival || !/\b(?:divert|diversion)\b/i.test(reply)) {
          addArrivalNotice('The ambulance reaches the ED. The receiving ER is on diversion; choose another destination.');
        }
      }
    } else if (!wasArrived && blocked && this.incident?.bedAvailableMinute && !incidentContext.wasActive) {
      this.transportDest ||= orderedDestination(this.seed, userText) || 'nearest';
      this.departSceneMinute ??= incidentTurnStart;
      if (network.ground[this.transportDest]) {
        this.transportPosition ||= origin();
        this.transportPosition = drive(network, this.transportPosition, this.transportDest,
          travelSeconds(network, this.transportPosition, this.transportDest) / 60);
      }
      if (!narratedArrival) addArrivalNotice('The ambulance reaches the ED. No bed is available; continue care in the rig.');
    } else if (!blocked && groundLeg && stillDriving && previousDest === dest) {
      this.transportPosition = drive(network, this.transportPosition, dest, this.sceneMinute - incidentTurnStart);
      if (travelSeconds(network, this.transportPosition, dest) === 0) {
        const arrivalIncident = prepareIncident(this, userText, reportMode, 'to_arrival', false);
        let arrivalNotice = '';
        if (arrivalIncident.blocked) {
          enforceIncidentState(this);
          if (this.incident.bedAvailableMinute) {
            this.incident.startedMinute = incidentTurnStart + remainingBefore;
            this.incident.bedAvailableMinute = this.incident.startedMinute + 40;
          }
          finalizeClock(incidentTurnStart + remainingBefore);
          arrivalNotice = this.incident.id === 'er_divert'
            ? 'The ambulance reaches the ED. The receiving ER is on diversion; choose another destination.'
            : 'The ambulance reaches the ED. No bed is available; continue care in the rig.';
        } else {
          this.arrivedAtHospital = true;
          finalizeClock(incidentTurnStart + remainingBefore);
          announceArrival();
        }
        if (arrivalNotice) {
          addArrivalNotice(arrivalNotice);
        }
      }
    }
    if (stillDriving && wasDriving && ground && !blocked && !this.arrivedAtHospital
        && this.crewStatus?.partner === 'on_scene' && !this.crewStatus.driver) {
      // A stale arrival/parked crew tag cannot stop a modeled route early.
      const partner = previousCrew?.partner === 'in_back' ? 'in_back' : 'driving';
      this.crewStatus = { ...this.crewStatus, partner, driver: previousCrew?.driver || null };
      const assistant = this.messages.at(-1);
      const { captain, driver } = this.crewStatus;
      const tag = `[CREW_STATUS: partner=${partner} captain=${captain}${driver ? ' driver=' + driver : ''}]`;
      assistant.content = assistant.content.replace(/\[CREW_STATUS:[^\]]*\]/i, tag);
    }
    if (this.arrivedAtHospital || !stillDriving) this.moving = false;
    if (this.arrivedAtHospital && this.crewStatus?.partner === 'driving') {
      this.crewStatus = { ...this.crewStatus, partner: 'on_scene' };
    }

    this._syncBackup('', false, null, true);

    // Record the on-scene → transport boundary the first time the unit departs
    // (after the clock advance, so it carries this turn's departure timestamp).
    if (enRoute && this.departSceneMinute === null) {
      this.departSceneMinute = arrivalSkip ? incidentTurnStart : this.sceneMinute;
    }

    logEvent(this.seed, {
      event_type: 'narrative',
      detail: reply.substring(0, 120),
    }, this.sceneMinute);

    // Each turn entry doubles as the objective debrief record: the player's raw
    // order (user), the dice outcomes (rolls), the scene-clock, and the vitals
    // snapshot at that moment. The debrief is built from THIS structured log
    // (seed + actions + vitals) rather than re-reading the narrated scene prose.
    this.turns.push({
      user: originalOrder,
      assistant: reply,
      rolls: reconciledRolls,
      careEvents: committedCareEvents,
      woundEvents: woundResult.events,
      twelveLeads: [
        ...referredTwelveLeads({ seed:this.seed, userText:reportMode ? '' : userText, reply:reportMode ? '' : reply,
          turns:this.turns, minute:this.sceneMinute, patientRecords:this.patientRecords, sessionId:this.sessionId || this.seed.scenario_id }),
        ...acquireTwelveLeads({ seed: this.seed, vitals: this.lastVitals, rolls: reconciledRolls,
          patientId, patientVitals: this.patientVitals, ink:options.ecgInk, backup:monitorBackup, patientRecords: this.patientRecords, minute: this.sceneMinute, turn: this.turns.length, sessionId: this.sessionId || this.seed.scenario_id }),
      ],
      sceneMinute: this.sceneMinute,
      vitals: vitals || null,
      patientFocus: this.patientFocus,
      skip: !!skipMode,
      report: reportMode === true,
    });

    // Close only on an explicit user signal (transfer of care, end scenario, etc.).
    // Time-skips — including skip-to-hospital — arrive but leave the scenario OPEN so
    // the provider still gets to give their handoff report before the call ends.
    if (isDebriefTrigger(userText) && !blockedHandoff()
        && !(this.incident?.bedAvailableMinute && !this.incident.resolved)) {
      closeScenario(this.seed, this.sceneMinute);
      this.closed = true;
      logRun(this.sessionId, this.seed, this.messages);
      return { reply, rolls: reconciledRolls, suppressed, vitals: this.lastVitals, loading, enRoute, transportEtaMin: this.transportEtaMin, transportDest: this.transportDest, baseContact, backup: this.backupStatus, crewStatus: this.crewStatus, demoSource: this.demoSource, secondPatient: this.secondPatientFound, arrived: this.arrivedAtHospital, closed: true };
    }

    return { reply, rolls: reconciledRolls, suppressed, vitals: this.lastVitals, loading, enRoute, transportEtaMin: this.transportEtaMin, transportDest: this.transportDest, baseContact, backup: this.backupStatus, crewStatus: this.crewStatus, demoSource: this.demoSource, secondPatient: this.secondPatientFound, arrived: this.arrivedAtHospital, closed: false };
  }

  /**
   * Request the full debrief. Call after session is closed.
   */
  async debrief(options = {}) {
    options.signal?.throwIfAborted();
    if (this.debriefText) return this.debriefText;
    const context = buildDebriefContext(this.seed, this.turns, this.departSceneMinute, this._accessSummary());
    const response = await sendDebrief(context, this.seed.provider_level, options);
    options.signal?.throwIfAborted();
    const { debrief, patientOutcome } = parseDebriefResponse(response, this.seed.timestamp_start);
    updateRunDebrief(this.sessionId, debrief);
    this.debriefText = debrief;   // kept for transcript export
    this.patientOutcome = patientOutcome;
    this.learningReview = evaluateObjectives(this.seed, this.turns);
    return debrief;
  }

  /**
   * Return all data needed to render a downloadable transcript.
   */
  getTranscriptData() {
    return {
      turns:        this.turns,
      seed:         this.seed,
      // The fully-assembled seed block — literally everything injected into the
      // model's system prompt for this run. Exported verbatim for analysis.
      systemPrompt: this.systemPrompt || null,
      messages:     this.messages,
      debriefText:  this.debriefText || null,
      patientOutcome: this.patientOutcome || null,
      learningReview: this.closed ? {
        ...(this.learningReview?.version >= 5 ? this.learningReview : evaluateObjectives(this.seed, this.turns)),
        debriefText: reviewText(this),
        hideDebrief: !!this.seed.hide_debrief,
      } : null,
    };
  }

  /**
   * Force-close without debrief (e.g., user quits mid-scenario).
   */
  close() {
    if (!this.closed) {
      closeScenario(this.seed, this.sceneMinute);
      this.closed = true;
      logRun(this.sessionId, this.seed, this.messages);
    }
  }
}

module.exports = {
  Session,
  reconcileRolls,
  buildContextFlags,
  buildTurnContextFlags,
  LOAD_REQUEST_RE,
  LOAD_QUESTION_RE,
  patientLoadingOrdered,
};
