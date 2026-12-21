'use strict';

const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ems-transport-state-'));
process.env.EMS_DATA_DIR = dataDir;
let drafts = [], requests = [];
require.cache[require.resolve('../src/engine/api')] = { exports: {
  sendTurn: async (_system, messages) => {
    requests.push(structuredClone(messages));
    assert.ok(drafts.length, 'Unexpected extra model request: ' + messages.at(-1).content);
    return drafts.shift();
  }, sendDebrief: async () => '',
} };
require.cache[require.resolve('../src/server/adminLogger')] = { exports: { logRun() {}, updateRunDebrief() {} } };
const { Session } = require('../src/engine/session');
const { rollScenario } = require('../src/engine/roller');
const { roadNetwork, origin, drive, travelSeconds, orderedDestination, hospitalArrival } = require('../src/engine/transport');
const { restoreSession, deleteSession } = require('../src/server/sessionStore');
const router = require('../src/server/routes/scenario');
after(() => fs.rmSync(dataDir, { recursive: true, force: true }));

function scene(text, minute, tags = '', partner = 'on_scene') {
  const whole = Math.round(minute * 60);
  return `${text}\n${tags}\n[CREW_STATUS: partner=${partner} captain=not_on_scene]\n[PATIENT_FOCUS: patient_1 | Patient]\n[VITALS: GCS=15]\n[TIME: ${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}]`;
}
function session(difficulty = 'NORMAL', atHospital = true) {
  const seed = rollScenario({ random_seed: 'transport-state-replay', region_id: 'SUBURBAN', provider_level: 'ALS', category: 'medical', difficulty });
  Object.assign(seed, { weather_id: 'snow', complication_type: 'er_divert', routine_er_divert: false,
    catastrophe: null, backup_present_on_arrival: false, crew_partner: 'Darnell Hughes', crew_transport_driver: 'Darnell Hughes' });
  const s = new Session(seed);
  s.sceneMinute = atHospital ? 53 + 13 / 60 : 5;
  s.transportDest = 'major'; s.hasLoaded = true;
  s.transportPosition = atHospital ? drive(roadNetwork(seed), origin(), 'major', 1000) : origin();
  s.moving = !atHospital; s.departSceneMinute = 5;
  s.crewStatus = { partner: atHospital ? 'on_scene' : 'driving', captain: 'not_on_scene', driver: null };
  if (atHospital) s.incident = { id: 'er_divert', divertedDest: 'major', startedMinute: s.sceneMinute, resolved: false };
  s.messages = [{ role: 'user', content: 'Continue transport.' },
    { role: 'assistant', content: scene(atHospital ? 'University is on diversion. The crew retains care.' : 'The rig is driving toward University.', s.sceneMinute, '', s.crewStatus.partner) }];
  s.turns = [{ user: 'Continue transport.', assistant: 'Care continues.', sceneMinute: s.sceneMinute }];
  drafts = []; requests = [];
  return s;
}

function onScene(difficulty = 'NORMAL', loaded = true) {
  const seed = rollScenario({ random_seed: 'missed-university-departure', region_id: 'SUBURBAN', provider_level: 'ALS', category: 'neuro', difficulty });
  Object.assign(seed, { weather_id: 'rain', complication_type: 'none', routine_er_divert: false,
    catastrophe: null, backup_present_on_arrival: false, crew_partner: 'Darnell Hughes', crew_transport_driver: 'Darnell Hughes' });
  const s = new Session(seed);
  s.hasLoaded = loaded; s.sceneMinute = 5.5;
  s.crewStatus = { partner: 'on_scene', captain: 'not_on_scene', driver: null };
  const user = loaded ? 'Load the patient.' : 'Assess the patient.';
  const assistant = loaded ? 'The patient is secured inside the ambulance.' : 'The patient is on the floor at home.';
  s.messages = [{ role: 'user', content: user }, { role: 'assistant', content: scene(assistant, 5.5) }];
  s.turns = [{ user, assistant, sceneMinute: 5.5 }];
  drafts = []; requests = [];
  return s;
}

