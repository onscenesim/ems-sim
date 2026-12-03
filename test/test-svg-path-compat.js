'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { interpolate, ease } = require('../public/svg-path-compat');

test('fallback interpolates actual production path keyframes without changing commands', () => {
  for (const file of ['style.css', 'airway-scenes.css']) {
    const source = fs.readFileSync(require('node:path').join(__dirname, '../public', file), 'utf8');
    const paths = [...source.matchAll(/\bd:\s*path\(['"]([^'"]+)['"]\)/g)].map(match => match[1]);
    assert.ok(paths.length > 50);
    for (const path of paths) {
      assert.equal(interpolate(path, path, .37), path.replace(/[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:e[-+]?\d+)?/gi, value => String(+value)));
    }
  }
  assert.equal(interpolate('M0 0 C10 20 30 40 50 60', 'M10 20 C30 40 50 60 70 80', .5), 'M5 10 C20 30 40 50 60 70');
  assert.equal(interpolate('M0 0 L1 1', 'M0 0 C1 1 2 2 3 3', .2), 'M0 0 L1 1');
});

test('fallback honors CSS keyframe easing and scientific notation', () => {
  assert.equal(interpolate('M1e-3 -2', 'M3e-3 2', .5), 'M0.002 0');
  assert.ok(Math.abs(ease(.5, 'ease-in-out') - .5) < 1e-6);
  assert.ok(Math.abs(ease(.5, 'ease') - .8024) < .0001);
  assert.ok(ease(.5, 'ease-in') < .5);
  assert.ok(ease(.5, 'ease-out') > .5);
  assert.equal(ease(.37), .37);
});

test('unsupported renderers follow the native clock, pause, replay, static poses and cleanup', async () => {
  const vm = require('node:vm');
  const source = fs.readFileSync(require.resolve('../public/svg-path-compat'), 'utf8');
  let progress = 0, visible = true, native = true, wake, requests = 0;
  const queue = [], attributes = new Map([['d','M0 0 L2 2']]), inline = new Map();
  const animation = {
    animationName: 'insertion',
    effect: { getComputedTiming: () => ({progress}),
      // WebKit can omit custom properties here. The CSSOM holds their values.
      getKeyframes: () => [{computedOffset:0,easing:'linear'},{computedOffset:1,easing:'linear'}] },
  };
  const path = {
    getAttribute: key => attributes.get(key) ?? null,
    setAttribute: (key,value) => attributes.set(key,value),
    style: {setProperty:(key,value)=>inline.set(key,value),removeProperty:key=>inline.delete(key)},
    getAnimations: () => native ? [animation] : [],
  };
  const cssFrames = [0,1].map(offset => ({keyText:offset*100+'%',style:{animationTimingFunction:'linear',getPropertyValue:()=>`path('M${offset*10} 0 L${offset*10+2} 2')`}}));
  const link = {href:'http://ems.test/style.css',media:'',after:()=>{},disabled:false};
  const document = {
    body: {append:()=>{}}, documentElement: {dataset:{}},
    createElementNS: (_namespace, tag) => tag === 'svg' ? {namespaceURI:'svg',style:{},append:()=>{},remove:()=>{}} : {setAttribute:()=>{},style:{}},
    createElement: () => ({sheet:{cssRules:[{type:7,name:'insertion',cssRules:cssFrames}]}}),
    querySelectorAll: selector => selector === 'link[rel="stylesheet"]' ? [link] : selector === 'svg path' ? [path] : visible ? [{querySelectorAll:()=>[path]}] : [],
  };
  const context = {document,window:{},CSSRule:{KEYFRAMES_RULE:7},
    fetch:async()=>{requests++;return {ok:true,text:async()=>"path{d:path('M0 0L2 2')}"};},
    getComputedStyle:()=>({getPropertyValue:key=>inline.get(key)||"path('M20 0 L22 2')"}),
    MutationObserver:class{constructor(callback){wake=callback;}observe(){}},
    requestAnimationFrame:callback=>queue.push(callback),matchMedia:()=>({matches:false}),
  };
  vm.runInNewContext(source, context);
  await context.window.SvgPathCompat.ready;
  const tick = () => { const next=queue.shift(); assert.ok(next); next(); };
  for (const position of [0,.25,.5,.75,1,.5,0]) {
    progress=position; tick();
    assert.equal(attributes.get('d'),`M${position*10} 0 L${position*10+2} 2`);
  }
  native=false; tick(); // Reduced motion or finished/canceled animations use the static CSS pose.
  assert.equal(attributes.get('d'),'M20 0 L22 2');
  visible=false; tick(); assert.equal(queue.length,0);
  visible=true; native=true; progress=.25; wake(); tick();
  assert.equal(attributes.get('d'),'M2.5 0 L4.5 2');
  await context.window.SvgPathCompat.enable();
  assert.equal(requests,1,'repeated activation reuses the prepared stylesheet');
  assert.equal(document.documentElement.dataset.svgPathCompat,'active');
});
