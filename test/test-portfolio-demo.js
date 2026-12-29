'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const script = fs.readFileSync(require.resolve('../public/portfolio-demo.js'), 'utf8');

function setup() {
  const nodes = new Map();
  class Part {
    constructor() {
      this.style = {setProperty() {}};
      this.classList = {add(){},remove(){}};
      this.children = [];
      this.handlers = {};
    }
    set id(name) {nodes.set(name,this);}
    addEventListener(k,v){this.handlers[k] = v;}
    append(...items){this.children.push(...items);}
    replaceChildren(){this.children=[];}
    querySelector(k){return get(k);}
    setAttribute(){} blur(){}
    remove(){nodes.delete('proc-confirm');}
  }
  function get(id){if (!nodes.has(id)) nodes.set(id, new Part()); return nodes.get(id);}
  const document = {documentElement:{classList:{contains:()=>true}},body:new Part(),
    createElement:()=>new Part(),getElementById:id=>nodes.get(id),
    querySelectorAll:()=>[],addEventListener(){}};
  for (const id of ['input-row','nibp-cell','monitor-btn','vitals-expand']) get(id);
  let review,rolls=0;
  const ctx = {document, window:{matchMedia:()=>({matches:true})}, ResizeObserver:class{observe(){}},
    outputViewport:{followsLatest:true},outputScrollFrame:null,
    cancelAnimationFrame(id){ctx.cancelledFrame=id;},
    currentSceneMinute:0,monitorSceneMinute:0,reportMode:false,isClosed:false,
    applyVitals(v){ctx.vitals=v;}, applyPatientRecords(){},populateCrewPanel(){},applyCrewStatus(){},
    resetToStart(){ctx.isClosed=false;ctx.outputViewport.followsLatest=true;}, updateReportBtn(){}, hideCrewPanel(){}, hideDrugPanel(){},
    setInputEnabled(){},setVitalsPanelOpen(){}, print(){},printReply(){},scrollBottom(){},printRoll(){},
    showProcConfirm(){get('proc-confirm');},animateDiceRoll:async()=>{rolls++;},
    PracticeUI:{learning(data){review=data;return new Part();}}};
  for(const name of ['userInput','reportBtn','skipBtn','sendBtn','crewBtn','terminal','startScreen','output'])ctx[name]=get(name);
  vm.runInNewContext(script,ctx);
  const api = ctx.window.EMSTutorial;
  function click(text){get('.demo-actions').children.find(n=>n.textContent===text).handlers.click();}
  return {api,ctx,get,click,review:()=>review,rolls:()=>rolls,choose(text){click(text);return api.send(ctx.userInput.value);}};
}

test('Normal entry does not take over the tutorial',()=>{
  vm.runInNewContext(script,{document:{documentElement:{classList:{contains:()=>false}}}});
});
test('Demo uses the real order and report dispatch without a session',async()=>{
  const d=setup();
  assert.equal(d.ctx.vitals.SpO2.value,91);
  assert.equal(await d.api.send('unrelated'),false);
  await d.choose('Try an IV roll');
  d.get('proc-confirm').remove();
  await d.api.send('I place an IV.',{resolved:true,procAllow:['demo-iv']});
  assert.equal(d.rolls(),1);
  await d.choose('Ask about onset');
  assert.equal(d.ctx.vitals.SpO2.value,95);
  assert.equal(await d.api.send('Cycle NIBP'),true);
  assert.equal(d.ctx.vitals.BP.value,'138/82');
  await d.choose('Monitor to arrival');
  assert.equal(d.ctx.vitals.SpO2.value,96);
  assert.equal(await d.api.send('Draft without report mode'),false);
  assert.equal(d.ctx.userInput.value,'Draft without report mode');
  await d.choose('Include the trend');
  d.api.endCall();
  assert.match(d.review().debriefText,/earlier finding/);
  assert.match(d.review().debriefText,/coworker/);
  assert.equal(d.review().timeline.at(-1).report,true);
  d.click('Replay call');
  assert.equal(d.ctx.vitals.SpO2.value,91);
  await d.choose('Recheck vitals');
  await d.choose('Monitor to arrival');
  await d.choose('Current findings');
  d.api.endCall();
  assert.match(d.review().debriefText,/explicit comparison/);
  assert.equal(d.review().timeline.length,4);
});

test('Review opens at the tabs even with a queued transcript scroll',async()=>{
  const d=setup();
  await d.choose('Recheck vitals');
  await d.choose('Monitor to arrival');
  await d.choose('Current findings');
  d.ctx.outputScrollFrame=23;
  d.ctx.output.scrollTop=270;
  d.api.endCall();
  assert.equal(d.ctx.cancelledFrame,23);
  assert.equal(d.ctx.outputScrollFrame,null);
  assert.equal(d.ctx.outputViewport.followsLatest,false);
  assert.equal(d.ctx.output.scrollTop,0);
});
