'use strict';

// ── DOM refs ────────────────────────────────────────────────────────────
// ── Audio ──────────────────────────────────────────────────────────────
// ── Sound effects ─────────────────────────────────────────────────────────────────────────
const SOUNDS = {
  suction: '/sounds/SuctionDevice.m4a',
  oxygen_flow: '/sounds/Oxygen.mp3',
  intubation: '/sounds/ReverseCymbal.mp3',
  goose_honk: '/sounds/GooseHonk.wav',
  chest_slap: '/sounds/SlapReverb.mp3',
  airway_gulp: '/sounds/GULP.mp3',
  healing: '/sounds/health-healed-01.wav',
  med_oral_action: '/sounds/pyrholidon-pickup-01.wav',
  med_im_action: '/sounds/MedicationWetStab.wav',
  med_in_action: '/sounds/MedicationSpritz.wav',
  squelch: '/sounds/WoundCompression.wav',
  splint: '/sounds/SPLINT.mp3',
  collar_clip: '/sounds/CCollarClipIn.mp3',
  glovebox: '/sounds/Glovebox.mp3',
  rummage: '/sounds/GloveboxRummage.wav',
  pocket: '/sounds/PocketRustle.wav',
  trash: '/sounds/TrashCrinkle.wav',
  paper: '/sounds/Notebook.mp3',
  monitor_open: '/sounds/MonitorOpen.wav',
  monitor_reopen: '/sounds/interface-dialogpanel-out-02-03.wav',
  pacing_beep: '/sounds/PacingMonitorBeep.wav',
  defib_outside: '/sounds/Defiboutsideambulance.m4a',
  defib_amb:     '/sounds/Defibinambulance.m4a',
  defib_charge:  '/sounds/DefibCharge.wav',
  defib_ready:   '/sounds/DefibReadyLoop.wav',
  fail:     '/sounds/interface-diceroll-fail-02-01.wav',
  success:  '/sounds/interface-diceroll-success-02-01.wav',
  io:       '/sounds/IODrillSoundEffect.m4a',
  kitopen:  '/sounds/KitOpen.m4a',
  lucas:    '/sounds/LUCAS.m4a',
  lifepak:  '/sounds/LifepakStartup.m4a',
  radio:    '/sounds/RadioCrackle.m4a',
  signoff:  '/sounds/RadioSignoff.mp3',
  surgical:         '/sounds/SurgicalIncision.m4a',
  sword:            '/sounds/SwordSlice.mp3',
  hiss:             '/sounds/SteamHiss.mp3',
  dispatch:         '/sounds/incident_assigned.m4a',
  bvm_fail:         '/sounds/BVM_fail.m4a',
  bvm_success:      '/sounds/BVM_success.m4a',
  cpr_amb:          '/sounds/CPR_ambulance.m4a',
  cpr_outside:      '/sounds/CPR_outside.m4a',
  cpr_bls_amb:      '/sounds/CPR_bls_ambulance.m4a',
  cpr_bls_outside:  '/sounds/CPR_bls_outside.m4a',
  thump:            '/sounds/PrecordialThumpSuccess.m4a',
  // Regional dispatch tones
  dispatch_dense:   '/sounds/DenseUrba.m4a',
  dispatch_sprawl:  '/sounds/UrbanSprawl.m4a',
  dispatch_sub:     '/sounds/Suburban.m4a',
  dispatch_rural:   '/sounds/Rural.m4a',
  dispatch_ca:      '/sounds/California.m4a',
  dispatch_intl:    '/sounds/International.m4a',
  // California base-hospital hold music
  base_contact:     '/sounds/CaliforniaElevatorMusic.m4a',
  // Placeholder slots — drop in audio files to activate:
  backup_arrive:    '/sounds/BackupFINAL.m4a',
  sfx_loading_als:  '/sounds/ALSStretcher.m4a',
  sfx_loading_bls:  '/sounds/BLSStretcher.m4a',
  sfx_depart:       '/sounds/AmbulanceDeparting.m4a',
  sfx_arrival:      '/sounds/EDArrival.wav',
  black_cloud_laugh: '/sounds/BlackCloudDigital.wav',
};
const INCIDENT_ASSIGNED_SOUNDS = new Set(Object.keys(SOUNDS).filter(name => name === 'dispatch' || name.startsWith('dispatch_')));
function canPlaySound(name) {
  return soundEnabled && !document.hidden && (incidentAssignedSoundEnabled || !INCIDENT_ASSIGNED_SOUNDS.has(name));
}
// Match active audio (excluding quiet tails) near -27 to -29 dBFS for new cues.
// Keep their original dynamics; do not peak-normalize the quiet dialog texture.
const SOUND_LEVELS = { pacing_beep: .4, glovebox: .65, paper: .8, monitor_open: .2, monitor_reopen: 1, success: .42, fail: .56, oxygen_flow: 1, intubation: .42, chest_slap: .32, airway_gulp: .5, healing: 1, med_oral_action: .62, med_im_action: .55, med_in_action: .48, squelch: .65, collar_clip: .34, sfx_arrival: .7, signoff: .65, defib_ready: .65 };
// The recordings share a rising roll, with the first result impact at these
// media times. Feedback outside the dice scene starts directly at that impact.
const DICE_DROP_SECONDS = { success: .85, fail: .87 };
// One gesture-unlocked Web Audio context mixes short effects without competing
// HTML media decoders. Buffers are decoded once; finished voices are released.
let soundContext;
let soundResumePromise = null;
let soundMediaPrimer;
let soundMediaPrimed = false;
let soundGestureContext;
function configureSoundSession() {
  // iOS can report a running AudioContext while the ambient session is muted
  // by the ringer switch. The pen's HTML audio implicitly selects media output;
  // select it explicitly for the mixer, before context creation or resumption.
  // https://bugs.webkit.org/show_bug.cgi?id=237322
  try {
    const session = window.navigator?.audioSession;
    if (session && session.type !== 'playback') session.type = 'playback';
  } catch (_) { /* Optional API: retain gesture unlocking on older browsers. */ }
}
function resumeSoundContext(ctx) {
  configureSoundSession();
  if (ctx.state === 'running') return Promise.resolve();
  if (soundResumePromise) return soundResumePromise;
  // A refused mobile resume can remain pending until another gesture. Do not
  // let a cue wait indefinitely and burst out on that later gesture.
  const resume = ctx.resume();
  let timer;
  const pending = Promise.race([
    resume,
    new Promise(resolve => { timer = setTimeout(resolve, 1000); }),
  ]).catch(error => console.warn('[sound] unlock error:', error.message)).finally(() => {
    clearTimeout(timer);
    if (soundResumePromise === pending) soundResumePromise = null;
  });
  soundResumePromise = pending;
  return pending;
}
const SOUND_BUFFERS = new Map();
const ACTIVE_SOUND_VOICES = new Set();
const SOUND_VOICES_PER_EFFECT = 2; // idle HTML fallback voices retained per effect
const SOUND_VOICE_POOLS = new Map();
function getSoundContext() {
  configureSoundSession();
  const Context = window.AudioContext || window.webkitAudioContext;
  if (!Context) return null;
  if (!soundContext || soundContext.state === 'closed') soundContext = new Context();
  return soundContext;
}
function loadSoundBuffer(name) {
  const ctx = getSoundContext();
  if (!ctx || !SOUNDS[name]) return Promise.resolve(null);
  if (!SOUND_BUFFERS.has(name)) {
    const pending = fetch(SOUNDS[name]).then(response => {
      if (!response.ok) throw new Error(`Audio HTTP ${response.status}: ${name}`);
      return response.arrayBuffer();
    }).then(bytes => ctx.decodeAudioData(bytes)).catch(error => {
      SOUND_BUFFERS.delete(name); // a failed request can be retried
      throw error;
    });
    SOUND_BUFFERS.set(name, pending);
  }
  return SOUND_BUFFERS.get(name);
}
function playBufferedSound(name, ctx, offset, loop = false) {
  const voice = new EventTarget();
  let node, gain, startedAt = 0;
  voice.name = name;
  voice.paused = false;
  voice.ended = false;
  voice.volume = SOUND_LEVELS[name] ?? 1;
  voice.duration = 0;
  Object.defineProperty(voice, 'currentTime', { get: () => {
    if (!node) return 0;
    const elapsed = offset + ctx.currentTime - startedAt;
    return loop ? elapsed % voice.duration : Math.min(elapsed, voice.duration);
  } });
  const release = () => { ACTIVE_SOUND_VOICES.delete(voice); node?.disconnect(); gain?.disconnect(); };
  voice.pause = () => {
    if (voice.paused || voice.ended) return;
    voice.paused = true;
    node?.stop();
    release();
    voice.dispatchEvent(new Event('pause'));
  };
  ACTIVE_SOUND_VOICES.add(voice); // includes pending decodes so mute/hide cancels them
  const activating = soundResumePromise;
  loadSoundBuffer(name).then(async buffer => {
    if (ctx.state !== 'running' && activating) await activating;
    if (voice.paused || !canPlaySound(name)) { voice.pause(); return; }
    // Never save a suspended cue to blast on the next tap.
    if (ctx.state !== 'running') { voice.pause(); return; }
    node = ctx.createBufferSource();
    gain = ctx.createGain();
    node.buffer = buffer;
    node.loop = loop;
    voice.duration = buffer.duration;
    gain.gain.value = voice.volume;
    node.connect(gain).connect(ctx.destination);
    node.onended = () => {
      if (voice.paused) return;
      voice.ended = true;
      release();
      voice.dispatchEvent(new Event('ended'));
    };
    startedAt = ctx.currentTime;
    node.start(0, offset);
    voice.dispatchEvent(new Event('playing'));
  }).catch(error => {
    voice.pause();
    voice.dispatchEvent(new Event('error'));
    console.warn('[sound] decode/play error:', name, error.message);
  });
  return voice;
}
function soundVoice(name, source) {
  let voices = SOUND_VOICE_POOLS.get(name);
  if (!voices) {
    voices = [];
    SOUND_VOICE_POOLS.set(name, voices);
  }
  const idle = voices.find(voice => voice.paused || voice.ended);
  if (idle) return idle;
  const voice = new Audio(source);
  voice.preload = 'auto';
  voices.push(voice);
  voice.addEventListener('ended', () => {
    if (voices.length > SOUND_VOICES_PER_EFFECT) {
      voices.splice(voices.indexOf(voice), 1);
      voice.removeAttribute('src');
      voice.load();
    }
  });
  return voice;
}

function stopSound(name) {
  for (const voice of ACTIVE_SOUND_VOICES) if (voice.name === name) voice.pause();
  const voices = SOUND_VOICE_POOLS.get(name) || [];
  for (const voice of voices) {
    voice.pause();
    voice.currentTime = 0;
  }
  while (voices.length > SOUND_VOICES_PER_EFFECT) {
    const voice = voices.pop();
    voice.removeAttribute('src');
    voice.load();
  }
}

function stopAllSounds() {
  for (const voice of ACTIVE_SOUND_VOICES) voice.pause();
  for (const name of SOUND_VOICE_POOLS.keys()) stopSound(name);
}

// Nearest-hospital transit time by region (minutes, midpoint of documented range)
const REGION_TRANSPORT_MIN = {
  URBAN_DENSE:              7.5,  // 5-10 min
  URBAN_SPRAWL:             15,   // 10-20 min
  SUBURBAN:                 12.5, // 10-15 min
  RURAL_TEMPERATE:          40,   // 30-50 min
  RURAL_REMOTE:             90,   // 60-120 min
  NORTHERN_URBAN:           15,   // 10-20 min
  TROPICAL_ISLAND:          27.5, // 15-40 min
  INTERNATIONAL_DEVELOPING: 60,   // 30-90 min
  CALIFORNIA_Urban:         11.5, // 8-15 min
};
function getDispatchSound(regionId) {
  const map = {
    URBAN_DENSE:              'dispatch_dense',
    URBAN_SPRAWL:             'dispatch_sprawl',
    SUBURBAN:                 'dispatch_sub',
    NORTHERN_URBAN:           'dispatch_sub',
    RURAL_TEMPERATE:          'dispatch_rural',
    RURAL_REMOTE:             'dispatch_rural',
    CALIFORNIA_Urban:         'dispatch_ca',
    TROPICAL_ISLAND:          'dispatch_ca',
    INTERNATIONAL_DEVELOPING: 'dispatch_intl',
  };
  return map[regionId] || 'dispatch';
}

function playSound(name, { offset = DICE_DROP_SECONDS[name] || 0, loop = false } = {}) {
  if (!canPlaySound(name)) return; // don't queue muted or backgrounded cues
  const s = SOUNDS[name];
  if (s === undefined) { console.warn('[sound] unknown:', name); return; }
  if (s === null) return;  // known slot — file not yet assigned
  const ctx = getSoundContext();
  if (ctx) return playBufferedSound(name, ctx, offset, loop);
  const voice = soundVoice(name, s);
  if (!voice) return null;
  console.log('[sound] playing:', name);
  voice.muted = false;  // ensure not silenced from unlock phase
  voice.volume = SOUND_LEVELS[name] ?? 1;
  voice.loop = loop;
  voice.currentTime = offset;
  voice.play().catch(err => {
    console.warn('[sound] play error:', name, err.message);
    voice.dispatchEvent(new Event('error'));
  });
  return voice;
}

function waitForSound(voice, event = 'ended') {
  if (!voice || voice.paused || voice.ended || document.hidden) return Promise.resolve();
  return new Promise(resolve => {
    const events = new Set([event, 'ended', 'pause', 'error']);
    const done = () => {
      for (const name of events) voice.removeEventListener(name, done);
      resolve();
    };
    for (const name of events) voice.addEventListener(name, done);
  });
}
const SURGICAL_PROCS = new Set(['cricothyrotomy', 'needle_decompression',
  'finger_thoracostomy', 'resuscitative_thoracotomy', 'perimortem_csection', 'lateral_canthotomy']);
// Subset that triggers the scalpel animation — excludes NCD (needle decompression)
const SCALPEL_PROCS = new Set(['cricothyrotomy', 'finger_thoracostomy',
  'resuscitative_thoracotomy', 'perimortem_csection', 'lateral_canthotomy']);
// Triggers the laryngoscope animation with pass/fail outcome
const OBSTRUCTION_PROCS = new Set(['foreign_body_removal', 'abdominal_thrusts']);
const LARYNGOSCOPE_PROCS = new Set(['intubation', 'rsi']);
// Triggers the defib/cardioversion animation
const DEFIB_PROCS = new Set(['defibrillation', 'cardioversion']);
const ECG_PROCS = new Set(Object.keys(TwelveLead.catalog.procedureViews));
const THUMP_PROCS  = new Set(['precordial_thump']);
function getProcedureSound(id, outcome) {
  if (id === 'defibrillation' || id === 'cardioversion')
    return window._isMoving ? 'defib_amb' : 'defib_outside';
  if (id === 'io_access') return 'io';
  if (id === 'lucas') return 'lucas';
  if (id === 'precordial_thump') return 'thump';
  // Physical cues are independent of dice feedback, including failed attempts.
  if (id === 'cricothyrotomy' || id === 'finger_thoracostomy') return 'sword';
  // Air release cue for chest/airway decompression.
  if (id === 'needle_decompression' || id === 'needle_cricothyrotomy')
    return 'hiss';
  if (SURGICAL_PROCS.has(id)) return 'surgical';
  if (id === 'bvm') return (outcome === 'SUCCESS' || outcome === 'MARGINAL') ? 'bvm_success' : 'bvm_fail';
  if (id === 'cpr') {
    const bls = localTranscript?.meta?.provider_level === 'BLS';
    return window._isMoving
      ? (bls ? 'cpr_bls_amb'     : 'cpr_amb')
      : (bls ? 'cpr_bls_outside' : 'cpr_outside');
  }
  const actionSounds = {
    medication_push: 'healing', peripheral_iv: 'healing',
    nasopharyngeal_airway: 'airway_gulp', foreign_body_removal: 'airway_gulp', abdominal_thrusts: 'airway_gulp',
    pacing: 'pacing_beep', oxygen: 'oxygen_flow', cpap: 'oxygen_flow', bipap: 'oxygen_flow',
    chest_seal: 'chest_slap', bleeding_control: 'squelch', tourniquet: 'squelch',
    intubation: 'intubation', rsi: 'intubation', suction: 'suction',
    supraglottic_airway: 'airway_gulp', oropharyngeal_airway: 'airway_gulp',
  };
  if (ECG_PROCS.has(id)) return 'lifepak';
  return actionSounds[id] || null;
}
function getOutcomeSound(outcome) {
  return (outcome === 'SUCCESS' || outcome === 'MARGINAL') ? 'success' : 'fail';
}