test('plain patient-loading orders load without model tags and permit the next departure', async () => {
  const { patientLoadingOrdered } = require('../src/engine/session');
  for (const order of [
    ...['ambulance', 'medic', 'ambo', 'box', 'RA', 'van', 'Rescue', 'rig', 'bus', 'unit'].flatMap(vehicle => [
      `Load patient into ${vehicle}.`, `Move the patient to the ${vehicle}.`, `Move to the ${vehicle}.`,
    ]), 'Load the patient.', 'Load patient.', 'Load her.',
    'Load him up.', 'Move patient to ambulance.', 'Get them in our rig.',
    'Load and go.', 'Scoop and run.', 'Package and move.',
    'Is the monitor ready? Load the patient into the ambulance.',
    'Yeah. PE maybe? Anyways, NRB at 15LPM, ETCO2 NC, move to ambulance',
    'Call for backup. Place pads. Move patient to the cot and move to the ambulance',
    'Place an igel airway. Move to the ambulance',
    'OMFG MOVE TO THE AMBULANCE!',
    'I am giving you the word, move into the ambulance bro',
    "Let's move to our rig.", 'Please move into the truck now.',
  ]) {
    assert.equal(patientLoadingOrdered(order), true, order);
    const s = onScene('HARD', false);
    // Deliberately omit LOADING: the ordered action must still commit loading.
    const loadAndGo = /^(?:Load and go|Scoop and run)/i.test(order);
    drafts = [scene(loadAndGo ? 'The patient is secured inside and the ambulance departs toward Lakeview Community Hospital.' : 'The patient is secured inside the parked ambulance.', 7.5, loadAndGo ? '[EN_ROUTE:nearest]' : '', loadAndGo ? 'driving' : 'on_scene')];
    const loaded = await s.send(order);
    assert.equal(loaded.loading, true, order);
    assert.equal(s.hasLoaded, true, order);
    assert.equal(s.moving, loadAndGo, order);
    if (loadAndGo) continue;
    assert.match(requests[0].at(-1).content, /LOAD THE PATIENT NOW/);
    drafts = [scene('The ambulance departs toward University Medical Center.', 8, '[EN_ROUTE:major]', 'driving')];
    const departed = await s.send('Go to university hospital');
    assert.equal(departed.enRoute, true, order);
    assert.equal(s.moving, true, order);
    assert.equal(s.transportDest, 'major', order);
  }
});

test('a stalled cot reaches the inside of the ambulance in the confirmed turn and stays loaded', async () => {
  const s = onScene('HARD', false);
  drafts = [
    scene('The cot is wheeled to the back of the ambulance. Ventilations continue.', 7),
    scene('Ventilations continue.', 7.5, '[LOADING]'),
    scene('The ambulance departs toward University Medical Center.', 8, '[EN_ROUTE:major]', 'driving'),
  ];
  const load = await s.send('Move into the ambulance.');
  assert.equal(load.loading, true);
  assert.equal(s.moving, false);
  assert.equal(s.transportDest, null);
  assert.match(load.reply, /Ventilations continue.*secured inside the ambulance/s);
  assert.doesNotMatch(load.reply, /\[LOADING\]/);
  assert.match(s.messages.at(-1).content, /secured inside the ambulance.*\[LOADING\]/s);
  const again = await s.send('Move to the ambulance.');
  assert.equal(again.loading, false);
  assert.match(requests[1].at(-1).content, /patient secured inside the parked ambulance/);
  assert.doesNotMatch(requests[1].at(-1).content, /LOAD THE PATIENT NOW/);
  const departure = await s.send('Go to university hospital');
  assert.equal(departure.loading, false);
  assert.equal(departure.enRoute, true);
  assert.equal(departure.transportDest, 'major');
});

test('untagged model commentary about loading never enters the scene or saved history', async () => {
  const s = onScene('HARD', false);
  drafts = [
    'Why did the server inject that? ' + 'Is this a transport order or a loading order? '.repeat(6),
    scene('The crew remains on scene.', 6),
  ];
  await s.send('Check the monitor.');
  assert.match(requests[1].at(-1).content, /out of scene/);
  assert.doesNotMatch(JSON.stringify([s.turns, s.messages]), /server inject/);
});

