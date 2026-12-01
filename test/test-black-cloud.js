'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { CATASTROPHES, revealedCatastrophe } = require('../src/engine/catastrophes');

function fixture(reduced = false) {
  let nextFrame, mounted;
  const sounds = [], stops = [], listeners = new Map();
  const button = { addEventListener() {}, removeEventListener() {}, focus() {} };
  const jaw = { setAttribute(_name, value) { this.pose = value; } };
  const art = { style: {} }, title = {};
  const document = {
    hidden: false, activeElement: null,
    createElement: () => (mounted = { hidden: true, style: {}, querySelector: selector => ({
      '.black-cloud-jaw': jaw, '.black-cloud-art': art, '.black-cloud-title': title, button,
    })[selector] }),
    body: { append() {} },
    addEventListener(name, fn) { listeners.set(name, fn); },
    removeEventListener(name) { listeners.delete(name); },
  };
  const context = vm.createContext({ window: { matchMedia: () => ({ matches: reduced }) }, document,
    requestAnimationFrame(fn) { nextFrame = fn; return 1; }, cancelAnimationFrame() { nextFrame = null; } });
  vm.runInContext(fs.readFileSync(require.resolve('../public/black-cloud.js'), 'utf8'), context);
  const api = context.window.BlackCloud;
  const controller = api.create({ playSound: name => sounds.push(name), stopSound: name => stops.push(name) });
  return { api, controller, sounds, stops, jaw, title, document, listeners,
    step(time) { const fn = nextFrame; nextFrame = null; fn?.(time); },
    get mounted() { return mounted; },
  };
}

test('only triggered catastrophes are public; private seeds and ordinary diversion never produce a cue', () => {
  assert.equal(revealedCatastrophe({ seed: { catastrophe: { id: 'road_blocked' } } }), null);
  assert.equal(revealedCatastrophe({ incident: { id: 'er_divert' } }), null);
  for (const event of CATASTROPHES) {
    const incident = { id: event.id, startedMinute: 5, role: 'partner', condition: 'private', resolved: false };
    assert.deepEqual(revealedCatastrophe({ incident }), { id: event.id, resolved: false });
  }
});

test('three jaw openings produce three cues on the visual clock and finish without delaying gameplay', async () => {
  const f = fixture();
  const done = f.controller.reveal('call-1', { id: 'road_blocked' });
  f.step(0); f.step(200);
  assert.equal(f.jaw.pose, 'translate(0 0)');
  assert.equal(f.sounds.length, 0);
  for (const start of f.api.TIMING.openings) {
    f.step(start + 16);
    assert.notEqual(f.jaw.pose, 'translate(0 0)');
    f.step(start + 140);
  }
  assert.deepEqual(f.sounds, Array(3).fill('black_cloud_laugh'));
  f.step(f.api.TIMING.duration);
  await done;
  assert.equal(f.mounted.hidden, true);
  assert.equal(f.listeners.size, 0);
  await f.controller.reveal('call-1', { id: 'road_blocked' });
  assert.equal(f.mounted.hidden, true, 'later turns and duplicate responses do not replay');
});

test('resume, resolved incidents, ordinary failures and background responses remain silent', async () => {
  const f = fixture();
  f.controller.restore('old-call', { id: 'ambulance_crash_no_injuries' });
  await f.controller.reveal('old-call', { id: 'ambulance_crash_no_injuries' });
  await f.controller.reveal('new-call', { id: 'er_divert' });
  await f.controller.reveal('new-call', null);
  await f.controller.reveal('new-call', { id: 'road_blocked', resolved: true });
  f.document.hidden = true;
  await f.controller.reveal('new-call', { id: 'crew_medical_event' });
  assert.equal(f.mounted, undefined);
  assert.equal(f.sounds.length, 0);
});

test('reduced motion holds a still open jaw with only one sound', async () => {
  const f = fixture(true);
  const done = f.controller.play({ id: 'road_blocked' });
  for (const time of [0, 400, 850, 1250]) f.step(time);
  assert.equal(f.sounds.length, 1);
  assert.ok(Math.abs(Number(f.jaw.pose.match(/translate\(0 (.+)\)/)[1]) - 29.76) < .01);
  f.controller.cancel();
  await done;
  assert.equal(f.mounted.hidden, true);
});

test('Escape, scene reset and backgrounding stop pending animation and sound', async () => {
  for (const method of ['Escape', 'reset', 'hidden']) {
    const f = fixture();
    const done = f.controller.play({ id: 'ambulance_crash_severe_injuries' });
    f.step(0); f.step(400);
    if (method === 'Escape') f.listeners.get('keydown')({ key: 'Escape', preventDefault() {} });
    else if (method === 'hidden') { f.document.hidden = true; f.listeners.get('visibilitychange')(); }
    else f.controller.reset();
    await done;
    f.step(850);
    assert.equal(f.sounds.length, 1);
    assert.equal(f.mounted.hidden, true);
    assert.equal(f.listeners.size, 0);
    assert.ok(f.stops.includes('black_cloud_laugh'));
  }
});