// ── Mobile audio unlock ─────────────────────────────────────────────────────
// Select the media session and prime both playback paths inside the gesture.
// A running context alone does not guarantee audible output on iOS.
function unlockAudio() {
  if (document.hidden) return;
  const ctx = getSoundContext();
  if (!soundMediaPrimed) {
    if (!soundMediaPrimer) {
      // 50ms of unsigned 8-bit PCM silence; no fetch, audible effect, or library burst.
      const bytes = new Uint8Array(444), view = new DataView(bytes.buffer);
      const word = (offset, value) => { for (let i = 0; i < value.length; i++) bytes[offset + i] = value.charCodeAt(i); };
      word(0, 'RIFF'); view.setUint32(4, 436, true); word(8, 'WAVE');
      word(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
      view.setUint32(24, 8000, true); view.setUint32(28, 8000, true); view.setUint16(32, 1, true); view.setUint16(34, 8, true);
      word(36, 'data'); view.setUint32(40, 400, true); bytes.fill(128, 44);
      soundMediaPrimer = new Audio('data:audio/wav;base64,' + btoa(String.fromCharCode(...bytes)));
      soundMediaPrimer.preload = 'auto';
      soundMediaPrimer.setAttribute('playsinline', '');
    }
    // Do not use muted/zero volume: it is the silent recording that unlocks output.
    soundMediaPrimer.play().then(() => {
      if (!document.hidden) soundMediaPrimed = true;
    }).catch(() => {}); // retry on the next gesture if this event was not eligible
  }
  if (!ctx) return;
  if (soundGestureContext !== ctx || ctx.state !== 'running') {
    resumeSoundContext(ctx);
    const silent = ctx.createBufferSource();
    silent.buffer = ctx.createBuffer(1, 1, ctx.sampleRate);
    silent.connect(ctx.destination);
    silent.onended = () => { silent.disconnect(); };
    silent.start(0); // synchronous: never move this behind a promise/fetch
    soundGestureContext = ctx;
  }
  for (const name of ['success', 'fail']) loadSoundBuffer(name).catch(() => {});
}
// Capture runs before scenario/send/pen handlers and cannot be swallowed by
// descendant handlers. Touchend covers iOS; pointerup and keydown cover other input.
for (const event of ['pointerup', 'touchend', 'click', 'keydown']) {
  document.addEventListener(event, unlockAudio, { capture: true, passive: true });
}

// Stop all sounds when the page is backgrounded so iOS doesn't queue pending
// play() calls and flush them all when the user tabs back in.
document.addEventListener('visibilitychange', () => {
  if (document.hidden) {
    stopAllSounds();
    soundMediaPrimed = false;
    soundGestureContext = null;
    soundMediaPrimer?.pause();
    soundContext?.suspend().catch(() => {});
  } else if (soundContext) {
    // Resume the already-unlocked mixer without replaying hidden-page cues.
    resumeSoundContext(soundContext);
  }
});


const startScreen  = document.getElementById('start-screen');
const terminal     = document.getElementById('terminal');
const output       = document.getElementById('output');
const userInput    = document.getElementById('user-input');
const sendBtn      = document.getElementById('send-btn');
const startBtn      = document.getElementById('start-btn');
let dialogueColorContext = {};
// Apply saved theme immediately — before any rendering
if (localStorage.getItem('ems_theme') === 'light') document.body.classList.add('light-mode');
document.body.classList.toggle('detailed-colors', localStorage.getItem('ems_detailed_colors') !== 'off');

const soundToggleHdr = document.getElementById('sound-toggle-hdr');
const soundToggleBtn = document.getElementById('sound-toggle');
const incidentAssignedSoundToggle = document.getElementById('incident-assigned-sound-toggle');
const reportBtn    = document.getElementById('report-btn');
const skipBtn      = document.getElementById('skip-btn');
const rollbackBtn = document.getElementById('rollback-btn');
let rollbackState = { remaining: 2, available: false, revision: 0 };
let pendingRollback = null;
let rollbackBusy = false;
let controlsLoading = false;
const crewBtn      = document.getElementById('crew-btn');
const tierMsg      = document.getElementById('tier-msg');

const unitNameInput = document.getElementById('cfg-unit-name');
const splashEl     = document.getElementById('splash');
const playerLabel  = document.getElementById('player-label');
const playerSignup = document.getElementById('player-signup');
const playerLogin  = document.getElementById('player-login');
const playerProgress = document.getElementById('player-progress');
const playerLogout = document.getElementById('player-logout');

// ── State ────────────────────────────────────────────────────────────────

let sessionId       = null;
let isClosed        = false;
let waitingDebrief  = false;
let hasPlayedLoading      = false;
let hasPlayedDepart       = false;
let hasAnimatedDeparture  = false;
let shownHospitalBay      = null;
let arrivedAtHospital     = false;   // true after a skip-to-hospital/bay arrives — button becomes END
let currentHospitals      = null;    // {nearest, major} — the two transport destinations this run
let destinationShown      = false;   // guard so the destination binary is presented once per run
let prevBackupStatus  = null;   // tracks last backup status for arrival sound
let firstVitalsPlayed = false;
let soundEnabled      = localStorage.getItem('ems_sound') !== 'off';
let incidentAssignedSoundEnabled = localStorage.getItem('ems_incident_assigned_sound') !== 'off';
let lightMode         = localStorage.getItem('ems_theme') === 'light';
let reportMode        = false;  // true = next send is a report, skips dice
let localTranscript = null;   // built client-side so export never hits the server
let scenarioStartTime = null; // Date.now() when the current scenario started
const blackCloud = window.BlackCloud?.create({ playSound, stopSound,
  preload: name => { if (canPlaySound(name)) loadSoundBuffer(name).catch(() => {}); },
});
let currentPlayer = null;

// No player name, email, scenario ID, or clinical text is sent to analytics.
function trackAnalytics(eventName, parameters) {
  window.EMSAnalytics?.track(eventName, parameters);
}

// ── Input history (↑ / ↓ arrow keys) ───────────────────────────────────

const history = [];
let histIdx   = -1;
let savedLine = '';

function addHistory(msg) {
  if (history[history.length - 1] !== msg) {
    history.push(msg);
    if (history.length > 80) history.shift();
  }
  histIdx   = -1;
  savedLine = '';
}

userInput.addEventListener('keydown', e => {
  if (e.key === 'ArrowUp') {
    e.preventDefault();
    if (!history.length) return;
    if (histIdx === -1) { savedLine = userInput.value; histIdx = history.length - 1; }
    else if (histIdx > 0) histIdx--;
    userInput.value = history[histIdx];
    moveCursorToEnd();
  } else if (e.key === 'ArrowDown') {
    e.preventDefault();
    if (histIdx === -1) return;
    histIdx++;
    userInput.value = histIdx < history.length ? history[histIdx] : savedLine;
    if (histIdx >= history.length) histIdx = -1;
    moveCursorToEnd();
  }
});
userInput.addEventListener('input', () => monitorView.tick());
userInput.addEventListener('blur', () => monitorView.tick());

function moveCursorToEnd() {
  const len = userInput.value.length;
  userInput.setSelectionRange(len, len);
}

// ── Rendering ────────────────────────────────────────────────────────────

function print(text, cls = 'narrative') {
  if (text === '') { appendLine('', 'blank'); return; }
  for (const line of String(text).split('\n')) {
    appendLine(line, line === '' ? 'blank' : cls);
  }
  scrollBottom();
}

function appendLine(text, cls) {
  const el = document.createElement('div');
  el.className = 'line ' + cls;
  if (['narrative', 'dialogue', 'user'].includes(cls)) {
    EMSDialogueColors.render(el, text, dialogueColorContext, cls === 'user');
  } else el.textContent = text;
  output.appendChild(el);
}

function printHr() {
  appendLine('─'.repeat(72), 'hr');
  scrollBottom();
}

// Start-of-run "field briefing" — a styled card in place of the old wall of
// dim system tips, so players actually read how to drive the sim.
function printBriefing() {
  if (!showFieldBriefing()) return;
  const tips = [
    { icon: 'Rx', key: 'rx', label: 'Order care',
      text: 'Use direct actions: <i>“check vitals,” “place an IV,” “give [drug, dose, route].”</i> Put separate actions in separate sentences. Ask for findings you need.' },
    { icon: '✓', key: 'confirm', label: 'Check the detected actions',
      text: 'Review each procedure before confirming. Mark <b>✓</b> only for care you intend now; mark <b>✗</b> for mentions or plans. Edit the message if an action is missing or wrong.' },
    { icon: '))', key: 'radio', label: 'Report completed care',
      text: 'Turn on <b>REPORT</b> before a radio report or handoff. It applies to your next message and prevents new procedure rolls.' },
    { icon: '-&gt;', key: 'route', label: 'Move and finish',
      text: 'Say <i>“load the patient,”</i> then <i>“transport to [hospital].”</i> Use <b>END CALL</b> when finished, then generate your debrief.' },
    { icon: '!!', key: 'stop', label: 'Cancel or retry',
      text: '<b>STOP</b> cancels pending care after the server confirms. If a turn already finished, its result appears. <b>RETRY</b> recovers a dropped response without repeating care.' },
  ];
  const rows = tips.map(t =>
    `<div class="brief-row" data-k="${t.key}">` +
      `<span class="brief-ico">${t.icon}</span>` +
      `<span class="brief-text"><b class="brief-label">${t.label}</b>${t.text}</span>` +
    `</div>`).join('');
  const el = document.createElement('div');
  el.className = 'line briefing';
  el.innerHTML =
    `<div class="brief-card">` +
      `<div class="brief-head">` +
        `<span class="brief-dot"></span>` +
        `<span class="brief-title">FIELD BRIEFING</span>` +
        `<span class="brief-sub">You run the call — talk to your crew and patient in plain English.</span>` +
      `</div>` +
      `<div class="brief-rows">${rows}</div>` +
      `<p class="brief-options-note">In the future, you can hide this briefing in the options menu.</p>` +
    `</div>`;
  output.appendChild(el);
  scrollBottom();
}

// Matches: Name: "dialogue" — speaker name up to 30 chars, colon, space, opening quote
const DIALOGUE_RE = /^[A-Z][A-Za-z\s\-']{0,28}:\s*"/;

function printReply(text) {
  dialogueColorContext = EMSDialogueColors.withSpeakers(text, dialogueColorContext);
  const lines = String(text).split('\n');
  for (const line of lines) {
    let cls = 'narrative';
    if (line.startsWith('DISPATCH:')) cls = 'dispatch';
    else if (DIALOGUE_RE.test(line)) cls = 'dialogue';
    appendLine(line, cls);
  }
  scrollBottom();
}

function printRoll(roll) {
  if (roll?.continued) {
    print(`[Care continued: ${roll.procedure_id.replace(/_/g, ' ')}]`, 'system');
    return;
  }
  if (!roll || roll.no_roll) return;
  const triple = (roll.rolls || [roll]).some(r => r.both_rolls?.length === 3);
  const disSuffix = (roll.target ? ` [${roll.target}]` : '') + (roll.disadvantage ? (triple ? ' (dis · lowest of 3)' : ' (dis)') : '')
    + (roll.shock_sync_missed ? ' (SYNC OFF · AUTOMATIC 1)' : '');
  function fmtRoll(r) {
    if (r.both_rolls && r.both_rolls.length >= 2) {
      return `d20=${r.both_rolls.join('↓')}=${r.roll} vs DC ${r.dc} → ${r.outcome}`;
    }
    return `d20=${r.roll} vs DC ${r.dc} → ${r.outcome}`;
  }
  if (roll.multi_roll) {
    const parts = roll.rolls.map(r => fmtRoll(r));
    print(`[ROLL: ${roll.procedure_id}${disSuffix} — ${parts.join(' | ')}]`, 'roll');
  } else {
    const both = roll.both_rolls;
    const rollStr = (both && both.length >= 2)
      ? `d20=${both.join('↓')}=${roll.roll}`
      : `d20=${roll.roll}`;
    print(`[ROLL: ${roll.procedure_id}${disSuffix} — ${rollStr} vs DC ${roll.dc} → ${roll.outcome}]`, 'roll');
  }
}

let outputScrollFrame = null;
const outputViewport = { height: 0, followsLatest: true };
function scrollBottom() {
  outputViewport.followsLatest = true;
  // A batch of roll results or restored turns needs one layout, not one per
  // printed line/card. Read the final height after all synchronous DOM writes.
  if (outputScrollFrame !== null) return;
  outputScrollFrame = requestAnimationFrame(() => {
    outputScrollFrame = null;
    output.scrollTop = output.scrollHeight;
  });
}

// ── API helpers ──────────────────────────────────────────────────────────

function authHeaders() {
  return { 'Content-Type': 'application/json' };
}

// STOP targets a server operation and waits for its outcome.
let currentOperation = null;
let sendingTurn = false;
let retryTurn = null;

async function apiPost(path, body, signal = null) {
  let res;
  try {
    res = await fetch(path, { method: 'POST', headers: authHeaders(), body: JSON.stringify(body), signal });
  } catch (e) {
    // Browser "Failed to fetch" (server asleep/restarting, connection dropped).
    throw Object.assign(new Error('Connection dropped — check your network and retry.'), { code: 'network_error' });
  }
  let data;
  try {
    data = await res.json();
  } catch {
    throw Object.assign(new Error(`Server returned an unreadable response (HTTP ${res.status}) — please retry.`), { code: 'bad_response' });
  }
  if (!res.ok) throw Object.assign(new Error(data.message || `HTTP ${res.status}`), { code: data.error });
  return data;
}

function newOperationId() {
  if (crypto.randomUUID) return crypto.randomUUID();
  return Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
}

async function apiOperation(path, body, operationId) {
  let resolveStop, rejectStop;
  const stopped = new Promise((resolve, reject) => { resolveStop = resolve; rejectStop = reject; });
  const operation = { id: operationId, sessionId, resolveStop, rejectStop, stopping: false };
  currentOperation = operation;
  try {
    const request = async () => {
      // Retry transport failures with the SAME ID, including procedure choices.
      try { return await apiPost(path, { ...body, operation_id: operationId }); }
      catch (err) {
        if (!['network_error', 'bad_response'].includes(err.code)) throw err;
        return apiPost(path, { ...body, operation_id: operationId });
      }
    };
    return await Promise.race([request(), stopped]);
  } finally {
    if (currentOperation === operation) currentOperation = null;
    // The remaining work may be animations; STOP no longer applies then.
    sendBtn.disabled = true;
  }
}

async function stopCurrentOperation() {
  const operation = currentOperation;
  if (!operation || operation.stopping) return;
  operation.stopping = true;
  sendBtn.textContent = 'STOPPING…';
  try {
    const data = await apiPost(`/api/scenario/${operation.sessionId}/operations/${operation.id}/cancel`, {});
    if (data.status === 'completed') operation.resolveStop(data.result);
    else if (data.status === 'cancelled') operation.rejectStop(Object.assign(new Error('Cancelled. No changes were saved.'), { code: 'operation_cancelled' }));
    else operation.rejectStop(Object.assign(new Error('The operation failed. Please retry.'), { code: 'api_error' }));
  } catch (err) {
    if (currentOperation === operation) {
      operation.stopping = false;
      sendBtn.textContent = 'STOP';
      print(`[Could not confirm cancellation: ${err.message}]`, 'error');
    }
  }
}

async function apiGet(path) {
  const res  = await fetch(path, { headers: authHeaders() });
  const data = await res.json();
  if (!res.ok) throw new Error(data.message || `HTTP ${res.status}`);
  return data;
}

async function apiDelete(path, body) {
  let res;
  try {
    res = await fetch(path, { method: 'DELETE', headers: authHeaders(), body: JSON.stringify(body) });
  } catch {
    throw Object.assign(new Error('Connection dropped — check your network and retry.'), { code: 'network_error' });
  }
  let data;
  try { data = await res.json(); }
  catch { throw Object.assign(new Error(`Server returned an unreadable response (HTTP ${res.status}) — please retry.`), { code: 'bad_response' }); }
  if (!res.ok) throw Object.assign(new Error(data.message || `HTTP ${res.status}`), { code: data.error });
  return data;
}

// ── Lightweight player profiles ─────────────────────────────────────────

const authOverlay = document.getElementById('auth-overlay');
const authForm    = document.getElementById('auth-form');
const authTitle   = document.getElementById('auth-title');
const authCopy    = document.getElementById('auth-copy');
const authName    = document.getElementById('auth-name');
const authPin     = document.getElementById('auth-pin');
const authError   = document.getElementById('auth-error');
const authCancel  = document.getElementById('auth-cancel');
const authSubmit  = document.getElementById('auth-submit');
const progressOverlay = document.getElementById('progress-overlay');
const progressClose = document.getElementById('progress-close');
let authMode = 'signup';

const PLAYER_CATEGORY_LABELS = {
  medical: 'Medical', trauma: 'Trauma', cardiac: 'Cardiac', respiratory: 'Respiratory',
  behavioral: 'Behavioral', neuro: 'Neuro', toxicology: 'Toxicology', arrest: 'Arrest',
  curveballs: 'Curveballs', pediatric: 'Pediatric', doa: 'DOA', ob: 'OB',
};

const detailedColorsToggle = document.getElementById('detailed-colors-toggle');
detailedColorsToggle.checked = document.body.classList.contains('detailed-colors');
detailedColorsToggle.addEventListener('change', () => {
  document.body.classList.toggle('detailed-colors', detailedColorsToggle.checked);
  localStorage.setItem('ems_detailed_colors', detailedColorsToggle.checked ? 'on' : 'off');
});

function updateDialogueColors(data, reset = false) {
  if (reset) dialogueColorContext = {};
  if (data.crew) dialogueColorContext.crew = data.crew;
  if (data.patients) dialogueColorContext.patients = data.patients;
  else if (data.patient) dialogueColorContext.patients = [data.patient];
  // Reclassify existing lines when a second patient's name becomes available.
  for (const line of output.querySelectorAll('.narrative, .dialogue, .user')) {
    EMSDialogueColors.render(line, line.textContent, dialogueColorContext, line.classList.contains('user'));
  }
}

const optionsDialog = document.getElementById('options-dialog');
document.getElementById('options-open').addEventListener('click', () => optionsDialog.showModal());
document.getElementById('options-close').addEventListener('click', () => optionsDialog.close());

// Timed mode is selected for new calls; the session decides whether it applies.
const timedModeToggle = document.getElementById('timed-mode-toggle');
timedModeToggle.checked = localStorage.getItem('ems_timed_mode') === 'on';
timedModeToggle.addEventListener('change', () => {
  localStorage.setItem('ems_timed_mode', timedModeToggle.checked ? 'on' : 'off');
});
const turnTimer = new EMSTimedMode.TurnTimer();
const turnTimerPanel = document.getElementById('turn-timer');
const turnTimerValue = document.getElementById('turn-timer-value');
const turnTimerStatus = document.getElementById('turn-timer-status');
const turnTimerPause = document.getElementById('turn-timer-pause');
let timedModeActive = false;
let timedTurnNumber = 0;
let timerSavedState = '';

function renderTurnTimer() {
  turnTimerPanel.hidden = !timedModeActive;
  if (!timedModeActive) return;
  const elapsed = turnTimer.elapsed();
  const seconds = Math.ceil((EMSTimedMode.TURN_MS - elapsed) / 1000);
  const pressure = EMSTimedMode.penalty(elapsed);
  turnTimerValue.textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  turnTimerPanel.dataset.pressure = pressure.disadvantage ? 'expired' : pressure.dc ? 'warning' : 'normal';
  const state = isClosed ? 'CALL COMPLETE' : turnTimer.held ? 'SENT' : turnTimer.paused ? 'PAUSED' : '';
  const disadvantageLabel = localTranscript?.meta?.difficulty === 'BLACK_CLOUD' ? ' · LOWEST OF 3' : ' · DISADVANTAGE';
  const status = `${state ? state + ' · ' : ''}+${pressure.dc} DC${pressure.disadvantage ? disadvantageLabel : ''}`;
  if (turnTimerStatus.textContent !== status) turnTimerStatus.textContent = status;
  turnTimerPause.textContent = turnTimer.paused ? '▶ RESUME' : 'Ⅱ PAUSE';
  turnTimerPause.setAttribute('aria-label', turnTimer.paused ? 'Resume turn timer' : 'Pause turn timer');
  turnTimerPause.setAttribute('aria-pressed', String(turnTimer.paused));
  turnTimerPause.disabled = turnTimer.held || isClosed || pressure.disadvantage;
  // Save at most once per displayed second, and immediately on pause/send.
  const key = `${timedTurnNumber}:${seconds}:${state}:${turnTimer.paused}`;
  if (key !== timerSavedState && sessionId) {
    timerSavedState = key;
    try { localStorage.setItem(`ems_turn_timer_${sessionId}`, JSON.stringify({ turn: timedTurnNumber, ...turnTimer.snapshot() })); } catch (_) {}
  }
}

function configureTurnTimer(enabled, turn, restore = false) {
  timedModeActive = enabled === true;
  timedTurnNumber = turn;
  turnTimer.reset();
  timerSavedState = '';
  if (timedModeActive && restore) {
    try {
      const saved = JSON.parse(localStorage.getItem(`ems_turn_timer_${sessionId}`));
      if (saved?.turn === turn) turnTimer.restore(saved);
    } catch (_) {}
  }
  if (isClosed) turnTimer.hold();
  renderTurnTimer();
}
turnTimerPause.addEventListener('click', () => {
  if (!timedModeActive || turnTimer.held || isClosed) return;
  turnTimer.togglePause();
  renderTurnTimer();
});
setInterval(() => { if (timedModeActive) renderTurnTimer(); }, 250);

let monitorAutoInterpret = localStorage.getItem('ems_monitor_auto_interpret') !== 'off';
const monitorInterpretToggle = document.getElementById('monitor-interpret-toggle');
monitorInterpretToggle.checked = monitorAutoInterpret;
monitorInterpretToggle.addEventListener('change', () => {
  monitorAutoInterpret = monitorInterpretToggle.checked;
  localStorage.setItem('ems_monitor_auto_interpret', monitorAutoInterpret ? 'on' : 'off');
  ecgViewer.setAutoInterpret(monitorAutoInterpret);
});

const manualShockToggle = document.getElementById('manual-shock-toggle');
manualShockToggle.checked = localStorage.getItem('ems_manual_shock') !== 'off';
manualShockToggle.addEventListener('change', () => {
  localStorage.setItem('ems_manual_shock', manualShockToggle.checked ? 'on' : 'off');
});

const briefingToggle = document.getElementById('briefing-toggle');
const briefingSaveStatus = document.getElementById('briefing-save-status');

function showFieldBriefing() {
  return currentPlayer
    ? currentPlayer.preferences?.showFieldBriefing !== false
    : localStorage.getItem('ems_guest_briefing') !== 'off';
}

function renderBriefingPreference() {
  briefingToggle.checked = showFieldBriefing();
  briefingSaveStatus.textContent = currentPlayer ? 'Saved to your player account.' : 'Saved on this device for guests.';
}

briefingToggle.addEventListener('change', async () => {
  const enabled = briefingToggle.checked;
  if (!currentPlayer) {
    localStorage.setItem('ems_guest_briefing', enabled ? 'on' : 'off');
    renderBriefingPreference();
    return;
  }
  const playerId = currentPlayer.id;
  briefingToggle.disabled = true;
  briefingSaveStatus.textContent = 'Saving…';
  try {
    const data = await apiPost('/api/auth/preferences', { showFieldBriefing: enabled });
    if (currentPlayer?.id === playerId) currentPlayer.preferences = data.player.preferences;
    renderBriefingPreference();
  } catch (err) {
    briefingToggle.checked = showFieldBriefing();
    briefingSaveStatus.textContent = err.message;
  } finally {
    briefingToggle.disabled = false;
  }
});
renderBriefingPreference();

function renderPlayer() {
  renderBriefingPreference();
  window.EMSTutorial?.renderPreference();
  if (!playerLabel) return;
  if (currentPlayer) {
    const started = currentPlayer.stats?.scenariosStarted || 0;
    const completed = currentPlayer.stats?.scenariosCompleted || 0;
    playerLabel.textContent = `PLAYER: ${currentPlayer.displayName} · ${started} STARTED · ${completed} COMPLETED · ${currentPlayer.stats?.xp || 0} XP`;
    playerLabel.classList.add('signed-in');
    playerSignup.hidden = true;
    playerLogin.hidden = true;
    playerProgress.hidden = false;
    playerLogout.hidden = false;
  } else {
    playerLabel.textContent = `PLAYING AS GUEST · ${guestProgressStats().xp} XP · PROGRESS SAVED ON THIS DEVICE`;
    playerLabel.classList.remove('signed-in');
    playerSignup.hidden = false;
    playerLogin.hidden = false;
    playerProgress.hidden = false;
    playerLogout.hidden = true;
  }
  window.EMSCosmetics?.refresh();
}

async function refreshPlayer() {
  try {
    const data = await apiGet('/api/auth/me');
    currentPlayer = data.player || null;
  } catch {
    currentPlayer = null;
  }
  renderPlayer();
}

function showAuth(mode) {
  authMode = mode;
  authTitle.textContent = mode === 'signup' ? 'CREATE PLAYER' : 'PLAYER LOG IN';
  authCopy.textContent = mode === 'signup'
    ? 'Choose a name and a 4–8 digit PIN. No email or personal information needed.'
    : 'Enter the player name and PIN you used before.';
  authSubmit.textContent = mode === 'signup' ? 'CREATE' : 'LOG IN';
  authPin.autocomplete = mode === 'signup' ? 'new-password' : 'current-password';
  authName.value = '';
  authPin.value = '';
  authError.textContent = '';
  authOverlay.hidden = false;
  authName.focus();
}

function hideAuth() {
  authOverlay.hidden = true;
  authError.textContent = '';
}

function guestProgressLedger() {
  try {
    const data = JSON.parse(localStorage.getItem('ems_guest_progress') || '{}');
    return data && typeof data === 'object' && !Array.isArray(data) ? data : {};
  } catch { return {}; }
}

function recordGuestProgress(callId, patch) {
  if (!callId) return;
  const ledger = guestProgressLedger();
  const previous = ledger[callId] || {};
  ledger[callId] = { ...previous, ...patch, gloveboxXP: Math.max(previous.gloveboxXP || 0, patch.gloveboxXP || 0) };
  try { localStorage.setItem('ems_guest_progress', JSON.stringify(ledger)); } catch { /* private browsing can disable storage */ }
  renderPlayer();
}

function guestProgressStats() {
  const calls = Object.values(guestProgressLedger()).filter(call => call && typeof call === 'object');
  const completed = calls.filter(call => call.completed);
  const counts = {};
  completed.forEach(call => { if (call.category) counts[call.category] = (counts[call.category] || 0) + 1; });
  return {
    xp: calls.reduce((sum, call) => sum + (Number(call.gloveboxXP) || 0) + (call.completed ? Number(call.completionXP) || 0 : 0), 0),
    scenariosCompleted: completed.length,
    debriefsGenerated: calls.filter(call => call.debrief).length,
    categoryCompletions: counts,
    recentCategories: completed.map(call => call.category).filter(Boolean).slice(-5),
    itemsRecovered: calls.reduce((sum, call) => sum + (call.pocket || 0), 0),
    itemsDiscarded: calls.reduce((sum, call) => sum + (call.trash || 0), 0),
  };
}

function renderProgress() {
  const stats = currentPlayer?.stats || guestProgressStats();
  document.getElementById('progress-xp').textContent = stats.xp || 0;
  document.getElementById('progress-sorted').textContent = `${stats.itemsRecovered || 0} items recovered · ${stats.itemsDiscarded || 0} pieces of trash removed`;
  document.getElementById('progress-storage').textContent = currentPlayer ? 'Saved to your player account.' : 'Guest progress is saved on this device.';
  const counts = stats.categoryCompletions || {};
  const coverage = Object.keys(PLAYER_CATEGORY_LABELS).filter(category => (counts[category] || 0) > 0).length;
  document.getElementById('progress-completed').textContent = stats.scenariosCompleted || 0;
  document.getElementById('progress-coverage').textContent = `${coverage}/${Object.keys(PLAYER_CATEGORY_LABELS).length}`;
  document.getElementById('progress-debriefs').textContent = stats.debriefsGenerated || 0;
  document.getElementById('progress-categories').innerHTML = Object.entries(PLAYER_CATEGORY_LABELS)
    .map(([category, label]) => {
      const count = counts[category] || 0;
      return `<div class="progress-category${count ? ' seen' : ''}"><span>${label}</span><b>${count}</b></div>`;
    }).join('');
  const recent = (stats.recentCategories || []).slice().reverse().map(category => PLAYER_CATEGORY_LABELS[category] || category);
  document.getElementById('progress-recent').textContent = recent.length
    ? `RECENT: ${recent.join(' · ')}`
    : 'RECENT: Complete a call to begin your history.';
}

function showProgress() {
  renderProgress();
  progressOverlay.hidden = false;
  progressClose.focus();
}

function hideProgress() {
  progressOverlay.hidden = true;
}

if (playerSignup) playerSignup.addEventListener('click', () => showAuth('signup'));
if (playerLogin) playerLogin.addEventListener('click', () => showAuth('login'));
if (playerProgress) playerProgress.addEventListener('click', showProgress);
if (authCancel) authCancel.addEventListener('click', hideAuth);
document.getElementById('auth-close').addEventListener('click', hideAuth);
if (progressClose) progressClose.addEventListener('click', hideProgress);
if (authOverlay) authOverlay.addEventListener('click', event => {
  if (event.target === authOverlay) hideAuth();
});
if (progressOverlay) progressOverlay.addEventListener('click', event => {
  if (event.target === progressOverlay) hideProgress();
});
document.addEventListener('keydown', event => {
  if (document.getElementById('cosmetics-dialog').open) return;
  if (event.key === 'Escape' && authOverlay && !authOverlay.hidden) hideAuth();
  if (event.key === 'Escape' && progressOverlay && !progressOverlay.hidden) hideProgress();
});

if (authForm) authForm.addEventListener('submit', async event => {
  event.preventDefault();
  authError.textContent = '';
  authSubmit.disabled = true;
  authSubmit.textContent = authMode === 'signup' ? 'CREATING…' : 'LOGGING IN…';
  try {
    const data = await apiPost(`/api/auth/${authMode}`, {
      displayName: authName.value,
      pin: authPin.value,
    });
    currentPlayer = data.player;
    renderPlayer();
    hideAuth();
  } catch (err) {
    authError.textContent = err.message;
    authPin.value = '';
    authPin.focus();
  } finally {
    authSubmit.disabled = false;
    authSubmit.textContent = authMode === 'signup' ? 'CREATE' : 'LOG IN';
  }
});

if (playerLogout) playerLogout.addEventListener('click', async () => {
  playerLogout.disabled = true;
  try { await apiPost('/api/auth/logout', {}); } catch (_) {}
  currentPlayer = null;
  renderPlayer();
  playerLogout.disabled = false;
});


// ── Unit name (custom medic identifier) ──────────────────────────────────────

const DEFAULT_UNIT_NAME = 'Medic 1';
const savedUnit = localStorage.getItem('ems_unit_name');
if (savedUnit) unitNameInput.value = savedUnit;

// Persist on every change so the user never has to retype
unitNameInput.addEventListener('input', () => {
  const v = unitNameInput.value.trim();
  if (v) localStorage.setItem('ems_unit_name', v);
  else localStorage.removeItem('ems_unit_name');
});

function getUnitName() {
  return (unitNameInput.value.trim() || DEFAULT_UNIT_NAME);
}

// -- Partner selection -------------------------------------------------------
const partnerSelect  = document.getElementById('cfg-partner');
const providerSelect = document.getElementById('cfg-provider');

const ALS_PARTNERS = [
  'Marcus Webb', 'Destiny Okafor', 'Ray Kowalski', 'Priya Nair', 'Darnell Hughes',
  'Brianna Solis', 'Tyler Beaumont', 'Amara Diallo', 'Jorge Medina', 'Quinn Abernathy'
];
const BLS_PARTNERS = [
  'Danny Kowalczyk', 'Keisha Tremblay', 'Walt Garside', 'Fatima Al-Rashid', 'Bo Hendricks'
];

function rebuildPartnerOptions(providerLevel) {
  const saved = partnerSelect.value;
  const list = providerLevel === 'BLS' ? BLS_PARTNERS : [...ALS_PARTNERS, ...BLS_PARTNERS];
  // Clear all options except Random
  while (partnerSelect.options.length > 1) partnerSelect.remove(1);
  list.forEach(name => {
    const opt = document.createElement('option');
    opt.value = name;
    opt.textContent = name;
    partnerSelect.appendChild(opt);
  });
  for (const partner of InstructorUI.roster()) {
    partnerSelect.appendChild(new Option(`${partner.name} (custom)`, `custom:${partner.id}`));
  }
  // Restore catalog or saved custom selection.
  if ([...partnerSelect.options].some(option => option.value === saved)) partnerSelect.value = saved;
  else partnerSelect.value = '';
}

rebuildPartnerOptions(providerSelect.value);
const savedPartner = localStorage.getItem('ems_partner');
if (savedPartner && [...partnerSelect.options].some(o => o.value === savedPartner)) partnerSelect.value = savedPartner;
window.addEventListener('partner-roster-change', () => {
  rebuildPartnerOptions(providerSelect.value);
  partnerSelect.dispatchEvent(new Event('change'));
});

providerSelect.addEventListener('change', () => {
  rebuildPartnerOptions(providerSelect.value);
  rebuildCaptainOptions(providerSelect.value);
});

partnerSelect.addEventListener('change', () => {
  const v = partnerSelect.value;
  if (v) localStorage.setItem('ems_partner', v);
  else localStorage.removeItem('ems_partner');
});

// -- Captain selection -------------------------------------------------------
const captainSelect = document.getElementById('cfg-captain');

const ALS_CAPTAINS = [
  'Captain Sandra Okonkwo', 'Captain Frank Delucci',
  'Captain Yolanda Ferris', 'Captain Dennis Holt'
];
const BLS_CAPTAINS = [
  'Captain Ruth Callahan', 'Captain Gord Beaulieu'
];

function rebuildCaptainOptions(providerLevel) {
  const saved = captainSelect.value;
  const list = providerLevel === 'BLS' ? BLS_CAPTAINS : [...ALS_CAPTAINS, ...BLS_CAPTAINS];
  while (captainSelect.options.length > 1) captainSelect.remove(1);
  list.forEach(name => {
    const opt = document.createElement('option');
    opt.value = name;
    opt.textContent = name;
    captainSelect.appendChild(opt);
  });
  for (const captain of InstructorUI.captainRoster()) {
    captainSelect.appendChild(new Option(`${captain.name} (custom)`, `custom:${captain.id}`));
  }
  if ([...captainSelect.options].some(o => o.value === saved)) captainSelect.value = saved;
  else captainSelect.value = '';
}

rebuildCaptainOptions(providerSelect.value);
const savedCaptain = localStorage.getItem('ems_captain');
if (savedCaptain && [...captainSelect.options].some(o => o.value === savedCaptain)) captainSelect.value = savedCaptain;
window.addEventListener('captain-roster-change', () => {
  rebuildCaptainOptions(providerSelect.value);
  captainSelect.dispatchEvent(new Event('change'));
});

captainSelect.addEventListener('change', () => {
  const v = captainSelect.value;
  if (v) localStorage.setItem('ems_captain', v);
  else localStorage.removeItem('ems_captain');
});

// -- Tile descriptions -------------------------------------------------------
const TILE_DESCS = {
  difficulty: {
    'EASY':        "Procedures succeed automatically. No equipment failure.",
    'NORMAL':      "Challenging but realistic. Optimized experience.",
    'HARD':        "Very challenging but still realistic.",
    'BLACK_CLOUD': "Every call is your worst. Experimental, not to be taken seriously.",
  },
  provider: {
    'ALS': "Paramedic care. Customize your protocol checklist below.",
    'BLS': "EMT care. Choose local additions in My Protocols.",
  },
  region: {
    'SUBURBAN':                "Mixed career/volunteer. ~12 min to hospital.",
    'URBAN_DENSE':             "Chicago, NYC. High volume, fast ALS, protocol-driven.",
    'URBAN_SPRAWL':            "Houston, Phoenix. Longer transport.",
    'RURAL_TEMPERATE':         "Rural PA/Ontario. Long transport. Often BLS only.",
    'RURAL_REMOTE':            "Northern Alberta, Montana. Air medical. 60-120 min out.",
    'NORTHERN_URBAN':          "Winnipeg, Anchorage. Urban resources. Extreme cold.",
    'TROPICAL_ISLAND':         "Hawaii, Caribbean. Heat, humidity. Inter-island transport.",
    'CALIFORNIA_Urban':        "LA, SF. Skill restrictions in My Protocols.",
    'INTERNATIONAL_DEVELOPING':"Rural Mexico/Central America. Resource-limited. Improvise.",
  },
  partner: {
    '':                "Drawn at random from the full roster.",
    'Marcus Webb':     "19-year medic. Technically flawless, completely checked out.",
    'Destiny Okafor':  "Second-year. Loves the job, reads journals for fun.",
    'Ray Kowalski':    "Eight years in. Competent and opinionated. Will argue.",
    'Priya Nair':      "Six months out. Eager, undertrained, confidently wrong.",
    'Darnell Hughes':  "Former 68-W. Calm under pressure. Expects competence.",
    'Brianna Solis':   "Twelve years in, three from retirement. Functional, disengaged.",
    'Tyler Beaumont':  "Mediocre skills, bad attitude. Does the minimum. Argues.",
    'Amara Diallo':    "Flight medic on ground rotation. Hard to be below.",
    'Jorge Medina':    "Clinically average, socially exceptional. Great with families.",
    'Quinn Abernathy': "Seven years. Reliable average. No opinions, no surprises.",
    'Danny Kowalczyk': "Eight-year EMT-B. Knows his scope cold. No apologies.",
    'Keisha Tremblay':  "Two years in, paramedic school nights. Occasionally oversteps.",
    'Walt Garside':    "Sixteen years. Fully checked out. Slow. Minimum effort.",
    'Fatima Al-Rashid':"Five years. Steady, drama-free. Speaks three languages.",
    'Bo Hendricks':    "Three years in, thinks he's the best. Argues corrections.",
  },
  captain: {
    '':                       "Drawn at random from the full roster.",
    'Captain Sandra Okonkwo': "24-year veteran. Hands-off, backs her crew publicly.",
    'Captain Frank Delucci':  "Old school. Thinks medicine peaked in 2003.",
    'Captain Yolanda Ferris': "Former flight medic. High standards, direct feedback.",
    'Captain Dennis Holt':    "Well-meaning, clinically dangerous. Never realizes it.",
    'Captain Ruth Callahan':  "22-year rural supervisor. Knows every road and family.",
    'Captain Gord Beaulieu':  "Volunteer captain, farmer by trade. Skeptical of everything.",
  },
};

function updateTileDesc(id, value) {
  const el = document.getElementById('desc-' + id);
  if (!el) return;
  if (id === 'partner') {
    const custom = InstructorUI.rosterPartner(value);
    if (custom) { el.textContent = custom.description; return; }
  }
  if (id === 'captain') {
    const custom = InstructorUI.rosterCaptain(value);
    if (custom) { el.textContent = custom.description; return; }
  }
  const map = TILE_DESCS[id];
  el.textContent = map ? (map[value] ?? '') : '';
}

// Wire desc updates to all config selects
document.getElementById('cfg-difficulty').addEventListener('change', e => updateTileDesc('difficulty', e.target.value));
document.getElementById('cfg-region').addEventListener('change', e => updateTileDesc('region', e.target.value));
// Provider change: update provider desc + re-sync partner/captain descs after their lists rebuild
providerSelect.addEventListener('change', () => {
  updateTileDesc('provider', providerSelect.value);
  // rebuildPartner/CaptainOptions already fired in the earlier listener; re-read current values
  updateTileDesc('partner', partnerSelect.value);
  updateTileDesc('captain', captainSelect.value);
});
partnerSelect.addEventListener('change', () => updateTileDesc('partner', partnerSelect.value));
captainSelect.addEventListener('change', () => updateTileDesc('captain', captainSelect.value));

// Initial descriptions on page load
updateTileDesc('difficulty', document.getElementById('cfg-difficulty').value);
updateTileDesc('provider', providerSelect.value);
updateTileDesc('region', document.getElementById('cfg-region').value);
updateTileDesc('partner', partnerSelect.value);
updateTileDesc('captain', captainSelect.value);

// ── Splash text (Minecraft-style, random per page load) ─────────────────────

if (splashEl && typeof getRandomSplash === 'function') {
  splashEl.textContent = getRandomSplash();
}

// ── Sound toggle ─────────────────────────────────────��────────────────────
// ── Report mode toggle ──────────────────────────────────────────────────────
function updateReportBtn() {
  const label = reportBtn.querySelector('span');
  if (reportMode) {
    label.textContent = '● REPORTING';
    reportBtn.classList.add('report-active');
    reportBtn.setAttribute('aria-pressed', 'true');
    document.getElementById('input-row').classList.add('report-mode');
    userInput.placeholder = 'Give your radio report or handoff...';
  } else {
    label.textContent = 'REPORT';
    reportBtn.classList.remove('report-active');
    reportBtn.setAttribute('aria-pressed', 'false');
    document.getElementById('input-row').classList.remove('report-mode');
    userInput.placeholder = 'Type your action or order...';
  }
}
reportBtn.addEventListener('click', () => {
  reportMode = !reportMode;
  updateReportBtn();
  // The next keystroke belongs to the report, not the toggle button.
  focusActionInput(true);
});
updateReportBtn();

function updateSoundToggle() {
  soundToggleBtn.checked = soundEnabled;
  soundToggleHdr.classList.toggle('sound-off', !soundEnabled);
  soundToggleHdr.setAttribute('aria-pressed', String(soundEnabled));
  soundToggleHdr.title = soundEnabled ? 'Mute sound' : 'Enable sound';
}
function toggleSound(fromHeader = false) {
  unlockAudio();
  const next = !soundEnabled;
  if (!next) {
    stopAllSounds();
    // The header gives one final radio click as confirmation before muting.
    if (fromHeader) playSound('radio');
  }
  soundEnabled = next;
  localStorage.setItem('ems_sound', soundEnabled ? 'on' : 'off');
  updateSoundToggle();
  if (soundEnabled) playSound('radio');
}
soundToggleBtn.addEventListener('change', () => toggleSound());
soundToggleHdr.addEventListener('click', () => toggleSound(true));
updateSoundToggle();

incidentAssignedSoundToggle.checked = incidentAssignedSoundEnabled;
incidentAssignedSoundToggle.addEventListener('change', () => {
  incidentAssignedSoundEnabled = incidentAssignedSoundToggle.checked;
  localStorage.setItem('ems_incident_assigned_sound', incidentAssignedSoundEnabled ? 'on' : 'off');
  if (!incidentAssignedSoundEnabled) {
    for (const name of INCIDENT_ASSIGNED_SOUNDS) stopSound(name);
  }
});

// ── Theme (light / dark) toggle ──────────────────────────────────────────
const themeToggleHdr   = document.getElementById('theme-toggle-hdr');
const themeToggleStart = document.getElementById('theme-toggle-start');

function applyTheme() {
  const isLight = document.body.classList.contains('light-mode');
  if (themeToggleStart) themeToggleStart.checked = isLight;
  if (themeToggleHdr) themeToggleHdr.setAttribute('aria-label', isLight ? 'Switch to dark mode' : 'Switch to light mode');
  if (themeToggleHdr) themeToggleHdr.title = isLight ? 'Switch to dark mode' : 'Switch to light mode';
}

function toggleTheme() {
  lightMode = !lightMode;
  document.body.classList.toggle('light-mode', lightMode);
  localStorage.setItem('ems_theme', lightMode ? 'light' : 'dark');
  applyTheme();
}

if (themeToggleHdr)   themeToggleHdr.addEventListener('click',   toggleTheme);
if (themeToggleStart) themeToggleStart.addEventListener('change', toggleTheme);
applyTheme();

const initialPlayerReady = refreshPlayer();
checkResume();

// ── Start scenario ────────────────────────────────────────────────────────

startBtn.addEventListener('click', () => window.EMSTutorial.offer());

async function startScenario(replayOf = null) {
  replayOf = typeof replayOf === 'string' ? replayOf : null;
  const difficulty    = document.getElementById('cfg-difficulty').value;
  const provider_level = document.getElementById('cfg-provider').value;
  const region_id     = document.getElementById('cfg-region').value;
  const categoryEl    = document.getElementById('cfg-category');
  const category      = categoryEl ? (categoryEl.value || null) : null; // '' = Random
  const unit_name     = getUnitName();

  startBtn.disabled = true;
  startBtn.textContent = 'CONNECTING...';

  try {
    const rosterPartner = replayOf ? null : InstructorUI.rosterPartner(partnerSelect.value);
    const partner_name = partnerSelect.value.startsWith('custom:') ? null : (partnerSelect.value || null);
    const rosterCaptain = replayOf ? null : InstructorUI.rosterCaptain(captainSelect.value);
    const captain_name = captainSelect.value.startsWith('custom:') ? null : (captainSelect.value || null);
    const instructorRequest = replayOf ? {} : InstructorUI.request();
    const data = await apiPost('/api/scenario/new', { ...instructorRequest, ...(rosterPartner ? { custom_partner: rosterPartner } : {}), ...(rosterCaptain ? { custom_captain: rosterCaptain } : {}), difficulty, provider_level, region_id, timed_mode: timedModeToggle.checked, protocols: ProtocolMenu.selection(), unit_name, partner_name, captain_name, category, ...(replayOf ? { replay_of: replayOf } : {}) });

    if (!replayOf) InstructorUI.started();
    if (currentPlayer?.stats) currentPlayer.stats.scenariosStarted += 1;

    trackAnalytics('scenario_started', {
      difficulty: data.difficulty,
      provider_level: data.provider_level,
      region: data.region,
      category: data.category,
      replay: Boolean(data.replay_of),
    });

    resetToStart(false);
    resetVitals();
    sessionId      = data.session_id;
    rollbackState = data.rollback || { remaining: 2, available: false, revision: 0 };
    isClosed       = false;
    waitingDebrief = false;
    currentHospitals = data.hospitals || null;
    destinationShown = false;
    localTranscript = {
      meta: {
        instructor_mode: !!data.instructor_mode, hide_debrief: !!data.hide_debrief,
        scenario_id:    data.scenario_id,
        category:       data.category,
        difficulty:     data.difficulty,
        provider_level: data.provider_level,
        region:         data.region,
        patient:        data.patient || null,
      },
      turns: [{ user: 'begin', assistant: data.reply, scene_minute: data.scene_minute ?? null, rolls: data.rolls || [], vitals: data.vitals || null }],
      debriefText: null,
      patientOutcome: null,
      learningReview: null,
    };
    output.innerHTML = '';
    updateDialogueColors(data, true);

    skipBtn.disabled = false;
    updateSkipBtn();

    scenarioStartTime = Date.now(); // for vitals staleness

    // Switch to terminal
    startScreen.style.display = 'none';
    terminal.style.display    = 'flex';
    adjustForViewport();

    playSound(getDispatchSound(data.region));
    print(`Scenario ID: ${data.scenario_id}`, 'system');
    if (data.replay_of) print('Practice retry — same saved setup. Narration and procedure outcomes may vary.', 'system');
    await initialPlayerReady;
    printBriefing();
    printHr();
    // Show dispatch flash before the text appears
    if (/DISPATCH:/i.test(data.reply)) await animateDispatch();
    printReply(data.reply);
    printHr();
    for (const r of (data.rolls || [])) printRoll(r);

    notebookPatients = [];
    notebookPatientId = null;
    patientDemoSource = data.demo_source || null;
    secondPatientConfirmed = !!data.second_patient;

    // Crew card pops at scenario start. The captain is an off-scene supervisor
    // at T+0 (Rule 18) — the model's [CREW_STATUS:] tag below overrides this
    // default when backup is already on scene.
    if (data.crew) {
      populateCrewPanel(data.crew);
      applyCrewStatus({
        partner: 'on_scene',
        captain: 'not_on_scene',
      });
    }

    // Initial vitals (likely empty/sparse until equipment is placed)
    if (typeof data.scene_minute === 'number') {
      currentSceneMinute = data.scene_minute;
      monitorSceneMinute = data.scene_minute;
    }
    applyPatientFocus(data.patient_focus, data.multi_patient);
    applyVitals(data.vitals || null);
    ecgViewer.update(data.twelve_leads || []);
    applyBackupStatus(data.backup || { status: 'not_called', eta: null });
    if (data.crewStatus) applyCrewStatus(data.crewStatus);
    patientDemoSource = data.demo_source || patientDemoSource;
    secondPatientConfirmed = secondPatientConfirmed || !!data.second_patient;
    applyPatientRecords(data.patients, localTranscript?.meta?.patient, patientDemoSource);

    setLoading(false);
    configureTurnTimer(data.timed_mode, localTranscript.turns.length);
    focusActionInput();
    return true;

  } catch (err) {
    startBtn.disabled = false;
    startBtn.textContent = 'BEGIN SCENARIO';
    if (tierMsg) tierMsg.textContent = `Error: ${err.message}`;
    if (replayOf) print(`Practice retry failed: ${err.message}`, 'error');
    return false;
  }
}

// ── Send turn ────────────────────────────────────────────────────────────

// Play shocks after other procedures, with defibrillation last if both are ordered.
function orderRollsForPlayback(rolls) {
  const priority = { cardioversion: 1, defibrillation: 2 };
  return [...rolls].sort((a, b) => (priority[a.procedure_id] ?? 0) - (priority[b.procedure_id] ?? 0));
}

async function playTurnRolls(rolls, { manualShock = false } = {}) {
  const shockStates = new Map();
  for (const r of orderRollsForPlayback(rolls)) {
    if (r.no_roll) {
      if (r.procedure_id === 'medication_push') await animateMedicationAdministration(r);
      continue;
    }
    const procSound = getProcedureSound(r.procedure_id, r.outcome);
    console.log('[roll]', r.procedure_id, r.outcome, '→ sound:', procSound);
    // Dice own outcome feedback; every procedure scene owns its physical cue.
    // Shocks roll visibly before the charging and discharge scene.
    if (DEFIB_PROCS.has(r.procedure_id)) {
      await animateDiceRoll(r.procedure_id, r.roll, r.dc, r.outcome, r.target);
      const sync = await animateDefib(r.procedure_id, r.outcome, { manual: manualShock });
      if (sync === null) throw Object.assign(new Error('Shock cancelled.'), { code: 'operation_cancelled' });
      shockStates.set(r, sync);
      continue;
    }
    const dc = Array.isArray(r.dc) ? r.dc[0] : r.dc;
    if (r.multi_roll) await waitForSound(playSound(getOutcomeSound(r.outcome)));
    else await animateDiceRoll(r.procedure_id, r.roll, dc, r.outcome, r.target);
    if (procSound && !hasProcedureAnimationSound(r.procedure_id)) playSound(procSound);
    if (SCALPEL_PROCS.has(r.procedure_id)) await animateScalpel(r.procedure_id, r.outcome);
    if (r.procedure_id === 'nasopharyngeal_airway') await animateProcedureScene('npa', r.procedure_id, r.outcome);
    if (OBSTRUCTION_PROCS.has(r.procedure_id)) await animateProcedureScene('obstruction', r.procedure_id, r.outcome);
    if (LARYNGOSCOPE_PROCS.has(r.procedure_id)) await animateLaryngoscope(r.procedure_id, r.outcome);
    if (THUMP_PROCS.has(r.procedure_id)) await animateThorsHammer(r.outcome);
    if (r.procedure_id === 'io_access') await animateDrill(r.outcome);
    if (r.procedure_id === 'cpr') await animateCPR(r.outcome);
    if (['packing', 'dressing'].includes(r.hemorrhage_method) && r.procedure_id === 'bleeding_control') {
      await animateTraumaScene(r.hemorrhage_method, r);
    } else if (['bleeding_control', 'tourniquet', 'chest_seal', 'pacing'].includes(r.procedure_id)) {
      await animateProcedureScene(r.procedure_id, r.procedure_id, r.outcome);
    }
    if (r.procedure_id === 'vacuum_mattress') await animateVacuumMattress(r);
    if (r.procedure_id === 'splinting') await animateTraumaScene('splint', r);
    if (r.procedure_id === 'sling_and_swathe') await animateTraumaScene('sling', r);
    if (r.procedure_id === 'pelvic_binder') await animateTraumaScene('binder', r);
    if (r.procedure_id === 'spinal_motion_restriction' && r.trauma_variant === 'collar') await animateTraumaScene('collar', r);
    if (r.procedure_id === 'bvm') await animateBVM(r.outcome);
    if (['cpap', 'bipap'].includes(r.procedure_id)) await animateNIV(r);
    if (r.procedure_id === 'oxygen') await animateRouteMedication('oxygen', r.outcome, 3200);
    if (r.procedure_id === 'lucas') await animateLUCAS(r.outcome);
    if (r.procedure_id === 'suction') await animateSuction(r.outcome);
    if (r.procedure_id === 'supraglottic_airway') await animateSGA(r.outcome);
    if (r.procedure_id === 'peripheral_iv') await animateIV(r.outcome);
    if (ECG_PROCS.has(r.procedure_id)) await animateTwelveLead(r.outcome, r.procedure_id);
    if (r.procedure_id === 'oropharyngeal_airway') await animateOPA(r.outcome);
    if (r.procedure_id === 'needle_decompression') await animateNCD(r.outcome, 'needle_decompression');
    if (r.procedure_id === 'needle_cricothyrotomy') await animateNCD(r.outcome, 'needle_cricothyrotomy');
    if (r.procedure_id === 'medication_push') {
      await animateMedicationAdministration(r);
    }
  }
  // The server expects SYNC states in the original order, independent of playback.
  return rolls.filter(r => shockStates.has(r)).map(r => shockStates.get(r));
}

async function sendTurn(msg, opts = {}) {
  if (window.EMSTutorial?.active) return window.EMSTutorial.send(msg, opts);
  if (!sessionId || sendingTurn || rollbackBusy || pendingRollback || document.getElementById('proc-confirm')) return;
  if (retryTurn) { msg = retryTurn.msg; opts = retryTurn.opts; }
  sendingTurn = true;
  const timedElapsedMs = timedModeActive ? (opts.timedElapsedMs ?? turnTimer.elapsed()) : undefined;
  if (timedModeActive) { turnTimer.hold(timedElapsedMs); renderTurnTimer(); }
  let awaitingConfirmation = false;
  let completed = false;
  const operationId = opts.operationId || newOperationId();
  const skipMode = opts.skipMode || null;
  const isReport = opts.isReport !== undefined ? opts.isReport : (reportMode && !skipMode);
  const ecgInk=opts.ecgInk||window.EMSCosmetics?.ink()||'#283a57';
  const manualShock = opts.manualShock ?? (document.getElementById('manual-shock-toggle')?.checked !== false);
  const retryOpts = { ...opts, ecgInk, isReport, operationId, manualShock, timedElapsedMs, resend: true };

  if (!opts.resend) {
    addHistory(msg);
    print(`> ${msg}`, 'user');
  }
  setLoading(true);
  showLoadingDots();

  try {
    // A time-skip is never also a radio report. On a confirm-resend the report
    // toggle was already consumed — reuse the value captured the first time.
    if (reportMode) { reportMode = false; updateReportBtn(); }
    const path = `/api/scenario/${sessionId}/turn`;
    const body = {
      message: msg,
      ...(timedModeActive ? { timed_elapsed_ms: timedElapsedMs } : {}),
      ecg_ink:ecgInk,
      report_mode: isReport,
      skip_mode: skipMode,
      proc_allow: opts.procAllow || [],
      proc_deny: opts.procDeny || [],
      procs_resolved: !!opts.resolved,
      // A prepared roll set plays once before the shock state is submitted.
      shock_interactive: true,
    };
    if (opts.shockSync) body.shock_sync = opts.shockSync;
    let data = await apiOperation(path, body, operationId);
    retryTurn = null;

    // Ambiguous wording — the server wants a ✓/✗ on each uncertain procedure
    // before running the turn. Nothing has happened yet (no roll, no clock).
    if (data.needs_confirmation) {
      hideLoadingDots();
      setLoading(false);
      awaitingConfirmation = true;
      showProcConfirm(msg, { skipMode, isReport, ecgInk, timedElapsedMs }, data.needs_confirmation);
      return;
    }
    if (data.needs_shock) {
      hideLoadingDots();
      const prepared = data.needs_shock;
      window._isMoving = prepared.moving;
      configureAirwayPatient(window.TransportPatient?.patientFor(prepared, {
        patients: notebookPatients,
        patient_focus: { id: focusedPatientId },
        patient: localTranscript?.meta?.patient,
      }));
      body.shock_sync = await playTurnRolls(prepared.rolls, { manualShock });
      // A dropped response must retry the discharge that already happened.
      retryOpts.shockSync = body.shock_sync;
      showLoadingDots();
      data = await apiOperation(path, body, operationId);
    }

    rollbackState = data.rollback || rollbackState;
    configureAirwayPatient(window.TransportPatient?.patientFor(data, {
      patients: notebookPatients,
      patient_focus: { id: focusedPatientId },
      patient: localTranscript?.meta?.patient,
    }));
    const playbackRolls = orderRollsForPlayback(data.rolls || []);
    if (!body.shock_sync) await playTurnRolls(data.rolls || []);
    for (const r of playbackRolls) printRoll(r);
    printHr();

    if (data.catastrophe) await blackCloud?.reveal(sessionId, data.catastrophe);

    // Contextual animations — server signals exactly when these events occur
    if (!hasPlayedLoading && data.loading) {
      hasPlayedLoading = true;
      const _isALS = localTranscript?.meta?.provider_level !== 'BLS';
      playSound(_isALS ? 'sfx_loading_als' : 'sfx_loading_bls');
      await animateLoading(window.TransportPatient?.patientFor(data, {
        patients: notebookPatients,
        patient_focus: { id: focusedPatientId },
        patient: localTranscript?.meta?.patient,
      }));
    }
    if (!hasAnimatedDeparture && data.departing) {
      hasAnimatedDeparture = hasPlayedDepart = true;
      window._isMoving = true; // ambulance en route — CPR sound switches
      lockDestinationPanel(data.transport_dest);  // unit is rolling — the choice is made
      playSound('sfx_depart');
      await animateDepart();
    }
    // A terminal skip and ordinary driving both use the server's hospital phase.
    applyAuthoritativeTransportState(data);
    renderTransportStatus(data.transport);
    const bay = hospitalBay(data.transport);
    const newBay = bay && bay !== shownHospitalBay;
    shownHospitalBay = bay;
    if (newBay) await animateArrival(data.transport.phase);
    // Relabel the skip button to match the new transport phase.
    updateSkipBtn();

    // California base-hospital hold music
    // Fires on [BASE_CONTACT] tag OR if Claude narrates the words "elevator music" (tag fallback)
    if (data.baseContact || /elevator music/i.test(data.reply || '')) {
      const _bc = SOUND_VOICE_POOLS.get('base_contact') || [];
      if (_bc.every(voice => voice.paused || voice.ended) && ![...ACTIVE_SOUND_VOICES].some(voice => voice.name === 'base_contact')) {
        playSound('base_contact');
        setTimeout(() => stopSound('base_contact'), 7000);
      }
    }

    hideLoadingDots();
    updateDialogueColors(data);
    // Radio crackle when the reply mentions the radio
    if (/\bradio\b/i.test(data.reply)) playSound('radio');
    printReply(data.reply);
    // Mentions that were confirmed (or classified) as not-performed
    if (data.suppressed && data.suppressed.length) {
      for (const item of data.suppressed.filter(s => s.unavailable)) {
        print(`[not performed: ${item.procedure_id.replace(/_/g, ' ')} — ${item.reason}]`, 'system');
      }
      for (const item of data.suppressed.filter(s => s.held)) print(item.reason, 'system');
      const names = data.suppressed.filter(s => !s.unavailable && !s.held).map(s => (s.matchedKey || s.procedure_id).replace(/_/g, ' '));
      if (names.length) print(`[mentioned, not performed: ${names.join(', ')}]`, 'system');
    }
    printHr();

    // Patient is now loaded — ALWAYS flash the two-destination binary as a fixed
    // structural beat. On a load-and-go (destination already chosen this turn) it
    // renders locked with the chosen side marked instead of interactive.
    if (data.loading) showDestinationPanel(data.transport_dest);
    if (data.transport_dest) lockDestinationPanel(data.transport_dest, data.transport?.phase);

    // Vitals update on every turn
    if (typeof data.scene_minute === 'number') {
      currentSceneMinute = data.scene_minute;
      monitorSceneMinute = data.scene_minute;
    }
    applyPatientFocus(data.patient_focus, data.second_patient);
    applyVitals(data.vitals || null);
    if (data.deterioration_started) flashDeterioration();
    ecgViewer.update(data.twelve_leads || [], {openNew:true});
    // Fire startup sound the first time the player asks for vitals,
    // or when CPR begins.
    if (!firstVitalsPlayed) {
      const askedForVitals = /\bvitals?\b/i.test(msg);
      const cprStarted     = (data.rolls || []).some(r => r.procedure_id === 'cpr' && !r.no_roll);
      if (askedForVitals || cprStarted) {
        firstVitalsPlayed = true;
        const monitorSound = localTranscript?.meta?.provider_level === 'BLS' ? 'kitopen' : 'lifepak';
        playSound(monitorSound);
      }
    }
    if (data.backup) applyBackupStatus(data.backup);
    if (data.crewStatus) applyCrewStatus(data.crewStatus);
    patientDemoSource = data.demo_source || patientDemoSource;
    secondPatientConfirmed = secondPatientConfirmed || !!data.second_patient;
    applyPatientRecords(data.patients, localTranscript?.meta?.patient, patientDemoSource);

    // Save turn client-side for transcript export (incl. backend data)
    if (localTranscript) {
      localTranscript.turns.push({
        user: msg,
        assistant: data.reply,
        rolls: data.rolls || [],
        suppressed: data.suppressed || [],
        vitals: data.vitals || null,
        scene_minute: typeof data.scene_minute === 'number' ? data.scene_minute : null,
      });
    }

    // Use the completed turn so a prepared shock cannot put the meter ahead
    // of discharge or reveal a reading before the server returns it.
    const glucose = playbackRolls.find(roll => roll.procedure_id === 'glucometry' && Number.isFinite(roll.glucose))?.glucose;
    if (glucose !== undefined) await animateGlucometry(glucose);

    if (data.closed) {
      if (data.progressScope === 'guest') recordGuestProgress(sessionId, { completed: true, completionXP: data.completionXP || 0, category: localTranscript?.meta?.category });
      else refreshPlayer();
      if (data.completionXP) print(`+${data.completionXP} XP · Call complete. Check your pens and stickers for new unlocks.`, 'system');
      isClosed = true;
      skipBtn.disabled = true;
      updateSkipBtn();          // hide the END CALL button once the call is closed
      showDebriefCTA();
      setLoading(false);
      setInputEnabled(false);
      return;
    }
    completed = true;
  } catch (err) {
    hideLoadingDots();
    if (err.code === 'operation_cancelled') {
      retryTurn = null;
      print('[Cancelled. No changes were saved.]', 'system');
    } else {
      print(`[Error: ${err.message}]`, 'error');
      if (['network_error', 'bad_response'].includes(err.code)) {
        retryTurn = { msg, opts: retryOpts };
        userInput.value = msg;
        print('[Press RETRY to recover this turn before sending another action.]', 'system');
      } else {
        retryTurn = null;
        if (['model_content_filtered', 'model_empty_response'].includes(err.code)) {
          userInput.value = msg;
        }
      }
    }
  } finally {
    sendingTurn = false;
    updateRollbackBtn();
    if (timedModeActive) {
      if (completed) {
        timedTurnNumber = localTranscript?.turns.length || timedTurnNumber + 1;
        turnTimer.reset();
      } else if (!awaitingConfirmation && !retryTurn && !isClosed) turnTimer.release();
      renderTurnTimer();
    }
  }

  setLoading(false);
  return completed;
}

function flashDeterioration() {
  document.getElementById('deterioration-flash')?.remove();
  const flash = document.createElement('div');
  flash.id = 'deterioration-flash';
  flash.setAttribute('aria-hidden', 'true');
  flash.addEventListener('animationend', () => flash.remove(), { once: true });
  document.body.appendChild(flash);
}

// ── Confirm panel — every dice-rolling skill gets a ✓/✗ before the turn runs.
// A fixed structural beat: confident detections come pre-checked ✓ (one click
// on CONFIRM proceeds), ambiguous ones (item.reason set) require a choice.

function showProcConfirm(msg, opts, items) {
  setInputEnabled(false);
  skipBtn.disabled = true;
  const existing = document.getElementById('proc-confirm');
  if (existing) existing.remove();

  const wrap = document.createElement('div');
  wrap.className = 'proc-confirm';
  wrap.id = 'proc-confirm';

  const title = document.createElement('div');
  title.className = 'proc-confirm-title';
  title.textContent = 'CONFIRM ORDERS — ✓ perform now · ✗ not an order';
  wrap.appendChild(title);

  const choices = new Map();   // key → true (perform) / false (just talk)
  const rows = [];

  const continueBtn = document.createElement('button');
  continueBtn.className = 'proc-confirm-continue';
  continueBtn.textContent = 'CONFIRM';
  continueBtn.disabled = true;

  const refresh = () => { continueBtn.disabled = choices.size !== items.length; };

  for (const item of items) {
    const confident = !item.reason;   // null reason = clear order wording
    const row = document.createElement('div');
    row.className = 'proc-confirm-row';

    const info = document.createElement('div');
    info.className = 'proc-confirm-info';
    const name = document.createElement('div');
    name.className = 'proc-confirm-name';
    name.textContent = (item.label || (OBSTRUCTION_PROCS.has(item.procedure_id) ? 'REMOVE OBSTRUCTION' : item.procedure_id.replace(/_/g, ' ').toUpperCase()))
      + (item.matched && item.matched !== item.procedure_id ? ` ("${item.matched}")` : '')
      + (item.targets?.length > 1 ? ` — ${item.targets.length} rolls (${item.targets.join(', ')})` : '');
    info.appendChild(name);
    // Only ambiguous detections need the "why are we asking" line; confident
    // rows stay one-line for a fast scan.
    if (!confident || item.unavailable) {
      const why = document.createElement('div');
      why.className = 'proc-confirm-why';
      why.textContent = item.unavailable || `“…${item.sentence}…” — ${item.reason}`;
      info.appendChild(why);
    }
    row.appendChild(info);

    const btns = document.createElement('div');
    btns.className = 'proc-confirm-btns';
    const yes = document.createElement('button');
    yes.className = 'proc-yes';
    yes.textContent = '✓ DO IT';
    const no = document.createElement('button');
    no.className = 'proc-no';
    no.textContent = '✗ JUST TALK';
    if (item.unavailable) {
      yes.disabled = true;
      no.textContent = 'NOT AVAILABLE';
    }
    yes.addEventListener('click', () => {
      choices.set(item.key, true);
      yes.classList.add('chosen'); no.classList.remove('chosen');
      refresh();
    });
    no.addEventListener('click', () => {
      choices.set(item.key, false);
      no.classList.add('chosen'); yes.classList.remove('chosen');
      refresh();
    });
    btns.appendChild(yes);
    btns.appendChild(no);
    row.appendChild(btns);
    wrap.appendChild(row);
    rows.push(row);

    // Confident detections default to ✓ so the common case is a single click
    // on CONFIRM; flipping any row to ✗ is still one click away.
    if (confident || item.unavailable) {
      choices.set(item.key, !item.unavailable);
      (item.unavailable ? no : yes).classList.add('chosen');
    }
  }
  refresh();

  const edit = document.createElement('details');
  edit.className = 'proc-confirm-edit';
  const editSummary = document.createElement('summary');
  editSummary.textContent = 'Edit or add a missed action';
  const editedMessage = document.createElement('textarea');
  editedMessage.value = msg;
  editedMessage.maxLength = 8000;
  editedMessage.rows = 3;
  editedMessage.setAttribute('aria-label', 'Orders to recheck');
  const editHelp = document.createElement('p');
  editHelp.textContent = 'Use a direct order, such as “try an IV in the left arm.” Recheck the full message before confirming.';
  const recheck = document.createElement('button');
  recheck.textContent = 'RECHECK ORDERS';
  editedMessage.addEventListener('input', () => { recheck.disabled = !editedMessage.value.trim(); });
  recheck.addEventListener('click', () => {
    const next = editedMessage.value.trim();
    if (!next) return;
    wrap.remove();
    setLoading(false);
    sendTurn(next, { ...opts });
  });
  edit.append(editSummary, editHelp, editedMessage, recheck);
  wrap.appendChild(edit);

  const actions = document.createElement('div');
  actions.className = 'proc-confirm-actions';

  const cancel = document.createElement('button');
  cancel.className = 'proc-confirm-cancel';
  cancel.textContent = 'EDIT MESSAGE';
  cancel.addEventListener('click', () => {
    wrap.remove();
    userInput.value = msg;
    setLoading(false);
    focusActionInput(true);
  });

  continueBtn.addEventListener('click', () => {
    const procAllow = [], procDeny = [];
    for (const [key, perform] of choices) (perform ? procAllow : procDeny).push(key);
    wrap.remove();
    sendTurn(msg, { ...opts, resend: true, resolved: true, procAllow, procDeny });
  });

  actions.appendChild(cancel);
  actions.appendChild(continueBtn);
  wrap.appendChild(actions);

  output.appendChild(wrap);
  updateRollbackBtn();
  scrollBottom();
}

// ── Destination panel — the two transport options, presented on every run the
// moment the patient is loaded (enters the back). Presenting it is INERT: it
// never starts transport, in the engine or via narration. The player either
// clicks a destination (an explicit, deliberate transport order routed through
// the normal turn pipeline) or ignores it and keeps working, deciding later in
// their own words. The facility profiles come from the current run.
function showDestinationPanel(chosenKey = null) {
  if (destinationShown) return;
  const h = currentHospitals;
  if (!h || !h.nearest || !h.major) return;   // region lacks a structured pair
  destinationShown = true;

  // The panel flashes on EVERY load for structure. If the unit already committed
  // to a destination (a load-and-go, or a resume mid-transport), it renders
  // locked with the chosen side marked instead of interactive.
  const committed = !!chosenKey || hasPlayedDepart;

  const wrap = document.createElement('div');
  wrap.className = 'line dest-panel' + (committed ? ' resolved' : '');
  wrap.id = 'dest-panel';

  const card = document.createElement('div');
  card.className = 'dest-card';

  const head = document.createElement('div');
  head.className = 'dest-head';
  const dot = document.createElement('span'); dot.className = 'dest-dot';
  const title = document.createElement('span'); title.className = 'dest-title'; title.textContent = 'TRANSPORT DECISION';
  const sub = document.createElement('span'); sub.className = 'dest-sub';
  sub.textContent = committed
    ? 'Destination set — en route.'
    : "You're in the back — pick a destination to roll out, or keep working and decide later.";
  head.appendChild(dot); head.appendChild(title); head.appendChild(sub);
  card.appendChild(head);

  const opts = document.createElement('div');
  opts.className = 'dest-opts';

  const makeOpt = (hosp, tag, cls, key) => {
    const btn = document.createElement('button');
    btn.className = 'dest-opt ' + cls;
    btn.dataset.name = hosp.name || '';
    btn.dataset.key = key;
    const t = document.createElement('span'); t.className = 'dest-tag'; t.textContent = tag;
    const n = document.createElement('span'); n.className = 'dest-name'; n.textContent = hosp.name || '';
    const m = document.createElement('span'); m.className = 'dest-meta';
    m.textContent = [hosp.type, hosp.eta ? 'Baseline ETA: ' + hosp.eta : null].filter(Boolean).join('  ·  ');
    btn.appendChild(t); btn.appendChild(n); btn.appendChild(m);
    if (hosp.capabilities) {
      const caps = document.createElement('span');
      caps.className = 'dest-capabilities';
      for (const [key, label] of [['stroke', 'Stroke'], ['cardiac', 'Cardiac'], ['icu', 'ICU'], ['trauma', 'Trauma']]) {
        const row = document.createElement('span');
        const heading = document.createElement('span');
        heading.className = 'dest-cap-label';
        heading.textContent = label + ': ';
        const detail = document.createElement('span');
        detail.textContent = hosp.capabilities[key];
        row.append(heading, detail);
        caps.appendChild(row);
      }
      btn.appendChild(caps);
    }
    if (committed) {
      btn.disabled = true;
      if (key === chosenKey) btn.classList.add('chosen');
    } else {
      btn.addEventListener('click', () => chooseDestination(hosp.name, wrap, key));
    }
    return btn;
  };

  opts.appendChild(makeOpt(h.nearest, 'CLOSER · COMMUNITY', 'dest-near', 'nearest'));
  opts.appendChild(makeOpt(h.major,   'FARTHER · REFERRAL', 'dest-major', 'major'));
  card.appendChild(opts);
  wrap.appendChild(card);

  output.appendChild(wrap);
  scrollBottom();
}

function chooseDestination(name, wrap, key) {
  if (!name) return;
  // Lock the panel so it can't double-fire; mark the picked option.
  wrap.querySelectorAll('.dest-opt').forEach(b => {
    b.disabled = true;
    if (b.dataset.name === name) b.classList.add('chosen');
  });
  wrap.classList.add('resolved');
  const sub = wrap.querySelector('.dest-sub');
  if (sub) sub.textContent = 'Destination set — en route.';
  // Explicit transport — the same order a typed "transport to X" would send,
  // so the engine's [EN_ROUTE] handling is identical. This is deliberate, not
  // the accidental transport that mere presentation must never cause.
  // Clicking a named destination is already the player's explicit confirmation.
  sendTurn(`Transport to ${name}.`, { isReport: false, resolved: true, procAllow: [`depart_transport|${key}`] });
}

// Lock the destination panel once the unit is actually rolling (by click or by a
// typed go order), so its buttons can't fire mid-transport. Marks the chosen
// side when the destination key is known.
function lockDestinationPanel(chosenKey = null, phase = 'en_route') {
  const dp = document.getElementById('dest-panel');
  if (!dp) return;
  dp.classList.add('resolved', 'departed');
  dp.dataset.phase = phase;
  dp.querySelectorAll('.dest-opt').forEach(b => {
    b.disabled = true;
    if (chosenKey) b.classList.toggle('chosen', b.dataset.key === chosenKey);
  });
  const sub = dp.querySelector('.dest-sub');
  if (sub) sub.textContent = phase === 'diverted' ? 'Receiving ER on diversion.'
    : phase === 'arrived' || phase === 'waiting' ? 'At the receiving hospital.'
    : phase === 'paused' ? 'Transport paused.' : 'Destination set.';
}

function hospitalBay(status) {
  return ['waiting', 'arrived'].includes(status?.phase) ? status.destination : null;
}

function renderTransportStatus(status) {
  const bar = document.getElementById('transport-status');
  bar.hidden = !status;
  if (!status) return;
  const { phase, destination, distance_mi, eta_seconds, weather } = status;
  bar.dataset.phase = phase;
  const state = {
    en_route: 'En route', paused: 'Transport paused', diverted: 'ER on diversion',
    arrived: 'Arrived', waiting: 'At hospital', unavailable: 'Transfer',
  }[phase];
  const weatherLabel = {
    rain: 'Heavy rain', fog: 'Fog', wind: 'High winds', snow: 'Snow and ice',
    black_ice: 'Black ice', smoke: 'Wildfire smoke', flood: 'Flooding',
    blizzard: 'Blizzard', tornado: 'Tornado warning', dust: 'Dust storm',
  }[weather];
  let detail = {
    diverted: 'Order transport to an alternate hospital.',
    waiting: 'Waiting for an ED bed.',
    unavailable: 'No ground ETA available.',
  }[phase] || '';
  if (Number.isFinite(eta_seconds) && Number.isFinite(distance_mi)) {
    const time = `${Math.floor(eta_seconds / 60)}:${String(eta_seconds % 60).padStart(2, '0')}`;
    const miles = distance_mi > 0 && distance_mi < 0.1 ? '<0.1' : distance_mi.toFixed(1);
    detail = [`${miles} mi left`, `~${time} left`, weatherLabel].filter(Boolean).join(' · ');
  }
  const label = document.getElementById('transport-label');
  const readout = document.getElementById('transport-detail');
  const title = `${state} · ${destination}`;
  if (label.textContent !== title) label.textContent = title;
  if (readout.textContent !== detail) readout.textContent = detail;
}

// ── End scenario button ───────────────────────────────────────────────────

// ── Sign-off animation — plays when debrief generation starts ────────────────

function showSignoffAnimation() {
  let overlay = document.getElementById('signoff-overlay');
  if (!overlay) {
    overlay = document.createElement('div');
    overlay.id = 'signoff-overlay';
    overlay.setAttribute('aria-hidden', 'true');
    overlay.innerHTML = `
      <div id="signoff-header">TRANSMISSION ENDED</div>
      <svg id="signoff-svg" viewBox="0 0 100 90" xmlns="http://www.w3.org/2000/svg">
        <line x1="26" y1="83" x2="74" y2="83" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/>
        <line x1="26" y1="83" x2="50" y2="54" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
        <line x1="74" y1="83" x2="50" y2="54" stroke="currentColor" stroke-width="2" stroke-linecap="round"/>
        <line x1="50" y1="54" x2="50" y2="36" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/>
        <line x1="41" y1="47" x2="59" y2="47" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
        <line x1="50" y1="36" x2="50" y2="31" stroke="currentColor" stroke-width="1.5" stroke-linecap="round"/>
        <circle cx="50" cy="29" r="2.5" fill="currentColor"/>
        <path class="signoff-arc signoff-arc-3" d="M 23,29 A 27,27 0 0,1 77,29"/>
        <path class="signoff-arc signoff-arc-2" d="M 32,29 A 18,18 0 0,1 68,29"/>
        <path class="signoff-arc signoff-arc-1" d="M 40,29 A 10,10 0 0,1 60,29"/>
      </svg>
      <div id="signoff-label">CLEAR</div>`;
    document.body.appendChild(overlay);
  }
  overlay.classList.remove('fade-out');
  overlay.classList.add('visible');
  playSound('signoff');
  setTimeout(() => {
    overlay.classList.add('fade-out');
    setTimeout(() => overlay.classList.remove('visible', 'fade-out'), 350);
  }, 2200);
}

// ── Debrief CTA — injected into output when scenario closes naturally ────────

function showDebriefCTA() {
  const cta = document.createElement('div');
  cta.className = 'debrief-cta';
  cta.id = 'debrief-cta';

  const btn = document.createElement('button');
  btn.id = 'gen-debrief-btn';
  const hideDebrief = !!localTranscript?.meta?.hide_debrief;
  btn.textContent = hideDebrief ? 'PREPARE CALL REVIEW' : 'GENERATE DEBRIEF';

  const hint = document.createElement('span');
  hint.className = 'debrief-cta-hint';
  hint.textContent = hideDebrief ? 'Turn in this call to your instructor for review.' : 'Scenario complete. Run a full medical director debrief.';

  cta.appendChild(btn);
  cta.appendChild(hint);
  output.appendChild(cta);
  scrollBottom();

  let debriefOperationId = null;
  btn.addEventListener('click', async () => {
    showSignoffAnimation();
    btn.disabled = true;
    btn.textContent = 'generating...';
    hint.textContent = 'This takes a few seconds — reviewing the full call.';
    setLoading(true);
    try {
      debriefOperationId ||= newOperationId();
      const data = await apiOperation(`/api/scenario/${sessionId}/debrief`, {}, debriefOperationId);
      if (!currentPlayer) recordGuestProgress(sessionId, { debrief: true });
      if (localTranscript) {
        localTranscript.debriefText = data.debrief;
        localTranscript.patientOutcome = data.patientOutcome || null;
        localTranscript.learningReview = data.learning || null;
      }
      trackAnalytics('scenario_completed', {
        difficulty: localTranscript?.meta?.difficulty,
        provider_level: localTranscript?.meta?.provider_level,
        region: localTranscript?.meta?.region,
        category: localTranscript?.meta?.category,
      });
      cta.remove();
      if (data.learning) { output.appendChild(PracticeUI.learning(data.learning)); scrollBottom(); }
      if (data.patientOutcome) output.appendChild(PracticeUI.el('p', `OUTCOME · ${data.patientOutcome}`, 'library-outcome'));
      if (data.comparison) output.appendChild(PracticeUI.comparison(data.comparison));
      if (data.practice?.available) {
        const sourceId = sessionId;
        const practice = PracticeUI.el('section', undefined, 'practice-review');
        practice.append(PracticeUI.el('p', `Case ${data.practice.caseId} · Seed ${data.practice.randomSeed}`));
        practice.append(PracticeUI.el('p', 'Retry the same saved setup. Narration and procedure outcomes may vary; compare decisions after your next debrief.'));
        const retry = PracticeUI.el('button', 'Practice this case again');
        retry.addEventListener('click', async () => {
          retry.disabled = true;
          retry.textContent = 'Starting practice…';
          if (!await startScenario(sourceId)) { retry.disabled = false; retry.textContent = 'Practice this case again'; }
        });
        practice.append(retry);
        output.append(practice);
      }
      printHr();
    } catch (err) {
      if (err.code === 'operation_cancelled') {
        debriefOperationId = null;
        btn.disabled = false;
        btn.textContent = hideDebrief ? 'PREPARE CALL REVIEW' : 'GENERATE DEBRIEF';
        hint.textContent = 'Cancelled. Click to try again.';
      } else {
        if (!['network_error', 'bad_response'].includes(err.code)) debriefOperationId = null;
        btn.disabled = false;
        btn.textContent = hideDebrief ? 'PREPARE CALL REVIEW' : 'GENERATE DEBRIEF';
        hint.textContent = `Error: ${err.message}`;
      }
    } finally {
      setLoading(false);
    }
    showNewScenarioBtn();
    setInputEnabled(false);
  });
}

// Loading and departure animations may have already played before a crash or
// obstruction. The server's current state also governs subsequent sounds and
// phase; a requested skip must never override a rejected arrival.
function applyAuthoritativeTransportState(data) {
  if (typeof data.arrived === 'boolean') arrivedAtHospital = data.arrived;
  if (typeof data.moving === 'boolean') {
    hasPlayedDepart = data.moving;
    window._isMoving = data.moving;
  }
  if (typeof data.hasLoaded === 'boolean') hasPlayedLoading = data.hasLoaded;
}

// ── END CALL button ─────────────────────────────────────────────────────────
// A single, always-available END CALL button (replaces the old skip-ahead /
// arrival-state-machine). It's shown whenever a scenario is active and closes the
// call to the debrief whenever pressed — never gated on transport/arrival state,
// so you can never get stranded with no way to end. Load/depart animations still
// fire off the server's tags, independent of this button. Typed close phrases
// ("end scenario", "transfer of care", etc.) still work as well.

function updateSkipBtn() {
  // Visible during an active scenario; hidden before start and after close.
  if (!sessionId || isClosed) { skipBtn.style.display = 'none'; return; }
  skipBtn.style.display = '';
  skipBtn.textContent   = 'END CALL »';
  skipBtn.title         = 'End the call and generate the debrief';
}

skipBtn.addEventListener('click', () => {
  if (window.EMSTutorial?.active) return window.EMSTutorial.endCall();
  if (isClosed || skipBtn.disabled || !sessionId) return;
  showConfirm({
    title:        'END CALL?',
    body:         localTranscript?.meta?.hide_debrief ? 'Close the call and prepare it for instructor review. Do this once you have given your handoff report — or whenever the call is over.' : 'Close the call and run the debrief. Do this once you have given your handoff report — or whenever the call is over.',
    confirmLabel: localTranscript?.meta?.hide_debrief ? 'END & REVIEW' : 'END & DEBRIEF',
    onConfirm:    () => sendTurn('end scenario'),   // closes server-side → debrief CTA
  });
});

// ── Confirm dialog ──────────────────────────────────────────────────────────
function showConfirm({ title, body, confirmLabel, onConfirm, onCancel }) {
  const existing = document.getElementById('confirm-overlay');
  if (existing) existing.remove();

  const overlay = document.createElement('div');
  overlay.id = 'confirm-overlay';
  overlay.className = 'confirm-overlay';

  const box = document.createElement('div');
  box.className = 'confirm-box';

  const h = document.createElement('div');
  h.className = 'confirm-title';
  h.textContent = title;

  const p = document.createElement('div');
  p.className = 'confirm-body';
  p.textContent = body;

  const row = document.createElement('div');
  row.className = 'confirm-actions';

  const cancel = document.createElement('button');
  cancel.className = 'confirm-cancel';
  cancel.textContent = 'CANCEL';

  const ok = document.createElement('button');
  ok.className = 'confirm-ok';
  ok.textContent = confirmLabel || 'CONFIRM';

  const close = (cancelled = true) => {
    overlay.remove();
    document.removeEventListener('keydown', onKey);
    if (cancelled) onCancel?.();
  };
  const onKey = (e) => {
    if (e.key === 'Escape') { close(); }
    else if (e.key === 'Enter' && e.target.tagName !== 'BUTTON') { close(false); onConfirm(); }
  };

  cancel.addEventListener('click', close);
  ok.addEventListener('click', () => { close(false); onConfirm(); });
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  document.addEventListener('keydown', onKey);

  row.appendChild(cancel);
  row.appendChild(ok);
  const titlebar = document.createElement('div');
  titlebar.className = 'dialog-titlebar';
  const dismiss = document.createElement('button');
  dismiss.className = 'xp-close confirm-close';
  dismiss.type = 'button';
  dismiss.setAttribute('aria-label', 'Close confirmation');
  dismiss.addEventListener('click', close);
  titlebar.append(h, dismiss);
  box.appendChild(titlebar);
  box.appendChild(p);
  box.appendChild(row);
  overlay.appendChild(box);
  const openDialog = document.querySelector('dialog[open]');
  (openDialog || document.body).appendChild(overlay);
  ok.focus();
}

// ── New scenario button (appears inline in output) ────────────────────────

function showNewScenarioBtn() {
  const wrap = document.createElement('div');
  wrap.className = 'end-actions';

  const newBtn = document.createElement('button');
  newBtn.className = 'new-scenario-btn';
  newBtn.textContent = '── NEW SCENARIO ──';
  newBtn.addEventListener('click', resetToStart);

  const exportBtn = document.createElement('button');
  exportBtn.className = 'export-btn';
  exportBtn.textContent = 'Download transcript';
  exportBtn.addEventListener('click', () => exportTranscript());
  const debugBtn = document.createElement('button');
  debugBtn.className = 'export-btn';
  debugBtn.textContent = 'Debug transcript';
  debugBtn.addEventListener('click', () => confirmDebugExport(() => exportTranscript(true)));

  wrap.appendChild(newBtn);
  wrap.appendChild(exportBtn);
  wrap.appendChild(debugBtn);
  if (localTranscript?.debriefText) wrap.appendChild(debriefEmailButton(sessionId));
  output.appendChild(wrap);
  if (localTranscript?.debriefText) output.appendChild(createSupportPanel());
  scrollBottom();
}

function createSupportPanel() {
  const panel = document.getElementById('start-support').cloneNode(true);
  panel.removeAttribute('id');
  return panel;
}

function resetToStart(refresh = true) {
  document.getElementById('deterioration-flash')?.remove();
  blackCloud?.reset();
  timedModeActive = false;
  turnTimer.hold();
  renderTurnTimer();
  retryTurn       = null;
  pendingRollback = null;
  rollbackState = { remaining: 2, available: false, revision: 0 };
  sessionId       = null;
  isClosed        = false;
  waitingDebrief  = false;
  hasPlayedLoading  = false;
  hasPlayedDepart   = false;
  hasAnimatedDeparture = false;
  arrivedAtHospital = false;
  shownHospitalBay = null;
  window._isMoving  = false;   // next scenario starts on scene — reset transport sounds
  renderTransportStatus(null);
  updateSkipBtn();
  prevBackupStatus  = null;
  firstVitalsPlayed = false;
  localTranscript   = null;
  patientDemoSource         = null;
  secondPatientConfirmed    = false;
  notebookPatients = [];
  notebookPatientId = null;
  renderPatientRecords();
  output.innerHTML = '';

  scenarioStartTime = null;
  hideDrugPanel();
  hideCrewPanel();
  resetVitals();
  applyBackupStatus({ status: 'not_called', eta: null });
  resetCrewStatus();

  terminal.style.display    = 'none';
  resetTerminalHeight();
  startScreen.style.display = 'flex';

  startBtn.disabled    = false;
  startBtn.textContent = 'BEGIN SCENARIO';
  setInputEnabled(true);
  setLoading(false);

  if (refresh) { checkResume(); refreshPlayer(); }
}

// ── Input controls ────────────────────────────────────────────────────────

// Let touch users decide when to open the keyboard. Desktop focus must not scroll.
function focusActionInput(explicit = false) {
  if (terminal.style.display !== 'flex' || userInput.disabled) return;
  if (!explicit && window.matchMedia('(any-pointer: coarse)').matches) return;
  userInput.focus({ preventScroll: true });
}

// ── Typing indicator (shows while waiting for AI response) ─────────────────
let loadingDotsEl = null;
function showLoadingDots() {
  hideLoadingDots();
  loadingDotsEl = document.createElement('div');
  loadingDotsEl.className = 'loading-dots';
  loadingDotsEl.innerHTML = '<span></span><span></span><span></span>';
  output.appendChild(loadingDotsEl);
  scrollBottom();
}
function hideLoadingDots() {
  if (loadingDotsEl) { loadingDotsEl.remove(); loadingDotsEl = null; }
}

function setLoading(loading) {
  controlsLoading = loading;
  // While loading, SEND becomes STOP and requests cancellation from the server.
  // (Input stays disabled so the user can't queue a second send mid-flight.)
  sendBtn.disabled   = false;
  userInput.disabled = loading;
  const nibpCell = document.getElementById('nibp-cell');
  if (nibpCell) nibpCell.classList.toggle('nibp-loading', loading);
  if (loading) {
    skipBtn.disabled = true;                          // disable during any request
    sendBtn.textContent = 'STOP';
    sendBtn.classList.add('stop-mode');
  } else {
    if (!isClosed && !waitingDebrief) skipBtn.disabled = false;
    sendBtn.textContent = retryTurn ? 'RETRY' : 'SEND';
    if (retryTurn) { userInput.disabled = true; skipBtn.disabled = true; }
    sendBtn.classList.remove('stop-mode');
  }
  if (!loading) focusActionInput();
  if (pendingRollback && !loading) { sendBtn.disabled = true; userInput.disabled = true; skipBtn.disabled = true; }
  updateRollbackBtn();
  monitorView.refresh();
}

function updateRollbackBtn() {
  document.getElementById('rollback-controls').hidden = !sessionId || isClosed || !!window.EMSTutorial?.active;
  document.getElementById('rollback-status').textContent = `${rollbackState.remaining} / 2 strikes left`;
  rollbackBtn.textContent = pendingRollback ? 'RETRY ROLLBACK' : '↶ ROLLBACK 1 TURN';
  rollbackBtn.disabled = controlsLoading || rollbackBusy || sendingTurn || !!retryTurn
    || !!document.getElementById('proc-confirm') || (!pendingRollback && !rollbackState.available);
}

rollbackBtn.addEventListener('click', () => {
  if (rollbackBtn.disabled || document.getElementById('proc-confirm')) return;
  if (pendingRollback) return rollbackLastTurn();
  showConfirm({
    title: 'ROLL BACK LAST TURN?',
    body: `Undo your latest action and its response, rolls, and clock changes. This uses one strike; ${rollbackState.remaining} left for this call. You can then edit and resend the action.`,
    confirmLabel: 'USE 1 STRIKE',
    onConfirm: rollbackLastTurn,
  });
});

async function rollbackLastTurn() {
  pendingRollback ||= { id: newOperationId(), revision: rollbackState.revision };
  rollbackBusy = true;
  setLoading(true);
  try {
    const data = await apiOperation(`/api/scenario/${sessionId}/rollback`,
      { revision: pendingRollback.revision }, pendingRollback.id);
    pendingRollback = null;
    retryTurn = null;
    stopAllSounds();
    reportMode = false;
    updateReportBtn();
    resetCrewStatus();
    prevBackupStatus = null;
    await resumeFromSnapshot(data.session, { rollback: true });
    userInput.value = data.undone_order || '';
    print(`[Last turn rolled back. ${rollbackState.remaining} / 2 strikes left. Edit or resend your action.]`, 'system');
  } catch (err) {
    if (!['network_error', 'bad_response'].includes(err.code)) pendingRollback = null;
    print(`[Rollback: ${err.message}]`, 'error');
    if (pendingRollback) print('[Press RETRY ROLLBACK to recover the result before continuing.]', 'system');
  } finally {
    rollbackBusy = false;
    setLoading(false);
    focusActionInput();
  }
}

function setInputEnabled(enabled) {
  sendBtn.disabled   = !enabled;
  userInput.disabled = !enabled;
}

// ── Event handlers ────────────────────────────────────────────────────────

sendBtn.addEventListener('click', () => {
  // If a request is in flight, STOP asks the server to cancel its operation.
  if (currentOperation) {
    stopCurrentOperation();
    return;
  }
  if (retryTurn) { userInput.value = ''; sendTurn(retryTurn.msg, retryTurn.opts); return; }
  const msg = userInput.value.trim();
  if (!msg) return;
  userInput.value = '';
  sendTurn(msg);
});

userInput.addEventListener('focus', () => {
  // Let the browser finish the tap and focus natively. Opening the keyboard on
  // pointerdown can move the field out from under the finger before pointerup,
  // cancelling text entry on mobile Chrome.
  hideCrewPanel();
  hideDrugPanel();
  setVitalsPanelOpen(false);
  monitorView.closePicker();
});

userInput.addEventListener('keydown', e => {
  if (e.key === 'Enter' && !e.isComposing) {
    e.preventDefault();
    const msg = userInput.value.trim();
    if (!msg) return;
    userInput.value = '';
    sendTurn(msg);
  }
});


// ── Dice roll animation ───────────────────────────────────────────────────────

const dispatchOverlay = document.getElementById('dispatch-overlay');
const diceOverlay     = document.getElementById('dice-overlay');
const drugPanel       = document.getElementById('drug-panel');
const drugPanelName   = document.getElementById('drug-panel-name');
const drugPanelBody   = document.getElementById('drug-panel-body');
const drugPanelClose  = document.getElementById('drug-panel-close');
const diceProcEl      = document.getElementById('dice-proc');
const diceSvgEl       = document.getElementById('dice-svg');
const diceNumberEl    = document.getElementById('dice-number');
const diceDCEl        = document.getElementById('dice-dc-label');
const diceOutcomeEl   = document.getElementById('dice-outcome-label');

// ── Drug reference panel ─────────────────────────────────────────────────────

/**
 * Populate and slide in the drug reference panel.
 * @param {string} matchedKey  roll.matched_drug from the server (lowercase synonym)
 */
// Queue of matched drug keys waiting to be displayed.
const drugCardQueue = [];

function renderDrugPanel(card) {
  drugPanelName.textContent = card.name;
  drugPanel.dataset.drugClass = card.drugClass || 'other';
  drugPanelBody.innerHTML = '';

  if (card.referenceNote) {
    const note = document.createElement('div');
    note.className = 'drug-notes';
    note.textContent = card.referenceNote;
    drugPanelBody.appendChild(note);
  }
  for (const d of card.doses) {
    const row = document.createElement('div');
    row.className = 'drug-dose-row';

    const ind = document.createElement('div');
    ind.className = 'drug-indication';
    ind.textContent = d.indication;
    row.appendChild(ind);

    const dose = document.createElement('div');
    dose.className = 'drug-dose';
    dose.textContent = d.dose;
    row.appendChild(dose);

    const route = document.createElement('div');
    route.className = 'drug-route';
    route.textContent = d.route;
    row.appendChild(route);

    if (d.notes) {
      const notes = document.createElement('div');
      notes.className = 'drug-notes';
      notes.textContent = d.notes;
      row.appendChild(notes);
    }

    drugPanelBody.appendChild(row);
  }

  if (card.packaging) {
    const pkg = document.createElement('div');
    pkg.className = 'drug-packaging';
    pkg.textContent = card.packaging;
    drugPanelBody.appendChild(pkg);
  }

  // Show queue depth indicator when more cards are waiting
  const badge = drugPanel.querySelector('.drug-queue-badge') || (() => {
    const b = document.createElement('div');
    b.className = 'drug-queue-badge';
    drugPanel.appendChild(b);
    return b;
  })();
  if (drugCardQueue.length > 0) {
    badge.textContent = `+${drugCardQueue.length} more`;
    badge.style.display = 'block';
  } else {
    badge.style.display = 'none';
  }

  drugPanel.classList.add('open');
}

function showDrugPanel(matchedKey) {
  const card = lookupDrug(matchedKey);
  if (!card) return;
  if (drugPanel.classList.contains('open')) {
    // Panel already showing — queue this one for after close
    drugCardQueue.push(card);
  } else {
    renderDrugPanel(card);
  }
}

function hideDrugPanel() {
  drugPanel.classList.remove('open');
  if (drugCardQueue.length > 0) {
    // Small delay so the panel visibly closes before the next one opens
    setTimeout(() => renderDrugPanel(drugCardQueue.shift()), 220);
  }
}

drugPanelClose.addEventListener('click', hideDrugPanel);

// ── Crew reference panel ─────────────────────────────────────────────────────

const crewPanel       = document.getElementById('crew-panel');
const crewPanelBody   = document.getElementById('crew-panel-body');
const crewPanelClose  = document.getElementById('crew-panel-close');

const ROLE_LABEL = {
  partner:      'Partner — Paramedic',
  captain:      'Captain — Paramedic',
  partner_BLS:  'Partner — EMT-B',
  captain_BLS:  'Captain — EMT-B',
};

// Player-facing copy is separate from the crew's model instructions.
const CREW_TENDENCIES = {
  'Marcus Webb': 'Give him a clear job and he’ll do it well. Don’t expect him to volunteer or fill the silence. If something looks dangerous, you’ll get one blunt heads-up — listen the first time.',
  'Destiny Okafor': 'She’ll have the basics going before you finish asking. Expect enthusiastic read-backs and a quick question if your plan is unusual. She likes knowing what you’re thinking.',
  'Ray Kowalski': 'Ray usually has a second opinion, especially on cardiac calls. Talk him through your reasoning and he’ll ease up. Skip the explanation and you’ll still get the work done, with commentary.',
  'Priya Nair': 'She’s keen to jump in, sometimes before she’s ready. Double-check her interpretation and watch her technique; confidence doesn’t always mean accuracy. She takes coaching well but needs close guidance.',
  'Darnell Hughes': 'He keeps an eye on scene safety and the clock. On trauma calls, the next piece of kit is often already in his hand. If you’re lingering, he’ll let you know.',
  'Brianna Solis': 'She knows the protocols, but you may need to keep things moving. Extra paperwork earns a sigh, heavy lifting gets a grumble, and she’s unlikely to offer for either.',
  'Tyler Beaumont': 'Expect complaints early and pushback when you give him a job. Keep a close eye on his work. If something goes wrong, he’ll probably blame the gear before looking at his own technique.',
  'Amara Diallo': 'She brings plenty of skill — and plenty of opinions. Expect advanced suggestions and a quick interruption if she spots danger. She may offer to take over; treatment decisions stay with you. Show her you have a solid plan and she’s a strong teammate.',
  'Jorge Medina': 'He’ll gravitate toward the family and help settle a tense scene. For unfamiliar care, give him a quick explanation and he’ll get on with it. People are his strong suit.',
  'Quinn Abernathy': 'Steady, quiet, and waiting for direction. Tell him what you need and he’ll handle it. His answers are brief and useful, but he won’t usually offer the next step.',
  'Captain Sandra Okonkwo': 'She gives you room to run your call and focuses on getting you the resources you need. Feedback usually comes in a quiet conversation after the handoff.',
  'Captain Frank Delucci': 'Newer approaches tend to get a raised eyebrow and a question about liability. Be ready to explain your plan, even when it’s sound. Paperwork is never far from his mind.',
  'Captain Yolanda Ferris': 'She’ll pitch in when things get complicated, flag mistakes without making a scene, and give credit when you get it right. A reassuring extra pair of hands.',
  'Captain Dennis Holt': 'He arrives eager to help and full of suggestions. Check those suggestions carefully — his confidence runs ahead of his clinical skills. He’s cheerful about being steered back on track.',
  'Danny Kowalczyk': 'He gets the BLS basics moving without much direction and knows exactly where his scope ends. When ALS arrives, he’s comfortable handing over the lead.',
  'Keisha Tremblay': 'She’s excited to use what she’s learning, sometimes suggesting an action ahead of her scope. Expect questions and the occasional reminder to stick to BLS. She’s quick to take a correction on board.',
  'Walt Garside': 'Clear, firm assignments help keep him moving. Otherwise, jobs tend to take a while, and carrying gear may come with a complaint. Expect to do some follow-up.',
  'Fatima Al-Rashid': 'She’s good at making older patients and people facing a language barrier feel heard. Give her a BLS task and she’ll quietly get it done. She’s straightforward about what’s outside her scope.',
  'Bo Hendricks': 'He’s quick to jump in and slow to admit a mistake. Watch his technique and be ready for an argument when you correct it. Calling for ALS may earn some pushback too.',
  'Captain Ruth Callahan': 'She takes care of the scene, the resources, and getting more help on the way. On a tough call, she may already be arranging ALS or a helicopter. Scope concerns get a quiet word aside.',
  'Captain Gord Beaulieu': 'Have your reasoning ready when you ask for ALS or air medical. He’s skeptical of newer gear and protocols, and may think you’re being overly cautious. Getting support can take some persistence.',
};

function buildCrewMemberCard(member) {
  const wrap = document.createElement('div');
  wrap.className = 'crew-member';

  // Status badge (live-updated by applyCrewStatus)
  const statusBadge = document.createElement('div');
  const roleKey = (member.role && member.role.startsWith('captain')) ? 'captain' : 'partner';
  statusBadge.id = 'crew-card-status-' + roleKey;
  statusBadge.className = 'crew-status-badge crew-status-on-scene';
  statusBadge.textContent = '● ON SCENE';
  wrap.appendChild(statusBadge);

  const role = document.createElement('div');
  role.className = 'crew-role-tag';
  role.textContent = ROLE_LABEL[member.role] || member.role || 'Crew';
  wrap.appendChild(role);

  const name = document.createElement('div');
  name.className = 'crew-name';
  name.textContent = member.name;
  wrap.appendChild(name);

  const portraitPath = window.CrewPortraits.find(member);
  if (portraitPath) {
    const portrait = document.createElement('img');
    portrait.className = 'crew-portrait';
    portrait.src = portraitPath;
    portrait.alt = member.custom
      ? 'Anonymous custom ' + roleKey + ' in EMS uniform'
      : member.name + ' in EMS uniform';
    portrait.width = 512;
    portrait.height = 512;
    portrait.decoding = 'async';
    portrait.addEventListener('error', () => portrait.remove(), { once: true });
    wrap.appendChild(portrait);
  }

  // Stat grid: competency / enthusiasm / confrontation
  const grid = document.createElement('div');
  grid.className = 'crew-stats';
  const STATS = [
    ['Competency',    member.competency],
    ['Enthusiasm',    member.enthusiasm],
    ['Confrontation', member.confrontation],
  ];
  for (const [label, value] of STATS) {
    if (!value) continue;
    const l = document.createElement('span');
    l.className = 'crew-stat-label';
    l.textContent = label;
    grid.appendChild(l);
    const v = document.createElement('span');
    v.className = 'crew-stat-value ' + value;
    v.textContent = value;
    grid.appendChild(v);
  }
  if (!member.custom) wrap.appendChild(grid);

  if (member.personality_notes) {
    const lbl = document.createElement('div');
    lbl.className = 'crew-section-label';
    lbl.textContent = member.custom ? 'Behavior description' : 'Personality';
    wrap.appendChild(lbl);
    const txt = document.createElement('div');
    txt.className = 'crew-notes';
    txt.textContent = member.personality_notes;
    wrap.appendChild(txt);
  }

  if (!member.custom && CREW_TENDENCIES[member.name]) {
    const lbl = document.createElement('div');
    lbl.className = 'crew-section-label';
    lbl.textContent = 'On-scene tendencies';
    wrap.appendChild(lbl);
    const txt = document.createElement('div');
    txt.className = 'crew-triggers';
    txt.textContent = CREW_TENDENCIES[member.name];
    wrap.appendChild(txt);
  }

  return wrap;
}

let crewIsLoaded = false;

function populateCrewPanel(crew) {
  crewPanelBody.innerHTML = '';
  if (!crew) { crewIsLoaded = false; return; }

  if (crew.partner) crewPanelBody.appendChild(buildCrewMemberCard(crew.partner));
  if (crew.captain) crewPanelBody.appendChild(buildCrewMemberCard(crew.captain));

  crewIsLoaded = !!(crew.partner || crew.captain);
}

function showCrewPanel() {
  if (!crewIsLoaded) return;
  crewPanel.classList.add('open');
}

function hideCrewPanel() {
  crewPanel.classList.remove('open');
}

crewPanelClose.addEventListener('click', hideCrewPanel);

crewBtn.addEventListener('click', () => {
  if (!crewIsLoaded) return;
  if (crewPanel.classList.contains('open')) {
    hideCrewPanel();
  } else {
    showCrewPanel();
  }
});

// ── Patient section in the field notepad ───────────────────────────────────

const notepadPatientBody = document.getElementById('notepad-patient');

const COMORBIDITY_LABELS = {
  compensated_cardiac_history: 'Cardiac Hx — HTN, hyperlipidemia, prior MI',
  metabolic_syndrome:          'Metabolic syndrome — T2DM, HTN, obesity',
  chronic_respiratory:         'Chronic respiratory — COPD, home O₂',
  anticoagulated:              'Anticoagulated — A-fib, warfarin / DOAC',
  renal_failure:               'ESRD on hemodialysis',
  polysubstance:               'Polysubstance use disorder',
  immunocompromised:           'Immunocompromised',
  pediatric_complex:           'Pediatric complex medical history',
  frail_elderly:               'Frail elderly — polypharmacy, dementia possible',
  otherwise_healthy:           'No significant PMH',
};

// demoSource = null means pending; string = who obtained demographics
let patientDemoSource      = null;
let secondPatientConfirmed = false;
let notebookPatients = [];
let notebookPatientId = null;

function buildPatientCard(patient, scenarioId, source = patientDemoSource) {
  const wrap = document.createElement('div');
  wrap.className = 'pcr-card';

  const incNum = scenarioId ? scenarioId.slice(-6).toUpperCase() : '------';
  const today  = new Date().toLocaleDateString('en-US', { month: '2-digit', day: '2-digit', year: '2-digit' });
  const hdr = document.createElement('div');
  hdr.className = 'pcr-hdr';
  hdr.innerHTML =
    '<div class="pcr-agency">EMS Terminal</div>' +
    '<div class="pcr-title">Pre-Hospital Patient Record</div>' +
    '<div class="pcr-incident-row">' +
      '<span>INC ' + incNum + '</span>' +
      '<span>' + today + '</span>' +
    '</div>';
  wrap.appendChild(hdr);

  function rule() {
    const d = document.createElement('div');
    d.className = 'pcr-section-rule';
    wrap.appendChild(d);
  }

  function field(label, value, tall) {
    const row = document.createElement('div');
    row.className = tall ? 'pcr-field pcr-field-top' : 'pcr-field';
    const lbl = document.createElement('span');
    lbl.className = 'pcr-label';
    lbl.textContent = label;
    const val = document.createElement('span');
    val.className = 'pcr-value';
    val.textContent = value;
    row.appendChild(lbl);
    row.appendChild(val);
    wrap.appendChild(row);
  }

  if (!source) {
    rule();
    const pending = document.createElement('div');
    pending.className = 'pcr-pending';
    pending.textContent = 'Demographics not yet obtained. Identify the patient or ask a crew member.';
    wrap.appendChild(pending);
  } else {
    rule();
    const nameParts = (patient.name || '').split(' ');
    const nameFormatted = nameParts.length >= 2
      ? nameParts.slice(1).join(' ').toUpperCase() + ', ' + nameParts[0]
      : (patient.name || 'Not obtained');
    field('NAME', nameFormatted);
    // Infants/neonates have patient.age === 0; show the months/days display instead.
    field('AGE', patient.age_display || (typeof patient.age === 'number' ? patient.age + ' years' : 'Not obtained'));
    field('SEX', patient.sex === 'male' ? 'Male' : patient.sex === 'female' ? 'Female' : (patient.sex || 'Not obtained'));

    rule();
    const pmh = COMORBIDITY_LABELS[patient.comorbidity] || patient.comorbidity || 'Not obtained';
    field('PMH', pmh, true);

    rule();
    const src = document.createElement('div');
    src.className = 'pcr-source';
    src.textContent = 'Courtesy of ' + source + '.';
    wrap.appendChild(src);
  }


  return wrap;
}

// Legacy single-patient snapshots remain readable while newer responses carry a roster.
function populateNotepadPatient(patient, scenarioId) {
  notebookPatients = patient ? [{ ...patient, id: 'patient_1', label: 'Primary patient', source: patientDemoSource }] : [];
  notebookPatientId = 'patient_1';
  renderPatientRecords(scenarioId);
}

function applyPatientRecords(patients, legacyPatient = null, source = null) {
  if (Array.isArray(patients)) {
    notebookPatients = patients;
  } else if (legacyPatient && !notebookPatients.length) {
    notebookPatients = [{ ...legacyPatient, id: 'patient_1', label: 'Primary patient', source }];
  } else if (source && notebookPatients.length) {
    const primary = notebookPatients.find(patient => patient.id === 'patient_1');
    if (primary) primary.source = source;
  }
  // Legacy multi-patient saves may know the focus without having a demographics record yet.
  if (focusedPatientId && !notebookPatients.some(patient => patient.id === focusedPatientId)) {
    notebookPatients = [...notebookPatients, { id: focusedPatientId, label: focusedPatientLabel }];
  }
  renderPatientRecords();
}

function renderPatientRecords(scenarioId = localTranscript?.meta?.scenario_id) {
  const selector = document.getElementById('notepad-patient-select');
  selector.replaceChildren();
  for (const patient of notebookPatients) {
    const option = document.createElement('option');
    option.value = patient.id;
    const label = patient.label || patient.id.replace('patient_', 'Patient ');
    option.textContent = label + (patient.source && patient.name ? ` — ${patient.name}` : '')
      + (patient.id === focusedPatientId ? ' (focused)' : '');
    selector.appendChild(option);
  }
  if (!notebookPatients.some(patient => patient.id === notebookPatientId)) {
    notebookPatientId = notebookPatients.find(patient => patient.id === focusedPatientId)?.id || notebookPatients[0]?.id || null;
  }
  selector.value = notebookPatientId || '';
  selector.disabled = notebookPatients.length < 2;
  document.getElementById('notepad-patient-picker').hidden = notebookPatients.length < 2;
  const patient = notebookPatients.find(patient => patient.id === notebookPatientId);
  ecgViewer.setPatient(notebookPatientId || focusedPatientId || 'patient_1');
  notepadPatientBody.replaceChildren();
  if (patient) notepadPatientBody.appendChild(buildPatientCard(patient, scenarioId, patient.source || null));
}

function refreshPatientCard() {
  renderPatientRecords();
}

document.getElementById('notepad-patient-select').addEventListener('change', event => {
  notebookPatientId = event.target.value;
  renderPatientRecords();
});

/**
 * Show the incoming-dispatch overlay before the first reply prints.
 * Resolves after the animation completes so the caller can await it.
 */
function animateDispatch() {
  return new Promise(resolve => {
    const HOLD_MS = 1700;   // how long the overlay stays fully visible
    const FADE_MS = 200;    // must match CSS transition duration

    dispatchOverlay.classList.add('visible');

    setTimeout(() => {
      dispatchOverlay.classList.remove('visible');
      setTimeout(resolve, FADE_MS);
    }, HOLD_MS);
  });
}


// Preserve the server-triggered loading/departure lifetimes and caller-owned
// sounds. CSS uses this clock for scenery, tire rotation and suspension.
const TRANSPORT_TIMING = Object.freeze({
  loading: Object.freeze({ hold: 2600, start: 100, travel: 2200, fade: 220 }),
  depart: Object.freeze({ hold: 1800, start: 700, travel: 1100, fade: 250 }),
  arrival: Object.freeze({ hold: 3150, start: 120, travel: 2390, fade: 220 }),
});
function animateTransportScene(id) {
  const overlay = document.getElementById(`${id}-overlay`);
  if (!overlay) return Promise.resolve();
  const timing = TRANSPORT_TIMING[id];
  overlay.classList.remove('visible');
  overlay.classList.remove('is-fading');
  overlay.style.setProperty('--transport-start', `${timing.start}ms`);
  overlay.style.setProperty('--transport-travel', `${timing.travel}ms`);
  overlay.style.setProperty('--transport-fade', `${timing.fade}ms`);
  void overlay.offsetWidth;
  overlay.classList.add('visible');
  const stopPrivacy = window.PatientPrivacy?.start(overlay);
  return new Promise(resolve => {
    setTimeout(() => {
      // Keep the final pose through the fade instead of snapping back to parked.
      overlay.classList.add('is-fading');
      setTimeout(() => {
        overlay.classList.remove('visible');
        overlay.classList.remove('is-fading');
        stopPrivacy?.();
        resolve();
      }, timing.fade);
    }, timing.hold);
  });
}
function animateLoading(patient) {
  window.TransportPatient?.apply(document.getElementById('loading-overlay'), patient);
  return animateTransportScene('loading');
}

function animateDrill(outcome) {
  return new Promise(resolve => {
    const HOLD_MS = 2200; // insertion, driver separation, then result
    const FADE_MS = 180;
    const overlay = document.getElementById('io-overlay');
    const label   = document.getElementById('io-label');
    if (!overlay) { playSound(getProcedureSound('io_access', outcome)); resolve(); return; }
    label.textContent = outcome;
    overlay.className = '';
    void overlay.offsetWidth;
    overlay.classList.add('visible');
    if (outcome) overlay.classList.add(`outcome-${outcome}`);
    const cancelAudio = scheduleSceneAudio({ resultSound: getProcedureSound('io_access', outcome), resultAt: 0,
      reduced: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches });
    setTimeout(() => {
      cancelAudio();
      overlay.classList.remove('visible');
      setTimeout(resolve, FADE_MS);
    }, HOLD_MS);
  });
}

// Presentation clocks only: simulation outcomes and elapsed time stay server-owned.
// CSS receives these values so sound, result and cleanup have one timing source.
const PROCEDURE_TIMING = Object.freeze({
  npa: Object.freeze({ hold: 4000, start: 0, cycle: 4000, result: 3600, sound: 3600 }),
  obstruction: Object.freeze({ hold: 3600, start: 0, cycle: 3600, result: 2500, sound: 2500 }),
  // The supplied slap has a 1.1s lead-in; starting it with the scene lands
  // its single impact as the dressing meets the chest at roughly 1s.
  chest_seal: Object.freeze({ hold: 4400, start: 0, cycle: 4400, result: 3000, sound: 3000, action: 'chest_slap', actionAt: 0 }),
  pacing: Object.freeze({ hold: 5200, start: 0, cycle: 5200, result: 1800, sound: 1800 }),
  // Discharge lands at 4.8s; keep the flash and outcome on that impact.
  defib: Object.freeze({ hold: 9426, start: 0, cycle: 9426, result: 4800, sound: 0 }),
  bleeding_control: Object.freeze({ hold: 4200, start: 0, cycle: 4200, result: 3100, sound: 3100, action: 'squelch' }),
  tourniquet: Object.freeze({ hold: 4400, start: 0, cycle: 4400, result: 3100, sound: 3100, action: 'squelch' }),
  bvm: Object.freeze({ hold: 2500, start: 350, cycle: 1500, result: 1900, sound: 350 }),
  lucas: Object.freeze({ hold: 1900, start: 100, cycle: 600, result: 1450, sound: 100 }),
  // The cymbal rises into the tube's first pass through the exposed cords.
  laryngoscope: Object.freeze({ hold: 7200, start: 0, cycle: 7200, result: 6480, sound: 6480, action: 'intubation', actionAt: 2600 }),
  goose: Object.freeze({ hold: 1700, sound: 160 }),
  sga: Object.freeze({ hold: 3400, start: 0, cycle: 3400, result: 2652, sound: 2652, action: 'airway_gulp', actionAt: 1950 }),
  ncd: Object.freeze({ hold: 3600, start: 0, cycle: 3600, result: 2280, sound: 2160 }),
  // Hold through the full recording (5.116 s), including its quiet tail.
  suction: Object.freeze({ hold: 5500, start: 0, cycle: 5500, result: 4400, sound: 4400, action: 'suction', actionAt: 100 }),
  opa: Object.freeze({ hold: 3600, start: 0, cycle: 3600, result: 2808, sound: 2808, action: 'airway_gulp', actionAt: 2150 }),
  scalpel: Object.freeze({ hold: 1150, start: 0, cycle: 1150, result: 650, sound: 345 }),
});
const PROCEDURE_FADE_MS = 220;
function hasProcedureAnimationSound(id) {
  return ECG_PROCS.has(id) || ['precordial_thump', 'medication_push', 'oxygen', 'cpap', 'bipap', 'peripheral_iv', 'needle_cricothyrotomy', 'io_access', 'cpr'].includes(id) || OBSTRUCTION_PROCS.has(id) || id === 'nasopharyngeal_airway' || DEFIB_PROCS.has(id) || id === 'chest_seal' || id === 'pacing' || id === 'bleeding_control' || id === 'tourniquet' || id === 'needle_decompression' || id === 'suction' || id === 'bvm' || id === 'lucas' || id === 'supraglottic_airway' || id === 'oropharyngeal_airway' || SCALPEL_PROCS.has(id) || LARYNGOSCOPE_PROCS.has(id);
}
// Scene cleanup cancels unstarted cues, but lets a started recording finish.
// Muting or backgrounding still stops all active and pending voices globally.
function scheduleSceneAudio({ action, actionAt = 100, resultSound, resultAt, offset, reduced = false }) {
  let cancelled = false;
  const sound = action || resultSound;
  const onVisibility = () => { if (document.hidden) cancel(); };
  const timer = setTimeout(() => {
    if (!cancelled && !document.hidden && sound) cancel.voice = playSound(sound, { offset });
  }, reduced ? 0 : action ? actionAt : resultAt);
  const cancel = () => {
    cancelled = true;
    clearTimeout(timer);
    document.removeEventListener?.('visibilitychange', onVisibility);
  };
  document.addEventListener?.('visibilitychange', onVisibility);
  return cancel;
}

// Share the heartbeat and tone clock; failed capture retains slow intrinsic beats.
function pacingHeartbeatTiming(outcome) {
  return { start: PROCEDURE_TIMING.pacing.result,
    cycle: outcome === 'FAILURE' ? 3000 : outcome === 'MARGINAL' ? 1200 : 600,
    count: ({ SUCCESS: 6, MARGINAL: 3, FAILURE: 2 })[outcome] || 0 };
}
function schedulePacingAudio(outcome) {
  const capture = pacingHeartbeatTiming(outcome);
  let cancelled = false;
  const onVisibility = () => { if (document.hidden) cancel(); };
  const timers = Array.from({ length: capture.count }, (_, i) => setTimeout(() => {
    if (!cancelled && !document.hidden) playSound('pacing_beep');
  }, capture.start + i * capture.cycle));
  const cancel = () => {
    cancelled = true;
    timers.forEach(clearTimeout);
    document.removeEventListener?.('visibilitychange', onVisibility);
  };
  document.addEventListener?.('visibilitychange', onVisibility);
  return cancel;
}

function configureAirwayPatient(patient) {
  const variant = window.TransportPatient?.variantFor(patient) || 'adult';
  const sex = patient?.sex === 'female' ? 'female' : 'male';
  const profile = variant === 'baby' ? 'baby' : variant === 'child' ? `child-${sex}` : sex;
  for (const id of ['laryngoscope', 'sga', 'opa', 'suction', 'npa', 'obstruction']) {
    document.getElementById(`${id}-overlay`)?.setAttribute('data-airway-profile', profile);
  }
  configureResuscitationPatient(patient);
}

function configureResuscitationPatient(patient) {
  const variant = window.TransportPatient?.variantFor(patient) || 'adult';
  const sex = patient?.sex === 'female' ? 'female' : 'male';
  const profile = variant === 'baby' ? 'baby' : variant === 'child' ? `child-${sex}` : sex;
  for (const id of ['cpr', 'bvm', 'lucas', 'chest_seal', 'defib', 'pacing', 'ekg', 'trauma', 'vacuum-mattress']) {
    const overlay = document.getElementById(`${id}-overlay`);
    // No infant LUCAS art: the presentation fallback is the existing child model.
    const selected = id === 'lucas' && profile === 'baby' ? 'child-male' : profile;
    overlay?.setAttribute('data-patient-profile', selected);
    overlay?.setAttribute('data-airway-profile', selected);
  }
}

function animateProcedureScene(id, procedureId, outcome) {
  const timing = PROCEDURE_TIMING[id];
  const overlay = document.getElementById(`${id}-overlay`);
  const label = document.getElementById(`${id}-label`);
  const sound = getProcedureSound(procedureId, outcome);
  // A missing optional scene must never stall the turn or swallow its sound.
  if (!overlay || !label) {
    if (id !== 'pacing' || pacingHeartbeatTiming(outcome).count) playSound(timing.action || sound);
    return Promise.resolve();
  }
  const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
  label.textContent = outcome || '';
  const header = document.getElementById(`${id}-header`);
  if (id === 'defib' && header) header.textContent = procedureId === 'cardioversion' ? 'SYNCHRONIZED CARDIOVERSION' : 'DEFIBRILLATION';
  if ((id === 'scalpel' || id === 'laryngoscope') && header) header.textContent = procedureId.replace(/_/g, ' ').toUpperCase();
  overlay.className = '';
  if (id === 'pacing') {
    const capture = pacingHeartbeatTiming(outcome);
    overlay.style.setProperty('--pacing-cycle', `${capture.cycle}ms`);
    overlay.style.setProperty('--pacing-captures', capture.count);
  }
  overlay.style.setProperty('--procedure-start', `${timing.start}ms`);
  overlay.style.setProperty('--procedure-cycle', `${timing.cycle}ms`);
  overlay.style.setProperty('--procedure-duration', `${timing.hold}ms`);
  overlay.style.setProperty('--procedure-result', `${timing.result}ms`);
  overlay.style.setProperty('--procedure-fade', `${PROCEDURE_FADE_MS}ms`);
  void overlay.offsetWidth; // Restart every layer, including consecutive identical rolls.
  if (outcome) overlay.classList.add(`outcome-${outcome}`);
  overlay.classList.add('visible');
  return new Promise(resolve => {
    // Reduced motion shows a still result, keeping the same bounded turn lifecycle.
    const cancelAudio = id === 'pacing' ? schedulePacingAudio(outcome)
      : scheduleSceneAudio({ action: timing.action, actionAt: timing.actionAt, resultSound: sound, resultAt: timing.sound, reduced });
    const sealRetries = id === 'chest_seal' && outcome === 'COMPLICATION' && !reduced
      ? [.47, .73].map(impact => scheduleSceneAudio({
        action: timing.action, actionAt: Math.round(timing.hold * impact) - 100, offset: 1,
      })) : [];
    const batteryStop = id === 'lucas' && outcome === 'COMPLICATION' ? setTimeout(() => {
      cancelAudio.voice?.pause();
    }, reduced ? 0 : timing.start + timing.cycle * 1.36) : null;
    setTimeout(() => {
      cancelAudio();
      sealRetries.forEach(cancel => cancel());
      if (batteryStop !== null) clearTimeout(batteryStop);
      // Keep the finished CSS pose during the fade. Removing `visible` here
      // restarted the artwork before the overlay had become transparent.
      overlay.classList.add('is-fading');
      setTimeout(() => {
        overlay.classList.remove('visible');
        overlay.classList.remove('is-fading');
        resolve();
      }, PROCEDURE_FADE_MS);
    }, timing.hold);
  });
}
function animateScalpel(procedureId, outcome) {
  return animateProcedureScene('scalpel', procedureId, outcome);
}

let cancelActiveShock = null;
function animateDefib(procedureId, outcome, { manual = false } = {}) {
  const overlay = document.getElementById('defib-overlay');
  const syncButton = document.getElementById('defib-sync');
  const shockButton = document.getElementById('defib-shock');
  const status = document.getElementById('defib-charge-status');
  const charge = document.getElementById('defib-charge');
  const label = document.getElementById('defib-label');
  if (!overlay || !syncButton || !shockButton || !status || !charge || !label) return Promise.resolve(null);
  cancelActiveShock?.();
  const needsSync = procedureId === 'cardioversion';
  let synchronized = !manual && needsSync;
  const CHARGE_MS = 2800;
  const RECOVERY_MS = 3800;
  const focusBefore = document.activeElement;
  overlay.className = 'shock-interactive shock-wait';
  overlay.setAttribute('aria-hidden', 'false');
  overlay.style.setProperty('--procedure-result', '1ms');
  overlay.style.setProperty('--procedure-fade', `${PROCEDURE_FADE_MS}ms`);
  document.getElementById('defib-header').textContent = needsSync ? 'SYNCHRONIZED CARDIOVERSION' : 'DEFIBRILLATION';
  label.textContent = '';
  status.textContent = 'Charging';
  charge.value = 0;
  syncButton.disabled = !manual || !needsSync;
  syncButton.setAttribute('aria-pressed', String(synchronized));
  shockButton.disabled = true;
  void overlay.offsetWidth;
  overlay.classList.add('visible');
  if (manual && needsSync) syncButton.focus();

  return new Promise(resolve => {
    let readyTimer, recoveryTimer, fadeTimer, readyVoice, shockVoice;
    const chargeVoice = playSound('defib_charge');
    const start = performance.now();
    const progressTimer = setInterval(() => {
      charge.value = Math.min(1, (performance.now() - start) / CHARGE_MS);
    }, 40);
    const chargeTimer = setTimeout(() => {
      clearInterval(progressTimer);
      charge.value = 1;
      chargeVoice?.pause();
      if (!manual) {
        discharge();
        return;
      }
      status.textContent = 'Charged';
      shockButton.disabled = false;
      if (document.activeElement !== syncButton) shockButton.focus();
      const keepReadyTone = () => {
        if (!soundEnabled || document.hidden || (readyVoice && !readyVoice.paused && !readyVoice.ended)) return;
        readyVoice = playSound('defib_ready', { loop: true });
      };
      keepReadyTone();
      // The mixer stops voices on mute or backgrounding. Restart only if it did.
      readyTimer = setInterval(keepReadyTone, 500);
    }, CHARGE_MS);
    const finish = result => {
      clearInterval(progressTimer);
      clearInterval(readyTimer);
      clearTimeout(chargeTimer);
      clearTimeout(recoveryTimer);
      clearTimeout(fadeTimer);
      chargeVoice?.pause();
      readyVoice?.pause();
      if (result === null) shockVoice?.pause();
      syncButton.onclick = shockButton.onclick = null;
      syncButton.disabled = shockButton.disabled = true;
      overlay.className = '';
      overlay.setAttribute('aria-hidden', 'true');
      if (overlay.contains(document.activeElement)) focusBefore?.focus();
      cancelActiveShock = null;
      resolve(result);
    };
    cancelActiveShock = () => finish(null);
    if (manual) {
      syncButton.onclick = () => {
        synchronized = !synchronized;
        syncButton.setAttribute('aria-pressed', String(synchronized));
      };
      shockButton.onclick = () => {
        if (!shockButton.disabled) discharge();
      };
    }
    function discharge() {
      shockButton.disabled = syncButton.disabled = true;
      clearInterval(readyTimer);
      readyVoice?.pause();
      const missedSync = needsSync && !synchronized;
      const result = missedSync ? 'COMPLICATION' : outcome;
      status.textContent = 'Shock delivered';
      label.textContent = result;
      overlay.classList.remove('shock-wait');
      overlay.classList.add(`outcome-${result}`);
      shockVoice = playSound(getProcedureSound(procedureId, result), { offset: 4.98 });
      recoveryTimer = setTimeout(() => {
        overlay.classList.add('is-fading');
        fadeTimer = setTimeout(() => finish(synchronized), PROCEDURE_FADE_MS);
      }, RECOVERY_MS);
    }
  });
}

function animateThorsHammer(outcome) {
  return new Promise(resolve => {
    const HOLD_MS = 1700;
    const FADE_MS = 220;
    const overlay = document.getElementById('thump-overlay');
    const label   = document.getElementById('thump-label');
    if (!overlay) { playSound(getProcedureSound('precordial_thump', outcome)); resolve(); return; }
    label.textContent = outcome;
    overlay.className = '';
    void overlay.offsetWidth;
    overlay.classList.add('visible');
    const cancelAudio = scheduleSceneAudio({ resultSound: getProcedureSound('precordial_thump', outcome), resultAt: 0,
      reduced: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches });
    setTimeout(() => {
      cancelAudio();
      overlay.classList.remove('visible');
      setTimeout(resolve, FADE_MS);
    }, HOLD_MS);
  });
}

function animateCPR(outcome) {
  return new Promise(resolve => {
    const HOLD_MS = 1650;
    const FADE_MS = 220;
    const overlay = document.getElementById('cpr-overlay');
    const label   = document.getElementById('cpr-label');
    if (!overlay) { playSound(getProcedureSound('cpr', outcome)); resolve(); return; }
    label.textContent = outcome || '';
    overlay.className = '';
    void overlay.offsetWidth;
    overlay.classList.add('visible');
    if (outcome) overlay.classList.add(`outcome-${outcome}`);
    const cancelAudio = scheduleSceneAudio({ resultSound: getProcedureSound('cpr', outcome), resultAt: 0,
      reduced: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches });
    setTimeout(() => {
      cancelAudio();
      overlay.classList.remove('visible');
      setTimeout(resolve, FADE_MS);
    }, HOLD_MS);
  });
}

function animateBVM(outcome) {
  return animateProcedureScene('bvm', 'bvm', outcome);
}

function animateLUCAS(outcome) {
  return animateProcedureScene('lucas', 'lucas', outcome);
}

function animateSuction(outcome) {
  return animateProcedureScene('suction', 'suction', outcome);
}

function animateSGA(outcome) {
  return animateProcedureScene('sga', 'supraglottic_airway', outcome);
}

function animateIV(outcome) {
  return new Promise(resolve => {
    const HOLD_MS = 2500; // insertion, flashback, threading, safety retraction, result
    const FADE_MS = 220;
    const overlay = document.getElementById('iv-overlay');
    const label   = document.getElementById('iv-label');
    if (!overlay) { playSound(getProcedureSound('peripheral_iv', outcome)); resolve(); return; }
    label.textContent = outcome || '';
    overlay.className = '';
    void overlay.offsetWidth;
    overlay.classList.add('visible');
    if (outcome) overlay.classList.add(`outcome-${outcome}`);
    const cancelAudio = scheduleSceneAudio({ resultSound: getProcedureSound('peripheral_iv', outcome), resultAt: 100,
      reduced: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches });
    setTimeout(() => {
      cancelAudio();
      overlay.classList.remove('visible');
      setTimeout(resolve, FADE_MS);
    }, HOLD_MS);
  });
}

function animateMedPush(outcome, route = 'IV', name = 'MEDICATION') {
  return new Promise(resolve => {
    const HOLD_MS = 2500; // connection, plunger stroke, fluid path, result
    const FADE_MS = 220;
    const overlay = document.getElementById('medpush-overlay');
    const label   = document.getElementById('medpush-label');
    if (!overlay) { playSound(getProcedureSound('medication_push', outcome)); resolve(); return; }
    label.textContent = outcome || '';
    const header = document.getElementById('medpush-header');
    if (header) header.textContent = route === 'IO' ? `IO · ${name}` : 'MEDICATION';
    overlay.className = '';
    if (route === 'IO') overlay.classList.add('is-io');
    void overlay.offsetWidth;
    overlay.classList.add('visible');
    if (outcome) overlay.classList.add(`outcome-${outcome}`);
    const cancelAudio = scheduleSceneAudio({ action: 'healing', resultSound: getProcedureSound('medication_push', outcome), resultAt: 1800,
      reduced: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches });
    setTimeout(() => {
      cancelAudio();
      overlay.classList.remove('visible');
      setTimeout(resolve, FADE_MS);
    }, HOLD_MS);
  });
}

// Explicit routes take precedence over server-provided drug animation defaults.
// Legacy rolls without either field retain the existing IV-push scene.
async function animateMedicationAdministration(roll) {
  const outcome = roll.no_roll ? 'SUCCESS' : roll.outcome;
  const routes = { PO: ['oralmed', 2600], SL: ['oralmed', 2600], BUCCAL: ['oralmed', 2600], IN: ['inmed', 2300], IM: ['immed', 2600], NEB: ['nebmed', 2800] };
  const route = roll.administration_route || roll.medication_animation_route;
  const scene = Object.hasOwn(routes, route) ? routes[route] : null;
  if (roll.medication_kind === 'fluid' || roll.medication_kind === 'blood') {
    const overlay = document.getElementById('infusion-overlay');
    if (overlay) {
      overlay.dataset.fluid = roll.medication_kind;
      overlay.dataset.route = route === 'IO' ? 'IO' : 'IV';
    }
    const header = document.getElementById('infusion-header');
    const name = roll.medication_name || (roll.medication_kind === 'blood' ? 'BLOOD' : 'IV FLUID');
    if (header) header.textContent = route === 'IO' ? `IO · ${roll.medication_name || roll.medication_kind.toUpperCase()} · PRESSURE INFUSION` : name;
    await animateRouteMedication('infusion', outcome, 3200);
  } else if (route === 'IO') {
    await animateMedPush(outcome, 'IO', roll.medication_name || 'MEDICATION');
  } else if (scene) await animateRouteMedication(scene[0], outcome, scene[1]);
  else await animateMedPush(outcome);
  if (roll.matched_drug) showDrugPanel(roll.matched_drug);
}

function animateRouteMedication(id, outcome, holdMs) {
  return new Promise(resolve => {
    const overlay = document.getElementById(`${id}-overlay`);
    const label = document.getElementById(`${id}-label`);
    const resultSound = getProcedureSound(id === 'oxygen' ? 'oxygen' : 'medication_push', outcome);
    const action = ['oxygen', 'nebmed', 'niv'].includes(id) ? 'oxygen_flow'
      : ({ oralmed: 'med_oral_action', immed: 'med_im_action', inmed: 'med_in_action' })[id] || 'healing';
    if (!overlay || !label) { playSound(action); resolve(); return; }
    const resultAt = ({ inmed: 1550, nebmed: 2100, niv: 2550 })[id] || 1900;
    overlay.style.setProperty('--route-result-delay', `${resultAt}ms`);
    label.textContent = outcome || '';
    overlay.className = 'route-med-overlay';
    void overlay.offsetWidth;
    overlay.classList.add('visible');
    if (outcome) overlay.classList.add(`outcome-${outcome}`);
    const cancelAudio = scheduleSceneAudio({ action, resultSound, resultAt,
      reduced: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches });
    setTimeout(() => {
      cancelAudio();
      const fade = () => {
        overlay.classList.remove('visible');
        setTimeout(resolve, 220);
      };
      // A slow cold decode must not let this longer pickup overlap the next roll.
      if (id === 'oralmed' && cancelAudio.voice) waitForSound(cancelAudio.voice).then(fade);
      else fade();
    }, holdMs);
  });
}

function animateNIV(roll) {
  const header = document.getElementById('niv-header');
  if (header) header.textContent = roll.procedure_id === 'bipap' ? 'BiPAP' : 'CPAP';
  return animateRouteMedication('niv', roll.no_roll ? 'SUCCESS' : roll.outcome, 3200);
}

function animateNCD(outcome, procedureId = 'needle_decompression') {
  if (procedureId === 'needle_decompression') return animateProcedureScene('ncd', procedureId, outcome);
  return new Promise(resolve => {
    const HOLD_MS = 2600;   // needle advance + the air-puff bursts + outcome mark
    const FADE_MS = 220;
    const overlay = document.getElementById('ncric-overlay');
    const label   = document.getElementById('ncric-label');
    const header  = document.getElementById('ncric-header');
    if (!overlay) { playSound(getProcedureSound('needle_cricothyrotomy', outcome)); resolve(); return; }
    if (header) header.textContent = procedureId.replace(/_/g, ' ').toUpperCase();
    label.textContent = outcome || '';
    overlay.className = '';
    void overlay.offsetWidth;
    overlay.classList.add('visible');
    if (outcome) overlay.classList.add(`outcome-${outcome}`);
    const cancelAudio = scheduleSceneAudio({ resultSound: getProcedureSound('needle_cricothyrotomy', outcome), resultAt: 1100,
      reduced: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches });
    setTimeout(() => {
      cancelAudio();
      overlay.classList.remove('visible');
      setTimeout(resolve, FADE_MS);
    }, HOLD_MS);
  });
}

function animateOPA(outcome) {
  return animateProcedureScene('opa', 'oropharyngeal_airway', outcome);
}

function animateTwelveLead(outcome, procedureId = 'twelve_lead') {
  return new Promise(resolve => {
    const HOLD_MS = 2600;   // covers placement and the outcome mark
    const FADE_MS = 220;
    const overlay = document.getElementById('ekg-overlay');
    const label   = document.getElementById('ekg-label');
    const sound = getProcedureSound(procedureId, outcome);
    if (!overlay) { playSound(sound); resolve(); return; }
    const { views, procedureViews } = TwelveLead.catalog;
    const view = procedureViews[procedureId] || 'standard';
    overlay.setAttribute('data-ecg-view', view);
    document.getElementById('ekg-header').textContent = view === 'standard' ? '12-LEAD EKG' : views[view].label;
    const frontLeads = view === 'posterior' ? views.standard.leads : views[view].leads;
    for (const electrode of overlay.querySelectorAll('#ekg-front [data-lead]')) {
      const lead = electrode.getAttribute('data-lead');
      electrode.querySelector('text').textContent = frontLeads[lead] || lead;
    }
    label.textContent = outcome || '';
    overlay.className = '';
    void overlay.offsetWidth;
    overlay.classList.add('visible');
    if (outcome) overlay.classList.add(`outcome-${outcome}`);
    const cancelAudio = scheduleSceneAudio({ resultSound: sound, resultAt: 1500,
      reduced: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches });
    setTimeout(() => {
      cancelAudio();
      overlay.classList.add('is-fading');
      setTimeout(() => {
        overlay.classList.remove('visible');
        overlay.classList.remove('is-fading');
        resolve();
      }, FADE_MS);
    }, HOLD_MS);
  });
}

async function animateLaryngoscope(procedureId, outcome) {
  const esophageal = outcome === 'COMPLICATION';
  if (esophageal) loadSoundBuffer('goose_honk');
  await animateProcedureScene('laryngoscope', procedureId, outcome);
  if (esophageal) await animateGoose();
}

function animateGoose() {
  const overlay = document.getElementById('goose-overlay');
  if (!overlay) return Promise.resolve();
  const { hold, sound } = PROCEDURE_TIMING.goose;
  overlay.style.setProperty('--goose-duration', `${hold}ms`);
  void overlay.offsetWidth;
  overlay.classList.add('visible');
  const cancelAudio = scheduleSceneAudio({ resultSound: 'goose_honk', resultAt: sound });
  return new Promise(resolve => {
    setTimeout(() => {
      cancelAudio();
      overlay.classList.add('is-fading');
      setTimeout(() => {
        overlay.classList.remove('visible');
        overlay.classList.remove('is-fading');
        resolve();
      }, PROCEDURE_FADE_MS);
    }, hold);
  });
}

function animateDepart() {
  return animateTransportScene('depart');
}

function animateArrival(phase) {
  const label = document.getElementById('arrival-label');
  if (!label) return Promise.resolve();
  label.textContent = phase === 'waiting' ? 'AT THE BAY · WAITING FOR A BED' : 'AT THE AMBULANCE BAY';
  playSound('sfx_arrival');
  return animateTransportScene('arrival').finally(() => stopSound('sfx_arrival'));
}

const FIELD_SCENE_TIMING = Object.freeze({ glucometry: 2750, trauma: 3150 });
const TRAUMA_ACTION_AUDIO = Object.freeze({
  packing: { action: 'squelch', start: .61 },
  dressing: { action: 'squelch', start: .76 },
  splint: { action: 'splint', start: .05 },
  binder: { action: 'splint', start: .05 },
  // The click peaks 107 ms into the file. Seat-device closes at 53%.
  collar: { action: 'collar_clip', start: .53, leadMs: 107 },
});
const SPLINT_REGION_NAMES = Object.freeze({
  'upper-arm': 'Upper arm', forearm: 'Forearm', hand: 'Hand', thigh: 'Thigh', 'lower-leg': 'Lower leg', foot: 'Ankle / foot',
});
const LCD_SEGMENTS = ['M5 2H16', 'M18 5L17 14', 'M17 19L16 28', 'M13 31H2', 'M0 28L1 19', 'M1 14L2 5', 'M4 16.5H14'];
const LCD_DIGITS = ['012345', '12', '01346', '01236', '1256', '02356', '023456', '012', '0123456', '012356'];

function showFieldScene(overlay, outcome, duration) {
  overlay.classList.remove('visible', 'is-fading', 'outcome-SUCCESS', 'outcome-MARGINAL', 'outcome-FAILURE', 'outcome-COMPLICATION');
  if (outcome) overlay.classList.add(`outcome-${outcome}`);
  overlay.style.setProperty('--field-duration', `${duration}ms`);
  void overlay.offsetWidth;
  overlay.classList.add('visible');
  return new Promise(resolve => {
    setTimeout(() => {
      overlay.classList.add('is-fading');
      setTimeout(() => {
        overlay.classList.remove('visible', 'is-fading');
        resolve();
      }, 180);
    }, duration);
  });
}

function animateGlucometry(glucose) {
  const overlay = document.getElementById('glucometry-overlay');
  if (!overlay) return Promise.resolve();
  const displayed = String(Math.round(glucose));
  const text = glucose > 600 ? 'HI' : glucose < 20 ? 'LO' : displayed;
  const digits = text === displayed ? text.padStart(3, ' ') : '';
  overlay.querySelectorAll('[data-lcd-digit]').forEach((path, i) => {
    const segments = LCD_DIGITS[digits[i]] || '';
    path.setAttribute('d', Array.from(segments, index => LCD_SEGMENTS[index]).join(' '));
  });
  document.getElementById('glucometry-display-code').textContent = digits ? '' : text;
  document.getElementById('glucometry-unit').style.display = digits ? '' : 'none';
  document.getElementById('glucometry-label').textContent = `${displayed} mg/dL`;
  return showFieldScene(overlay, null, FIELD_SCENE_TIMING.glucometry);
}

function animateVacuumMattress(roll) {
  const overlay = document.getElementById('vacuum-mattress-overlay');
  if (!overlay) return Promise.resolve();
  document.getElementById('vacuum-mattress-result').textContent = roll.outcome || '';
  return showFieldScene(overlay, roll.outcome, FIELD_SCENE_TIMING.trauma);
}

function animateTraumaScene(variant, roll) {
  const overlay = document.getElementById('trauma-overlay');
  if (!overlay) return Promise.resolve();
  const { outcome, splint_region: region = 'forearm', splint_site: site, splint_side: side } = roll;
  const device = roll.splint_device || '';
  const titles = {
    packing: 'WOUND PACKING', dressing: 'PRESSURE DRESSING', collar: 'CERVICAL COLLAR',
    binder: 'PELVIC BINDER', sling: 'SLING AND SWATHE', splint: device === 'traction' ? 'TRACTION SPLINT' : 'SPLINTING',
  };
  const anatomy = variant === 'splint' ? [side, site || SPLINT_REGION_NAMES[region]].filter(Boolean).join(' ') : variant === 'sling' ? side : '';
  overlay.dataset.trauma = variant;
  overlay.dataset.region = region;
  overlay.dataset.side = side || '';
  overlay.dataset.splint = device;
  document.getElementById('trauma-header').textContent = [titles[variant], anatomy && anatomy.toUpperCase()].filter(Boolean).join(' · ');
  document.getElementById('trauma-label').textContent = outcome || '';
  const duration = FIELD_SCENE_TIMING.trauma;
  const durationPromise = showFieldScene(overlay, outcome, duration);
  const cue = TRAUMA_ACTION_AUDIO[variant];
  if (!cue || (variant === 'collar' && outcome === 'COMPLICATION')) return durationPromise;
  if (variant === 'collar' && soundEnabled) loadSoundBuffer(cue.action).catch(() => {});
  const cancelAudio = scheduleSceneAudio({
    action: cue.action,
    actionAt: duration * cue.start - (cue.leadMs ?? 0),
    reduced: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  });
  return durationPromise.finally(cancelAudio);
}

/**
 * Show a d20 roll animation, resolve when the overlay has faded out.
 * @param {string} procedureId   e.g. 'peripheral_iv'
 * @param {number} roll          the actual d20 result (1-20)
 * @param {number|number[]} dc   DC value(s)
 * @param {string} outcome       'SUCCESS' | 'MARGINAL' | 'FAILURE' | 'COMPLICATION'
 */
async function animateDiceRoll(procedureId, roll, dc, outcome, target) {
  // Warm the cues while the dice overlay is playing.
  if ((procedureId === 'defibrillation' || procedureId === 'cardioversion') && soundEnabled) {
    for (const cue of ['defib_charge', 'defib_ready', getProcedureSound(procedureId, outcome)]) {
      loadSoundBuffer(cue).catch(() => {});
    }
  }
  if (procedureId === 'pacing') loadSoundBuffer('pacing_beep');
  const sound = getOutcomeSound(outcome);
  const dropAt = DICE_DROP_SECONDS[sound] * 1000;
  // Start the full recording once. Wait for actual playback so a cold decode or
  // mobile audio activation cannot leave the animation ahead of the buildup.
  const voice = playSound(sound, { offset: 0 });
  const started = waitForSound(voice, 'playing');
  const finished = waitForSound(voice);
  await started;
  return new Promise(resolve => {
    const HOLD_MS = 550;
    const FADE_MS = 200;
    diceProcEl.textContent = OBSTRUCTION_PROCS.has(procedureId) ? 'REMOVE OBSTRUCTION' : procedureId.replace(/_/g, ' ').toUpperCase();
    if (target) diceProcEl.textContent += ` · ${target.toUpperCase()}`;
    const dcLabel = Array.isArray(dc) ? dc.join(' / ') : dc;
    diceDCEl.textContent = `DC ${dcLabel}`;
    diceOutcomeEl.textContent = '';
    diceOutcomeEl.className = '';
    diceNumberEl.textContent = '?';
    diceSvgEl.style.setProperty('--dice-roll-duration', `${dropAt}ms`);
    diceOverlay.classList.add('visible');
    diceSvgEl.setAttribute('class', 'rolling');

    const startedAt = performance.now();
    let numberStep = -1;
    const tick = () => {
      // Follow the audio clock when audible; keep a timed visual fallback when
      // muted, interrupted, unavailable, or returning from the background.
      const elapsed = voice && !voice.paused && !voice.ended
        ? voice.currentTime * 1000 : performance.now() - startedAt;
      if (elapsed < dropAt) {
        // Keep the spin on the compositor; changing SVG text repaints the die.
        // Cycle at 20 Hz regardless of display refresh rate, without catching
        // up missed numbers after a busy frame.
        const step = Math.floor(elapsed / 50);
        if (step !== numberStep) {
          numberStep = step;
          diceNumberEl.textContent = Math.floor(Math.random() * 20) + 1;
        }
        requestAnimationFrame(tick);
      } else {
        diceNumberEl.textContent = roll;
        diceSvgEl.setAttribute('class', outcome);
        diceOutcomeEl.textContent = outcome;
        diceOutcomeEl.className = `visible ${outcome}`;
        setTimeout(async () => {
          // The next procedure may start only after the entire result tail.
          await finished;
          diceOverlay.classList.remove('visible');
          setTimeout(() => {
            diceOutcomeEl.className = '';
            diceSvgEl.setAttribute('class', '');
            diceNumberEl.textContent = '?';
            resolve();
          }, FADE_MS);
        }, HOLD_MS);
      }
    };
    requestAnimationFrame(tick);
  });
}

// ── Magic 8-ball easter egg ───────────────────────────────────────────────

const EIGHT_BALL = [
  'IT IS\nCERTAIN', 'IT IS\nDECIDEDLY\nSO', 'WITHOUT\nA DOUBT',
  'YES\nDEFINITELY', 'YOU MAY\nRELY ON\nIT', 'AS I SEE\nIT, YES',
  'MOST\nLIKELY', 'OUTLOOK\nGOOD', 'YES', 'SIGNS\nPOINT TO\nYES',
  'REPLY\nHAZY', 'ASK\nAGAIN\nLATER', 'BETTER NOT\nTELL YOU\nNOW',
  'CANNOT\nPREDICT\nNOW', 'CONCENTRATE\nAND ASK\nAGAIN',
  "DON'T\nCOUNT ON\nIT", 'MY REPLY\nIS NO', 'MY SOURCES\nSAY NO',
  'OUTLOOK\nNOT SO\nGOOD', 'VERY\nDOUBTFUL',
];

const eightball         = document.getElementById('eightball');
const eightballResponse = document.getElementById('eightball-response');
const eightballDialog   = document.getElementById('eightball-dialog');
const eightballShake    = document.getElementById('eightball-shake');
const eightballHint     = document.getElementById('eightball-hint');
const eightballTexture  = document.getElementById('eightball-texture');
const eightballSource   = document.getElementById('eightball-source');
const eightballAnswer   = document.getElementById('eightball-answer-art');
const eightballTimers   = new Set();
let lastEightballAnswer = null;

function renderEightballTexture() {
  const context = eightballTexture.getContext?.('2d');
  if (!context) {
    eightballSource.hidden = false;
    eightballTexture.hidden = true;
    return;
  }
  const size = eightballTexture.width;
  context.clearRect(0, 0, size, size);
  context.drawImage(eightballSource, 0, 0, size, size);
  const pixels = context.getImageData(0, 0, size, size);
  // A modest source resolution and fine, fixed grain suggest an old web image.
  // Keep the full shading range; the result should still look photographic.
  for (let i = 0; i < pixels.data.length; i += 4) {
    if (!pixels.data[i + 3]) continue;
    const grain = (((Math.imul(i + 8, 1103515245) >>> 16) & 255) / 255 - .5) * 4;
    for (let channel = 0; channel < 3; channel++) {
      pixels.data[i + channel] = Math.round((pixels.data[i + channel] + grain) / 2) * 2;
    }
  }
  context.putImageData(pixels, 0, 0);
}

function renderEightballAnswer(answer) {
  const context = eightballAnswer.getContext?.('2d');
  if (!context) return;
  // The shell supplies the deliberately low-resolution texture. Keep the
  // lettering sharp at the phone's actual pixel density, including after rotation.
  const resolution = Math.max(180, Math.ceil((eightballShake.clientWidth || 360)
    * .484 * .88 * Math.min(window.devicePixelRatio || 1, 3)));
  if (eightballAnswer.width !== resolution) {
    eightballAnswer.width = resolution;
    eightballAnswer.height = resolution;
  }
  const size = eightballAnswer.width;
  context.clearRect(0, 0, size, size);
  context.save();
  context.scale(size / 100, size / 100);
  const lines = answer.split('\n');
  const fontSize = lines.length === 1 ? 18 : 15.5;
  const firstBaseline = lines.length === 1 ? 45 : lines.length === 2 ? 36 : 31;
  context.font = `700 ${fontSize}px PixelOperator, Arial, sans-serif`;
  context.fillStyle = '#e9e3ff';
  context.textAlign = 'center';
  context.textBaseline = 'alphabetic';
  lines.forEach((line, index) => {
    const baseline = firstBaseline + index * 15.5;
    // Fit the full letter height within the sloping sides at each baseline.
    // A long line is condensed gently rather than making the whole answer tiny.
    const availableWidth = 96 * (98 - (baseline + 2)) / 91 - 10;
    context.fillText(line, 50, baseline, availableWidth);
  });
  context.restore();
}

eightballSource.addEventListener('load', renderEightballTexture);
if (eightballSource.complete && eightballSource.naturalWidth) renderEightballTexture();
document.fonts?.ready.then(() => {
  if (lastEightballAnswer) renderEightballAnswer(lastEightballAnswer);
});
window.addEventListener('resize', () => {
  if (eightballDialog.open && lastEightballAnswer) renderEightballAnswer(lastEightballAnswer);
});

function clearEightballTimers() {
  for (const timer of eightballTimers) clearTimeout(timer);
  eightballTimers.clear();
}

function eightballAfter(delay, callback) {
  const timer = setTimeout(() => { eightballTimers.delete(timer); callback(); }, delay);
  eightballTimers.add(timer);
}

function closeEightball() {
  if (!eightballDialog.open) return;
  clearEightballTimers();
  eightballDialog.classList.add('is-closing');
  eightballAfter(240, () => eightballDialog.close());
}

function shakeEightball(event) {
  clearEightballTimers();
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  eightball.classList.remove('shaking');
  void eightball.offsetWidth; // restart animation
  eightball.classList.add('shaking');
  eightballDialog.classList.remove('is-closing', 'is-revealed', 'is-shaking', 'is-floating', 'is-settled');
  eightballDialog.classList.toggle('is-reroll', eightballDialog.open);
  eightballDialog.classList.toggle('is-keyboard', event?.detail === 0);
  eightballResponse.textContent = '';
  renderEightballAnswer('');
  eightballHint.textContent = 'Shaking…';

  const begin = () => {
    if (!eightballDialog.open) eightballDialog.showModal();
    void eightballShake.offsetWidth;
    eightballDialog.classList.add('is-shaking', 'is-floating');
    eightballShake.focus({ preventScroll: true });
    eightballAfter(reduced ? 80 : 1050, () => {
      // A second tap always produces a fresh answer, even after a rapid reroll.
      const answers = EIGHT_BALL.filter(answer => answer !== lastEightballAnswer);
      lastEightballAnswer = answers[Math.floor(Math.random() * answers.length)];
      eightballResponse.textContent = lastEightballAnswer;
      renderEightballAnswer(lastEightballAnswer);
      eightballHint.textContent = reduced ? 'Tap the ball to ask again' : 'The answer is surfacing…';
      eightballDialog.classList.remove('is-shaking');
      eightballDialog.classList.add('is-revealed');
      eightballAfter(reduced ? 0 : 1750, () => {
        eightballDialog.classList.add('is-settled');
        eightballHint.textContent = 'Tap the ball to ask again';
        eightballAfter(4800, closeEightball);
      });
    });
  };
  // Let the little toolbar icon visibly shake before the full-screen entrance.
  if (eightballDialog.open || reduced) begin();
  else eightballAfter(280, begin);
}

eightball.addEventListener('click', shakeEightball);
eightballShake.addEventListener('click', shakeEightball);
eightballDialog.addEventListener('pointerdown', () => eightballDialog.classList.remove('is-keyboard'));
eightballDialog.addEventListener('keydown', event => {
  if (event.key === 'Tab') eightballDialog.classList.add('is-keyboard');
});
eightballDialog.addEventListener('click', event => {
  if (!event.target.closest('#eightball-shake')) closeEightball();
});
eightballDialog.addEventListener('cancel', event => {
  event.preventDefault();
  closeEightball();
});
eightballDialog.addEventListener('close', () => {
  clearEightballTimers();
  eightballDialog.classList.remove('is-closing', 'is-revealed', 'is-shaking', 'is-reroll', 'is-floating', 'is-settled', 'is-keyboard');
  eightballResponse.textContent = '';
  eightball.classList.remove('shaking');
  eightball.focus({ preventScroll: true });
});

eightball.addEventListener('animationend', () => eightball.classList.remove('shaking'));


// ── Export transcript ─────────────────────────────────────────────────────

function confirmDebugExport(onConfirm) {
  showConfirm({ title: 'DEBUG TRANSCRIPT', body: 'Caution: this transcript is messy and includes backend data, hidden scenario details, and engine logs. It is meant for sending to the developer for debugging purposes.', confirmLabel: 'DOWNLOAD DEBUG TRANSCRIPT', onConfirm });
}

function debriefEmailButton(id) {
  const button = PracticeUI.el('button', 'Send debug debrief');
  button.type = 'button';
  button.className = 'export-btn';
  button.addEventListener('click', () => openDebriefEmail(id, button));
  return button;
}

async function openDebriefEmail(id, trigger) {
  const dialog = document.createElement('dialog');
  dialog.className = 'debrief-email-dialog practice-review';
  const titleId = `debrief-email-title-${newOperationId()}`;
  const noteId = `debrief-email-note-${newOperationId()}`;
  dialog.setAttribute('aria-labelledby', titleId);
  const title = PracticeUI.el('h2', 'SEND DEBUG DEBRIEF');
  title.id = titleId;
  const description = PracticeUI.el('p', 'Send this call’s debug debrief directly to M. Trapp. It includes your conversation, hidden scenario details, and engine logs.');
  const label = PracticeUI.el('label', 'Your message (optional)');
  label.htmlFor = noteId;
  const note = document.createElement('textarea');
  note.id = noteId;
  note.rows = 5;
  note.maxLength = 5000;
  note.placeholder = 'What happened? What should I look at?';
  const count = PracticeUI.el('small', '0 / 5,000 characters');
  const status = PracticeUI.el('p', 'Checking email availability…', 'debrief-email-status');
  status.setAttribute('role', 'status');
  const actions = PracticeUI.el('div', undefined, 'debrief-email-actions');
  const send = PracticeUI.el('button', 'Send report');
  send.type = 'submit';
  send.disabled = true;
  const close = PracticeUI.el('button', 'Cancel');
  close.type = 'button';
  close.addEventListener('click', () => dialog.close());
  const form = document.createElement('form');
  actions.append(send, close);
  form.append(label, note, count, status, actions);
  dialog.append(title, description, form);
  document.body.append(dialog);
  dialog.addEventListener('close', () => { dialog.remove(); trigger.focus(); }, { once: true });
  note.addEventListener('input', () => { count.textContent = `${note.value.length.toLocaleString()} / 5,000 characters`; });
  let sending = false;
  dialog.addEventListener('cancel', event => { if (sending) event.preventDefault(); });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (send.disabled || sending) return;
    sending = true;
    send.disabled = true;
    close.disabled = true;
    note.disabled = true;
    send.textContent = 'Sending…';
    status.textContent = 'Sending your message and debug debrief…';
    try {
      await apiPost(`/api/scenario/${encodeURIComponent(id)}/debrief/email`, { message: note.value });
      status.textContent = 'Report submitted. Thank you for helping improve the simulator!';
      send.textContent = 'Report submitted';
      close.textContent = 'Done';
    } catch (error) {
      status.textContent = error.message;
      send.disabled = error.code === 'email_unavailable';
      send.textContent = 'Try again';
      note.disabled = false;
    } finally {
      sending = false;
      close.disabled = false;
    }
  });
  dialog.showModal();
  try {
    const data = await apiGet('/api/scenario/debrief-email/status');
    if (!dialog.open) return;
    send.disabled = !data.available;
    status.textContent = data.available ? 'The full debug debrief will be attached automatically.'
      : 'Email reports are not available yet. You can still download the debug transcript.';
  } catch {
    if (dialog.open) {
      send.disabled = false;
      status.textContent = 'Could not check availability. You can try sending the report.';
    }
  }
}