test('mentions, questions, future plans and medication/equipment loading do not load patients', async () => {
  const { patientLoadingOrdered } = require('../src/engine/session');
  for (const order of [
    'Should we load patient into ambulance?', 'Can we load the patient',
    'Do not load the patient.', 'If she agrees, load the patient.',
    'After the IV we will load the patient.', "After the IV we'll load the patient.",
    'We already loaded the patient.', 'The patient says "load the patient".',
    'Package the patient.', 'Give a loading dose of amiodarone.',
    'Load the monitor.', 'Load patient records.', 'Load the patient chart.',
    'Move patient to the cot.', 'Move the monitor to the ambulance.', 'Move to the back.',
    'Should we move to the ambulance?', 'Are we ready to move into the rig?',
    'Do not move to the ambulance.', 'If stable, move to the truck.',
    "After the IV we'll move to the ambulance.", 'The patient says "move to the rig".',
    'I move to the ambulance.', 'Have my partner move into the ambulance.',
    'Move to the ambulance to grab the monitor.', 'Move to the ambulance bay.',
  ]) {
    assert.equal(patientLoadingOrdered(order), false, order);
    const s = onScene('NORMAL', false);
    drafts = [scene('The crew remains on scene.', 6)];
    const result = await s.send(order);
    assert.equal(result.loading, false, order);
    assert.equal(s.hasLoaded, false, order);
    assert.doesNotMatch(requests[0].at(-1).content, /LOAD THE PATIENT NOW/);
  }
});

test('the real loading confirmation commits the confirmed order once and honors crossing it off', async () => {
  for (const proceed of [true, false]) {
    const id = randomUUID(), ownerId = 'loading-confirmation-owner';
    const initial = onScene('HARD', false);
    const s = restoreSession({ ...structuredClone(initial), id, ownerId });
    const handler = router.stack.find(entry => entry.route?.path === '/:id/turn').route.stack[0].handle;
    async function turn(body) {
      let payload;
      await handler({ params: { id }, headers: { cookie: `ems_owner=${ownerId}` }, body },
        { status() { return this; }, json(value) { payload = value; return this; } });
      return payload;
    }
    const body = { message: 'Move to the ambulance.', operation_id: randomUUID() };
    const proposed = await turn(body);
    assert.deepEqual(proposed.needs_confirmation.map(row => row.key), ['load_patient|']);
    assert.equal(proposed.needs_confirmation[0].sentence, 'Move to the ambulance');
    assert.equal(s.hasLoaded, false);
    assert.equal(requests.length, 0);
    drafts = [scene(proceed ? 'The crew secures the patient in the parked ambulance.' : 'The patient stays on scene.', 7.5)];
    const confirmed = { ...body, procs_resolved: true, proc_allow: proceed ? ['load_patient|'] : [], proc_deny: proceed ? [] : ['load_patient|'] };
    const result = await turn(confirmed);
    assert.equal(result.loading, proceed);
    assert.equal(s.hasLoaded, proceed);
    assert.equal(s.moving, false);
    assert.deepEqual(await turn(confirmed), result, 'a retry cannot load twice');
    assert.equal(s.turns.length, 2);
    deleteSession(id);
  }
});

test('hospital arrival requires arrival language or an actual hospital location', () => {
  const seed = onScene().seed;
  seed.unit_name = 'Medic 96';
  for (const text of [
    'Destiny: "We\'re on the interstate, about twenty-three minutes out from University Medical Center! How\'s he doing back there?"',
    'We are transporting to University Medical Center.',
    'We’re approaching the hospital.',
    'We’re at the highway exit for University Medical Center.',
    'We\'re here on the interstate, twenty-three minutes from University Medical Center.',
    'We are twenty-three minutes from the hospital.',
    'We will arrive at University Medical Center in twenty-three minutes.',
    'We have not arrived at University Medical Center.',
    'The ambulance reaches the University Medical Center exit.',
    'You reach for the airway bag as Destiny radios University Medical Center.',
    'The crew moved the patient up the cot on the way to University Medical Center.',
    'The ambulance stops at a red light on the way to University Medical Center.',
    'A second ambulance reaches University Medical Center.',
    'Medic 55 arrives at University Medical Center.',
    'Receiving nurse: "We are at University Medical Center."',
    'The rig reaches University Medical Center in fifteen minutes.',
  ]) assert.equal(hospitalArrival(seed, text), false, text);
  for (const text of [
    'The ambulance reaches University Medical Center.',
    'Medic 96 makes the final turn into the emergency department ambulance bay at University Medical Center, coming to a halt.',
    'We have arrived at University Medical Center.',
    'We\'re here at University Medical Center.',
    'We are at University Medical Center.',
    'We’re now at the hospital.',
    'The patient is wheeled into the emergency department.',
  ]) assert.equal(hospitalArrival(seed, text), true, text);
});

