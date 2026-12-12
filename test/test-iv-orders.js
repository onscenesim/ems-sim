'use strict';
const { test, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ems-iv-orders-'));
process.env.EMS_DATA_DIR = dataDir;
let requests = [], replies = [];
require.cache[require.resolve('../src/engine/api')] = { exports: {
  sendTurn: async (_prompt, messages) => {
    requests.push(messages.at(-1).content);
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    return reply || 'The crew carries out the ordered IV attempt and reports the injected result. [TIME: 1:00]';
  }, sendDebrief: async () => '',
} };
require.cache[require.resolve('../src/server/adminLogger')] = { exports: { logRun() {}, updateRunDebrief() {} } };
const { Session } = require('../src/engine/session');
const { rollScenario } = require('../src/engine/roller');
const { detectAllProcedures, detectWithConfirmation } = require('../src/engine/dice');
const { restoreSession, deleteSession } = require('../src/server/sessionStore');
const router = require('../src/server/routes/scenario');
after(() => fs.rmSync(dataDir, { recursive: true, force: true }));
function session() {
  requests = []; replies = [];
  const seed = rollScenario({ random_seed: 'iv-order-regression', provider_level: 'ALS', category: 'medical', difficulty: 'NORMAL' });
  Object.assign(seed, { complication_type: 'none', catastrophe: null, routine_er_divert: false });
  const s = new Session(seed); s.contextFlags = {};
  return s;
}
async function dice(die, fn) {
  const random = Math.random; let count = 0;
  Math.random = () => { count++; return (die - 0.5) / 20; };
  try { const result = await fn(); return { result, count }; } finally { Math.random = random; }
}
const ivs = result => result.rolls.filter(r => r.procedure_id === 'peripheral_iv');
const attempted = (side, outcome = 'FAILURE', patient = 'patient_1') => ({
  user: `${side} arm IV`, patientFocus: { id: patient },
  rolls: [{ procedure_id: 'peripheral_iv', target: `${side} arm`, patient, outcome, roll: 2 }],
});

test('bare, punctuated, explicit and relative IV orders are recognized before confirmation', () => {
  for (const order of ['IV', 'IV.', 'iv', 'Left arm IV', 'Right arm IV.', 'IV left arm', 'Other arm IV', 'Opposite arm IV']) {
    const entries = detectAllProcedures(order);
    assert.equal(entries.length, 1, order);
    assert.equal(entries[0].proc.id, 'peripheral_iv', order);
    assert.equal(entries[0].uncertain, false, order);
  }
});

test('IV sequence rolls once per eligible attempt, logs failed arms and resolves other against latest attempt', async () => {
  const s = session();
  for (const [order, side, die] of [['IV', 'left', 2], ['Left arm IV', 'left', 2], ['Other arm IV', 'right', 20]]) {
    const { result, count } = await dice(die, () => s.send(order));
    assert.equal(count, 1, order);
    assert.equal(ivs(result).length, 1, order);
    assert.equal(ivs(result)[0].target, `${side} arm`, order);
    assert.equal(s.turns.at(-1).rolls[0].target, `${side} arm`);
    assert.equal(s.seed.events.filter(e => e.procedure_id === 'peripheral_iv').at(-1).target, `${side} arm`);
    assert.match(requests.at(-1), /Routine arm selection has been resolved/);
    assert.ok(requests.at(-1).includes(`peripheral_iv [${side} arm]`));
  }
  assert.deepEqual(s.access, [{ kind: 'IV', status: 'patent', patient: 'patient_1', target: 'right arm' }]);
});

test('relative commands use failed, marginal and complicated attempts and survive session restore', async () => {
  for (const outcome of ['FAILURE', 'MARGINAL', 'COMPLICATION', 'SUCCESS']) {
    const s = session(); s.turns = [attempted('right', outcome)];
    const id = randomUUID();
    const restored = restoreSession({ ...structuredClone(s), id });
    try {
      const { result, count } = await dice(20, () => restored.send('Other arm IV'));
      assert.equal(count, 1, outcome);
      assert.equal(ivs(result)[0].target, 'left arm', outcome);
    } finally { deleteSession(id); }
  }
});

test('automatic selection avoids recorded occupied/blown arms and holds when both are unavailable', async () => {
  for (const status of ['patent', 'marginal', 'blown']) {
    const s = session(); s.access = [{kind:'IV',status,target:'left arm',patient:'patient_1'}];
    const { result, count } = await dice(20, () => s.send('IV'));
    assert.equal(count, 1); assert.equal(ivs(result)[0].target, 'right arm');
  }
  const s = session(); s.access = ['left', 'right'].map(side => ({kind:'IV',status:'blown',target:`${side} arm`}));
  const { result, count } = await dice(20, () => s.send('IV'));
  assert.equal(count, 0); assert.equal(ivs(result).length, 0);
  assert.match(result.suppressed.find(x => x.iv_site).reason, /No eligible arm/);
});

test('relative resolution and eligibility are patient-specific and do not fall back to the wrong arm', async () => {
  const s = session(); s.turns = [attempted('left', 'FAILURE', 'patient_1'), attempted('right', 'FAILURE', 'patient_2')];
  s.access = [{kind:'IV',status:'patent',patient:'patient_2',target:'right arm'}];
  let run = await dice(2, () => s.send('Other arm IV for patient 1'));
  assert.equal(ivs(run.result)[0].target, 'right arm');
  assert.equal(ivs(run.result)[0].patient, 'patient_1');
  s.access.push({kind:'IV',status:'blown',patient:'patient_1',target:'left arm'});
  run = await dice(20, () => s.send('Other arm IV for patient 1'));
  assert.equal(run.count, 0); assert.equal(ivs(run.result).length, 0);
  assert.match(run.result.suppressed[0].reason, /ordered IV arm/);
  const fresh = session(); fresh.turns = [attempted('left', 'FAILURE', 'patient_2')];
  run = await dice(20, () => fresh.send('Other arm IV'));
  assert.equal(run.count, 0); assert.match(run.result.suppressed[0].reason, /No previous IV arm/);
});

test('short arm answers resolve only an immediately pending IV question and pass real route confirmation', async () => {
  for (const answer of ['Left', 'Right arm', 'Left arm IV']) {
    const s = session(); s.turns = [{user:'IV',assistant:'Partner: Left arm or right arm for IV?',rolls:[]}];
    const id = randomUUID(), ownerId = 'iv-confirmation-owner';
    const restored = restoreSession({ ...structuredClone(s), id, ownerId });
    const handler = router.stack.find(e => e.route?.path === '/:id/turn').route.stack[0].handle;
    const turn = async body => {
      let payload;
      await handler({ params:{id}, headers:{cookie:`ems_owner=${ownerId}`}, body },
        { status() { return this; }, json(value) { payload = value; return this; } });
      return payload;
    };
    try {
      const body = {message:answer,operation_id:randomUUID()};
      const proposal = await turn(body);
      assert.equal(proposal.needs_confirmation[0].procedure_id, 'peripheral_iv');
      assert.equal(requests.length, 0, 'precheck must not execute');
      const { result, count } = await dice(20, () => turn({...body,procs_resolved:true,proc_allow:[proposal.needs_confirmation[0].key]}));
      assert.equal(count, 1); assert.equal(ivs(result).length, 1);
      assert.equal(ivs(result)[0].target, answer.startsWith('Right') ? 'right arm' : 'left arm');
      assert.equal(ivs(await turn({...body,procs_resolved:true,proc_allow:[proposal.needs_confirmation[0].key]})).length, 1);
      assert.equal(restored.turns.length, 2, 'operation retry must not attempt again');
    } finally { deleteSession(id); }
  }
  const s = session();
  assert.equal(s.resolveCareOrder('Left'), 'Left');
  s.turns = [{assistant:'Left arm or right arm for IV?',rolls:[]},{assistant:'The patient answers your question.',rolls:[]}];
  assert.equal(s.resolveCareOrder('Left'), 'Left');
});

test('route qualifiers, claims, negation, questions, reports and conditional IV mentions cannot place a line', async () => {
  for (const order of ['Give fentanyl 50 mcg IV', 'Push epi through the IV', 'Give normal saline IV',
    'I have an IV', 'The left arm IV is patent', 'Do not start IV', 'Consider IV', 'IV if needed', 'IV?', 'Does she have an IV?', 'Remove left arm IV']) {
    assert.equal(detectAllProcedures(order).filter(e => e.proc.id === 'peripheral_iv').length, 0, order);
  }
  for (const [report, skip] of [[true,null],[false,'to_ambulance']]) {
    const s = session();
    const { result, count } = await dice(20, () => s.send('Left arm IV', report, skip));
    assert.equal(count, 0); assert.equal(ivs(result).length, 0);
  }
  const entry = detectAllProcedures('Left arm IV')[0];
  const run = await dice(20, () => detectWithConfirmation('Left arm IV', {}, 'NORMAL', {deny:[entry.key]}));
  assert.equal(run.count, 0); assert.equal(run.result.rolls.length, 0);
});

test('unnecessary arm clarification is repaired and failed model calls cannot commit phantom attempts', async () => {
  const s = session(); replies = ['Partner: Left arm or right arm for IV? [TIME: 1:00]'];
  const { result, count } = await dice(2, () => s.send('IV'));
  assert.equal(count, 1); assert.equal(ivs(result).length, 1); assert.equal(requests.length, 2);
  assert.doesNotMatch(result.reply, /left arm or right arm/i);
  assert.match(requests[1], /site selection is already resolved/i);
  const failing = session(); replies = [new Error('model unavailable')];
  const before = structuredClone(failing);
  await assert.rejects(() => failing.send('IV'), /model unavailable/);
  assert.deepEqual(structuredClone(failing), before);
});