async function exportTranscript(debug = false) {
  if (!localTranscript) return;
  // Pull the server-side seed + engine log so exports carry the ground truth
  // and dice record for post-run analysis. Falls back gracefully if the
  // server session has expired.
  let backend = null;
  if (sessionId) {
    try { backend = await apiGet(`/api/scenario/${sessionId}/transcript`); } catch (_) { /* session gone */ }
  }
  const text = formatTranscript(localTranscript, backend, { debug });
  const ts   = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  downloadFile(`ems-${debug ? 'debug-' : ''}transcript-${ts}.txt`, text);
}

function formatBackendSection(t, backend) {
  const lines = [];
  lines.push('BACKEND DATA — GROUND TRUTH & ENGINE LOG (for analysis)');
  lines.push('═'.repeat(60));
  lines.push('');

  const seed = backend && backend.seed;
  if (seed) {
    lines.push('[SEED / GROUND TRUTH]');
    lines.push(`  Scenario ID:     ${seed.scenario_id}`);
    lines.push(`  Category:        ${seed.category} | Difficulty: ${seed.difficulty} | Region: ${seed.region}`);
    lines.push(`  Presentation:    ${seed.presentation}`);
    if (seed.true_diagnosis) lines.push(`  True diagnosis:  ${seed.true_diagnosis}`);
    if (seed.reveal_trigger) lines.push(`  Reveal trigger:  ${seed.reveal_trigger}`);
    lines.push(`  Hidden case key: ${seed.hint || '(none)'}`);
    if (seed.special_flags) lines.push(`  Special flags:   ${seed.special_flags}`);
    lines.push(`  Trajectory:      ${seed.trajectory} | Deterioration threshold: ${seed.decompensation_clock ?? 'none'} min`);
    lines.push(`  Complication:    ${seed.complication_type}`);
    lines.push(`  Crew:            partner ${seed.crew_partner} | captain ${seed.crew_captain} | backup on arrival: ${seed.backup_present_on_arrival}`);
    if (seed.total_scene_minutes != null) lines.push(`  Total call time: ${Math.round(seed.total_scene_minutes)} min`);
    lines.push('');
    if (Array.isArray(seed.events) && seed.events.length) {
      lines.push('[ENGINE EVENT LOG]');
      for (const ev of seed.events) {
        const t2 = `T+${Number(ev.scene_minute ?? 0).toFixed(1)}m`;
        if (ev.event_type === 'procedure') {
          const dice = ev.dice_roll != null ? ` d20=${ev.dice_roll} vs DC${ev.dc_value} -> ${ev.outcome}` : ` ${ev.outcome || ''}`;
          lines.push(`  ${t2} procedure ${ev.procedure_id}${ev.patient && ev.patient !== 'primary' ? ' [' + ev.patient + ']' : ''}${ev.target ? ' [' + ev.target + ']' : ''}${dice}`);
        } else {
          lines.push(`  ${t2} ${ev.event_type}${ev.detail ? ' — ' + ev.detail : ''}`);
        }
      }
      lines.push('');
    }
  } else {
    lines.push('(server session unavailable — seed/ground truth not included)');
    lines.push('');
  }

  lines.push('[PER-TURN CLIENT LOG — rolls, vitals, suppressed mentions]');
  for (const turn of (backend?.turns || t.turns || [])) {
    const minute = turn.sceneMinute ?? turn.scene_minute;
    const tm = minute != null ? `T+${Math.round(minute)}m` : 'T+?';
    lines.push(`  ${tm} > ${(turn.user || '').slice(0, 90)}`);
    for (const r of (turn.rolls || [])) {
      if (r.no_roll) { lines.push(`      ${r.procedure_id} (${r.continued ? 'established care continued' : 'no roll — routine'})`); continue; }
      if (r.multi_roll) {
        const parts = (r.rolls || []).map(x => `d20=${x.roll} vs DC${x.dc} -> ${x.outcome}`).join(' | ');
        lines.push(`      roll: ${r.procedure_id}${r.matched_drug ? ' (' + r.matched_drug + ')' : ''} ${parts}`);
      } else {
        lines.push(`      roll: ${r.procedure_id}${r.matched_drug ? ' (' + r.matched_drug + ')' : ''}${r.target ? ' [' + r.target + ']' : ''} d20=${r.roll} vs DC${r.dc} -> ${r.outcome}${r.disadvantage ? ' (dis)' : ''}`);
      }
    }
    if (turn.suppressed && turn.suppressed.length) {
      lines.push(`      suppressed: ${turn.suppressed.map(s => (s.matchedKey || s.procedure_id)).join(', ')}`);
    }
    if (turn.vitals) {
      const v = Object.entries(turn.vitals).map(([k, raw]) => `${k}=${raw && typeof raw === 'object' ? ('value' in raw ? raw.value : JSON.stringify(raw)) : raw}`).join(' ');
      lines.push(`      vitals: ${v}`);
    }
  }
  lines.push('');

  // Full seed object — every field the engine rolled and injected, nothing
  // curated out. Redundant with the summary above by design; this guarantees
  // no injected value is ever silently dropped from the export.
  if (seed) {
    lines.push('[FULL SEED OBJECT — every injected field, verbatim]');
    lines.push(JSON.stringify(seed, null, 2));
    lines.push('');
  }

  // The complete system prompt actually sent to the model: the assembled seed
  // block (all numbered rules + patient card + scenario injection). This is
  // literally everything that was injected to shape the run.
  if (backend && backend.systemPrompt) {
    lines.push('[INJECTED SYSTEM PROMPT — assembled seed block sent to the model]');
    lines.push(backend.systemPrompt);
    lines.push('');
  }

  if (backend?.messages) lines.push('[MODEL MESSAGE LOG]', JSON.stringify(backend.messages, null, 2), '');
  return lines;
}