test('routine care and radio reports cannot use narration, footers, or vitals to jump transport', async () => {
  for (const [order, report, bad] of [
    ['Cycle NIBP', false, scene('The ambulance reaches University Medical Center.', 5.5, '', 'on_scene')],
    ['Cycle NIBP', false, scene('The cuff cycles.', 60, '', 'driving')],
    ['Cycle NIBP', false, 'The cuff cycles.\n[VITALS: BP=95/70@T+65:00]'],
    ['Call the hospital with an update.', true, scene('The hospital acknowledges the report.', 60, '', 'driving')],
  ]) {
    const s = session('BLACK_CLOUD', false);
    // A call-ahead legitimately reveals diversion, so leave it seeded only for the other cases.
    if (report) s.seed.complication_type = 'none';
    const before = s.transportStatus();
    drafts = [bad, scene('Care continues in the back.', 5.5, '', 'driving')];
    const result = await s.send(order, report, report ? 'to_arrival' : null);
    assert.equal(requests.length, 2, order);
    assert.equal(result.arrived, false, order);
    assert.equal(s.sceneMinute, 5.5);
    assert.equal(s.incident, null);
    assert.equal(s.transportStatus().eta_seconds, before.eta_seconds - 30);
    assert.doesNotMatch(s.messages.at(-1).content, /65:00|60:00|reaches/);
  }
});

test('persistent contradictions roll back the complete turn, including arrival incidents', async () => {
  const s = session('BLACK_CLOUD', false);
  const bad = scene('The ambulance reaches University Medical Center.', 60);
  const before = structuredClone(s);
  drafts = [bad, bad];
  await assert.rejects(s.send('Cycle NIBP'), /No changes were saved/);
  assert.deepEqual(structuredClone(s), before);
  await assert.rejects(s.send('Transfer care.', true), /after arrival/);
  assert.equal(requests.length, 2);
});

test('an ordinary turn can arrive only after the remaining travel elapses', async () => {
  const s = session('NORMAL', false);
  Object.assign(s.seed, { weather_id: 'clear', complication_type: 'none' });
  s.transportPosition = drive(roadNetwork(s.seed), origin(), 'major', 24.5);
  drafts = [
    scene('The patient remains stable. The ambulance reaches Lakeview Community Hospital.', 5.5, '', 'on_scene'),
    scene('The requested cuff cycle finishes.', 5.5, '', 'driving'),
  ];
  const result = await s.send('Cycle NIBP');
  assert.equal(s.sceneMinute, 5.5);
  assert.equal(s.transportStatus().phase, 'arrived');
  assert.equal(s.moving, false);
  assert.equal(result.crewStatus.partner, 'on_scene');
  assert.match(result.reply, /arrives at University Medical Center/);
  assert.match(s.messages.at(-1).content, /arrives at University Medical Center/);
  assert.doesNotMatch(result.reply, /Lakeview/);
});

test('an explicit skip repairs a stale ETA and announces arrival even if the narrator omits it', async () => {
  const s = session('NORMAL', false);
  s.seed.complication_type = 'none';
  drafts = [scene('The ambulance reaches University Medical Center. The rig is still en route, eight minutes away.', 5.5),
    scene('Monitoring and existing care continue through the drive.', 5.5, '', 'driving')];
  const result = await s.send('Skip to arrival.');
  assert.equal(requests.length, 2);
  assert.equal(result.arrived, true);
  assert.equal(s.moving, false);
  assert.equal(result.closed, false);
  assert.match(result.reply, /arrives at University Medical Center.*ready for your handoff/);
  assert.match(s.turns.at(-1).assistant, /arrives at University Medical Center/);
});

test('an observed transport event takes precedence over an arrival claim', async () => {
  const s = session('BLACK_CLOUD', false);
  drafts = [
    scene('The patient becomes unresponsive. The ambulance reaches University Medical Center.', 7, '[TRANSPORT_EVENT]'),
    scene('The patient becomes unresponsive. The crew awaits your next order.', 7, '[TRANSPORT_EVENT]', 'driving'),
  ];
  const result = await s.send('Continue monitoring.');
  assert.equal(requests.length, 2);
  assert.equal(result.arrived, false);
  assert.equal(s.sceneMinute, 7);
  assert.equal(s.incident, null);
  assert.equal(s.transportStatus().phase, 'en_route');
  assert.doesNotMatch(result.reply, /reaches|TRANSPORT_EVENT/);
});

