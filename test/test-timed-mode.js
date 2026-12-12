'use strict';
const { test, after } = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ems-timed-tests-'));
process.env.EMS_DATA_DIR = dataDir;
after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
const assert = require('node:assert/strict');
const { penalty, TurnTimer } = require('../public/timed-mode');
const { rollProcedure } = require('../src/engine/dice');

test('DC increases at each 30-second boundary; expiry adds disadvantage at +3 total', () => {
  for (const [ms, dc, disadvantage] of [
    [0, 0, false], [29999, 0, false], [30000, 1, false], [59999, 1, false],
    [60000, 2, false], [90000, 3, false], [119999, 3, false], [120000, 3, true], [300000, 3, true],
  ]) assert.deepEqual(penalty(ms), { dc, disadvantage });
  for (const invalid of [undefined, NaN, Infinity, '120000', -1]) assert.deepEqual(penalty(invalid), { dc: 0, disadvantage: false });
});

test('pause excludes wall time; send holds the clock through confirmation and playback', () => {
  let now = 0;
  const timer = new TurnTimer(() => now);
  now = 20000;
  timer.togglePause();
  now = 90000;
  assert.equal(timer.elapsed(), 20000);
  timer.togglePause();
  now = 100000;
  assert.equal(timer.elapsed(), 30000);
  timer.hold();
  now = 300000;
  assert.equal(timer.elapsed(), 30000);
  timer.hold();
  now += 200000;
  assert.equal(timer.elapsed(), 30000);
  timer.reset();
  assert.equal(timer.elapsed(), 0);
  now += 120001;
  assert.equal(timer.elapsed(), 120000);
});

test('refresh preserves elapsed time and pause; rejected actions resume the same clock', () => {
  let now = 0;
  const timer = new TurnTimer(() => now);
  now = 35000;
  const running = timer.snapshot();
  now = 65000;
  timer.restore(running);
  assert.equal(timer.elapsed(), 65000);
  timer.togglePause();
  const paused = timer.snapshot();
  now += 300000;
  timer.restore(paused);
  assert.equal(timer.elapsed(), 65000);
  assert.equal(timer.paused, true);
  timer.togglePause();
  timer.hold();
  now += 20000;
  timer.release();
  now += 1000;
  assert.equal(timer.elapsed(), 66000);
});

test('timed penalties affect single and multi-DC rolls, and disadvantage takes the lower die', () => {
  const random = Math.random;
  try {
    for (const id of ['peripheral_iv', 'defibrillation']) {
      Math.random = () => .75;
      const ordinary = rollProcedure(id);
      const timed = rollProcedure(id, { timed_penalty: penalty(60000) });
      assert.deepEqual([timed.dc].flat(), [ordinary.dc].flat().map(dc => dc + 2));
      const faces = [.9, .2]; let index = 0;
      Math.random = () => faces[index++ % 2];
      const expired = rollProcedure(id, { timed_penalty: penalty(120000) });
      assert.equal(expired.disadvantage, true);
      assert.equal(expired.roll, 5);
      assert.deepEqual([expired.dc].flat(), [ordinary.dc].flat().map(dc => dc + 3));
      for (const roll of expired.rolls || [expired]) assert.deepEqual(roll.both_rolls, [19, 5]);
    }
  } finally { Math.random = random; }
});

test('untimed roll results are unchanged; Hard penalties stack and expired Black Cloud takes three dice', () => {
  const random = Math.random;
  try {
    for (const difficulty of ['EASY', 'NORMAL', 'HARD', 'BLACK_CLOUD']) {
      let count = 0;
      Math.random = () => { count++; return .5; };
      const ordinary = rollProcedure('peripheral_iv', {}, difficulty);
      count = 0;
      const neutral = rollProcedure('peripheral_iv', { timed_penalty: penalty(0) }, difficulty);
      const { timed_penalty, ...result } = neutral;
      assert.deepEqual(result, ordinary);
      const originalCount = count; count = 0;
      const expired = rollProcedure('peripheral_iv', { timed_penalty: penalty(120000) }, difficulty);
      assert.equal(expired.dc, ordinary.dc + 3);
      assert.equal(count, difficulty === 'BLACK_CLOUD' ? 3 : 2);
      if (difficulty === 'BLACK_CLOUD') assert.equal(originalCount, 2);
    }
    const noRoll = rollProcedure({ id: 'assessment', no_roll: true }, { timed_penalty: penalty(120000) });
    assert.equal(noRoll.no_roll, true);
    assert.equal(noRoll.outcome, 'SUCCESS');
  } finally { Math.random = random; }
});