function formatTranscript(t, backend, { debug = false } = {}) {
  const { meta, debriefText } = t;
  const turns = backend?.turns || t.turns;
  const patientOutcome = backend?.patientOutcome || t.patientOutcome;
  const review = backend?.learningReview || t.learningReview;
  const lines = [];

  // ── Header ──────────────────────────────────────────────────────────────
  lines.push(debug ? 'EMS TERMINAL — DEBUG TRANSCRIPT' : 'EMS TERMINAL — CALL REVIEW');
  lines.push('═'.repeat(60));
  lines.push('');
  if (meta) {
    if (meta.instructor_mode || backend?.seed?.instructor_mode) lines.push('Instructor mode');
    if (backend?.seed?.timestamp_start) lines.push(`Call date:      ${new Date(backend.seed.timestamp_start).toLocaleString()}`);
    if (review && backend?.seed?.presentation) lines.push(`Call:           ${backend.seed.presentation}`);
    lines.push(`Category:       ${(meta.category || '').toUpperCase()}`);
    lines.push(`Difficulty:     ${meta.difficulty || ''}`);
    lines.push(`Provider Level: ${meta.provider_level || ''}`);
    lines.push(`Region:         ${typeof meta.region === 'object' ? meta.region.name || '' : meta.region || ''}`);
    if (meta.patient) {
      const p = meta.patient;
      lines.push(`Patient:        ${p.age ? p.age + 'yo' : (p.age_display || '')} ${p.sex || ''}`);
      if (p.weight_kg) lines.push(`Weight:         ${p.weight_kg} kg`);
      if (p.chief_complaint) lines.push(`Chief Complaint: ${p.chief_complaint}`);
    }
    lines.push(`Generated:      ${new Date().toLocaleString()}`);
  }
  lines.push('');

  // ── Conversation ─────────────────────────────────────────────────────────
  lines.push('CONVERSATION');
  lines.push('─'.repeat(60));
  lines.push('');

  if (Array.isArray(turns)) {
    for (const turn of turns) {
      if ((turn.sceneMinute ?? turn.scene_minute) != null) lines.push(`T+${turn.sceneMinute ?? turn.scene_minute} min`);
      lines.push('> ' + (turn.user || '').split('\n').join('\n  '));
      lines.push('');
      if (turn.assistant) {
        lines.push(turn.assistant);
        lines.push('');
      }
    }
  }

  // ── Learning Review ──────────────────────────────────────────────────────
  if (review || debriefText) {
    lines.push(PracticeUI.exportText(review || { debriefText, timeline: [] }, { debug }), '');
  }
  if (patientOutcome) {
    lines.push('PATIENT OUTCOME', '─'.repeat(60), '', patientOutcome, '');
  }

  // ── Backend data (ground truth + engine log) ─────────────────────────────
  if (debug) {
    if (backend?.debriefText) lines.push('DEVELOPER DEBRIEF', backend.debriefText, '');
    const renderConsole = backend?.renderConsole;
    lines.push('[RENDER CONSOLE — server diagnostics for this run]');
    if (renderConsole?.entries?.length) {
      if (renderConsole.dropped) lines.push(`(${renderConsole.dropped} older entries omitted)`);
      for (const entry of renderConsole.entries) lines.push(JSON.stringify(entry));
    } else {
      lines.push('(No server console entries were captured for this export.)');
    }
    lines.push('');
    lines.push(...formatBackendSection(t, backend));
  }

  lines.push('─'.repeat(60));
  lines.push('Generated by EMS TERMINAL  |  onscenesim.com');

  return lines.join('\n');
}