test('an interstate ETA during established airway care cannot skip the remaining transport', async () => {
  const s = session('NORMAL', false);
  Object.assign(s.seed, { weather_id: 'clear', complication_type: 'none', routine_er_divert: false });
  s.sceneMinute = 9.25;
  s.departSceneMinute = 8.25;
  s.transportPosition = drive(roadNetwork(s.seed), origin(), 'major', 1);
  s.turns.push({ user: 'Place an igel airway.', assistant: 'The i-gel is seated.', sceneMinute: 9.25,
    patientFocus: { id: 'patient_1' }, careEvents: [{ procedure_id: 'supraglottic_airway', patient: 'patient_1', active: true }] });
  drafts = [scene('The i-gel remains seated. Destiny: "We\'re on the interstate, about twenty-three minutes out from University Medical Center! How\'s he doing back there?"', 9 + 50 / 60, '', 'driving')];
  const result = await s.send('Igel airway');
  assert.equal(result.rolls[0].continued, true);
  assert.equal(result.arrived, false);
  assert.equal(s.sceneMinute, 9 + 50 / 60);
  assert.equal(s.transportStatus().phase, 'en_route');
  assert.equal(s.transportStatus().eta_seconds, 1405);
  assert.equal(s.turns.at(-1).skip, false);
  assert.match(s.messages.at(-1).content, /\[TIME: 9:50\]/);
  assert.doesNotMatch(result.reply, /arrives at the receiving hospital/);
  const id = randomUUID();
  const restored = restoreSession({ ...structuredClone(s), id });
  assert.deepEqual(restored.transportStatus(), s.transportStatus());
  deleteSession(id);
  drafts = [scene('The ambulance reaches University Medical Center. The receiving team awaits your report.', 33.25, '', 'on_scene')];
  const arrival = await s.send('Continue monitoring until arrival.');
  assert.equal(arrival.arrived, true);
  assert.equal(s.sceneMinute, 33.25);
  assert.equal(s.transportStatus().phase, 'arrived');
  assert.equal(arrival.closed, false);
});

test('the exact bundled University departure executes without another go-ahead in every mode', async () => {
  for (const difficulty of ['EASY', 'NORMAL', 'HARD', 'BLACK_CLOUD']) {
    const s = onScene(difficulty);
    const order = 'Recovery position. 0 degree bed angle (for now.) 12 lead EKG. Check pupils. Obtain IV access. Go to university, tell Cap to meet us enroute.';
    const parked = scene('Hughes steps back inside, shutting the rig door. Hughes: "University is ready for our update. Whenever you are ready to roll, give the word."', 9);
    const moving = scene('The patient is positioned, pupils checked and the requested ECG and IV attempt completed. The ambulance pulls away toward University Medical Center.', 9);
    drafts = [parked, moving];
    const random = Math.random; Math.random = () => .99;
    let result;
    try { result = await s.send(order); } finally { Math.random = random; }
    assert.equal(requests.length, 2, difficulty);
    assert.match(requests[0].at(-1).content, /DEPARTURE ORDER/);
    assert.equal(result.enRoute, true);
    assert.equal(result.transportDest, 'major');
    assert.equal(s.moving, true);
    assert.equal(s.departSceneMinute, 9);
    assert.equal(s.crewStatus.partner, 'driving', 'a stale parked footer cannot undo an executed departure');
    assert.equal(s.turns.length, 2, 'the rejected draft is not another saved turn');
    assert.doesNotMatch(s.messages.at(-1).content, /Whenever you are ready/);
    assert.match(s.messages.at(-1).content, /\[EN_ROUTE:major\]/);
    assert.equal(result.rolls.filter(r => !r.no_roll).length, 2, 'repair reuses the two original skill rolls');
    drafts = [scene('Monitoring continues in the back.', 10)];
    await s.send('Cycle NIBP');
    assert.equal(s.transportStatus().eta_seconds, 1815, 'one minute of actual driving reduces the rain-adjusted 31:15 route');
  }
});