// Exercise the actual Session roll path, including staged shocks. Supplying
// elapsed time must be inert unless this particular call opted into the mode.
require.cache[require.resolve('../src/engine/api')] = { exports: {
  sendTurn: async () => 'You assess the patient. [TIME: 1:00]',
  sendDebrief: async () => '',
} };
const { Session } = require('../src/engine/session');
const { rollScenario } = require('../src/engine/roller');
test('sessions gate timing by mode and pass the same penalty into prepared shocks', async () => {
  const seed = { ...rollScenario({ random_seed: 'timed-tests', provider_level: 'ALS' }), catastrophe: null };
  const random = Math.random;
  Math.random = () => .75;
  try {
    for (const enabled of [false, true]) {
      const session = new Session({ ...structuredClone(seed), timed_mode: enabled });
      const options = { timedElapsedMs: 120000 };
      const care = await session._prepareCare('Start an IV', false, null, {}, options);
      const roll = care.rolls.find(r => r.procedure_id === 'peripheral_iv');
      assert.ok(roll);
      assert.equal(roll.disadvantage, enabled);
      assert.equal(roll.timed_penalty?.dc || 0, enabled ? 3 : 0);
      const shock = await session.prepareShockTurn('Defibrillate', {}, undefined, 120000);
      const defib = shock.rolls.find(r => r.procedure_id === 'defibrillation');
      assert.ok(defib);
      assert.equal(defib.disadvantage, enabled);
      assert.equal(defib.timed_penalty?.dc || 0, enabled ? 3 : 0);
      const next = await session._prepareCare('Start an IV', false, null, {}, { timedElapsedMs: 0 });
      assert.equal(next.rolls.find(r => r.procedure_id === 'peripheral_iv').timed_penalty?.dc || 0, 0);
      for (const [report, skip] of [[true, null], [false, 'to_ambulance']]) {
        const skipped = await session._prepareCare('Start an IV', report, skip, {}, options);
        assert.equal(skipped.rolls.length, 0);
      }
    }
  } finally { Math.random = random; }
});

const vm = require('node:vm');
const clientSource = fs.readFileSync(require.resolve('../public/app.js'), 'utf8');
const sendSource = clientSource.slice(clientSource.indexOf('async function sendTurn(msg'), clientSource.indexOf('// ── Confirm panel'));
function timedClient(handler, enabled = true) {
  let now = 0;
  const timer = new TurnTimer(() => now), requests = [];
  const c = vm.createContext({
    window: {}, document: { getElementById: () => null }, sessionId: 'timed-test', sendingTurn: false, rollbackBusy: false, pendingRollback: null, rollbackState: {}, updateRollbackBtn() {},
    timedModeActive: enabled, timedTurnNumber: 1, turnTimer: timer, retryTurn: null, reportMode: false,
    isClosed: false, userInput: { value: '' }, localTranscript: { meta: {}, turns: [{}] },
    notebookPatients: [], focusedPatientId: null, hasPlayedLoading: false, hasAnimatedDeparture: false,
    shownHospitalBay: null, firstVitalsPlayed: true, patientDemoSource: null, secondPatientConfirmed: false,
    ecgViewer: { update() {} },
    newOperationId: () => `operation-${requests.length}`, renderTurnTimer() {}, addHistory() {}, print() {},
    setLoading() {}, showLoadingDots() {}, hideLoadingDots() {}, configureAirwayPatient() {},
    orderRollsForPlayback: rolls => rolls, playTurnRolls: async () => {}, printRoll() {}, printHr() {},
    applyAuthoritativeTransportState() {}, renderTransportStatus() {}, hospitalBay: () => null,
    updateSkipBtn() {}, updateDialogueColors() {}, printReply() {}, applyPatientFocus() {}, applyVitals() {},
    applyPatientRecords() {}, showProcConfirm: (_msg, opts) => { c.confirmOpts = opts; },
    apiOperation: async (_path, body) => { requests.push(body); return handler(body); },
  });
  vm.runInContext(sendSource, c);
  return { c, timer, requests, time: value => { now = value; } };
}

test('Send captures time immediately, keeps confirmation frozen, then resets after an assessment turn', async () => {
  let resolve;
  const pending = new Promise(r => { resolve = r; });
  let confirmation = true;
  const f = timedClient(async () => confirmation ? pending : { reply: 'You reassess the patient.', rolls: [] });
  f.time(45000);
  const sending = f.c.sendTurn('Start an IV');
  assert.equal(f.timer.held, true);
  assert.equal(f.requests[0].timed_elapsed_ms, 45000);
  f.time(100000);
  assert.equal(f.timer.elapsed(), 45000);
  resolve({ needs_confirmation: [{ key: 'peripheral_iv|' }] });
  await sending;
  assert.equal(f.timer.held, true);
  assert.equal(f.c.confirmOpts.timedElapsedMs, 45000);
  confirmation = false;
  f.time(200000);
  await f.c.sendTurn('Reassess the patient', f.c.confirmOpts);
  assert.equal(f.requests[1].timed_elapsed_ms, 45000);
  assert.equal(f.timer.elapsed(), 0);
  assert.equal(f.timer.held, false);
  assert.equal(f.c.localTranscript.turns.length, 2);
});

