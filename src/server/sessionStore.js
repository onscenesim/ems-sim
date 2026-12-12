'use strict';

const fs             = require('fs');
const path           = require('path');
const { randomUUID: uuidv4 } = require('node:crypto');
const { DATA_DIR }    = require('./storagePath');
const { restoreRunConsole } = require('./runConsole');
const { Session }     = require('../engine/session');
const { initialPatientRecords, ensurePatientRecord } = require('../engine/patient-records');
const { rollScenario } = require('../engine/roller');
const { HISTORY_WINDOWS } = require('../data/config');

const TTL_MS = 4 * 60 * 60 * 1000; // 4 hours of inactivity

// id → { session: Session, lastActive: number, userId: string, tier: string }
const store = new Map();

// userId → { categories[], presentations[], crew[], doa_positions[], arrest_positions[], total_count }
// Tracks per-user scenario history so the roller can avoid repeats.
// Keyed by client IP.
//
// Persisted to disk so history survives server restarts.
const HISTORY_PATH = path.join(DATA_DIR, 'user_history.json');

function loadHistoryFromDisk() {
  try {
    const raw = fs.readFileSync(HISTORY_PATH, 'utf8');
    const obj = JSON.parse(raw);
    const map = new Map();
    for (const [k, v] of Object.entries(obj)) map.set(k, v);
    return map;
  } catch {
    return new Map();
  }
}

function saveHistoryToDisk(map) {
  try {
    const obj = Object.fromEntries(map);
    const tmp = HISTORY_PATH + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(obj), 'utf8');
    fs.renameSync(tmp, HISTORY_PATH);
  } catch (err) {
    console.error('[sessionStore] history save failed:', err.message);
  }
}

const userHistory = loadHistoryFromDisk();

// Prune inactive sessions every 5 minutes.
setInterval(() => {
  const cutoff = Date.now() - TTL_MS;
  for (const [id, entry] of store) {
    if (entry.lastActive < cutoff) store.delete(id);
  }
}, 5 * 60 * 1000).unref();

const HISTORY_DEFAULTS = {
  categories:       [],
  presentations:    [],
  crew:             [],
  doa_positions:    [],
  arrest_positions: [],
  zoo_positions:    [],
  total_count:      0,
};

/**
 * Get or initialise the history record for a user.
 * Validates the stored value (guards against corrupt disk data) and
 * merges in any fields added after the record was first written.
 */
function getOrInitHistory(userId) {
  let h = userHistory.get(userId);
  if (!h || typeof h !== 'object' || Array.isArray(h)) {
    h = { ...HISTORY_DEFAULTS, categories: [], presentations: [], crew: [],
          doa_positions: [], arrest_positions: [], zoo_positions: [] };
    userHistory.set(userId, h);
    return h;
  }
  // Back-fill any fields added to HISTORY_DEFAULTS after this entry was persisted
  for (const [key, def] of Object.entries(HISTORY_DEFAULTS)) {
    if (!(key in h)) h[key] = Array.isArray(def) ? [] : def;
  }
  return h;
}

/**
 * Update history after a scenario is rolled.
 * Keeps enough history for the configured repetition windows.
 */
function updateHistory(userId, seed) {
  const h = getOrInitHistory(userId);

  h.categories.push(seed.category);
  if (h.categories.length > HISTORY_WINDOWS.category) h.categories.shift();

  const pKey = seed.presentation;
  h.presentations.push(pKey);
  // Cap stored presentation history to the configured window.
  const presWindow = HISTORY_WINDOWS.presentation;
  if (h.presentations.length > presWindow) h.presentations.shift();

  if (seed.crew_partner) h.crew.push(seed.crew_partner);
  if (seed.crew_captain) h.crew.push(seed.crew_captain);
  if (h.crew.length > HISTORY_WINDOWS.crew * 2) h.crew.splice(0, 2);

  if (seed.category === 'doa') h.doa_positions.push(h.total_count);
  if (seed.category === 'arrest') h.arrest_positions.push(h.total_count);
  if (seed.special_flags && seed.special_flags.includes('zoo_scenario')) h.zoo_positions.push(h.total_count);

  h.total_count += 1;
}

/**
 * Roll a new scenario, wrap it in a Session, and persist it.
 * Returns { id, seed }.
 */