test('two parked drafts cannot consume scene time after a clear departure order', async () => {
  const s = onScene(); const before = structuredClone(s);
  const parked = scene('The ambulance remains parked. Hughes: "Say when you are ready to roll."', 6);
  drafts = [parked, parked];
  await assert.rejects(s.send('Go to University.'), /No changes were saved/);
  assert.deepEqual(structuredClone(s), before);
});

test('destination selection, questions, quoted orders and explicit holds do not force departure', async () => {
  for (const order of ['University Medical Center.', 'Select University Medical Center.', 'Should we go to University?',
    'If stable, go to University.', 'Tell the patient "go to University".', 'Wait for backup before we go to University.',
    'Go to University. Stop the ambulance briefly to finish the ECG.']) {
    const s = onScene();
    drafts = [scene('The patient remains loaded in the parked ambulance.', 6)];
    await s.send(order);
    assert.equal(s.moving, false, order);
    assert.equal(requests.length, 1, order);
  }
});

test('an active server incident still blocks a newly ordered departure', async () => {
  const s = onScene();
  s.seed.complication_type = 'catastrophic'; s.seed.catastrophe = { id: 'ambulance_wont_start' };
  drafts = [scene('The ambulance will not start. Request replacement transport.', 6)];
  await s.send('Go to University.');
  assert.equal(s.incident.resolved, false);
  assert.equal(s.moving, false);
  assert.equal(requests.length, 1);
});

test('typed generic and named departures appear in the real confirmation panel before state changes', async () => {
  for (const [message, destination] of [['Go to hospital.', 'nearest'], ['Go to Uni.', 'major'], ['Go to University.', 'major'], ['Go to Lakeview.', 'nearest']]) {
    const id = randomUUID(), ownerId = 'departure-confirmation-owner';
    const s = restoreSession({ ...structuredClone(onScene()), id, ownerId });
    const handler = router.stack.find(entry => entry.route?.path === '/:id/turn').route.stack[0].handle;
    let payload;
    const response = { status() { return this; }, json(value) { payload = value; return this; } };
    await handler({ params: { id }, headers: { cookie: `ems_owner=${ownerId}` }, body: { message, operation_id: randomUUID() } }, response);
    assert.equal(payload.needs_confirmation.length, 1, message);
    assert.equal(payload.needs_confirmation[0].key, `depart_transport|${destination}`);
    assert.match(payload.needs_confirmation[0].label, destination === 'major' ? /UNIVERSITY MEDICAL CENTER/ : /LAKEVIEW COMMUNITY HOSPITAL/);
    assert.equal(s.sceneMinute, 5.5);
    assert.equal(s.moving, false);
    assert.equal(requests.length, 0, 'no model call before the player confirms');
    deleteSession(id);
  }
});

test('confirmed bundled care departs once and crossing off departure preserves the other orders', async () => {
  for (const proceed of [true, false]) {
    const id = randomUUID(), ownerId = 'departure-confirmation-owner';
    const s = restoreSession({ ...structuredClone(onScene()), id, ownerId });
    const handler = router.stack.find(entry => entry.route?.path === '/:id/turn').route.stack[0].handle;
    async function turn(body) {
      let payload;
      await handler({ params: { id }, headers: { cookie: `ems_owner=${ownerId}` }, body },
        { status() { return this; }, json(value) { payload = value; return this; } });
      return payload;
    }
    const body = { message: 'Check pupils. Go to Uni.', operation_id: randomUUID() };
    const proposed = await turn(body);
    const key = proposed.needs_confirmation[0].key;
    drafts = [scene(proceed ? 'Pupils are assessed. The ambulance pulls away toward University.' : 'Pupils are assessed. The ambulance remains parked.', 6)];
    const confirmed = { ...body, procs_resolved: true, proc_allow: proceed ? [key] : [], proc_deny: proceed ? [] : [key] };
    const result = await turn(confirmed);
    assert.match(result.reply, /Pupils are assessed/);
    assert.equal(result.departing, proceed);
    assert.equal(s.moving, proceed);
    assert.equal(s.transportDest, proceed ? 'major' : null);
    assert.equal(s.turns.length, 2);
    assert.deepEqual(await turn(confirmed), result, 'a retry cannot execute a second departure');
    assert.equal(s.turns.length, 2);
    if (!proceed) assert.match(requests[0].at(-1).content, /crossed off the departure order/);
    deleteSession(id);
  }
});

