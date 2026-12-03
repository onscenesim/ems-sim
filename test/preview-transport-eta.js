'use strict';

// Reproduce the interstate ETA through the real UI, routes and Session engine.
// Only model narration is synthetic; all preview storage is temporary.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
process.env.EMS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ems-transport-eta-'));
require.cache[require.resolve('../src/engine/api')] = { exports: {
  sendTurn: async (_prompt, messages) => {
    const last = messages.at(-1).content;
    const repairing = last.startsWith('[SYSTEM NOTE: Regenerate');
    const order = (repairing ? messages.at(-3).content : last).split('\n')[0];
    if (/^igel airway$/i.test(order)) return frame(
      'The i-gel remains securely seated. You continue manual ventilations with symmetrical chest rise.\n'
      + 'Destiny: "We\'re on the interstate, about twenty-three minutes out from University Medical Center! How\'s he doing back there?"', '9:50');
    if (/^cycle nibp$/i.test(order)) {
      return repairing
        ? frame('The cuff finishes cycling while the ambulance remains en route. Blood pressure is 86/52.', '10:20')
        : frame('The ambulance reaches the ED bay at University Medical Center. The cuff finishes cycling.', '33:15', 'on_scene');
    }
    if (/^continue/i.test(order)) return frame(
      'You maintain manual ventilations and monitor the patient through the remaining drive.', '33:15');
    throw new Error('Preview orders: Igel airway; Cycle NIBP; Continue monitoring until arrival.');
  }, sendDebrief: async () => 'Local transport ETA regression preview.',
} };
const express = require('express');
const { Session } = require('../src/engine/session');
const { rollScenario } = require('../src/engine/roller');
const { roadNetwork, origin, drive } = require('../src/engine/transport');
const { restoreSession } = require('../src/server/sessionStore');
const persistence = require('../src/server/persistence');
const id = randomUUID(), ownerId = randomUUID();
function frame(text, time, partner = 'driving') {
  return `${text}\n[CREW_STATUS: partner=${partner} captain=not_on_scene]`
    + '\n[PATIENT_FOCUS: patient_1 | Preview patient]'
    + '\n[VITALS: HR=144 RR=12 ETCO2=40 GCS=3 Pain=0]\n[TIME: ' + time + ']';
}
function reset() {
  const seed = rollScenario({ random_seed: 'interstate-eta-arrival', region_id: 'SUBURBAN',
    category: 'toxicology', provider_level: 'ALS', difficulty: 'NORMAL' });
  Object.assign(seed, { weather_id: 'clear', complication_type: 'none', routine_er_divert: false,
    catastrophe: null, backup_present_on_arrival: false, crew_partner: 'Destiny Okafor',
    crew_transport_driver: 'Destiny Okafor', unit_name: 'Medic 96' });
  const s = new Session(seed, id);
  Object.assign(s, { ownerId, sceneMinute: 9.25, departSceneMinute: 8.25,
    transportDest: 'major', transportPosition: drive(roadNetwork(seed), origin(), 'major', 1),
    hasLoaded: true, moving: true, lastReplyHadTime: true,
    crewStatus: { partner: 'driving', captain: 'not_on_scene', driver: null },
    lastVitals: { HR: 142, RR: 12, ETCO2: 42, GCS: 3, Pain: 0 } });
  const opening = 'Local regression replay: transport is underway with 24 minutes remaining. The i-gel is already placed. '
    + 'Enter "Igel airway" to replay the interstate ETA, "Cycle NIBP" to test a premature arrival, '
    + 'then "Continue monitoring until arrival." to complete transport.';
  s.messages = [{ role: 'user', content: 'Place an igel airway.' }, { role: 'assistant', content: frame(opening, '9:15') }];
  s.turns = [{ user: 'Place an igel airway.', assistant: opening, sceneMinute: 9.25,
    patientFocus: s.patientFocus, vitals: s.lastVitals,
    rolls: [{ procedure_id: 'supraglottic_airway', patient: 'patient_1', outcome: 'SUCCESS', roll: 7, dc: 4 }],
    careEvents: [{ procedure_id: 'supraglottic_airway', patient: 'patient_1', active: true }] }];
  const snapshot = { ...structuredClone(s), id, tier: 'free', userId: 'preview', debriefed: false,
    meta: { category: seed.category, difficulty: seed.difficulty, provider_level: 'ALS',
      hospitals: seed.hospitals, patient: { age: seed.patient_age, sex: seed.sex }, unit_name: 'Medic 96' },
    crew: { partner: { name: seed.crew_partner } } };
  persistence.save(snapshot);
  restoreSession(snapshot);
}
reset();
const app = express();
app.use((req, res, next) => {
  // This isolated preview always uses its own saved run and browser owner.
  req.headers.cookie = `ems_sid=${id}; ems_owner=${ownerId}`;
  next();
});
app.get('/preview/reset', (_req, res) => { reset(); res.redirect('/'); });
app.use(require('../src/server/app'));
const port = Number(process.env.PREVIEW_PORT || 3193);
app.listen(port, '127.0.0.1', error => {
  if (error) throw error;
  console.log(`Transport ETA preview: http://127.0.0.1:${port}/`);
});
