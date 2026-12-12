'use strict';
// Production confirmation UI, turn route and Session with synthetic narration.
const express = require('express');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
process.env.EMS_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'ems-loading-preview-'));
let session, modelCalls = 0;
function scene(text, minute, tags = '') {
  const seconds = Math.round(minute * 60);
  return `${text}\n${tags}\n[CREW_STATUS: partner=on_scene captain=not_on_scene]\n[PATIENT_FOCUS: patient_1 | Preview patient]\n[VITALS: GCS=15 HR=90 Rhythm=sinus TrueSpO2=98 PulseOxProbe=connected Perfusion=normal PulseRate=90 BP=134/80@T+5:30]\n[TIME: ${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}]`;
}
require.cache[require.resolve('../src/engine/api')] = { exports: {
  sendTurn: async (_prompt, messages) => {
    modelCalls++;
    const last = messages.at(-1).content;
    if (/LOAD THE PATIENT NOW/.test(last)) return scene('The crew secures the patient on the stretcher and loads the patient into the parked ambulance.', session.sceneMinute + 2);
    if (/Regenerate this scene reply/.test(last)) {
      return scene('Hughes takes the driver’s seat and the ambulance pulls away toward University Medical Center.', session.sceneMinute + .75);
    }
    if (/crossed off the departure order/.test(last)) return scene('Pupils are checked. The ambulance remains parked while patient care continues.', session.sceneMinute + .75);
    if (/SYSTEM DEPARTURE ORDER/.test(last)) {
      // Recreate the original bad draft. It must be repaired before display.
      return scene('Hughes shuts the rig door. Hughes: "University is ready for our update. Whenever you are ready to roll, give the word."', session.sceneMinute + .75);
    }
    return scene('The patient is reassessed and existing care continues.', session.sceneMinute + .75);
  }, sendDebrief: async () => '',
} };
const { Session } = require('../src/engine/session');
const { rollScenario } = require('../src/engine/roller');
const { restoreSession, deleteSession } = require('../src/server/sessionStore');
const ownerId = 'loading-preview-owner';
function reset() {
  if (session) deleteSession(session.sessionId);
  const seed = rollScenario({ random_seed: 'loading-preview', region_id: 'SUBURBAN', provider_level: 'ALS', category: 'medical', difficulty: 'NORMAL' });
  Object.assign(seed, { weather_id: 'rain', complication_type: 'none', catastrophe: null, routine_er_divert: false,
    backup_present_on_arrival: false, crew_partner: 'Darnell Hughes', crew_transport_driver: 'Darnell Hughes' });
  const s = new Session(seed);
  Object.assign(s, { sceneMinute: 5.5, hasLoaded: false, crewStatus: { partner: 'on_scene', captain: 'not_on_scene', driver: null } });
  s.turns = [{ user: 'Assess the patient.', assistant: 'The patient is on scene, outside the ambulance.', sceneMinute: 5.5 }];
  s.messages = [{ role: 'user', content: 'Assess the patient.' }, { role: 'assistant', content: scene('The patient is on scene, outside the ambulance.', 5.5) }];
  session = restoreSession({ ...structuredClone(s), id: randomUUID(), ownerId });
  modelCalls = 0;
}
reset();
function state() { return { id: session.sessionId, hospitals: session.seed.hospitals, seed: session.seed,
  loaded: session.hasLoaded, minute: session.sceneMinute, moving: session.moving, transport: session.transportStatus(), modelCalls }; }
const app = express();
app.use(express.json());
app.get('/preview/state', (_req, res) => res.json(state()));
app.post('/preview/reset', (_req, res) => { reset(); res.json(state()); });
app.get('/api/auth/me', (_req, res) => res.json({ player: null }));
app.get('/api/scenario/current', (_req, res) => res.json({ session: null }));
app.get('/', (_req, res) => {
  res.cookie('ems_owner', ownerId, { httpOnly: true, sameSite: 'lax' });
  const html = fs.readFileSync(path.join(__dirname, '../public/index.html'), 'utf8');
  res.type('html').send(html.replace('</body>', `<style>
  #loading-preview{position:fixed;top:5px;left:5px;right:5px;z-index:9999;background:#1c3040;color:#edf5fa;padding:10px;font:14px system-ui;display:flex;gap:14px;align-items:center;flex-wrap:wrap}#loading-preview button{padding:7px;font:inherit}#terminal{padding-top:70px}
  </style><aside id="loading-preview"><strong>Patient loading regression preview</strong><button id="reset-departure">Reset patient on scene</button><span id="departure-state"></span></aside>
  <script>
  function setupDeparturePreview(data){startScreen.style.display='none';terminal.style.display='flex';sessionId=data.id;isClosed=false;sendingTurn=false;retryTurn=null;hasPlayedLoading=false;hasPlayedDepart=false;hasAnimatedDeparture=false;destinationShown=false;shownHospitalBay=null;currentHospitals=data.hospitals;currentSceneMinute=monitorSceneMinute=data.minute;window._isMoving=false;
    localTranscript={meta:{provider_level:'ALS',category:'medical',difficulty:'NORMAL',patient:{age:50,sex:'female'}},turns:[]};output.replaceChildren();applyVitals({HR:90,Rhythm:'sinus',SpO2:98,BP:{value:'134/80',t:'T+5:30',tMin:5.5}});print('SYNTHETIC PREVIEW · patient outside the parked ambulance. Load the patient, confirm, then select a hospital and depart. No live AI calls.','system');document.getElementById('dest-panel')?.remove();userInput.value='Load patient into ambulance.';setLoading(false);setInputEnabled(true);renderDepartureState(data);}
  function renderDepartureState(data){document.getElementById('departure-state').textContent='T+'+data.minute.toFixed(2)+' · '+(data.moving?'DRIVING':'PARKED')+' · '+(data.loaded?'PATIENT LOADED':'PATIENT OUTSIDE')+' · model calls: '+data.modelCalls+(data.transport?' · '+data.transport.destination:'');}
  document.getElementById('reset-departure').onclick=async()=>{document.getElementById('proc-confirm')?.remove();setupDeparturePreview(await(await fetch('/preview/reset',{method:'POST'})).json());};
  setupDeparturePreview(${JSON.stringify(state())});setInterval(async()=>renderDepartureState(await(await fetch('/preview/state')).json()),750);
  </script></body>`));
});
app.use('/api/scenario', require('../src/server/routes/scenario'));
app.use(express.static(path.join(__dirname, '../public')));
const port = Number(process.env.PORT || 3146);
app.listen(port, '127.0.0.1', error => {
  if (error) throw error;
  console.log(`Patient loading preview: http://127.0.0.1:${port}`);
});