test('a missing recovery/route tag cannot strand an acknowledged reroute in any difficulty', async () => {
  for (const difficulty of ['EASY', 'NORMAL', 'HARD', 'BLACK_CLOUD']) {
    const s = session(difficulty);
    const eta = travelSeconds(roadNetwork(s.seed), s.transportPosition, 'nearest');
    drafts = [scene('Hughes shifts into drive. The rig rolls toward Lakeview.', 54)];
    const result = await s.send('i meant to type lakeview disregard last turn');
    assert.equal(s.incident.resolved, true, difficulty);
    assert.equal(result.transportDest, 'nearest');
    assert.equal(s.transportStatus().phase, 'en_route');
    assert.equal(s.transportStatus().eta_seconds, eta);
    assert.equal(eta, 1962, 'hospital-to-hospital drive includes backtracking in snow');
    assert.equal(s.crewStatus.partner, 'driving', 'a stale parked footer cannot silently stop the resumed drive');
    assert.match(s.messages.at(-1).content, /\[EN_ROUTE:nearest\]/);
    assert.match(requests[0][0].content, /Continue transport/);
    assert.match(requests[0].at(-1).content, /Lakeview Community Hospital: 32:42/);

    const id = randomUUID();
    const resumed = restoreSession({ ...structuredClone(s), id });
    assert.deepEqual(resumed.transportStatus(), s.transportStatus());
    drafts = [scene('The blood pressure cuff completes its cycle.', 55)];
    await resumed.send('Cycle NIBP');
    assert.equal(resumed.transportStatus().eta_seconds, eta - 60);
    drafts = [scene('The ambulance reaches Lakeview Community Hospital ambulance bay.', 56)];
    const arrival = await resumed.send('Continue monitoring until arrival.');
    assert.equal(arrival.arrived, true);
    assert.equal(resumed.transportStatus().phase, 'arrived');
    assert.equal(resumed.sceneMinute, 55 + (eta - 60) / 60);
    assert.equal(resumed.closed, false);
    drafts = [scene('The receiving team accepts the handoff. Handoff complete.', resumed.sceneMinute + .5)];
    assert.equal((await resumed.send('Transfer care.', true)).closed, true);
    assert.equal(resumed.seed.events.filter(e => e.detail === 'er_divert: alternate_destination completed').length, 1);
    deleteSession(id);
  }
});

test('call-ahead intent triggers the selected ER diversion without requiring the REPORT switch', async () => {
  for (const [order, reportMode] of [['Call ahead to University Medical Center.', false], ['Call ahead to uni.', false], ['Patient report: adult, awake, stable.', true]]) {
    const s = session('NORMAL', false);
    drafts = [scene('University Medical Center is on diversion. Select another destination.', 6)];
    await s.send(order, reportMode);
    assert.equal(s.incident.divertedDest, 'major', order);
    assert.equal(s.transportStatus().phase, 'diverted');
    assert.match(requests[0].at(-1).content, /SYSTEM INCIDENT ACTIVE: er_divert/);
  }
});

test('another hospital contact, a question, a quoted order and a hypothetical do not trigger or resolve the wrong diversion', async () => {
  const s = session('NORMAL', false);
  drafts = [scene('Lakeview can receive your report.', 6)];
  await s.send('Call Lakeview Community Hospital.');
  assert.equal(s.incident, null, 'contacting an alternative does not divert the committed destination');
  for (const order of ['How far is Lakeview?', 'Should we redirect to Lakeview?', 'Do not redirect to Lakeview.', 'Tell Frank "redirect to Lakeview".']) {
    const blocked = session();
    drafts = [scene('University remains on diversion. The crew continues care in the parked ambulance.', 54)];
    await blocked.send(order);
    assert.equal(blocked.incident.resolved, false, order);
    assert.equal(blocked.transportDest, 'major');
    assert.equal(blocked.moving, false);
  }
  assert.equal(orderedDestination(s.seed, 'Lakeviewer is not a hospital.'), null);
});