function downloadFile(filename, text) {
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url  = URL.createObjectURL(blob);
  const a    = document.createElement('a');
  a.href     = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}


// ── Session resume ────────────────────────────────────────────────────────────

async function checkResume() {
  try {
    const data = await apiGet('/api/scenario/resume');
    updateResumeTile(data.session || null);
  } catch (_) {
    updateResumeTile(null);
  }
}

function updateResumeTile(snap) {
  const tile = document.getElementById('resume-tile');
  const body = document.getElementById('resume-tile-body');
  if (!tile || !body) return;

  if (!snap) {
    tile.classList.remove('resume-active');
    tile.onclick = null;
    body.textContent = '— NO RECENT RUN —';
    return;
  }

  const m = snap.meta || {};
  const minutesAgo = snap.savedAt ? Math.round((Date.now() - snap.savedAt) / 60000) : null;
  const timeLabel = minutesAgo !== null
    ? (minutesAgo < 2 ? 'just now' : minutesAgo < 60 ? `${minutesAgo}m ago` : `${Math.round(minutesAgo / 60)}h ago`)
    : '';
  const parts = [
    m.category       ? m.category.toUpperCase() : null,
    m.difficulty     || null,
    m.provider_level || null,
    snap.turns && snap.turns.length ? `${snap.turns.length} turns` : null,
    timeLabel        || null,
  ].filter(Boolean);

  body.textContent = parts.join(' · ');
  tile.classList.add('resume-active');
  tile.onclick = () => resumeFromSnapshot(snap);
}

