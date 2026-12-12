const test = require('node:test');
const assert = require('node:assert/strict');
const { detectWithConfirmation, rollProcedure } = require('../src/engine/dice');
const fs = require('node:fs');
const path = require('node:path');

test('vacuum mattress shorthand and misspellings roll once, separately from SMR', () => {
  for (const order of ['Vacuum Mattress','vacuum matress','vaccum mattress','vacum matress','vacuum mat','vac mattress','apply the vacuum mattress']) {
    const { rolls } = detectWithConfirmation(order);
    assert.equal(rolls.length, 1, order);
    assert.equal(rolls[0].procedure_id, 'vacuum_mattress', order);
    assert.equal(rolls[0].dc, 1);
    assert.equal(rolls[0].outcome, 'SUCCESS');
  }
  assert.equal(detectWithConfirmation('c-collar').rolls[0].procedure_id, 'spinal_motion_restriction');
  assert.equal(detectWithConfirmation('do not apply the vacuum mattress').rolls.length, 0);
});
test('natural one succeeds, including timed Black Cloud', () => {
  const original = Math.random;
  try {
    for (const random of [0,.5,.999]) {
      Math.random = () => random;
      for (const mode of ['EASY','NORMAL','HARD','BLACK_CLOUD']) {
        const result = rollProcedure('vacuum_mattress', { timed_penalty: { dc: 6, disadvantage: true } }, mode);
        assert.equal(result.roll, Math.floor(random * 20) + 1);
        assert.equal(result.dc, 1);
        assert.equal(result.outcome, 'SUCCESS');
        assert.equal(result.no_roll, false);
      }
    }
  } finally { Math.random = original; }
});
test('dedicated scene is dispatched and has scaled variants and moving mattress shell', () => {
  const read = name => fs.readFileSync(path.join(__dirname,'..','public',name),'utf8');
  const app = read('app.js'), html = read('index.html'), css = read('field-scenes.css');
  assert.match(app, /vacuum_mattress'\) await animateVacuumMattress\(r\)/);
  assert.match(html, /id="vacuum-mattress-overlay"/);
  assert.match(html, /class="vm-female"/);
  assert.match(html, /class="vm-baby"/);
  assert.match(css, /data-patient-profile\^="child-"/);
  assert.match(css, /scale\(\.48\)/);
  assert.match(css, /@keyframes vm-mold/);
  assert.match(css, /@keyframes vm-left-mold/);
  assert.match(css, /@keyframes vm-right-mold/);
});
