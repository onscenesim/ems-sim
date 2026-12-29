'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const script = fs.readFileSync(require.resolve('../public/portfolio-demo.js'), 'utf8');

function setup(reduced = true) {
  const nodes = new Map();
  class Part {
    constructor() {
      this.style = {setProperty() {}};
      this.classList = new Set(); this.classList.contains=this.classList.has; this.classList.remove=this.classList.delete;
      this.children = []; this.dataset = {};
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
  const ctx = {document, window:{matchMedia:()=>({matches:reduced})}, ResizeObserver:class{observe(){}},
    drugPanel:get('drug-panel'),drugPanelBody:get('drug-panel-body'),
    setInterval(fn){ctx.tick=fn;return 1;},clearInterval(){ctx.tick=null;},
    showDrugPanel(key){ctx.card=key;ctx.drugPanel.classList.add('open');},
    outputViewport:{followsLatest:true},outputScrollFrame:null,
    cancelAnimationFrame(id){ctx.cancelledFrame=id;},
    currentSceneMinute:0,monitorSceneMinute:0,reportMode:false,isClosed:false,
    applyVitals(v){ctx.vitals=ctx.currentVitals=v;}, applyPatientRecords(){},populateCrewPanel(){},applyCrewStatus(){},
    resetToStart(){ctx.isClosed=false;ctx.outputViewport.followsLatest=true;}, updateReportBtn(){}, hideCrewPanel(){}, hideDrugPanel(){ctx.drugPanel.classList.remove('open');},
    setInputEnabled(){},setVitalsPanelOpen(){}, print(){},printReply(){},scrollBottom(){},printRoll(){},
    showProcConfirm(){get('proc-confirm');},playTurnRolls:async ([r])=>{
      rolls++; seen.push(r.medication_name || r.procedure_id);
      if(r.matched_drug)ctx.showDrugPanel(r.matched_drug);
    },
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
  return {api,ctx,get,click,seen,review:()=>review};
}

test('Normal entry does not take over the tutorial',()=>{
  vm.runInNewContext(script,{document:{documentElement:{classList:{contains:()=>false}}}});
});
async function resuscitate(d){
  await d.click('Take over CPR');
  await d.click('Charge defibrillator');
  await d.click('Place an IV');
  await d.click('Charge again');
  await d.click('Give epinephrine');
}
test('SEND while text is appearing runs the complete example once',async()=>{
  const d=setup(false);
  assert.equal(d.ctx.userInput.readOnly,true);
  assert.equal(d.ctx.userInput.value,'I');
  d.ctx.tick();
  const pending=d.api.send(d.ctx.userInput.value);
  assert.equal(d.ctx.tick,null);
  assert.equal(await d.api.send('Cycle NIBP'),false);
  assert.equal(await d.api.send('I'),false);
  await pending;
  assert.equal(d.ctx.wave,'ecg');
  assert.equal(d.ctx.vitals.Rhythm.value,'vf');
  assert.deepEqual(d.seen,['CPR','BVM']);
  assert.ok(d.ctx.tick);
  d.click('Restart');
  assert.equal(d.ctx.userInput.value,'I');
});
test('Two shocks, IV, medication panel, pulse check and fluid bolus stay in order',async()=>{
  const d=setup();
  assert.equal(d.ctx.vitals.ETCO2.value,14);
  assert.equal(d.ctx.vitals.Capnography.status,'connected');
  assert.equal(d.ctx.wave,'capno');
  assert.match(d.ctx.userInput.value,/take over CPR/);
  assert.ok(!script.includes('Try the handoff case'));
  await resuscitate(d);
  assert.equal(d.ctx.manual,true);
  assert.equal(d.ctx.vitals.BP,undefined);
  assert.equal(d.ctx.card,'epinephrine');
  assert.ok(d.ctx.drugPanel.classList.contains('open'));
  d.click('Epinephrine card');
  assert.ok(!d.ctx.drugPanel.classList.contains('open'));
  d.click('Epinephrine card');
  assert.ok(d.ctx.drugPanel.classList.contains('open'));
  await d.api.send(d.ctx.userInput.value);
  assert.ok(!d.ctx.drugPanel.classList.contains('open'));
  assert.equal(d.ctx.vitals.ETCO2.value,41);
  assert.equal(d.ctx.vitals.BP.value,'82/50');
  await d.click('Start saline bolus');
  assert.equal(d.ctx.vitals.BP.value,'96/62');
  await d.click('Record a 12-lead');
  assert.equal(d.ctx.ecgs[0].patient.name,'Sam Ellis');
  await d.click('Load and depart');
  await d.click('Arrive at the ED');
  assert.deepEqual(d.seen,['CPR','BVM','defibrillation','CPR','peripheral_iv','defibrillation','CPR','Epinephrine','NORMAL SALINE · IV BOLUS','twelve_lead','Loading','Depart','Arrival']);
  assert.equal(d.ctx.vitals.Capnography.etco2,37);
  assert.equal(d.ctx.userInput.readOnly,false);
  assert.match(d.ctx.userInput.value,/two shocks.*epinephrine.*saline bolus/);
  d.ctx.userInput.value='Test handoff';
  await d.api.send('Cycle NIBP');
  assert.equal(d.ctx.userInput.value,'Test handoff');
  await d.click('Give bedside report');
  d.ctx.outputScrollFrame=23;
  d.ctx.output.scrollTop=270;
  await d.click('Review call');
  assert.equal(d.ctx.cancelledFrame,23);
  assert.equal(d.ctx.outputViewport.followsLatest,false);
  assert.equal(d.ctx.output.scrollTop,0);
  assert.match(d.review().debriefText,/Test handoff/);
  const history=d.review().timeline;
  assert.equal(history.at(-1).report,true);
  assert.ok(history.every(t=>t.vitals.ETCO2));
  const meds=history.flatMap(t=>t.procedures).filter(p=>p.procedure_id==='medication_push');
  assert.equal(meds.length,2);
  assert.equal(meds[0].matched_drug,'epinephrine');
  assert.equal(meds[1].medication_kind,'fluid');
  assert.ok(meds.every(m=>m.no_roll&&m.administration_route==='IV'));
  d.click('Replay arrest');
  assert.equal(d.ctx.vitals.BP,undefined);
  assert.equal(d.ctx.userInput.readOnly,true);
  assert.equal(d.ctx.vitals.ETCO2.value,14);
});
test('Restart closes the reference and resets the scripted command',async()=>{
  const d=setup();
  await resuscitate(d);
  d.click('Restart');
  assert.ok(!d.ctx.drugPanel.classList.contains('open'));
  assert.match(d.ctx.userInput.value,/take over CPR/);
  assert.equal(d.ctx.vitals.ETCO2.value,14);
});