test('a fabricated short ETA is repaired before it enters the story or saved history', async () => {
  for (const time of ['10', 'twelve']) {
    const s = session();
    drafts = [scene(`Hughes: "Lakeview is ${time} minutes away."`, 54),
      scene('Hughes: "Lakeview is about thirty-three minutes away on these roads."', 54)];
    const result = await s.send('How far away is Lakeview?');
    assert.equal(requests.length, 2);
    assert.match(requests[1].at(-1).content, /ETA contradicts CAD/);
    assert.match(result.reply, /thirty-three/);
    assert.doesNotMatch(s.messages.at(-1).content, /(?:10|twelve) minutes/);
    assert.equal(s.transportStatus().phase, 'diverted');
  }
});

test('two contradictory drafts leave the saved route, clock and incident untouched', async () => {
  const s = session();
  const before = structuredClone(s);
  drafts = [scene('Hughes: "Lakeview is ten minutes away."', 54), scene('Hughes: "Lakeview is ten minutes away."', 54)];
  await assert.rejects(s.send('How far is Lakeview?'), /No changes were saved/);
  assert.deepEqual(structuredClone(s), before);
});

test('a road refusal cannot resolve a diversion even with invented recovery and movement tags', async () => {
  const s = session();
  const refusal = scene('Lakeview is inaccessible because its approach road is blocked. The crew stays parked.', 54,
    '[INCIDENT_RECOVERY: alternate_destination]');
  drafts = [refusal];
  await s.send('Redirect transport to Lakeview.');
  assert.equal(s.incident.resolved, false);
  assert.equal(s.moving, false);
});

test('a conflicting destination draft is repaired rather than silently retagged to the ordered hospital', async () => {
  for (const tags of ['', '[EN_ROUTE:major]\n[INCIDENT_RECOVERY: alternate_destination]']) {
    const s = session();
    drafts = [scene('The ambulance rolls toward University Medical Center.', 54, tags),
      scene('The ambulance rolls toward Lakeview Community Hospital.', 54)];
    const result = await s.send('Redirect transport to Lakeview.');
    assert.equal(requests.length, 2);
    assert.match(result.reply, /Lakeview/);
    assert.doesNotMatch(result.reply, /University/);
    assert.equal(s.transportDest, 'nearest');
    assert.equal(s.incident.resolved, true);
  }
});

test('hospital-to-hospital estimates name the target correctly and permit rounded ranges', async () => {
  const s = session();
  drafts = [scene('Hughes: "Lakeview is 32–34 minutes from University Medical Center."', 54)];
  const result = await s.send('How far is Lakeview from here?');
  assert.match(result.reply, /32–34/);
  assert.equal(requests.length, 1);
});

test('an ordinary care turn reaching a diverted hospital repairs the welcome before committing arrival', async () => {
  const s = session('BLACK_CLOUD', false);
  s.sceneMinute = 37.75;
  s.transportPosition = drive(roadNetwork(s.seed), origin(), 'major', 23);
  const arrivalMinute = s.sceneMinute + travelSeconds(roadNetwork(s.seed), s.transportPosition, 'major') / 60;
  drafts = [scene('The ambulance reaches University Medical Center. The receiving team accepts the handoff. Handoff complete.', arrivalMinute),
    scene('University Medical Center is on diversion. The ambulance stops at the ED and the crew retains care.', arrivalMinute)];
  const result = await s.send('Continue current care and monitoring.');
  assert.equal(requests.length, 2);
  assert.doesNotMatch(result.reply, /Handoff complete/);
  assert.equal(result.arrived, false);
  assert.equal(s.sceneMinute, arrivalMinute);
  assert.equal(s.incident.startedMinute, arrivalMinute);
  assert.equal(s.seed.events.find(e => e.detail === 'er_divert triggered').scene_minute, arrivalMinute);
  assert.equal(travelSeconds(roadNetwork(s.seed), s.transportPosition, 'major'), 0);
  assert.equal(travelSeconds(roadNetwork(s.seed), s.transportPosition, 'nearest'), 1962);
});

test('a blocked handoff cannot close the call or transfer care in the narration', async () => {
  for (const reportMode of [false, true]) {
    const s = session();
    drafts = [scene('The receiving team accepts the handoff. Handoff complete.', 54),
      scene('University remains on diversion. The crew retains care in the ambulance.', 54)];
    const result = await s.send('Transfer care.', reportMode);
    assert.equal(result.closed, false);
    assert.equal(result.arrived, false);
    assert.equal(s.incident.resolved, false);
    assert.doesNotMatch(result.reply, /Handoff complete/);
  }
});