async function resumeFromSnapshot(snap, { rollback = false } = {}) {
  resetVitals({ preserveNotes: rollback });
  notebookPatients = [];
  notebookPatientId = null;
  sessionId       = snap.session_id;
  rollbackState = snap.rollback || { remaining: 2, available: false, revision: 0 };
  blackCloud?.restore(sessionId, snap.catastrophe);
  monitorView.restore(snap.turns);
  if (snap.closed && snap.progressScope === 'guest') recordGuestProgress(sessionId, { completed: true, completionXP: snap.completionXP || 0, category: snap.meta?.category });
  isClosed        = snap.closed || false;
  waitingDebrief  = false;
  // Restore transport phase so the skip button reflects where the call left off.
  hasPlayedLoading = snap.hasLoaded || false;
  hasPlayedDepart  = snap.moving    || false;
  hasAnimatedDeparture = snap.moving || !!snap.transportDest;
  arrivedAtHospital = snap.arrivedAtHospital || false;  // server-persisted — keeps END after resume
  window._isMoving = hasPlayedDepart; // keeps CPR/defib transport sounds correct
  currentHospitals = (snap.meta && snap.meta.hospitals) || null;
  destinationShown = false;   // re-presented below if the call is still in the back

  localTranscript = {
    meta:        snap.meta || {},
    turns:       (snap.turns || []).map(t => ({ user: t.user, assistant: t.assistant,
      rolls: t.rolls || [], suppressed: t.suppressed || [], vitals: t.vitals || null,
      scene_minute: t.sceneMinute ?? null })),
    debriefText: snap.debriefText || null,
    patientOutcome: snap.patientOutcome || null,
    learningReview: snap.learningReview ? { ...snap.learningReview,
      debriefText: snap.debriefText || null } : null,
  };

  output.innerHTML = '';

  const m = snap.meta || {};
  updateDialogueColors({ crew: snap.crew, patients: snap.patients, patient: m.patient }, true);

  skipBtn.disabled = isClosed;
  updateSkipBtn();

  currentSceneMinute = snap.sceneMinute || 0;
  monitorSceneMinute = currentSceneMinute;
  scenarioStartTime = Date.now() - currentSceneMinute * 60 * 1000;

  startScreen.style.display = 'none';
  terminal.style.display    = 'flex';
  adjustForViewport();

  if (!rollback) print('[Session restored]', 'system');
  if (m.scenario_id) print(`Scenario ID: ${m.scenario_id}`, 'system');
  printHr();

  for (const turn of (snap.turns || [])) {
    print(`> ${turn.user}`, 'user');
    for (const r of (turn.rolls || [])) printRoll(r);
    if (turn.rolls && turn.rolls.length) printHr();
    printReply(turn.assistant);
    printHr();
  }

  // Patient was loaded — re-flash the destination binary after a resume. If the
  // unit is already en route, it renders locked with the chosen side marked.
  if (hasPlayedLoading) showDestinationPanel(snap.transportDest || null);
  if (snap.transportDest) lockDestinationPanel(snap.transportDest, snap.transport?.phase);
  shownHospitalBay = hospitalBay(snap.transport);
  renderTransportStatus(snap.transport);

  applyPatientFocus(snap.patient_focus, snap.multi_patient || snap.second_patient);
  applyVitals(snap.lastVitals || null);
  ecgViewer.update((snap.turns || []).flatMap(t => t.twelveLeads || []));

  if (snap.crew) populateCrewPanel(snap.crew);

  // Restore header chips — backup + crew positions (server-persisted)
  applyBackupStatus(snap.backup || { status: 'not_called', eta: null });
  if (snap.crewStatus) applyCrewStatus(snap.crewStatus);

  patientDemoSource = snap.demo_source || null;
  secondPatientConfirmed = snap.second_patient || false;
  applyPatientRecords(snap.patients, snap.meta?.patient, patientDemoSource);

  if (isClosed) {
    setInputEnabled(false);
    if (snap.debriefText) {
      if (!localTranscript.learningReview || localTranscript.learningReview.version < 5) {
        try { localTranscript.learningReview = (await apiGet(`/api/scenario/${sessionId}/transcript`)).learningReview; }
        catch (_) { /* show the debrief even if the session export is unavailable */ }
      }
      output.appendChild(PracticeUI.learning(localTranscript.learningReview || {
        debriefText: snap.debriefText, timeline: [] }));
      showNewScenarioBtn();
    } else showDebriefCTA();
  } else {
    setLoading(false);
    focusActionInput();
  }
  configureTurnTimer(snap.timed_mode, snap.turns.length, !rollback);
}

