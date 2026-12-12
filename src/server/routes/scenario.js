'use strict';

const { evaluateObjectives, decisionTimeline } = require('../../engine/learning');
const { normalizePatientOutcome } = require('../../engine/prompts/debrief');
const { catalog, scenarioFields, seedFields, prepareInstructor, reviewText } = require('../../engine/instructor');
const express = require('express');
const router  = express.Router();
const { randomUUID } = require('node:crypto');
const rateLimit = require('express-rate-limit');
const { emailConfigured, sendDebriefEmail, reportFingerprint, MAX_MESSAGE_LENGTH } = require('../debriefEmail');

const { createSession, getSession, restoreSession, deleteSession } = require('../sessionStore');
const persistence = require('../persistence');
const { getRunConsole, withRunConsole } = require('../runConsole');
const { initialPatientRecords } = require('../../engine/patient-records');
const { CREW } = require('../../data/crew');
const { REGIONS } = require('../../data/regions');
const { DIFFICULTY_POOL } = require('../../data/config');
const { PLAYER_SELECTABLE_CATEGORIES, isMultiPatientSeed } = require('../../engine/roller');
const { detectAllProcedures, splitCareCheckpoint } = require('../../engine/dice');
const { SHOCK_PROC_IDS, resolveShock } = require('../../engine/shock');
const { hasCardiacMonitor, unavailableProcedure } = require('../../engine/equipment');
const { LOAD_REQUEST_RE, patientLoadingOrdered } = require('../../engine/session');
const { typedTransportSkip, departureConfirmation } = require('../../engine/transport');
const { revealedCatastrophe } = require('../../engine/catastrophes');

const { operationsFor, operationError } = require('../../engine/operations');
const { currentPlayer } = require('./auth');
const { recordScenarioStarted, recordScenarioCompleted, recordDebriefGenerated, recordGloveboxSorted, publicPlayer } = require('../playerStore');
const { createGlovebox, gloveboxView, sortItem, CALL_XP } = require('../../engine/glovebox');

const COOKIE_NAME = 'ems_sid';
const OWNER_COOKIE_NAME = 'ems_owner';
const COOKIE_MAX_AGE = 30 * 24 * 3600; // 30 days in seconds

function getCookie(req, name) {
  const raw = req.headers.cookie || '';
  for (const part of raw.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 1) continue;
    if (part.slice(0, eq).trim() === name) {
      try { return decodeURIComponent(part.slice(eq + 1).trim()); } catch { return null; }
    }
  }
  return null;
}

