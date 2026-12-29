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
  const seen=[];
  let review,rolls=0;
  const ctx = {document, window:{matchMedia:()=>({matches:true})}, ResizeObserver:class{observe(){}},
    outputViewport:{followsLatest:true},outputScrollFrame:null,
    cancelAnimationFrame(id){ctx.cancelledFrame=id;},
    currentSceneMinute:0,monitorSceneMinute:0,reportMode:false,isClosed:false,
    applyVitals(v){ctx.vitals=ctx.currentVitals=v;}, applyPatientRecords(){},populateCrewPanel(){},applyCrewStatus(){},
    resetToStart(){ctx.isClosed=false;ctx.outputViewport.followsLatest=true;}, updateReportBtn(){}, hideCrewPanel(){}, hideDrugPanel(){},
    setInputEnabled(){},setVitalsPanelOpen(){}, print(){},printReply(){},scrollBottom(){},printRoll(){},
    showProcConfirm(){get('proc-confirm');},playTurnRolls:async ([r])=>{rolls++;seen.push(r.procedure_id);},
    ecgViewer:{close(){},update(v){ctx.ecgs=v;}},TwelveLead:{create:v=>v},
    monitorView:{close(){}},selectMonitorWaveform:v=>{ctx.wave=v;},
    animateDefib:async(id,outcome,options)=>{seen.push(id);ctx.manual=options.manual;},
    playSound(){},renderTransportStatus(){},console,
    PracticeUI:{learning(data){review=data;return new Part();}}};
  for(const name of ['userInput','reportBtn','skipBtn','sendBtn','crewBtn','terminal','startScreen','output'])ctx[name]=get(name);
  for(const id of ['CPR','BVM','Loading','Depart','Arrival'])ctx['animate'+id]=async()=>{seen.push(id);};
  vm.runInNewContext(script,ctx);
  const api = ctx.window.EMSTutorial;
  function click(text){return get('.demo-actions').children.find(n=>n.textContent===text).handlers.click();}
  return {api,ctx,get,click,seen,review:()=>review,rolls:()=>rolls,choose(text){click(text);return api.send(ctx.userInput.value);}};
}

test('Normal entry does not take over the tutorial',()=>{
  vm.runInNewContext(script,{document:{documentElement:{classList:{contains:()=>false}}}});
});
test('Demo uses the real order and report dispatch without a session',async()=>{
  const d=setup();
  d.click('Try the handoff case');
  assert.equal(d.ctx.vitals.SpO2.value,91);
  assert.equal(await d.api.send('unrelated'),false);
  await d.choose('Try an IV roll');
  d.get('proc-confirm').remove();
  await d.api.send('I place an IV.',{resolved:true,procAllow:['demo-iv']});
  assert.equal(d.rolls(),1);
  assert.equal(d.seen[0],'peripheral_iv');
  assert.equal(d.ctx.vitals.Capnography.source,'nasal');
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
  d.click('Try the handoff case');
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

test('Witnessed arrest plays every scene, keeps capnography and records the handoff',async()=>{
  const d=setup();
  assert.equal(d.ctx.vitals.ETCO2.value,14);
  assert.equal(d.ctx.vitals.Capnography.status,'connected');
  assert.equal(d.ctx.wave,'capno');
  assert.equal(await d.api.send('Cycle NIBP'),false);
  await d.click('Take over CPR');
  assert.equal(d.ctx.wave,'ecg');
  assert.equal(d.ctx.vitals.Rhythm.value,'vf');
  await d.click('Charge defibrillator');
  assert.equal(d.ctx.manual,true);
  assert.equal(d.ctx.vitals.ETCO2.value,41);
  assert.equal(d.ctx.vitals.BP.value,'96/62');
  await d.click('Place an IV');
  await d.click('Record a 12-lead');
  assert.equal(d.ctx.ecgs[0].patient.name,'Sam Ellis');
  await d.click('Load and depart');
  await d.click('Arrive at the ED');
  assert.deepEqual(d.seen,['CPR','BVM','defibrillation','CPR','peripheral_iv','twelve_lead','Loading','Depart','Arrival']);
  assert.equal(d.ctx.vitals.Capnography.etco2,37);
  assert.match(d.ctx.userInput.value,/VF/);
  d.ctx.userInput.value='Test handoff';
  await d.click('Give bedside report');
  await d.click('Review call');
  assert.match(d.review().debriefText,/Test handoff/);
  assert.equal(d.review().timeline.length,8);
  assert.ok(d.review().timeline.every(t=>t.vitals.ETCO2));
  d.click('Replay arrest');
  assert.equal(d.ctx.vitals.BP,undefined);
  d.click('Try the handoff case');
  assert.equal(d.ctx.vitals.ETCO2.value,31);
  d.click('Cardiac arrest');
  assert.equal(d.ctx.vitals.ETCO2.value,14);
});
test('An in-progress procedure locks scene progression',async()=>{
  const d=setup();
  let finish;
  d.ctx.animateCPR=()=>new Promise(resolve=>{finish=resolve;});
  const run=d.click('Take over CPR');
  assert.equal(await d.api.send('Cycle NIBP'),false);
  assert.equal(d.get('.demo-actions').children.length,0);
  finish(); await run;
  assert.equal(d.get('.demo-actions').children[0].textContent,'Charge defibrillator');
});