// ── Vitals monitor strip ─────────────────────────────────────────────────────

const ecgViewer = TwelveLeadViewer.mount(document, {autoInterpret: monitorAutoInterpret});

const vitalsPanel     = document.getElementById('vitals-panel');
const vitalsExpand    = document.getElementById('vitals-expand');

// All possible field names we render from the [VITALS:] tag
const VITAL_FIELDS = ['HR', 'BP', 'SpO2', 'ETCO2', 'RR', 'Rhythm', 'Temp', 'Glucose', 'GCS', 'Pain', 'CapRefill'];

// Episodic fields carry a measurement timestamp and get staleness coloring
const VITAL_EPISODIC = new Set(['BP', 'Temp', 'Glucose', 'CapRefill']);

let currentVitals      = null;   // last parsed vitals object from server
let currentSceneMinute = 0;      // most recent server scene_minute
let monitorSceneMinute = 0;      // authoritative in-game time; never advances with wall-clock staleness
let stalenessInterval  = null;

// ── ECG rhythm strip ─────────────────────────────────────────────────────────
// A monitor-style sweeping trace in the vitals bar, driven by the Rhythm and
// HR fields of the [VITALS:] tag. The pen sweeps left→right with an erase gap
// ahead of it (like a real LIFEPAK), wrapping at the right edge. Each rhythm
// token the engine can emit gets its own waveform generator.

const RHYTHM_RATE_DEFAULT = TwelveLead.rates;

const STRIP_SPEED = 46;   // CSS px per second of sweep
const STRIP_GAP   = 12;   // erase gap ahead of the pen

const rhythmStrip = {
  canvas: document.getElementById('rhythm-strip'),
  ctx: null, dpr: 1, w: 0, h: 0,
  sizeDirty: true,
  active: false, type: null, rate: 80,
  ectopy: 'none', ectopyCount: 0,
  clock: 0, x: 0, penY: null, lastTs: null, raf: null,
  beats: [], horizon: 0, beatCount: 0,
  waveSeed: Math.random() * 10000,
  motionSeed: Math.random() * 10000, motionMix: 0, artifactPreview: 'auto',
  hrBeats: [], hrLastBeat: -Infinity, hrNextUpdate: 0, hrDisplayed: null,
};
if (rhythmStrip.canvas) rhythmStrip.ctx = rhythmStrip.canvas.getContext('2d');
const stripResizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(() => {
  rhythmStrip.sizeDirty = true;
  if (!rhythmStrip.active) stripIdle();
}) : null;
if (rhythmStrip.canvas) stripResizeObserver?.observe(rhythmStrip.canvas);

// Map whatever the model wrote into one of the generator keys. The prompt
// specifies exact tokens (sinus_tach, AV_block_3, VF, ...) but be liberal.
function normalizeRhythm(raw) {
  return TwelveLead.normalizeRhythm(raw);
}

function stripSizeCanvas() {
  const s = rhythmStrip, c = s.canvas;
  if (!c) return false;
  const dpr = window.devicePixelRatio || 1;
  // Reading clientWidth/clientHeight on every frame can flush unrelated DOM
  // updates. ResizeObserver invalidates this cache, including hide/show changes.
  if (stripResizeObserver && !s.sizeDirty && s.dpr === dpr) return s.w > 0 && s.h > 0;
  const w = c.clientWidth, h = c.clientHeight;
  s.sizeDirty = false;
  s.dpr = dpr; s.w = w; s.h = h;
  if (!w || !h) return false;
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
  }
  return true;
}

/* Schedule QRS complexes out to `until` seconds of strip time. */
function stripSchedule(until) {
  const s = rhythmStrip, type = s.type;
  if (type === 'vf' || type === 'torsades' || type === 'asystole') { s.horizon = until; return; }
  const hr = s.rate || RHYTHM_RATE_DEFAULT[type] || 75;
  while (s.horizon < until) {
    let interval = 60 / Math.max(hr, 15);
    let beat = { wide: false, p: false, pr: 0.16, pacer: false, dropped: false };
    switch (type) {
      case 'afib':
        interval *= 0.65 + Math.random() * 0.7;   // irregularly irregular
        break;
      case 'av_block_3':
        beat.wide = true;                          // escape rhythm; Ps drawn analytically
        break;
      case 'av_block_2_i':
      case 'av_block_2_ii': {
        const group = type === 'av_block_2_i' ? 4 : 3;
        s.beatCount++;
        beat.p = true;
        beat.pr = type === 'av_block_2_i' ? 0.16 + 0.05 * (s.beatCount % group) : 0.18;
        beat.dropped = (s.beatCount % group) === 0;  // P without a QRS
        break;
      }
      case 'av_block_1':
        beat.p = true; beat.pr = 0.34;
        break;
      case 'vt':
      case 'idioventricular':
        beat.wide = true;
        break;
      case 'paced':
        beat.wide = true; beat.pacer = true;
        break;
      case 'hyperk':
        beat.hyperk = true;   // flattened P, widened QRS, tall tented T
        break;
      case 'sodium_blockade':
        beat.sodiumBlockade = true;
        break;
      case 'aflutter':
        beat.flutter = true;
        break;
      case 'sinus': case 'sinus_tach': case 'sinus_brad': case 'pea':
        beat.p = true;
        break;
      // svt, junctional: narrow, no P — defaults are already right
    }
    const ectopic = TwelveLead.ectopyTiming(s.ectopy, s.ectopyCount++);
    interval *= ectopic.factor;
    if (ectopic.pvc) beat = {pvc:true, p:false, wide:true};
    beat.t = s.horizon + interval;
    s.beats.push(beat);
    s.horizon += interval;
  }
  while (s.beats.length && s.beats[0].t < s.clock - 1.5) s.beats.shift();
}

function gaus(dt, sigma) { return Math.exp(-(dt * dt) / (2 * sigma * sigma)); }

// Smooth deterministic noise. Unlike a short sum of fixed-frequency sine
// waves, this does not settle into an obvious repeating motif on the monitor.
function stripNoise(t, frequency, seed) {
  const x = t * frequency;
  const i = Math.floor(x);
  const f = x - i;
  const smooth = f * f * f * (f * (f * 6 - 15) + 10);
  const hash = n => {
    const v = Math.sin((n + seed) * 12.9898 + seed * 78.233) * 43758.5453;
    return 2 * (v - Math.floor(v)) - 1;
  };
  return hash(i) + (hash(i + 1) - hash(i)) * smooth;
}

/* One beat's contribution at time offset dt from its QRS. */
function stripBeatY(dt, b) {
  if (b.pvc) return TwelveLead.pvcSignal('II', dt);
  if (b.sodiumBlockade) return TwelveLead.sodiumBlockSignal('II',dt);
  let y = 0;
  if (b.p) y += 0.14 * gaus(dt + b.pr, 0.022);            // P wave
  if (b.dropped) return y;                                 // blocked — P only
  if (b.pacer) {
    // Pacer spike then a wide rsR'-style (bundle-branch) double-peaked complex
    if (Math.abs(dt + 0.045) < 0.008) y += 1.3;            // spike
    y += 0.55 * gaus(dt, 0.016);                           // r
    y += -0.22 * gaus(dt - 0.038, 0.014);                  // s
    y += 0.95 * gaus(dt - 0.075, 0.024);                   // R' (dominant)
    y += -0.30 * gaus(dt - 0.34, 0.07);                    // discordant T
    return y;
  }
  if (b.hyperk) {
    // Hyperkalemia: no visible P, moderately widened QRS, tall tented T
    y += 0.85 * gaus(dt, 0.020);                           // widened R
    y += -0.30 * gaus(dt - 0.045, 0.022);                  // widened S
    y += 0.65 * gaus(dt - 0.26, 0.045);                    // tall peaked T
    return y;
  }
  if (b.wide) {
    y += 0.95 * gaus(dt, 0.032) - 0.45 * gaus(dt - 0.06, 0.032);
    y += -0.28 * gaus(dt - 0.30, 0.07);                    // discordant T
  } else {
    y += -0.08 * gaus(dt + 0.028, 0.008);                  // q
    y += 1.0  * gaus(dt, 0.011);                           // R
    y += -0.28 * gaus(dt - 0.030, 0.012);                  // S
    y += (b.flutter ? .03 : .24) * gaus(dt - 0.30, 0.045); // T is largely obscured by flutter
  }
  return y;
}

// Cosmetic contact/motion texture, independent of physiology and procedure
// outcomes. Scene episodes are uncommon; transport adds a fine, varying grain.
// Only the lab overrides artifactPreview. Players have nothing to fix here.
function stripArtifactY(t, mode = rhythmStrip.artifactPreview, mix = rhythmStrip.motionMix) {
  if (mode === 'clean') return 0;
  const seed=rhythmStrip.motionSeed;
  const hash=n=>{const v=Math.sin(n*127.1+seed)*43758.5453;return v-Math.floor(v);};
  const smooth=x=>{x=Math.max(0,Math.min(1,x));return x*x*(3-2*x);};
  const block=Math.floor(t/28),within=t-block*28;
  const start=2+hash(block+3)*6,duration=7+hash(block+7)*8;
  const episode=smooth((within-start)/1.4)*(1-smooth((within-start-duration)/1.8));
  const scene=(hash(401)<.60&&hash(block+31)<.32?episode:0)*(.065+.035*hash(block+15));
  const travel=(.09+.035*stripNoise(t,.31,seed+71))*(.7+.3*Math.sin(t*.47+seed)**2);
  const level=mode==='scene'?.085:mode==='transport'?travel:scene*(1-mix)+travel*mix;
  const grain=.50*stripNoise(t,12.7,seed+40)+.32*stripNoise(t,25.3,seed+51)+.18*stripNoise(t,4.1,seed+60);
  const drift=.18*stripNoise(t,.63,seed+83);
  // Keep a near-flat arrest trace near-flat; texture must not imitate VF.
  const scale=rhythmStrip.type==='asystole'?.18:['vf','torsades'].includes(rhythmStrip.type)?.5:1;
  return scale*level*(grain+drift);
}

/* Trace amplitude (−1..1.3) at strip time t. */
function stripY(t) {
  const s = rhythmStrip, type = s.type;
  if (type === 'asystole') {
    return 0.02 * Math.sin(t * 1.7) + 0.012 * Math.sin(t * 4.3);
  }
  if (type === 'torsades') {
    // Rapid, broad polymorphic complexes whose amplitude waxes, narrows to the
    // baseline, and returns with the opposite axis: the classic "twisting of
    // the points" appearance. A small quadrature component prevents an
    // implausibly dead-flat instant at each axis crossing.
    const hz = Math.max(150, Math.min(260, s.rate || 220)) / 60;
    const carrier = 2 * Math.PI * (hz * t + 0.055 * stripNoise(t, 0.7, s.waveSeed + 3));
    const twist = Math.sin(2 * Math.PI * 0.18 * t + s.waveSeed);
    const complex = 0.78 * Math.sin(carrier) + 0.22 * Math.sin(2 * carrier - 0.45);
    return 0.92 * twist * complex + 0.08 * Math.sin(carrier + Math.PI / 2);
  }
  if (type === 'vf') {
    // Aperiodic, band-limited noise gives VF continuously changing cycle
    // length and morphology. The old fixed sine stack formed a conspicuous
    // short loop that could be mistaken for organized polymorphic VT.
    const seed = s.waveSeed;
    const warpedT = t + 0.035 * stripNoise(t, 1.15, seed + 41);
    const envelope = 0.72 + 0.24 * stripNoise(t, 0.62, seed + 67);
    return envelope * (0.68 * stripNoise(warpedT, 6.6, seed + 11)
                     + 0.30 * stripNoise(warpedT, 12.7, seed + 23)
                     + 0.14 * stripNoise(warpedT, 22.9, seed + 37));
  }
  let y = 0;
  if (type === 'hyperk_sine') return TwelveLead.sineSignal('II',t,s.rate,s.flutterOrigin);
  if (type === 'aflutter') y += TwelveLead.flutterSignal(t,s.rate,s.flutterOrigin);
  if (type === 'afib')     y += 0.05 * Math.sin(2 * Math.PI * 7.7 * t)
                              + 0.035 * Math.sin(2 * Math.PI * 12.3 * t + 1.2);
  if (type === 'av_block_3') {                                            // independent Ps at ~90
    const pInt = 60 / 90;
    const d = ((t % pInt) + pInt) % pInt;
    y += 0.14 * gaus(d < pInt / 2 ? d : d - pInt, 0.022);
  }
  for (const b of s.beats) {
    const dt = t - b.t;
    if (dt < -0.6 || dt > 0.6) continue;
    y += stripBeatY(dt, b);
  }
  return y;
}

// Display-only electrical rate. AFib follows recently completed R–R intervals,
// not the future beats scheduled ahead of the pen. Other rhythms have a small
// acquisition/readout fluctuation around the current clinical rate.
const HR_READOUT_INTERVAL = 5;
function trackStripHeartBeats(s, t = s.clock) {
  for (const b of s.beats) {
    if (b.dropped || b.t > t || b.t <= s.hrLastBeat) continue;
    s.hrBeats.push(b.t); s.hrLastBeat=b.t;
  }
  s.hrBeats=s.hrBeats.slice(-4);
}
function stripHeartRateReadout(s, t = s.clock) {
  if (!s.type) return null;
  if (s.rate === 0 || ['vf','asystole'].includes(s.type)) return 0;
  trackStripHeartBeats(s,t);
  if (t < .9) return Math.round(s.rate);
  const jitter=stripNoise(Math.floor(t/HR_READOUT_INTERVAL),1.7,s.waveSeed+211);
  let estimate=s.rate;
  if (s.type==='afib' && s.hrBeats.length>=2) {
    const last=s.hrBeats.length-1;
    const rr=s.hrBeats[last]-s.hrBeats[last-1];
    const previous=last>=2?s.hrBeats[last-1]-s.hrBeats[last-2]:rr;
    estimate=60/(.85*rr+.15*previous);
  }
  return Math.max(1,Math.min(300,Math.round(estimate+(s.type==='afib'?1:2)*jitter)));
}

function refreshStripHeartRate(force = false) {
  const s=rhythmStrip;
  if (!s.active) return;
  // Keep collecting R–R intervals while the slower numeric display is held.
  trackStripHeartBeats(s);
  const held=s.hrDisplayed!==null && s.clock<s.hrNextUpdate;
  if (held && !force) return;
  const reading=held?s.hrDisplayed:stripHeartRateReadout(s);
  if (reading===null) return;
  const text=String(reading);
  if (force || text!==s.hrDisplayed) {
    for (const el of document.querySelectorAll('[data-vital="HR"]')) {
      if (el.textContent!==text) el.textContent=text;
    }
    s.hrDisplayed=text;
  }
  if (!held) s.hrNextUpdate=s.clock+HR_READOUT_INTERVAL;
}

function stripFrame(ts) {
  const s = rhythmStrip;
  if (!s.active) return;
  s.raf = requestAnimationFrame(stripFrame);
  if (!stripSizeCanvas() || !s.ctx) return;
  if (s.lastTs === null) s.lastTs = ts;
  let dt = (ts - s.lastTs) / 1000;
  s.lastTs = ts;
  if (dt <= 0) return;
  if (dt > 0.25) dt = 0.25;               // tab was backgrounded — don't lurch
  s.motionMix += ((window._isMoving ? 1 : 0) - s.motionMix) * (1-Math.exp(-dt/1.2));

  stripSchedule(s.clock + dt + 2);

  const ctx = s.ctx;
  ctx.save();
  ctx.scale(s.dpr, s.dpr);
  const baseline = s.h * 0.62;
  const amp = s.h * 0.40;
  const targetX = s.x + STRIP_SPEED * dt;
  ctx.strokeStyle = '#2ee76a';
  ctx.lineWidth = 1.4;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.beginPath();
  // The pen persists across frames: a 60fps frame advances less than one
  // sample step, so each frame must draw FROM last frame's endpoint or the
  // path degenerates into isolated moveTo points and nothing renders.
  if (s.penY === null) s.penY = baseline;
  let prevDraw = s.x % s.w;
  ctx.moveTo(prevDraw, s.penY);
  const step = 0.75;
  for (let x = s.x + step; ; x += step) {
    if (x > targetX) x = targetX;
    const t = s.clock + (x - s.x) / STRIP_SPEED;
    const drawX = x % s.w;
    const y = baseline - amp * Math.max(-1.05, Math.min(1.35, stripY(t)+stripArtifactY(t)));
    if (drawX < prevDraw) ctx.moveTo(drawX, y);   // wrapped past the right edge
    else ctx.lineTo(drawX, y);
    prevDraw = drawX;
    s.penY = y;
    if (x >= targetX) break;
  }
  ctx.stroke();
  // Erase gap ahead of the pen (wraps around the edge)
  const gapX = targetX % s.w;
  ctx.clearRect(gapX + 1, 0, STRIP_GAP, s.h);
  if (gapX + 1 + STRIP_GAP > s.w) ctx.clearRect(0, 0, gapX + 1 + STRIP_GAP - s.w, s.h);
  ctx.restore();

  s.clock += dt;
  s.x = targetX % s.w;
  refreshStripHeartRate();
}

/* Dim dashed baseline when no rhythm is on the monitor. */
function stripIdle() {
  const s = rhythmStrip;
  if (!stripSizeCanvas() || !s.ctx) return;
  const ctx = s.ctx;
  ctx.save();
  ctx.scale(s.dpr, s.dpr);
  ctx.clearRect(0, 0, s.w, s.h);
  ctx.strokeStyle = 'rgba(46, 231, 106, 0.22)';
  ctx.setLineDash([3, 5]);
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(2, s.h * 0.62);
  ctx.lineTo(s.w - 2, s.h * 0.62);
  ctx.stroke();
  ctx.restore();
}

function setRhythmStrip(rhythmRaw, hr, ectopyRaw) {
  const s = rhythmStrip;
  if (!s.canvas) return;
  const rhythm = normalizeRhythm(rhythmRaw);
  const definition = TwelveLead.catalog.rhythms[rhythm];
  const type = definition.waveform;
  const ectopy = TwelveLead.resolveEctopy(ectopyRaw, rhythmRaw);
  const rate = definition.noRate ? 0 : (hr && hr > 0) ? hr : RHYTHM_RATE_DEFAULT[rhythm];
  if (s.active && type === s.type && ectopy === s.ectopy && Math.abs(rate - s.rate) < 1) return;  // unchanged
  const wasActive = s.active;
  const previousType = s.type;
  s.type = type;
  s.rate = rate;
  s.ectopy = ectopy;
  s.ectopyCount = 0;
  if (type !== previousType && (type === 'vf' || type === 'torsades')) {
    s.waveSeed = Math.random() * 10000;
  }
  s.beats = [];
  s.hrBeats=[]; s.hrLastBeat=-Infinity; s.hrNextUpdate=0; s.hrDisplayed=null;
  s.beatCount = 0;
  s.horizon = s.clock + 0.2;   // new rhythm picks up just ahead of the pen
  if (!wasActive) {
    s.active = true;
    s.lastTs = null;
    s.clock = 0; s.x = 0; s.penY = null; s.horizon = 0.2;
    if (stripSizeCanvas() && s.ctx) {
      s.ctx.clearRect(0, 0, s.canvas.width, s.canvas.height);
    }
    s.raf = requestAnimationFrame(stripFrame);
  }
  s.flutterOrigin = s.horizon + 60 / Math.max(rate,15);
}

function stopRhythmStrip() {
  const s = rhythmStrip;
  if (!s.canvas) return;
  s.active = false;
  s.type = null;
  s.hrBeats=[]; s.hrLastBeat=-Infinity; s.hrDisplayed=null;
  if (s.raf) { cancelAnimationFrame(s.raf); s.raf = null; }
  stripIdle();
}

/* Feed the strip from a vitals snapshot (Rhythm gated on monitor placement). */
function updateRhythmStrip(vitals) {
  const raw = vitals ? vitals.Rhythm : null;
  const val = (raw && typeof raw === 'object') ? raw.value : raw;
  if (!val) { stopRhythmStrip(); return; }
  const hrRaw = vitals.HR;
  const hrVal = Number((hrRaw && typeof hrRaw === 'object') ? hrRaw.value : hrRaw);
  setRhythmStrip(val, Number.isFinite(hrVal) ? hrVal : null, vitals.Ectopy);
  refreshStripHeartRate(true);
}

window.addEventListener('resize', () => {
  rhythmStrip.sizeDirty = true;
  if (!rhythmStrip.active) stripIdle();
});

// ── Pulse ox pleth and compact monitor selection ────────────────────────────
const capnoStrip = Capnography.createStrip(document.getElementById('capno-strip'));
function updateCapnography(vitals) {
  const signal=Capnography.fromVitals(vitals);
  capnoStrip.update(signal);
  const ceiling = Capnography.scale(signal);
  document.getElementById('capno-scale').textContent = ceiling === 20 ? 'CO₂ · 12 s · 0–20 mmHg' : 'CO₂ · 12 s';
  document.getElementById('capno-waveform').hidden=!signal||signal.status==='unplaced';
  const status=document.getElementById('capno-status');
  const source=signal&&signal.status!=='unplaced'?({nasal:'Nasal',airway:'Inline',mask:'Mask',unknown:''})[signal.source]:'';
  status.textContent=source;
  status.title=source;
  status.setAttribute('aria-label',source);
  document.getElementById('capno-rr').textContent=signal?.status==='connected'&&signal.rate!=null?String(signal.rate):'—';
  document.getElementById('monitor-capno-rr').textContent=document.getElementById('capno-rr').textContent;
  document.getElementById('capno-source').textContent=source;
  const cell=document.getElementById('rhythm-cell');
  const available=!!signal&&signal.status!=='unplaced';
  const newlyPlaced=available&&cell.dataset.capnoAvailable!=='true';
  cell.dataset.capnoAvailable=String(available);
  selectMonitorWaveform(newlyPlaced&&window.matchMedia('(max-width: 900px)').matches?'capno':cell.dataset.waveform);
}
window.addEventListener('resize',()=>capnoStrip.resize());
const plethStrip = PlethWaveform.createStrip(document.getElementById('pleth-strip'), {
  meters: document.querySelectorAll('.spo2-pulse-fill'),
});
const pulseOxReadout = PlethWaveform.createReadout({
  pi: document.getElementById('spo2-signal-badge'),
  status: document.getElementById('spo2-signal-status'),
});
const waveformToggle = document.getElementById('waveform-toggle');