function createSession({ difficulty = 'NORMAL', provider_level = 'ALS', region_id = 'SUBURBAN', protocols = undefined, unit_name = 'Medic 1', partner_name = null, captain_name = null, category = null, instructor = null, custom_partner = null, custom_captain = null, replay_seed = null, timed_mode = false } = {}, userId = 'anon', tier = 'free') {
  const history = getOrInitHistory(userId);

  const seed = replay_seed ? { ...structuredClone(replay_seed), scenario_id: uuidv4(), user_id: userId, timestamp_start: new Date().toISOString(), events: [] } : rollScenario({
    difficulty,
    provider_level,
    region_id,
    protocols,
    unit_name,
    user_id: userId,
    history,
    partner_name,
    captain_name,
    category,
    instructor,
  });

  if (!replay_seed && custom_partner && !instructor?.custom_partner) {
    const previousPartner = seed.crew_partner;
    seed.custom_partner = { name: custom_partner.name, personality_notes: custom_partner.description,
      role: provider_level === 'BLS' ? 'partner_BLS' : 'partner', custom: true };
    seed.crew_partner = custom_partner.name;
    if (seed.crew_transport_driver === previousPartner) seed.crew_transport_driver = custom_partner.name;
  }

  if (!replay_seed && custom_captain && !instructor?.custom_captain) {
    seed.custom_captain = { name: custom_captain.name, personality_notes: custom_captain.description,
      role: provider_level === 'BLS' ? 'captain_BLS' : 'captain', custom: true };
    seed.crew_captain = custom_captain.name;
  }

  if (timed_mode === true) seed.timed_mode = true;
  else delete seed.timed_mode;

  // Record this scenario in the user's history so future rolls avoid repeats
  updateHistory(userId, seed);
  saveHistoryToDisk(userHistory);

  const id = uuidv4();
  const session = new Session(seed, id);   // pass id so session can reference itself in run logs
  store.set(id, { session, lastActive: Date.now(), userId, tier });
  return { id, seed };
}

/**
 * Retrieve a session by ID and refresh its TTL.
 * Returns the Session object, or null if not found / expired.
 */
function getSession(id) {
  const entry = store.get(id);
  if (!entry) return null;
  entry.lastActive = Date.now();
  return entry.session;
}

function deleteSession(id) {
  store.delete(id);
}

/**
 * Rebuild an in-memory session from a persisted snapshot (e.g., after server restart).
 * Returns the hydrated Session object.
 */
function restoreSession(snapshot) {
  const session = new Session(snapshot.seed, snapshot.id);
  restoreRunConsole(session, snapshot.renderConsole);
  session.operationResults = snapshot.operationResults || [];
  session.ownerId = snapshot.ownerId || null;
  session.initialSeed = snapshot.initialSeed || null;
  session.replayOf = snapshot.replayOf || null;
  session.debriefText = snapshot.debriefText || null;
  session.patientOutcome = snapshot.patientOutcome || null;
  session.learningReview = snapshot.learningReview || null;
  session.lastReplyHadTime = snapshot.lastReplyHadTime ?? true;
  session.messages    = snapshot.messages    || [];
  session.lastVitals  = snapshot.lastVitals  || null;
  session.patientFocus = snapshot.patientFocus || null;
  session.patientVitals = snapshot.patientVitals || {};
  session.patientRecords = snapshot.patientRecords || initialPatientRecords(snapshot.seed, snapshot.demo_source);
  if (session.patientFocus) ensurePatientRecord(session.patientRecords, session.patientFocus.id, session.patientFocus.label);
  if (snapshot.second_patient && session.patientRecords.length === 1) ensurePatientRecord(session.patientRecords, 'patient_2');
  session.sceneMinute = snapshot.sceneMinute || 0;
  session.closed      = snapshot.closed      || false;
  session.turns       = snapshot.turns       || [];
  session.rollbackHistory = snapshot.rollbackHistory || [];
  session.rollbackUsed = snapshot.rollbackUsed || 0;
  session.turnRevision = snapshot.turnRevision || 0;
  session.hasLoaded   = snapshot.hasLoaded   || false;
  session.moving      = snapshot.moving      || false;
  session.incident = snapshot.incident || null;
  session.arrivedAtHospital = snapshot.arrivedAtHospital || false;
  if (session.arrivedAtHospital) session.moving = false;
  session.backupStatus        = snapshot.backupStatus        || null;
  session.backupArrivalMinute = snapshot.backupArrivalMinute ?? null;
  session.crewStatus          = snapshot.crewStatus          || null;
  session.transportEtaMin     = snapshot.transportEtaMin     ?? null;
  session.transportDest       = snapshot.transportDest       ?? null;
  session.departSceneMinute   = snapshot.departSceneMinute   ?? null;
  session.transportPosition   = snapshot.transportPosition   ?? null;
  if (!session.transportPosition && session.transportDest && session.departSceneMinute !== null) {
    // Older saves only recorded departure and the current clock. Estimate
    // their position once; new turns persist the actual simulated position.
    const { roadNetwork, origin, drive } = require('../engine/transport');
    const network = roadNetwork(session.seed);
    if (network.ground[session.transportDest]) {
      const stop = session.incident && !session.incident.resolved
        ? session.incident.startedMinute : session.sceneMinute;
      session.transportPosition = drive(network, origin(), session.transportDest, stop - session.departSceneMinute);
    }
  }
  session.access              = snapshot.access              || [];
  session.wounds              = snapshot.wounds              || session.wounds;
  session.contextFlags        = snapshot.contextFlags        || session.contextFlags;
  session.demoSource          = snapshot.demo_source         || null;
  session.secondPatientFound  = snapshot.second_patient      || false;
  session.playerId            = snapshot.playerId            || null;
  session.completionCredited  = snapshot.completionCredited  || false;
  session.debriefCredited     = snapshot.debriefCredited     || false;
  session.glovebox            = snapshot.glovebox || null;
  store.set(snapshot.id, {
    session,
    lastActive: Date.now(),
    userId: snapshot.userId || 'anon',
    tier:   snapshot.tier   || 'free',
  });
  return session;
}

module.exports = { createSession, getSession, deleteSession, restoreSession };
