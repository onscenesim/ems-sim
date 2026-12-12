'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ems-rollback-'));
process.env.EMS_DATA_DIR = dataDir;
let reply = '', failure = null;
require.cache[require.resolve('../src/engine/api')] = { exports: {
  sendTurn: async () => { if (failure) throw failure; return reply; },
  sendDebrief: async () => '',
} };
require.cache[require.resolve('../src/server/adminLogger')] = { exports: { logRun() {}, updateRunDebrief() {} } };
const { Session } = require('../src/engine/session');
const { rollScenario } = require('../src/engine/roller');
const { restoreSession, deleteSession } = require('../src/server/sessionStore');
const persistence = require('../src/server/persistence');
const router = require('../src/server/routes/scenario');
const { operationsFor } = require('../src/engine/operations');
after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
function create() {
  failure = null;
  const seed = rollScenario({ random_seed: 'rollback', category: 'medical', region_id: 'SUBURBAN' });
  Object.assign(seed, { complication_type: 'none', catastrophe: null, backup_present_on_arrival: false });
  return new Session(seed, randomUUID());
}
async function turn(s, order = 'Check the patient.', time = 2, tags = '') {
  reply = `The patient is awake.\n${tags}\n[VITALS: HR=90 RR=18 GCS=15]\n[TIME: ${time}:00]`;
  return s.send(order);
}
test('dispatch is locked; two consecutive strikes restore exact clinical states', async () => {
  const s = create();
  await turn(s, 'begin', 0);
  assert.equal(s.rollbackStatus().available, false);
  const dispatch = structuredClone(s);
  await turn(s, 'Load the patient into the ambulance.', 2, '[LOADING]');
  assert.equal(s.hasLoaded, true);
  const loaded = structuredClone(s);
  await turn(s, 'Check vitals.', 4);
  s.glovebox = { sorted: ['keep-this'] };
  assert.equal(s.rollbackTurn(s.turnRevision), 'Check vitals.');
  for (const field of Object.keys(s.rollbackHistory[0])) assert.deepEqual(s[field], loaded[field], field);
  assert.equal(s.rollbackUsed, 1);
  assert.equal(s.rollbackTurn(s.turnRevision), 'Load the patient into the ambulance.');
  for (const field of ['seed', 'turns', 'messages', 'sceneMinute', 'lastVitals', 'patientVitals', 'hasLoaded', 'access', 'wounds', 'crewStatus', 'transportPosition']) assert.deepEqual(s[field], dispatch[field], field);
  assert.deepEqual(s.glovebox, { sorted: ['keep-this'] });
  assert.equal(s.rollbackUsed, 2);
  await turn(s);
  assert.equal(s.rollbackStatus().available, false);
  assert.throws(() => s.rollbackTurn(s.turnRevision), { code: 'rollback_unavailable' });
});
test('failed and cancelled turns neither replace the last checkpoint nor consume a strike', async () => {
  const s = create(); await turn(s, 'begin', 0); await turn(s);
  const before = structuredClone(s);
  failure = Error('Model unavailable');
  await assert.rejects(s.send('Check again.'));
  assert.deepEqual(structuredClone(s), before);
  failure = null;
  const controller = new AbortController(); controller.abort();
  await assert.rejects(s.send('Check again.', false, null, {}, { signal: controller.signal }));
  assert.deepEqual(structuredClone(s), before);
  s.rollbackTurn(s.turnRevision);
  assert.equal(s.turns.length, 1);
});
test('closing a call locks rollback and discards its history', async () => {
  const s = create(); await turn(s, 'begin', 0); await turn(s);
  await s.send('end scenario');
  assert.equal(s.closed, true); assert.deepEqual(s.rollbackHistory, []);
  assert.throws(() => s.rollbackTurn(s.turnRevision), { code: 'rollback_unavailable' });
});
async function request(s, route, body, owner = s.ownerId) {
  let payload, status = 200;
  const handler = router.stack.find(e => e.route?.path === route).route.stack[0].handle;
  await handler({ params: { id: s.sessionId }, headers: { cookie: `ems_owner=${owner}` }, body }, {
    status(value) { status = value; return this; }, json(value) { payload = value; return this; },
  });
  return { status, payload };
}
test('rollback route enforces ownership, revision and idempotency across server restoration', async () => {
  let s = create(); await turn(s, 'begin', 0); await turn(s);
  s.ownerId = 'rollback-test-browser-owner';
  const id = s.sessionId;
  persistence.save({ ...structuredClone(s), id, ownerId: s.ownerId, meta: {}, crew: {} });
  s = restoreSession(persistence.load(id));
  const body = { operation_id: randomUUID(), revision: s.turnRevision };
  assert.equal((await request(s, '/:id/rollback', body, 'wrong-browser')).status, 403);
  assert.equal((await request(s, '/:id/rollback', { ...body, operation_id: randomUUID(), revision: 0 })).status, 409);
  // A real cached turn must never replay its old result after rollback.
  const oldId = randomUUID();
  await operationsFor(s).run(oldId, JSON.stringify({ message: 'Check patient.' }), () => ({ reply: 'old state' }));
  const first = await request(s, '/:id/rollback', body);
  assert.equal(first.status, 200); assert.equal(first.payload.session.turns.length, 1);
  assert.deepEqual(first.payload.session.rollback, { remaining: 1, available: false, revision: 3 });
  assert.equal(first.payload.session.rollbackHistory, undefined, 'private model state is never returned');
  assert.equal((await request(s, '/:id/rollback', body)).status, 200);
  assert.equal(s.rollbackUsed, 1);
  await assert.rejects(operationsFor(s).run(oldId, JSON.stringify({ message: 'Check patient.' }), () => {}), { code: 'operation_rolled_back' });
  deleteSession(id); s = restoreSession(persistence.load(id));
  assert.equal((await request(s, '/:id/rollback', body)).status, 200);
  assert.equal(s.rollbackUsed, 1);
  await assert.rejects(operationsFor(s).run(oldId, JSON.stringify({ message: 'Check patient.' }), () => {}), { code: 'operation_rolled_back' });
  await turn(s);
  const next = await request(s, '/:id/rollback', { operation_id: randomUUID(), revision: s.turnRevision });
  assert.equal(next.status, 200); assert.equal(s.rollbackUsed, 2);
  deleteSession(id);
});