test('a retry reuses submission time, and ordinary turns send no timing field', async () => {
  const f = timedClient(async () => { throw Object.assign(Error('offline'), { code: 'network_error' }); });
  f.time(75000);
  await f.c.sendTurn('Check the patient');
  assert.equal(f.c.retryTurn.opts.timedElapsedMs, 75000);
  assert.equal(f.timer.held, true);
  f.time(200000);
  await f.c.sendTurn('ignored during retry');
  assert.equal(f.requests[1].timed_elapsed_ms, 75000);
  const ordinary = timedClient(async () => ({ needs_confirmation: [] }), false);
  await ordinary.c.sendTurn('Start an IV');
  assert.equal(Object.hasOwn(ordinary.requests[0], 'timed_elapsed_ms'), false);
  assert.equal(ordinary.timer.held, false);
});


test('expired Black Cloud uses all three dice for every stage and exposes the lowest third die', () => {
  const random = Math.random;
  try {
    for (const id of ['peripheral_iv', 'defibrillation']) {
      let index = 0;
      Math.random = () => [.9, .5, .1][index++ % 3];
      const roll = rollProcedure(id, { timed_penalty: penalty(120000) }, 'BLACK_CLOUD');
      assert.equal(roll.roll, 3);
      for (const stage of roll.rolls || [roll]) {
        assert.deepEqual(stage.both_rolls, [19, 11, 3]);
        assert.equal(stage.roll, 3);
      }
      index = 0;
      const beforeExpiry = rollProcedure(id, { timed_penalty: penalty(119999) }, 'BLACK_CLOUD');
      for (const stage of beforeExpiry.rolls || [beforeExpiry]) assert.equal(stage.both_rolls.length, 2);
    }
  } finally { Math.random = random; }
});

test('terminal shows every die when disadvantage stacks on Black Cloud', () => {
  const lines = [];
  const c = vm.createContext({ print: line => lines.push(line) });
  vm.runInContext(clientSource.slice(clientSource.indexOf('function printRoll('), clientSource.indexOf('let outputScrollFrame')), c);
  c.printRoll({ procedure_id: 'peripheral_iv', roll: 3, dc: 12, outcome: 'FAILURE', disadvantage: true, both_rolls: [19, 11, 3] });
  assert.match(lines[0], /lowest of 3/);
  assert.match(lines[0], /d20=19↓11↓3=3/);
});


const router = require('../src/server/routes/scenario');
const { getSession, deleteSession } = require('../src/server/sessionStore');
async function route(routePath, { method = 'get', body = {}, params = {}, cookie = '' } = {}) {
  const layer = router.stack.find(entry => entry.route?.path === routePath && entry.route.methods[method]);
  let status = 200, payload;
  const headers = {};
  const res = { status(value) { status = value; return this; }, json(value) { payload = value; return this; }, setHeader(key, value) { headers[key] = value; } };
  await layer.route.stack[0].handle({ body, params, query: {}, headers: { cookie }, ip: 'timed-tests' }, res);
  return { status, body: payload, headers };
}

test('new-call, turn and resume routes keep timing opt-in and persist the mode', async () => {
  for (const enabled of [undefined, false, 'true', true]) {
    const started = await route('/new', { method: 'post', body: { category: 'medical', timed_mode: enabled } });
    assert.equal(started.status, 200);
    assert.equal(started.body.timed_mode, enabled === true);
    const id = started.body.session_id;
    const cookie = started.headers['Set-Cookie'].map(value => value.split(';')[0]).join('; ');
    assert.equal(getSession(id).seed.timed_mode === true, enabled === true);
    const result = await route('/:id/turn', { method: 'post', params: { id }, cookie, body: {
      message: 'Start an IV', procs_resolved: true, operation_id: 'timed-mode-route-001', timed_elapsed_ms: 120000,
    } });
    assert.equal(result.status, 200);
    const roll = result.body.rolls.find(r => r.procedure_id === 'peripheral_iv');
    assert.ok(roll);
    assert.equal(roll.timed_penalty?.dc || 0, enabled === true ? 3 : 0);
    assert.equal(roll.disadvantage, enabled === true);
    deleteSession(id);
    const restored = await route('/resume', { cookie });
    assert.equal(restored.body.session.timed_mode, enabled === true);
    assert.equal(getSession(id).seed.timed_mode === true, enabled === true);
    deleteSession(id);
  }
});