function cookieValue(name, value) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${COOKIE_MAX_AGE}${secure}`;
}

function setSessionCookies(res, id, ownerId) {
  res.setHeader('Set-Cookie', [
    cookieValue(COOKIE_NAME, id),
    cookieValue(OWNER_COOKIE_NAME, ownerId),
  ]);
}

function buildSnapshot(id, session, { userId, tier, meta, crew }) {
  return {
    id,
    debriefed: false,
    ownerId: session.ownerId,
    userId,
    playerId: session.playerId || null,
    completionCredited: session.completionCredited || false,
    debriefCredited: session.debriefCredited || false,
    glovebox: session.glovebox || null,
    tier,
    seed:        session.seed,
    initialSeed: session.initialSeed,
    replayOf: session.replayOf || null,
    messages:    session.messages,
    lastVitals:  session.lastVitals,
    patientFocus: session.patientFocus,
    patientVitals: session.patientVitals,
    patientRecords: session.patientRecords,
    sceneMinute: session.sceneMinute,
    closed:      session.closed,
    turns:       session.turns,
    rollbackHistory: session.rollbackHistory,
    rollbackUsed: session.rollbackUsed,
    turnRevision: session.turnRevision,
    hasLoaded:   session.hasLoaded,
    moving:      session.moving,
    incident: session.incident,
    arrivedAtHospital: session.arrivedAtHospital,
    backupStatus:        session.backupStatus,
    backupArrivalMinute: session.backupArrivalMinute,
    crewStatus:          session.crewStatus,
    transportEtaMin:     session.transportEtaMin,
    transportDest:       session.transportDest,
    transportPosition:   session.transportPosition,
    departSceneMinute:   session.departSceneMinute,
    access:               session.access,
    wounds:               session.wounds,
    contextFlags:         session.contextFlags,
    lastReplyHadTime:     session.lastReplyHadTime,
    demo_source:          session.demoSource,
    second_patient:       session.secondPatientFound,
    debriefText:          session.debriefText || null,
    patientOutcome:       session.patientOutcome || null,
    learningReview: session.learningReview || null,
    operationResults:     operationsFor(session).snapshot(),
    renderConsole:        getRunConsole(session),
    meta,
    crew,
  };
}

function crewRecord(name) {
  if (!name) return null;
  return CREW.find(c => c.name === name) || null;
}

function validCrewSelection(name, role, providerLevel) {
  if (name === null) return true;
  const record = crewRecord(name);
  if (!record || !record.role.startsWith(role)) return false;
  return providerLevel !== 'BLS' || record.role === `${role}_BLS`;
}

function canReadRun(req, run) {
  if (!run) return false;
  if (run.playerId) return currentPlayer(req)?.id === run.playerId;
  return !!run.ownerId && getCookie(req, OWNER_COOKIE_NAME) === run.ownerId;
}
function runComparison(req, session) {
  if (!session.replayOf) return null;
  const prior = persistence.load(session.replayOf);
  if (!canReadRun(req, prior)) return null;
  return { previousId: prior.id, previous: decisionTimeline(prior.turns), current: decisionTimeline(session.turns) };
}
function currentLearningReview(run) {
  const review = run.learningReview?.version >= 5
    ? run.learningReview
    : evaluateObjectives(run.seed, run.turns);
  return {
    ...review,
    debriefText: reviewText(run),
    hideDebrief: !!run.seed.hide_debrief,
  };
}

function ownedSession(req, res) {
  let session = getSession(req.params.id);
  if (!session) {
    const snapshot = persistence.load(req.params.id);
    if (snapshot) session = restoreSession(snapshot);
  }
  if (!session) {
    res.status(404).json({ error: 'session_not_found', message: 'Session not found or expired.' });
    return null;
  }
  if (!canReadRun(req, session)) {
    res.status(403).json({ error: 'session_forbidden', message: 'This session belongs to a different player or browser.' });
    return null;
  }
  return session;
}
const { getClientIP } = require('../middleware/authStub');

router.get('/status', (_req, res) => {
  res.json({ scenarios_remaining: null, free_daily_limit: null });
});

router.get('/debrief-email/status', (_req, res) => res.json({ available: emailConfigured() }));

const debriefEmailLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: 'email_rate_limit', message: 'Too many reports. Please wait an hour before sending another.' },
});
const pendingDebriefEmails = new WeakMap();

router.post('/:id/debrief/email', debriefEmailLimiter, async (req, res) => {
  const session = ownedSession(req, res);
  if (!session) return;
  if (!session.closed || !session.debriefText) {
    return res.status(409).json({ error: 'debrief_required', message: 'Generate the debrief before sending a report.' });
  }
  const message = req.body?.message ?? '';
  if (typeof message !== 'string' || message.length > MAX_MESSAGE_LENGTH) {
    return res.status(400).json({ error: 'invalid_message', message: `Your message must be ${MAX_MESSAGE_LENGTH.toLocaleString('en-US')} characters or fewer.` });
  }
  const note = message.trim();
  const id = req.params.id;
  const fingerprint = reportFingerprint(note);
  const sent = persistence.load(id)?.debriefEmails || [];
  if (sent.includes(fingerprint)) return res.json({ accepted: true });
  if (pendingDebriefEmails.has(session)) {
    return res.status(409).json({ error: 'email_in_progress', message: 'A report for this call is already being sent. Please wait before retrying.' });
  }
  const pending = sendDebriefEmail({ id, message: note,
    transcript: { ...session.getTranscriptData(), renderConsole: getRunConsole(session) } });
  pendingDebriefEmails.set(session, pending);
  try {
    await pending;
    persistence.update(id, { debriefEmails: [...sent, fingerprint].slice(-20) });
    return res.json({ accepted: true });
  } catch (error) {
    return res.status(error.status || 502).json({ error: error.code || 'email_failed', message: error.message });
  } finally {
    pendingDebriefEmails.delete(session);
  }
});

router.get('/instructor/catalog', (_req, res) => res.json({ scenarios: catalog(), scenarioFields, seedFields }));

function runSummary(run) {
  return {
    instructorMode: !!run.seed.instructor_mode, hideDebrief: !!run.seed.hide_debrief,
    id: run.id, caseId: run.seed.case_id || null,
    category: run.seed.category, date: run.seed.timestamp_start,
    difficulty: run.seed.difficulty, region: run.seed.region,
    closed: !!run.closed, debriefed: !!run.debriefText,
    patientOutcome: run.patientOutcome ? normalizePatientOutcome(run.patientOutcome, run.seed.timestamp_start) : null,
    title: run.closed ? run.seed.presentation : 'Call in progress',
    replayAvailable: !!(run.closed && run.debriefText && run.initialSeed),
  };
}
function playerRun(req, res) {
  const player = currentPlayer(req);
  if (!player) { res.status(401).json({ error: 'login_required', message: 'Log in to view your saved calls.' }); return null; }
  const run = persistence.load(req.params.runId);
  if (!run || run.playerId !== player.id) { res.status(404).json({ error: 'run_not_found', message: 'Saved call unavailable.' }); return null; }
  return run;
}
router.get('/runs', (req, res) => {
  const player = currentPlayer(req);
  if (!player) return res.status(401).json({ error: 'login_required', message: 'Log in to view your saved calls.' });
  const category = req.query.category || '';
  const page = Number(req.query.page || 0);
  if (typeof category !== 'string' || (category && !Object.hasOwn(require('../../data/scenarios').SCENARIO_POOLS, category)) || !Number.isSafeInteger(page) || page < 0) return res.status(400).json({ error: 'invalid_filter' });
  const runs = persistence.listPlayerRuns(player.id).filter(run => !category || run.seed.category === category);
  return res.json({ runs: runs.slice(page * 20, (page + 1) * 20).map(runSummary), page, total: runs.length, hasMore: (page + 1) * 20 < runs.length });
});
router.delete('/runs', (req, res) => {
  const player = currentPlayer(req);
  if (!player) return res.status(401).json({ error: 'login_required', message: 'Log in to delete saved calls.' });
  const ids = req.body?.ids;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 100
    || new Set(ids).size !== ids.length
    || ids.some(id => typeof id !== 'string' || !/^[a-zA-Z0-9-]{1,100}$/.test(id))) {
    return res.status(400).json({ error: 'invalid_run_ids', message: 'Select between 1 and 100 saved calls.' });
  }
  const runs = ids.map(id => persistence.load(id));
  if (runs.some(run => !run || run.playerId !== player.id)) {
    return res.status(404).json({ error: 'run_not_found', message: 'One or more saved calls are unavailable.' });
  }
  for (const id of ids) {
    persistence.remove(id);
    deleteSession(id);
  }
  return res.json({ deleted: ids.length });
});
router.get('/runs/:runId', (req, res) => {
  const run = playerRun(req, res);
  if (!run) return;
  return res.json({ ...runSummary(run), debrief: reviewText(run),
    randomSeed: run.seed.random_seed || null,
    learning: run.closed ? currentLearningReview(run) : null,
    comparison: run.closed ? runComparison(req, run) : null,
    transcript: (run.turns || []).map(t => ({ minute: t.sceneMinute ?? null, action: t.user || '', response: t.assistant || '' })),
  });
});
router.get('/runs/:runId/transcript', (req, res) => {
  const run = playerRun(req, res);
  if (!run) return;
  return res.json({ ...runSummary(run), debrief: reviewText(run),
    learning: run.closed ? currentLearningReview(run) : null,
    turns: (run.turns || []).map(t => ({ minute: t.sceneMinute ?? null, action: t.user || '', response: t.assistant || '' })),
  });
});

function validOperationId(id) {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{16,80}$/.test(id);
}

function persistSession(id, session) {
  persistence.update(id, {
    seed: session.seed,
    initialSeed: session.initialSeed,
    replayOf: session.replayOf || null,
    ownerId: session.ownerId,
    messages: session.messages, lastVitals: session.lastVitals,
    patientFocus: session.patientFocus, patientVitals: session.patientVitals,
    patientRecords: session.patientRecords,
    sceneMinute: session.sceneMinute, closed: session.closed, turns: session.turns,
    rollbackHistory: session.rollbackHistory, rollbackUsed: session.rollbackUsed,
    turnRevision: session.turnRevision,
    hasLoaded: session.hasLoaded, moving: session.moving,
    incident: session.incident,
    arrivedAtHospital: session.arrivedAtHospital,
    demo_source: session.demoSource, second_patient: session.secondPatientFound,
    backupStatus: session.backupStatus, backupArrivalMinute: session.backupArrivalMinute,
    crewStatus: session.crewStatus, transportEtaMin: session.transportEtaMin,
    transportDest: session.transportDest, transportPosition: session.transportPosition,
    departSceneMinute: session.departSceneMinute,
    access: session.access, wounds: session.wounds, contextFlags: session.contextFlags,
    lastReplyHadTime: session.lastReplyHadTime,
    debriefText: session.debriefText || null,
    patientOutcome: session.patientOutcome || null,
    learningReview: session.learningReview || null,
    playerId: session.playerId || null,
    completionCredited: session.completionCredited || false,
    debriefCredited: session.debriefCredited || false,
    glovebox: session.glovebox || null,
    operationResults: operationsFor(session).snapshot(),
    renderConsole: getRunConsole(session),
  });
}

function sendOperationError(res, err) {
  return res.status(err.status || 500).json({ error: err.code || 'api_error', message: err.message });
}

function gloveboxPayload(req, session) {
  const player = currentPlayer(req);
  const ownsProgress = player && player.id === session.playerId;
  return {
    glovebox: gloveboxView(session.glovebox),
    player: ownsProgress ? publicPlayer(player) : null,
    progressScope: session.playerId ? (ownsProgress ? 'player' : 'other-player') : 'guest',
  };
}

router.get('/:id/glovebox', (req, res) => {
  const session = ownedSession(req, res);
  if (!session) return;
  session.glovebox ||= createGlovebox(req.params.id);
  persistSession(req.params.id, session);
  return res.json(gloveboxPayload(req, session));
});

router.post('/:id/glovebox', (req, res) => {
  const session = ownedSession(req, res);
  if (!session) return;
  session.glovebox ||= createGlovebox(req.params.id);
  // This synchronous transaction never rewrites clinical session state or waits
  // for a model turn. Player rewards have their own durable idempotency ledger.
  const next = structuredClone(session.glovebox);
  try {
    const result = sortItem(next, req.body?.item, req.body?.destination);
    if (!result.duplicate && session.playerId) recordGloveboxSorted(session.playerId, req.params.id, req.body.item, req.body.destination);
    session.glovebox = next;
    persistSession(req.params.id, session);
    return res.json({ ...gloveboxPayload(req, session), ...result });
  } catch (err) {
    return sendOperationError(res, err);
  }
});

// STOP is acknowledged only after cancellation/rollback, or with the result if
// the operation committed first. It deliberately does not abort the browser's
// original fetch, so the UI can reconcile a completion racing with STOP.
router.post('/:id/operations/:operationId/cancel', async (req, res) => {
  const session = ownedSession(req, res);
  if (!session) return;
  if (!validOperationId(req.params.operationId)) return res.status(400).json({ error: 'invalid_operation_id' });
  const result = await operationsFor(session).cancel(req.params.operationId);
  persistSession(req.params.id, session);
  res.json(result);
});

// ---------------------------------------------------------------------------
// GET /api/scenario/resume
// Returns the saved session for the browser's ems_sid cookie, if any.
// ---------------------------------------------------------------------------
function resumeView(snapshot, session) {
  return {
    session_id:   session.sessionId,
    timed_mode: snapshot.seed.timed_mode === true,
    savedAt:      snapshot.savedAt     || null,
    meta:         { ...snapshot.meta, instructor_mode: !!snapshot.seed.instructor_mode, hide_debrief: !!snapshot.seed.hide_debrief },
    debriefText: snapshot.debriefText ? reviewText(snapshot) : null,
    learningReview: snapshot.closed ? currentLearningReview(snapshot) : null,
    patientOutcome: snapshot.patientOutcome || null,
    crew:         snapshot.crew,
    tier:         snapshot.tier,
    turns:        snapshot.turns       || [],
    lastVitals:   snapshot.lastVitals  || null,
    patient_focus: snapshot.patientFocus || null,
    patients: snapshot.patientRecords || initialPatientRecords(snapshot.seed, snapshot.demo_source),
    sceneMinute:  snapshot.sceneMinute || 0,
    closed:       snapshot.closed      || false,
    completionXP: snapshot.closed ? (CALL_XP[snapshot.seed?.difficulty] || CALL_XP.NORMAL) : 0,
    progressScope: snapshot.playerId ? 'player' : 'guest',
    debriefed:    snapshot.debriefed   || false,
    hasLoaded:    snapshot.hasLoaded   || false,
    catastrophe:  revealedCatastrophe(session),
    moving:       snapshot.moving      || false,
    arrivedAtHospital: snapshot.arrivedAtHospital || false,
    multi_patient:  snapshot.meta ? (snapshot.meta.multi_patient || false) : false,
    demo_source:    snapshot.demo_source   || null,
    second_patient: snapshot.second_patient || false,
    backup:         snapshot.backupStatus  || null,
    crewStatus:     snapshot.crewStatus    || null,
    transportDest:  snapshot.transportDest || null,
    transport:      session.transportStatus(),
    rollback: session.rollbackStatus(),
  };
}

router.get('/resume', (req, res) => {
  const sid = getCookie(req, COOKIE_NAME);
  if (!sid) return res.json({ session: null });

  const snapshot = persistence.load(sid);
  if (!snapshot || snapshot.debriefed) return res.json({ session: null });
  if (snapshot.playerId && currentPlayer(req)?.id !== snapshot.playerId) return res.json({ session: null });

  // Migrate pre-owner snapshots on first resume. New snapshots require the
  // stable browser-owner cookie, which supports multiple active tabs without
  // turning the session ID itself into an authorization token.
  let ownerId = getCookie(req, OWNER_COOKIE_NAME);
  if (snapshot.ownerId) {
    if (ownerId !== snapshot.ownerId) return res.json({ session: null });
  } else {
    ownerId = ownerId && /^[a-zA-Z0-9_-]{16,80}$/.test(ownerId) ? ownerId : randomUUID();
    snapshot.ownerId = ownerId;
    persistence.update(sid, { ownerId });
  }
  setSessionCookies(res, sid, ownerId);

  // Restore in-memory session if server was restarted
  if (!getSession(sid)) restoreSession(snapshot);

  return res.json({ session: resumeView(snapshot, getSession(sid)) });
});

// Roll back through the same queue as turns, with an exact revision guard.
router.post('/:id/rollback', async (req, res) => {
  const session = ownedSession(req, res);
  if (!session) return;
  const { operation_id, revision } = req.body;
  if (!validOperationId(operation_id) || !Number.isSafeInteger(revision) || revision < 0) {
    return res.status(400).json({ error: 'invalid_rollback', message: 'A unique operation_id and current revision are required.' });
  }
  try {
    const payload = await operationsFor(session).run(operation_id, `rollback:${revision}`, signal => {
      signal.throwIfAborted();
      const undone_order = session.rollbackTurn(revision);
      operationsFor(session).invalidateTurns();
      persistSession(req.params.id, session);
      return { operation_id, undone_order, session: resumeView(persistence.load(req.params.id), session) };
    });
    persistSession(req.params.id, session);
    return res.json(payload);
  } catch (err) { return sendOperationError(res, err); }
});

// ---------------------------------------------------------------------------
// POST /api/scenario/new
// Rolls a scenario, creates a session, fires the dispatch turn, returns it all.
// ---------------------------------------------------------------------------
router.post('/new', async (req, res) => {
  const tier = 'free';
  const ip   = getClientIP(req);
  const player = currentPlayer(req);
  const userId = player ? `player:${player.id}` : ip;

  let replay = null;
  if (req.body.replay_of !== undefined) {
    if (typeof req.body.replay_of !== 'string' || !/^[a-zA-Z0-9-]{1,80}$/.test(req.body.replay_of)) return res.status(400).json({ error: 'invalid_replay_id' });
    replay = persistence.load(req.body.replay_of);
    if (!canReadRun(req, replay)) return res.status(404).json({ error: 'run_not_found', message: 'Saved call unavailable.' });
    if (!replay.closed || !replay.debriefText || !replay.initialSeed) return res.status(409).json({ error: 'replay_unavailable', message: 'Replay requires a completed, debriefed call with a saved initial setup.' });
  }
  let instructor = null;
  if (!replay && req.body.instructor !== undefined) {
    try { instructor = prepareInstructor(req.body.instructor); }
    catch (err) { return res.status(400).json({ error: 'invalid_instructor_config', message: err.message }); }
  }
  let rosterPartner = null;
  if (!replay && req.body.custom_partner != null) {
    try { rosterPartner = require('../../engine/instructor').prepareCustomPartner(req.body.custom_partner); }
    catch (err) { return res.status(400).json({ error: 'invalid_custom_partner', message: err.message }); }
  }
  let rosterCaptain = null;
  if (!replay && req.body.custom_captain != null) {
    try { rosterCaptain = require('../../engine/instructor').prepareCustomCaptain(req.body.custom_captain); }
    catch (err) { return res.status(400).json({ error: 'invalid_custom_captain', message: err.message }); }
  }
  const { difficulty = 'NORMAL', provider_level = 'ALS', region_id = 'SUBURBAN', protocols, unit_name, partner_name = null, captain_name = null, category = null } = req.body;

  if (!Object.hasOwn(DIFFICULTY_POOL, difficulty) || !['BLS', 'ALS'].includes(provider_level)
      || !REGIONS.some(r => r.id === region_id)
      || (category !== null && !PLAYER_SELECTABLE_CATEGORIES.has(category))
      || !validCrewSelection(partner_name, 'partner', provider_level)
      || !validCrewSelection(captain_name, 'captain', provider_level)) {
    return res.status(400).json({ error: 'invalid_config', message: 'Choose a valid difficulty, provider level, region, and category.' });
  }

  // Sanitize unit name — strip control chars, cap at 16, fall back to default.
  const cleanUnitName = (typeof unit_name === 'string'
    ? unit_name.replace(/[\x00-\x1F\x7F]/g, '').trim().slice(0, 16)
    : '') || 'Medic 1';

  let createdId = null;
  try {
    const existingOwner = getCookie(req, OWNER_COOKIE_NAME);
    const ownerId = existingOwner && /^[a-zA-Z0-9_-]{16,80}$/.test(existingOwner)
      ? existingOwner : randomUUID();
    const { id, seed } = createSession({ difficulty, provider_level, region_id, protocols, unit_name: cleanUnitName, partner_name: partner_name || null, captain_name: captain_name || null, category: category || null, instructor, custom_partner: rosterPartner, custom_captain: rosterCaptain, replay_seed: replay?.initialSeed || null, timed_mode: req.body.timed_mode === true }, userId, tier);
    createdId = id;
    const session = getSession(id);
    session.ownerId = ownerId;
    session.replayOf = replay?.id || null;
    session.playerId = player?.id || null;
    session.completionCredited = false;
    session.debriefCredited = false;

    // Fire the dispatch turn
    const result = await withRunConsole(session, 'dispatch', () => session.send('begin'));

    const partnerRec = seed.custom_partner || crewRecord(seed.crew_partner);
    const captainRec = seed.custom_captain || crewRecord(seed.crew_captain);
    const multiPatient = isMultiPatientSeed(seed);

    // Persist session so it survives server restarts and tab closures
    setSessionCookies(res, id, ownerId);
    persistence.save(buildSnapshot(id, session, {
      userId,
      tier,
      meta: {
        instructor_mode: !!seed.instructor_mode, hide_debrief: !!seed.hide_debrief,
        scenario_id:    seed.scenario_id,
        category:       seed.category,
        difficulty:     seed.difficulty,
        provider_level: seed.provider_level,
        region:         seed.region,
        patient: {
          name:        seed.patient_name,
          age:         seed.patient_age,
          age_display: seed.patient_age_display || null,
          sex:         seed.sex,
          age_group:   seed.age_group,
          comorbidity: seed.comorbidity_bundle || null,
        },
        unit_name:      seed.unit_name,
        multi_patient:  multiPatient,
        hospitals:      seed.hospitals || null,
      },
      crew: { partner: partnerRec, captain: captainRec },
    }));
    if (player) recordScenarioStarted(player.id);

    return res.json({
      session_id:          id,
      rollback: session.rollbackStatus(),
      timed_mode: seed.timed_mode === true,
      instructor_mode: !!seed.instructor_mode, hide_debrief: !!seed.hide_debrief,
      scenario_id:         seed.scenario_id,
      case_id: seed.case_id,
      random_seed: seed.random_seed,
      replay_of: session.replayOf,
      season: seed.season,
      category:            seed.category,
      difficulty:          seed.difficulty,
      provider_level:      seed.provider_level,
      region:              seed.region,
      hospitals:           seed.hospitals || null,
      patient: {
        name:        seed.patient_name,
        age:         seed.patient_age,
        age_display: seed.patient_age_display || null,
        sex:         seed.sex,
        age_group:   seed.age_group,
        comorbidity: seed.comorbidity_bundle || null,
      },
      unit_name:           seed.unit_name,
      crew: {
        partner: partnerRec,
        captain: captainRec,
      },
      tier,
      reply:               result.reply,
      rolls:               result.rolls || [],
      vitals:              result.vitals || null,
      twelve_leads:        session.turns.flatMap(t => t.twelveLeads || []),
      patient_focus:       session.patientFocus,
      patients:            session.patientRecords,
      backup:              result.backup     || null,
      crewStatus:          result.crewStatus || null,
      demo_source:         result.demoSource || null,
      second_patient:      result.secondPatient || false,
      scene_minute:        session.sceneMinute,
      closed:              result.closed,
      multi_patient:       multiPatient,
    });
  } catch (err) {
    if (createdId) deleteSession(createdId);
    console.error('[scenario/new]', err.message);
    return sendOperationError(res, err);
  }
});

// ---------------------------------------------------------------------------
// POST /api/scenario/:id/turn
// ---------------------------------------------------------------------------
router.post('/:id/turn', async (req, res) => {
  const session = ownedSession(req, res);
  if (!session) return;

  const { message, report_mode, skip_mode, proc_allow, proc_deny, procs_resolved, operation_id, ecg_ink, shock_interactive, shock_sync, timed_elapsed_ms } = req.body;
  if (!validOperationId(operation_id)) return res.status(400).json({ error: 'invalid_operation_id', message: 'A unique operation_id is required.' });
  if (!message || typeof message !== 'string' || !message.trim() || message.length > 8000) {
    return res.status(400).json({ error: 'invalid_input', message: '`message` must contain 1–8000 characters.' });
  }

  const VALID_SKIP_MODES = ['to_ambulance', 'to_hospital', 'to_arrival'];
  const skipMode = VALID_SKIP_MODES.includes(skip_mode) ? skip_mode : null;

  // Confirm-dice pre-check: EVERY detected dice-rolling skill bounces back for a
  // ✓/✗ before the turn runs — a fixed structural beat, so nothing rolls that the
  // player didn't mean. Routine no-roll actions (pulse check, O2, vitals) pass
  // through, as do pre-charge suppressions (deterministically not a shock).
  // No clock or clinical state change. Unfamiliar wound-care wording may use
  // the constrained interpretation pass before presenting confirmation.
  if (!skipMode && report_mode !== true && !typedTransportSkip(session, message) && procs_resolved !== true) {
    const msg = session.resolveCareOrder(splitCareCheckpoint(message.trim()).now);
    const managedWounds = session.wounds?.length > 0;
    const ongoingCare = session.ongoingCareFor(msg);
    const items = detectAllProcedures(msg, { focus: session.patientFocus?.id, records: session.patientRecords })
      .filter(e => !e.proc.no_roll && !e.precharge && !(managedWounds && ['bleeding_control','tourniquet'].includes(e.proc.id)))
      .filter(e => e.uncertain || !ongoingCare(e)?.continued)
      .sort((a, b) => a.orderIndex - b.orderIndex)
      .map(e => ({
        key:          e.key,
        procedure_id: e.proc.id,
        matched:      e.matchedKey,
        reason:       e.reason,       // null = confident detection
        sentence:     e.sentence,
        targets:      e.targets,
        unavailable: unavailableProcedure(e.proc.id, {
          monitor_available: hasCardiacMonitor(session.seed, session.backupStatus),
        }),
      }));
    if (managedWounds) for (const p of (await session.hemorrhagePlanFor(msg)).plan.filter(p => p.kind === 'attempt')) {
      items.push({key:p.key,procedure_id:p.method === 'tourniquet' ? 'tourniquet' : 'bleeding_control',
        matched:p.method,reason:null,sentence:p.action.source,targets:[p.wound.site]});
    }
    // Loading the patient is a state-changing event worth the same ✓/✗ beat as a
    // dice skill: surface a LOAD PATIENT row whenever the wording orders the
    // patient into the rig and the unit isn't already loaded or moving. The key
    // 'load_patient|' round-trips through proc_allow/proc_deny like any other.
    if (patientLoadingOrdered(msg) && !session.hasLoaded && !session.moving) {
      items.push({
        key:          'load_patient|',
        procedure_id: 'load_patient',
        matched:      null,
        reason:       null,
        sentence:     (msg.match(LOAD_REQUEST_RE) || [''])[0],
      });
    }
    const departure = departureConfirmation(session, msg);
    if (departure) items.push(departure);
    if (items.length > 0) return res.json({ needs_confirmation: items });
  }

  try {
    const queue = operationsFor(session);
    const turnRequest = {
      ...(session.seed.timed_mode === true ? { timed_elapsed_ms: Number.isFinite(timed_elapsed_ms) ? Math.max(0, Math.min(120000, timed_elapsed_ms)) : 0 } : {}),
      message: message.trim(), report_mode: report_mode === true, skipMode,
      proc_allow: proc_allow || [], proc_deny: proc_deny || [], ecg_ink,
    };
    const overrides = {
      allow: Array.isArray(proc_allow) ? proc_allow : [],
      deny: Array.isArray(proc_deny) ? proc_deny : [],
    };
    const shockKey = `shock:${operation_id}`;
    const prepareFingerprint = JSON.stringify(turnRequest);
    const isShock = roll => !roll.no_roll && SHOCK_PROC_IDS.has(roll.procedure_id);
    if (shock_interactive === true && shock_sync === undefined && !skipMode && !turnRequest.report_mode
        && detectAllProcedures(splitCareCheckpoint(turnRequest.message).now).some(e =>
          SHOCK_PROC_IDS.has(e.proc.id) && !e.precharge && !overrides.deny.includes(e.key)
          && (!e.uncertain || overrides.allow.includes(e.key)))) {
      const prepared = await queue.run(shockKey, prepareFingerprint, async signal => {
        const care = await session.prepareShockTurn(turnRequest.message, overrides, signal, turnRequest.timed_elapsed_ms);
        signal.throwIfAborted();
        if (!care?.rolls.some(isShock)) return null;
        return { care, turnCount: session.turns.length, revision: session.turnRevision,
          moving: session.moving, patient_focus: session.patientFocus, patients: session.patientRecords };
      });
      if (prepared) {
        const { care, ...view } = prepared;
        persistSession(req.params.id, session);
        return res.json({ needs_shock: { ...view, rolls: care.rolls } });
      }
    }
    const payload = await queue.run(operation_id, JSON.stringify({
      ...turnRequest, ...(shock_sync === undefined ? {} : { shock_sync }),
    }), signal => withRunConsole(session, 'turn', async () => {
      const preparation = queue.entries.get(shockKey);
      const prepared = preparation?.result;
      let preparedCare;
      if (shock_sync !== undefined || prepared?.care) {
        if (!prepared?.care || preparation.fingerprint !== prepareFingerprint || prepared.turnCount !== session.turns.length || prepared.revision !== session.turnRevision
            || !Array.isArray(shock_sync) || shock_sync.length !== prepared.care.rolls.filter(isShock).length
            || !shock_sync.every(value => typeof value === 'boolean')) {
          throw operationError('shock_not_prepared', 'This shock order is no longer pending. Submit it again.');
        }
        preparedCare = structuredClone(prepared.care);
        let shockIndex = 0;
        preparedCare.rolls = preparedCare.rolls.map(roll => isShock(roll)
          ? resolveShock(roll, shock_sync[shockIndex++]) : roll);
      }
      const deteriorationThreshold = session.seed.decompensation_clock;
      const beforeDeterioration = deteriorationThreshold != null && session.sceneMinute < deteriorationThreshold;
      const result = await session.send(message.trim(), report_mode === true, skipMode, {
        ...overrides,
      }, { signal, ecgInk:ecg_ink, preparedCare, timedElapsedMs: turnRequest.timed_elapsed_ms });

      return {
        operation_id,
        rollback: session.rollbackStatus(),
        reply:          result.reply,
        loading:        result.loading  || false,
        catastrophe:    revealedCatastrophe(session),
        departing:          result.enRoute         || false,
        moving:         session.moving,
        hasLoaded:      session.hasLoaded,
        transport_eta_min:  result.transportEtaMin ?? null,
        transport_dest:     result.transportDest   || null,
        transport:      session.transportStatus(),
        rolls:          result.rolls || [],
        suppressed:     result.suppressed || [],
        vitals:         result.vitals || null,
        twelve_leads:   session.turns.flatMap(t => t.twelveLeads || []),
        patient_focus:  session.patientFocus,
        patients:       session.patientRecords,
        baseContact:    result.baseContact || false,
        backup:         result.backup     || null,
        crewStatus:     result.crewStatus || null,
        demo_source:    result.demoSource   || null,
        second_patient: result.secondPatient || false,
        arrived:        result.arrived || false,
        closed:         result.closed,
        scene_minute:   session.sceneMinute,
        deterioration_started: beforeDeterioration && session.sceneMinute >= deteriorationThreshold,
        decompensating: session.seed.decompensation_clock !== null &&
                        session.sceneMinute >= session.seed.decompensation_clock,
      };
    }));
    if (session.closed && session.playerId && !session.completionCredited) {
      recordScenarioCompleted(session.playerId, session.seed, req.params.id);
      session.completionCredited = true;
    }
    persistSession(req.params.id, session);
    return res.json({ ...payload, ...(session.closed ? { completionXP: CALL_XP[session.seed.difficulty] || CALL_XP.NORMAL, progressScope: session.playerId ? 'player' : 'guest' } : {}) });
  } catch (err) {
    persistence.update(req.params.id, { renderConsole: getRunConsole(session) });
    console.error('[scenario/turn]', err.message);
    return sendOperationError(res, err);
  }
});

// ---------------------------------------------------------------------------
// POST /api/scenario/:id/debrief
// ---------------------------------------------------------------------------
router.post('/:id/debrief', async (req, res) => {
  const session = ownedSession(req, res);
  if (!session) return;

  const { operation_id } = req.body;
  if (!validOperationId(operation_id)) return res.status(400).json({ error: 'invalid_operation_id', message: 'A unique operation_id is required.' });

  if (!session.closed) {
    return res.status(400).json({
      error: 'scenario_not_closed',
      message: 'Scenario is still active. Use "end scenario" or transfer of care first.',
    });
  }

  try {
    const payload = await operationsFor(session).run(operation_id, 'debrief', signal => withRunConsole(session, 'debrief', async () => {
      await session.debrief({ signal });
      return {
        operation_id, debrief: reviewText(session),
        patientOutcome: session.patientOutcome || null,
        learning: currentLearningReview(session),
        practice: { available: !!session.initialSeed, caseId: session.seed.case_id || null, randomSeed: session.seed.random_seed || null },
      };
    }));
    if (session.playerId && !session.debriefCredited) {
      recordDebriefGenerated(session.playerId);
      session.debriefCredited = true;
    }
    persistSession(req.params.id, session);
    persistence.markDebriefed(req.params.id);
    return res.json({ ...payload, comparison: runComparison(req, session) });
  } catch (err) {
    persistence.update(req.params.id, { renderConsole: getRunConsole(session) });
    console.error('[scenario/debrief]', err.message);
    return sendOperationError(res, err);
  }
});


// ---------------------------------------------------------------------------
// GET /api/scenario/:id/transcript
// Returns the full session data (seed, messages, debrief) for export.
// ---------------------------------------------------------------------------
router.get('/:id/transcript', (req, res) => {
  const session = ownedSession(req, res);
  if (!session) return;
  return res.json({ ...session.getTranscriptData(), renderConsole: getRunConsole(session) });
});

module.exports = router;