function selectMonitorWaveform(value) {
  const cell = document.getElementById('rhythm-cell');
  const available = cell.dataset.capnoAvailable === 'true';
  const state = value === 'capno' && available ? {
    selected: 'capno', text: 'CO₂ ⇄', label: 'Show ECG waveform', pressed: 'true',
  } : PlethWaveform.selection(value);
  cell.dataset.waveform = state.selected;
  const name = { ecg: 'ECG', pleth: 'SpO₂', capno: 'CO₂' }[state.selected];
  waveformToggle.innerHTML = `<small>WAVEFORM</small><span>${name} ▾</span>`;
  waveformToggle.setAttribute('aria-label', `Choose waveform: ${name}`);
  // A previously hidden idle canvas had no dimensions until this selection.
  if (!rhythmStrip.active) stripIdle();
  plethStrip.resize();
  capnoStrip.resize();
}
window.addEventListener('resize', () => plethStrip.resize());

function updatePlethStrip(vitals) {
  // Old saved sessions still have plain SpO2 without the structured signal.
  const legacy = vitals?.SpO2;
  const legacyValue = legacy && typeof legacy === 'object' ? legacy.value : legacy;
  const signal = vitals?.PulseOx || (typeof legacyValue === 'number' ? {
    quality: 'good', reliable: true, reason: 'reliable', pulseRate: Number(vitals.HR?.value ?? vitals.HR) || 75,
  } : null);
  plethStrip.update(signal);
  pulseOxReadout.update(signal);
  document.getElementById('pleth-strip').setAttribute('aria-label',
    ['SpO₂ pleth waveform', PlethWaveform.description(signal)].filter(Boolean).join(': '));
}

function formatVitalDisplay(name, raw) {
  // raw is either a primitive (HR/SpO2/etc.) or { value, t, tMin } for episodic
  const value = (raw && typeof raw === 'object' && 'value' in raw) ? raw.value : raw;
  if (value === undefined || value === null || value === '') return null;
  return name === 'CapRefill' ? `${value} s` : String(value);
}

function formatStamp(raw) {
  if (raw && typeof raw === 'object' && raw.t) return raw.t;
  return '';
}

function vitalAgeMin(raw) {
  if (!raw || typeof raw !== 'object' || typeof raw.tMin !== 'number') return null;
  return Math.max(0, currentSceneMinute - raw.tMin);
}

function stalenessClass(ageMin) {
  if (ageMin === null) return '';
  if (ageMin > 10) return 'vital-stale-bad';
  if (ageMin > 5)  return 'vital-stale-warn';
  return '';
}

const monitorView = MonitorUI.mount(document, {
  getPatient: () => ({ id: focusedPatientId || 'patient_1', label: focusedPatientLabel || 'Current patient' }),
  getSelection: () => document.getElementById('rhythm-cell').dataset.waveform,
  canSelectCapno: () => document.getElementById('rhythm-cell').dataset.capnoAvailable === 'true',
  selectWaveform(value) {
    selectMonitorWaveform(value);
    if (window.matchMedia('(min-width: 901px)').matches) monitorView.open();
  },
  beforeOpen() {
    userInput.blur(); hideCrewPanel(); hideDrugPanel(); setVitalsPanelOpen(false);
  },
  onOpen(firstOpen) {
    stopSound('monitor_open'); stopSound('monitor_reopen');
    playSound(firstOpen ? 'monitor_open' : 'monitor_reopen');
  },
  resize() {
    requestAnimationFrame(() => {
      rhythmStrip.sizeDirty = true;
      if (!rhythmStrip.active) stripIdle();
      plethStrip.resize(); capnoStrip.resize();
    });
  },
  cycleBP: () => sendTurn('Cycle NIBP', { isReport: false }),
  canCycleBP: () => !!sessionId && !isClosed && !sendingTurn && currentVitals?.BP != null,
  getMinute: () => monitorSceneMinute,
  getSessionId: () => sessionId,
  canScheduleBP: () => !!sessionId && !isClosed && localTranscript?.meta?.provider_level !== 'BLS',
  canAutoCycleBP: () => !!sessionId && !isClosed && !sendingTurn && !currentOperation && !retryTurn && !reportMode &&
    !waitingDebrief && currentVitals?.BP != null && localTranscript?.meta?.provider_level !== 'BLS' &&
    !userInput.value.trim() && !(document.activeElement === userInput && window.matchMedia('(any-pointer: coarse)').matches) &&
    !document.getElementById('proc-confirm') && !window.EMSTutorial?.active,
});

/**
 * Update the bar + panel from a vitals object (or clear if null).
 */
function applyVitals(vitals) {
  currentVitals = vitals || {};

  for (const name of VITAL_FIELDS) {
    const raw = currentVitals[name];
    const display = formatVitalDisplay(name, raw);
    const els = document.querySelectorAll(`[data-vital="${name}"]`);
    for (const el of els) {
      el.textContent = display !== null ? display : name === 'CapRefill' ? 'Not checked' : '\u2014\u2014';
      // Strip prior staleness classes then re-apply if episodic
      el.classList.remove('vital-stale-warn', 'vital-stale-bad');
      if (display !== null && VITAL_EPISODIC.has(name)) {
        const cls = stalenessClass(vitalAgeMin(raw));
        if (cls) el.classList.add(cls);
      }
    }
    // Mark BP cell as active (tappable) once first reading exists
    // The server sends a full snapshot; an absent BP must clear the previous patient's control.
    if (name === 'BP') {
      const nibpCell = document.getElementById('nibp-cell');
      if (nibpCell) nibpCell.classList.toggle('nibp-active', display !== null);
    }
    // Timestamp footnote (BP under the value, Temp/Glucose in the panel row)
    const stampEls = document.querySelectorAll(`[data-vital-stamp="${name}"]`);
    for (const sEl of stampEls) {
      sEl.textContent = display !== null ? formatStamp(raw) : '';
    }
  }

  // Drive the ECG strip from the same snapshot
  updateRhythmStrip(currentVitals);
  updatePlethStrip(currentVitals);
  updateCapnography(currentVitals);
  MonitorUI.updateRate(document, currentVitals);
  monitorView.update(currentVitals, monitorSceneMinute);
}

/**
 * Re-evaluate staleness without a server round-trip — driven by the scene clock.
 * BP age advances as real time advances; we approximate by bumping
 * currentSceneMinute as real time advances.
 */
function tickStaleness() {
  if (!currentVitals) return;
  // Drift the scene minute forward in real time (~1:1) so BP ages visibly between turns.
  if (scenarioStartTime) {
    const elapsedRealMin = (Date.now() - scenarioStartTime) / 60000;
    // Use whichever is larger — the server-reported scene minute, or real-time drift past it.
    currentSceneMinute = Math.max(currentSceneMinute, elapsedRealMin);
  }
  // Only re-apply colors; don't touch text content
  for (const name of VITAL_EPISODIC) {
    const raw = currentVitals[name];
    if (!raw) continue;
    const cls = stalenessClass(vitalAgeMin(raw));
    const els = document.querySelectorAll(`[data-vital="${name}"]`);
    for (const el of els) {
      el.classList.remove('vital-stale-warn', 'vital-stale-bad');
      if (cls) el.classList.add(cls);
    }
  }
  monitorView.tick();
}

function applyBackupStatus(backup) {
  const badge = document.getElementById('badge-backup');
  if (!badge) return;
  if (!backup || !backup.status) return;
  // Play arrival sound on transition to on_scene
  if (backup.status === 'on_scene' && prevBackupStatus !== 'on_scene') {
    playSound('backup_arrive');
  }
  prevBackupStatus = backup.status;
  const labels = { called: 'BACKUP: CALLED', en_route: 'BACKUP: EN ROUTE', on_scene: 'BACKUP: ON SCENE', cancelled: 'BACKUP: CANCELLED', unavailable: 'BACKUP: UNAVAILABLE', not_called: 'NO BACKUP EN ROUTE' };
  const label = labels[backup.status];
  if (!label) {
    badge.textContent = '';
    badge.style.display = 'none';
    return;
  }
  badge.textContent = backup.eta ? `${label} ~${backup.eta}m` : label;
  badge.style.display = '';
  badge.className = 'badge badge-backup badge-backup-' + backup.status.replace('_', '-');
}

// ── Crew status ──────────────────────────────────────────────────────────────
const CREW_STATUS_LABELS = {
  on_scene:     'On Scene',
  driving:      'Driving',
  in_back:      'In the Back',
  not_on_scene: 'Not on Scene',
  en_route:     'En Route',
  anonymous:    'Non-Roster Driver',
  incapacitated: 'Incapacitated',
  unavailable:  'Unavailable',
};
let currentCrewStatus = { partner: null, captain: null, driver: null };

function applyCrewStatus(status) {
  if (status) {
    if (status.partner != null) currentCrewStatus.partner = status.partner;
    if (status.captain != null) currentCrewStatus.captain = status.captain;
    if (status.driver  != null) currentCrewStatus.driver  = status.driver;
    // Clear anonymous driver once no longer driving
    if (status.driver === null && status.partner === 'driving') currentCrewStatus.driver = null;
  }
  for (const role of ['partner', 'captain']) {
    const val = currentCrewStatus[role];
    const label = CREW_STATUS_LABELS[val] || (val ? val.replace(/_/g, ' ') : '');
    const cssKey = val ? val.replace(/_/g, '-') : 'on-scene';
    // Header chip
    const chipEl = document.querySelector(`[data-crew-role="${role}"]`);
    if (chipEl) {
      if (val && val !== 'not_on_scene') {
        const prefix = role === 'partner' ? 'P: ' : 'C: ';
        chipEl.textContent = prefix + label.toUpperCase();
        chipEl.className = 'badge badge-crew badge-crew-' + cssKey;
        chipEl.style.display = '';
      } else {
        chipEl.style.display = 'none';
      }
    }
    // Crew-panel card badge
    const cardBadge = document.getElementById('crew-card-status-' + role);
    if (cardBadge) {
      cardBadge.textContent = '● ' + label.toUpperCase();
      cardBadge.className = 'crew-status-badge crew-status-' + cssKey;
    }
  }
  // Anonymous driver chip
  const driverChip = document.querySelector('[data-crew-role="driver"]');
  if (driverChip) {
    const driverVal = currentCrewStatus.driver;
    if (driverVal === 'anonymous') {
      driverChip.textContent = 'DRV: NON-ROSTER';
      driverChip.className = 'badge badge-crew badge-crew-driving';
      driverChip.style.display = '';
    } else {
      driverChip.style.display = 'none';
    }
  }
}

function resetCrewStatus() {
  currentCrewStatus = { partner: null, captain: null, driver: null };
  document.querySelectorAll('[data-crew-role]').forEach(el => { el.style.display = 'none'; });
  document.querySelectorAll('.crew-status-badge').forEach(el => {
    el.textContent = '';
    el.className = 'crew-status-badge';
  });
}

function resetVitals({ preserveNotes = false } = {}) {
  monitorView.reset();
  ecgViewer.update([]);
  ecgViewer.close();
  focusedPatientId = null;
  multiPatientIncident = false;
  applyPatientFocus(null, false);
  currentVitals = null;
  currentSceneMinute = 0;
  monitorSceneMinute = 0;
  stopRhythmStrip();
  rhythmStrip.motionSeed=Math.random()*10000;
  rhythmStrip.motionMix=0;
  updatePlethStrip(null);
  updateCapnography(null);
  MonitorUI.updateRate(document, null);
  selectMonitorWaveform('ecg');
  for (const name of VITAL_FIELDS) {
    for (const el of document.querySelectorAll(`[data-vital="${name}"]`)) {
      el.textContent = '\u2014\u2014';
      el.classList.remove('vital-stale-warn', 'vital-stale-bad');
    }
    for (const sEl of document.querySelectorAll(`[data-vital-stamp="${name}"]`)) {
      sEl.textContent = '';
    }
  }
  setVitalsPanelOpen(false);
  if (!preserveNotes) clearVitalsScratch();
  const nibpCell = document.getElementById('nibp-cell');
  if (nibpCell) nibpCell.classList.remove('nibp-active', 'nibp-loading');
}

function setVitalsPanelOpen(open) {
  if (open) {
    hideCrewPanel();
    hideDrugPanel();
  }
  vitalsPanel.hidden = !open;
  vitalsPanel.classList.toggle('open', open);
  vitalsExpand.classList.toggle('open', open);
  vitalsPanel.setAttribute('aria-hidden', String(!open));
  vitalsExpand.setAttribute('aria-expanded', String(open));
}

vitalsExpand.addEventListener('click', () => {
  if (vitalsPanel.hidden) playSound('paper');
  setVitalsPanelOpen(vitalsPanel.hidden);
});
document.getElementById('vitals-close').addEventListener('click', () => {
  setVitalsPanelOpen(false);
  vitalsExpand.focus();
});
vitalsPanel.addEventListener('keydown', event => {
  if (event.key === 'Escape') {
    setVitalsPanelOpen(false);
    vitalsExpand.focus();
  }
});

// A fixed logical page retains doodles when the panel closes or the screen rotates.
const vitalsScratch = document.getElementById('vitals-scratch');
const scratchContext = vitalsScratch.getContext('2d');
let scratchPointer = null;
function clearVitalsScratch() {
  scratchPointer = null;
  scratchContext.clearRect(0, 0, vitalsScratch.width, vitalsScratch.height);
}
function scratchPoint(event) {
  const rect = vitalsScratch.getBoundingClientRect();
  return [(event.clientX - rect.left) * vitalsScratch.width / rect.width,
    (event.clientY - rect.top) * vitalsScratch.height / rect.height];
}
vitalsScratch.addEventListener('pointerdown', event => {
  if (!event.isPrimary || event.button !== 0 || scratchPointer !== null) return;
  if (window.EMSCosmetics?.canWrite() === false) return;
  event.preventDefault();
  scratchPointer = event.pointerId;
  vitalsScratch.setPointerCapture(event.pointerId);
  const ink = window.EMSCosmetics?.ink() || '#283a57';
  scratchContext.strokeStyle = ink;
  scratchContext.fillStyle = ink;
  scratchContext.lineWidth = 3;
  scratchContext.lineCap = 'round';
  scratchContext.lineJoin = 'round';
  const [x, y] = scratchPoint(event);
  scratchContext.beginPath();
  scratchContext.arc(x, y, 1.5, 0, Math.PI * 2);
  scratchContext.fill();
  scratchContext.beginPath();
  scratchContext.moveTo(x, y);
});
vitalsScratch.addEventListener('pointermove', event => {
  if (scratchPointer !== event.pointerId) return;
  scratchContext.lineTo(...scratchPoint(event));
  scratchContext.stroke();
});
for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) {
  vitalsScratch.addEventListener(name, event => {
    if (scratchPointer === event.pointerId) scratchPointer = null;
  });
}
document.getElementById('scratch-clear').addEventListener('click', clearVitalsScratch);

// Use the actual visible rectangle. A focus pan changes its origin, not its
// usable height; adding offsetTop to the height leaves content above the screen.
function adjustForViewport() {
  const viewport = window.visualViewport;
  if (terminal.style.display !== 'flex' || !viewport || Math.abs(viewport.scale - 1) > 0.01) {
    resetTerminalHeight();
    return;
  }
  // Safari can update innerHeight before its VisualViewport measurement catches
  // up. Use the smaller usable height rather than leaving the composer covered.
  const height = Math.min(viewport.height, window.innerHeight || viewport.height);
  const top = viewport.offsetTop;
  if (Number.isFinite(height) && height > 0 && Number.isFinite(top)) {
    // Native focus, scroll and resize can all report the same frame. Avoid
    // extra style writes while the browser is settling the focused input.
    const nextTop = `${Math.max(0, top)}px`, nextHeight = `${height}px`;
    if (terminal.style.getPropertyValue('--terminal-top') !== nextTop) terminal.style.setProperty('--terminal-top', nextTop);
    if (terminal.style.getPropertyValue('--terminal-height') !== nextHeight) terminal.style.setProperty('--terminal-height', nextHeight);
    keepLatestOutputVisible();
    keepActionCaretVisible();
  } else {
    resetTerminalHeight();
  }
}
function resetTerminalHeight() {
  terminal.style.removeProperty('--terminal-height');
  terminal.style.removeProperty('--terminal-top');
}
function keepActionCaretVisible() {
  if (document.activeElement !== userInput || userInput.selectionStart !== userInput.selectionEnd) return;
  // WebKit can retain the old horizontal offset after its keyboard changes
  // the field's bounds. Scroll the field, never the page or the text selection.
  if (userInput.selectionEnd === userInput.value.length) userInput.scrollLeft = userInput.scrollWidth;
  else if (userInput.selectionEnd === 0) userInput.scrollLeft = 0;
}
// The keyboard can remove hundreds of pixels from the transcript without a
// new message. Keep the latest line in view, but preserve a player's deliberate
// scroll into earlier messages. Ignore scroll events caused by a pending resize.
function rememberOutputScroll() {
  if (output.clientHeight !== outputViewport.height) return;
  outputViewport.followsLatest = output.scrollHeight - output.scrollTop - output.clientHeight <= 4;
}
function keepLatestOutputVisible() {
  const height = output.clientHeight;
  if (height === outputViewport.height) return;
  outputViewport.height = height;
  if (height > 0 && outputViewport.followsLatest) output.scrollTop = output.scrollHeight;
}
output.addEventListener('scroll', rememberOutputScroll, { passive: true });
if (typeof ResizeObserver === 'function') new ResizeObserver(keepLatestOutputVisible).observe(output);
let viewportFrame = null;
let viewportSettleUntil = 0;
function scheduleViewportUpdate() {
  if (viewportFrame !== null) return;
  viewportFrame = requestAnimationFrame(() => {
    viewportFrame = null;
    adjustForViewport();
    // WebKit may publish the final keyboard geometry after the focus/resize
    // event. Sample through the animation, including dismissal, without forcing
    // focus or scrolling the document. Stop after this short settling window.
    if (performance.now() < viewportSettleUntil) scheduleViewportUpdate();
  });
}
function settleActionViewport() {
  viewportSettleUntil = performance.now() + 1200;
  scheduleViewportUpdate();
}
window.visualViewport?.addEventListener('resize', scheduleViewportUpdate);
window.visualViewport?.addEventListener('scroll', scheduleViewportUpdate);
window.addEventListener('resize', scheduleViewportUpdate);
window.addEventListener('pageshow', settleActionViewport);
window.addEventListener('orientationchange', settleActionViewport);
userInput.addEventListener('focus', settleActionViewport);
userInput.addEventListener('blur', settleActionViewport);
userInput.addEventListener('input', scheduleViewportUpdate);

document.addEventListener('click', e => {
  const cell = e.target && e.target.closest('#nibp-cell');
  if (cell && cell.classList.contains('nibp-active') && !cell.classList.contains('nibp-loading')) {
    if (!sessionId || isClosed) return;
    sendTurn('Cycle NIBP');
  }
});

let focusedPatientId = null;
let focusedPatientLabel = 'Current patient';
let multiPatientIncident = false;
function applyPatientFocus(focus, multiPatient = false) {
  multiPatientIncident = multiPatientIncident || !!multiPatient || (!!focus?.id && focus.id !== 'patient_1');
  const nextPatientId = focus?.id || null;
  if (nextPatientId !== focusedPatientId) {
    // Erase the old trace immediately when moving to a different patient.
    stopRhythmStrip();
    updatePlethStrip(null);
    focusedPatientId = nextPatientId;
    notebookPatientId = nextPatientId;
  }
  const label = focus?.label || 'Current patient';
  focusedPatientLabel = label;
  const notice = document.getElementById('patient-focus');
  notice.hidden = !multiPatientIncident;
  notice.textContent = `Focused on: ${label} · To switch, type “focus on” and the patient.`;
  document.getElementById('notepad-focus').textContent = `Readings for: ${label}`;
}

// Tick staleness every 5s while the page is alive
stalenessInterval = setInterval(tickStaleness, 5000);

// Saved calls always come from the authenticated player's server-side library.
const libraryDialog = document.getElementById('library-dialog');
const libraryContent = document.getElementById('library-content');
const libraryDeleteButton = document.getElementById('library-delete');
let libraryRequest = 0;
let libraryPage = 0;
let libraryCategory = '';
let libraryDeleteMode = false;
let libraryVisibleCount = 0;
const libraryDeleteSelection = new Set();
function updateLibraryDeleteControl() {
  const count = libraryDeleteSelection.size;
  libraryDeleteButton.disabled = !currentPlayer;
  libraryDeleteButton.classList.toggle('is-confirm', libraryDeleteMode);
  libraryDeleteButton.setAttribute('aria-label', libraryDeleteMode
    ? (count ? `Confirm deletion of ${count} selected call${count === 1 ? '' : 's'}` : 'Exit delete mode')
    : 'Select calls to delete');
  libraryDeleteButton.title = libraryDeleteMode
    ? (count ? `Delete ${count} selected call${count === 1 ? '' : 's'}` : 'Exit delete mode')
    : 'Delete saved calls';
  const hint = libraryContent.querySelector('.library-delete-hint');
  if (hint) hint.textContent = count
    ? `${count} call${count === 1 ? '' : 's'} selected. Press ✓ to continue.`
    : 'Select the calls to delete. Press ✓ again to cancel.';
}
function leaveLibraryDeleteMode(render = false) {
  libraryDeleteMode = false;
  libraryDeleteSelection.clear();
  updateLibraryDeleteControl();
  if (render && libraryDialog.open) showCallLibrary();
}
document.getElementById('player-library').addEventListener('click', () => {
  libraryDialog.showModal();
  libraryPage = 0;
  leaveLibraryDeleteMode();
  showCallLibrary();
});
document.getElementById('library-close').addEventListener('click', () => libraryDialog.close());
libraryDialog.addEventListener('close', () => { libraryRequest++; leaveLibraryDeleteMode(); libraryContent.replaceChildren(); });
libraryDeleteButton.addEventListener('click', () => {
  if (!libraryDeleteMode) {
    libraryDeleteMode = true;
    libraryDeleteSelection.clear();
    updateLibraryDeleteControl();
    showCallLibrary();
    return;
  }
  if (!libraryDeleteSelection.size) {
    leaveLibraryDeleteMode(true);
    return;
  }
  const ids = [...libraryDeleteSelection];
  const count = ids.length;
  showConfirm({
    title: `DELETE ${count} SAVED CALL${count === 1 ? '' : 'S'}?`,
    body: 'This permanently removes the selected call records and transcripts from your library. This cannot be undone.',
    confirmLabel: 'DELETE',
    onCancel: () => leaveLibraryDeleteMode(true),
    onConfirm: async () => {
      try {
        await apiDelete('/api/scenario/runs', { ids });
        if (count >= libraryVisibleCount && libraryPage > 0) libraryPage--;
        leaveLibraryDeleteMode();
        await showCallLibrary();
      } catch (err) {
        leaveLibraryDeleteMode();
        await showCallLibrary();
        libraryContent.prepend(PracticeUI.el('p', `Could not delete calls: ${err.message}`, 'library-delete-error'));
      }
    },
  });
});
function libraryButton(label, action) {
  const button = PracticeUI.el('button', label);
  button.type = 'button';
  button.addEventListener('click', action);
  return button;
}
async function showCallLibrary() {
  const request = ++libraryRequest;
  if (!currentPlayer) {
    libraryContent.replaceChildren(PracticeUI.el('p', 'Log in or create a player to keep a call library across devices.'), libraryButton('Log in', () => { libraryDialog.close(); showAuth('login'); }));
    return;
  }
  libraryContent.replaceChildren(PracticeUI.el('p', 'Loading your calls…'));
  try {
    const data = await apiGet(`/api/scenario/runs?page=${libraryPage}&category=${encodeURIComponent(libraryCategory)}`);
    if (request !== libraryRequest || !libraryDialog.open) return;
    libraryVisibleCount = data.runs.length;
    libraryContent.replaceChildren(PracticeUI.el('p', 'Completed player calls are saved to your account. Unfinished calls expire after 30 days. Guest calls are not added to this library.'));
    if (libraryDeleteMode) libraryContent.append(PracticeUI.el('p', '', 'library-delete-hint'));
    const label = PracticeUI.el('label', 'Category');
    const select = PracticeUI.el('select');
    select.setAttribute('aria-label', 'Category');
    select.append(new Option('All categories', ''));
    Object.entries({ ...PLAYER_CATEGORY_LABELS, doa: 'DOA', curveballs: 'Curveballs' }).forEach(([value, name]) => select.append(new Option(name, value)));
    select.value = libraryCategory;
    select.addEventListener('change', () => { libraryCategory = select.value; libraryPage = 0; libraryDeleteSelection.clear(); showCallLibrary(); });
    label.append(select);
    libraryContent.append(label, PracticeUI.el('p', `${data.total} saved call${data.total === 1 ? '' : 's'}`));
    if (!data.runs.length) libraryContent.append(PracticeUI.el('p', 'No calls here yet. Start a scenario while logged in, then return to review it.'));
    for (const run of data.runs) {
      const button = libraryButton('', () => {
        if (!libraryDeleteMode) return showSavedCall(run.id);
        if (libraryDeleteSelection.has(run.id)) libraryDeleteSelection.delete(run.id);
        else libraryDeleteSelection.add(run.id);
        button.classList.toggle('is-selected', libraryDeleteSelection.has(run.id));
        button.setAttribute('aria-pressed', String(libraryDeleteSelection.has(run.id)));
        updateLibraryDeleteControl();
      });
      button.className = 'library-run';
      if (libraryDeleteMode) {
        button.classList.add('delete-option');
        button.classList.toggle('is-selected', libraryDeleteSelection.has(run.id));
        button.setAttribute('aria-pressed', String(libraryDeleteSelection.has(run.id)));
      }
      button.append(PracticeUI.el('strong', `${PLAYER_CATEGORY_LABELS[run.category] || run.category} · ${new Date(run.date).toLocaleString()}`),
        PracticeUI.el('span', run.title));
      if (run.instructorMode) button.append(PracticeUI.el('span', 'Instructor mode', 'instructor-tag'));
      if (run.patientOutcome) button.append(PracticeUI.el('span', `OUTCOME · ${run.patientOutcome}`, 'library-outcome'));
      button.append(PracticeUI.el('small', `${run.difficulty} · ${run.region} · ${run.hideDebrief && run.closed ? 'Instructor review' : run.debriefed ? 'Debrief available' : run.closed ? 'Completed · no debrief yet' : 'In progress'}`));
      libraryContent.append(button);
    }
    if (libraryPage > 0) libraryContent.append(libraryButton('Previous page', () => { libraryPage--; showCallLibrary(); }));
    if (data.hasMore) libraryContent.append(libraryButton('Next page', () => { libraryPage++; showCallLibrary(); }));
    updateLibraryDeleteControl();
  } catch (err) {
    if (request === libraryRequest && libraryDialog.open) libraryContent.replaceChildren(PracticeUI.el('p', err.code === 'login_required' ? 'Log in or create a player to keep a call library across devices.' : `Could not load calls: ${err.message}`), libraryButton('Try again', showCallLibrary));
  }
}
async function showSavedCall(id) {
  const request = ++libraryRequest;
  libraryContent.replaceChildren(PracticeUI.el('p', 'Opening saved call…'));
  try {
    const run = await apiGet(`/api/scenario/runs/${encodeURIComponent(id)}`);
    if (request !== libraryRequest || !libraryDialog.open) return;
    libraryContent.replaceChildren(libraryButton('Back to calls', showCallLibrary), PracticeUI.el('h2', run.title),
      PracticeUI.el('p', `${new Date(run.date).toLocaleString()} · ${run.category} · ${run.difficulty} · ${run.region}`),
      PracticeUI.el('p', run.caseId ? `Case ${run.caseId} · Seed ${run.randomSeed}` : 'Legacy call — no saved replay setup.'));
    if (run.instructorMode) libraryContent.append(PracticeUI.el('span', 'Instructor mode', 'instructor-tag'));
    if (run.patientOutcome) libraryContent.append(PracticeUI.el('p', `OUTCOME · ${run.patientOutcome}`, 'library-outcome'));
    if (run.learning) libraryContent.append(PracticeUI.learning(run.learning));
    if (run.comparison) libraryContent.append(PracticeUI.comparison(run.comparison));
    if (run.replayAvailable) libraryContent.append(libraryButton('Practice this case again', async event => {
      event.currentTarget.disabled = true;
      const success = await startScenario(id);
      if (success) libraryDialog.close();
      else showSavedCall(id);
    }));
    const transcript = PracticeUI.el('details');
    transcript.append(PracticeUI.el('summary', 'Transcript'));
    transcript.append(PracticeUI.el('pre', run.transcript.length ? run.transcript.map(t => `T+${t.minute ?? '?'} min\nYOU: ${t.action}\nSCENE: ${t.response}`).join('\n\n') : 'No transcript recorded.'));
    libraryContent.append(transcript, libraryButton('Download transcript', async event => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        const saved = await apiGet(`/api/scenario/runs/${encodeURIComponent(id)}/transcript`);
        const review = saved.learning ? `\n\n${PracticeUI.exportText(saved.learning)}` : '';
        const outcome = saved.patientOutcome ? `\n\nPATIENT OUTCOME\n${saved.patientOutcome}` : '';
        downloadFile(`ems-call-${id}.txt`, `${saved.title}\n${saved.date}\n${saved.category} · ${saved.difficulty} · ${saved.region}${saved.instructorMode ? '\nInstructor mode' : ''}\n\n${saved.turns.map(t => `T+${t.minute ?? '?'} min\nYOU: ${t.action}\nSCENE: ${t.response}`).join('\n\n')}${review}${outcome}`);
      } catch (err) { libraryContent.append(PracticeUI.el('p', `Download failed: ${err.message}`)); }
      finally { button.disabled = false; }
    }));
    libraryContent.append(libraryButton('Debug transcript', () => confirmDebugExport(async () => {
      try {
        const backend = await apiGet(`/api/scenario/${encodeURIComponent(id)}/transcript`);
        downloadFile(`ems-debug-call-${id}.txt`, formatTranscript({ meta: { category: run.category, difficulty: run.difficulty, region: run.region, instructor_mode: run.instructorMode }, turns: run.transcript.map(t => ({ user: t.action, assistant: t.response, scene_minute: t.minute })) }, backend, { debug: true }));
      } catch (err) { libraryContent.append(PracticeUI.el('p', `Download failed: ${err.message}`)); }
    })));
    if (run.debrief) libraryContent.append(debriefEmailButton(id), createSupportPanel());
    libraryDialog.scrollTop = 0;
  } catch (err) {
    if (request === libraryRequest && libraryDialog.open) libraryContent.replaceChildren(libraryButton('Back to calls', showCallLibrary), PracticeUI.el('p', `Could not open call: ${err.message}`));
  }
}
