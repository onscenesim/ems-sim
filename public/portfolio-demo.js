/* An interactive, scripted call using the existing terminal, monitor and review.
   Entered only via ?demo=true. No run, saved progress or generative requests. */
'use strict';
(() => {
  if (!document.documentElement.classList.contains('ems-demo')) return;
  const $ = id => document.getElementById(id);
  const guide = document.createElement('section');
  guide.id = 'demo-guide';
  guide.className = 'tutorial-paper';
  guide.setAttribute('aria-label', 'Scripted demo guide');
  guide.innerHTML = '<div class="demo-meta"><span></span><a href="/">Full simulator ↗</a></div>' +
    '<p role="status" aria-live="polite"></p><div class="demo-actions"></div>';
  document.body.append(guide);
  const actions = guide.querySelector('.demo-actions');
  const help = guide.querySelector('p');
  const title = guide.querySelector('span');
  const measure = () => document.body.style.setProperty('--demo-height', (guide.offsetHeight + 11) + 'px');
  new ResizeObserver(measure).observe(guide);
  const bp = $('nibp-cell');
  bp.tabIndex = 0;
  bp.setAttribute('role','button');
  bp.setAttribute('aria-label','Cycle blood pressure');
  bp.addEventListener('keydown', e => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); bp.click(); }
  });
  const patient = {id:'patient_1', name:'Sam Ellis', age:58, sex:'male', source:'your patient'};
  const steps = [
    ['cpr', 'Witnessed collapse', 'Take over CPR', 'I take over CPR. Destiny, keep bagging.',
      'In the full simulator, you type your own actions and crew orders in plain English. Here we type examples for you. Press SEND or the button below.'],
    ['shock', 'Rhythm check', 'Charge defibrillator', 'Charge the defibrillator. Clear for a shock.',
      'The crew sees ventricular fibrillation. Once charged, press the red shock button.'],
    ['iv', 'CPR in progress', 'Place an IV', 'I start an IV in the left arm during CPR.',
      'Compressions have resumed. Establish access while the crew continues CPR.'],
    ['repeat', 'Persistent VF', 'Charge again', 'Charge again. Everyone clear for shock two.',
      'At the next rhythm check the crew still sees VF. Charge again and press the red shock button.'],
    ['epi', 'CPR in progress', 'Give epinephrine', 'I give epinephrine through the IV during CPR.',
      'Watch the IV push. The simulator will open its epinephrine reference card automatically.'],
    ['pulse', 'Reassessment', 'Check rhythm and pulse', 'We recheck the rhythm and feel for a pulse.',
      'Explore the medication card at your own pace. Continue to the next rhythm check when ready.'],
    ['fluid', 'Pulse restored', 'Start saline bolus', 'I start a normal saline bolus and reassess.',
      'Sam has a pulse again. His pressure is low. Watch the IV bag and the repeat reading.'],
    ['ecg', 'Reassessment', 'Record a 12-lead', 'Destiny, get a 12-lead ECG.',
      'Capture an ECG for the receiving team while the crew continues assisted ventilation.'],
    ['depart', 'Transfer', 'Load and depart', 'Load Sam and transport to the ED.',
      'The tracing is ready. Open the ECG or follow the crew into the ambulance.'],
    ['arrival', 'En route', 'Arrive at the ED', 'I monitor Sam until we reach the hospital.',
      'Compare the repeat vitals with the first readings after the pulse returned.'],
    ['handoff', 'ED handoff', 'Give bedside report', null,
      'Your turn to type. Edit the bedside report in the terminal or send the draft. Use fictional details only.'],
    ['review', 'Transfer of care', 'Review call', null,
      'The ED team has taken over. Review the timeline, interventions and vital signs.'],
    ['replay', 'Review', 'Replay arrest', null,
      'Explore Timeline and Vitals. In the full simulator, you decide what to type at each step.']
  ];
  let step, turns, lastVitals, rolling, reportText, typingTimer;
  const current = () => steps[step][0];
  function handoff() {
    return 'Sam, 58. Witnessed collapse with immediate bystander CPR. VF, two shocks and one IV dose of epinephrine. Pulse back at the next check. BP 82/50 after pulse return, now ' + lastVitals.BP + ' after a saline bolus. Still unresponsive with assisted breaths. ETCO₂ 37. Here’s the 12-lead.';
  }
  function typeExample(command) {
    clearInterval(typingTimer);
    userInput.readOnly = true;
    userInput.setAttribute('aria-label','Scripted example of a typed action');
    userInput.value = command;
    if (!command || window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    let count = 1;
    userInput.value = command[0];
    typingTimer = setInterval(() => {
      userInput.value = command.slice(0, ++count);
      userInput.scrollLeft = userInput.scrollWidth;
      if (count >= command.length) clearInterval(typingTimer);
    }, 27);
  }
  function medicationCard() {
    if (drugPanel.classList.contains('open')) {
      hideDrugPanel();
    } else {
      hideCrewPanel(); setVitalsPanelOpen(false);
      showDrugPanel('epinephrine');
      drugPanelBody.scrollTop = 0;
    }
  }
  function showStep() {
    const [id,stage,label,command,instruction] = steps[step];
    title.textContent = 'Scripted demonstration · ' + (step+1) + '/' + steps.length + ' · ' + stage;
    help.textContent = instruction;
    actions.replaceChildren(); guide.scrollTop = 0;
    const editable = id === 'handoff';
    const input = !!command || editable;
    setInputEnabled(input); report(editable);
    reportBtn.disabled = true;
    skipBtn.disabled = true; skipBtn.style.display = 'none';
    $('input-row').style.display = input ? '' : 'none';
    typeExample(command || '');
    if (editable) {
      userInput.readOnly = false;
      userInput.setAttribute('aria-label','Your bedside report');
      userInput.value = handoff();
      print('DRAFT · ' + handoff(),'system');
    }
    highlight(...(input ? [sendBtn] : []));
    button(label, () => nextScene(userInput.value), 'demo-primary');
    if (id === 'depart') button('View ECG', () => $('ecg-open').click());
    if (['pulse','fluid','replay'].includes(id)) button('Epinephrine card', medicationCard);
    const byline = document.createElement('span');
    byline.className = 'demo-caption'; byline.textContent = 'Maxwell Trapp, NRP · Fictional case';
    actions.append(byline);
    if (step > 0 && id !== 'replay') button('Restart', startArrest, 'demo-restart');
    measure();
  }
  function vitals(minute, readings) {
    currentSceneMinute = monitorSceneMinute = minute;
    lastVitals = { ...readings };
    const raw = { Capnography: {status:'connected', source:'mask', rate:readings.RR,
      etco2:readings.ETCO2, shape:readings.ETCO2 <= 16 ? 'low_flow' : 'normal'} };
    if (readings.HR) raw.Rhythm = {value:readings.HR > 100 ? 'sinus_tach' : 'sinus'};
    for (const [field, value] of Object.entries(lastVitals)) {
      raw[field] = { value, tMin: field === 'Temp' ? 0 : minute };
    }
    applyVitals(raw);
  }
  function record(action, scene, extras = {}) {
    turns.push({ turn: turns.length + 1, minute: currentSceneMinute, patient:patient.name, action, scene,
      vitals: { ...lastVitals }, procedures: [], ...extras });
  }
  function button(label, fn, cls = '') {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = label; b.className = cls;
    b.addEventListener('click', fn);
    actions.append(b);
  }
  function clearPanels() {
    hideCrewPanel(); hideDrugPanel(); setVitalsPanelOpen(false); monitorView.close(); ecgViewer.close();
  }
  function highlight(...targets) {
    document.querySelectorAll('.demo-focus').forEach(el => el.classList.remove('demo-focus'));
    targets.forEach(target => target?.classList.add('demo-focus'));
  }
  function report(on) { reportMode = on; updateReportBtn(); }
  function resetCall(person, notes) {
    clearPanels();
    userInput.value = ''; report(false);
    resetToStart(false);
    startScreen.style.display = 'none'; terminal.style.display = 'flex';
    applyPatientRecords([person]);
    populateCrewPanel({partner:{role:'partner',name:'Destiny Okafor',competency:'high',enthusiasm:'high',confrontation:'low',personality_notes:notes}});
    applyCrewStatus({ partner:'on_scene', captain:'not_on_scene' });
  }
  function startArrest() {
    if (rolling) return;
    step = 0; turns = []; reportText = '';
    resetCall(patient, 'Destiny is managing the airway and tracking the monitor during the resuscitation.');
    print('MEDIC 1 · CARDIAC ARREST · T+0 · FICTIONAL CASE', 'system');
    printReply('DISPATCH: A man collapsed on a grocery store floor. CPR in progress.\nCashier: "He was talking to me. Then he just dropped."\nSam Ellis, 58, is unresponsive and pulseless. The cashier started compressions immediately. Your crew has the pads on.\nDestiny: "I’ve got the bag. ETCO₂ is 14. Can you take over compressions?"');
    vitals(0,{ETCO2:14, RR:10});
    selectMonitorWaveform('capno');
    record('Witnessed collapse','Bystander CPR in progress. Crew assisting ventilations with a bag-mask device.');
    showStep(); userInput.blur(); output.scrollTop = 0;
  }
  function skill(id,roll) {
    return {procedure_id:id, intervention:true, roll, dc:10, outcome:'SUCCESS'};
  }
  async function nextScene(draft) {
    if (rolling) return false;
    if (current() === 'replay') return startArrest();
    rolling = true;
    clearInterval(typingTimer);
    clearPanels(); highlight(); userInput.blur();
    actions.replaceChildren(); setInputEnabled(false);
    const [id,stage,label,command] = steps[step];
    const action = command || label;
    userInput.value = '';
    help.textContent = label + '…';
    guide.classList.add('demo-playing');
    guide.dataset.scene = id;
    try {
      if (command) print('> ' + command, 'user');
      if (id === 'cpr') {
        await animateCPR('SUCCESS');
        await animateBVM('SUCCESS');
        vitals(0.5,{Rhythm:'vf', ETCO2:16, RR:10});
        selectMonitorWaveform('ecg');
        printReply('T+0:30 · RHYTHM CHECK\nDestiny: "V-fib. Pads are connected."');
        record(action,'Crew CPR and bag-mask ventilation. Ventricular fibrillation on the monitor.',
          {procedures:[{procedure_id:'cpr',outcome:'SUCCESS',intervention:true},{procedure_id:'bvm',outcome:'SUCCESS',intervention:true}]});
      } else if (id === 'shock' || id === 'repeat') {
        const second = id === 'repeat';
        printReply('Crew: "Everybody clear!"');
        await animateDefib('defibrillation','SUCCESS',{manual:true});
        await animateCPR('SUCCESS');
        vitals(second ? 2.5 : 0.5,{ETCO2:second ? 18 : 16, RR:10});
        selectMonitorWaveform('capno');
        const note = second ? 'Second shock delivered. CPR resumes. Destiny confirms the IV is patent.' :
          'First shock delivered. Compressions resume immediately. Destiny continues bag-mask ventilation.';
        printReply(note);
        record(action,note,{procedures:[{procedure_id:'defibrillation',outcome:'SUCCESS',intervention:true},{procedure_id:'cpr',outcome:'SUCCESS',intervention:true}]});
      } else if (id === 'iv' || id === 'ecg') {
        const iv = id === 'iv';
        const result = skill(iv ? 'peripheral_iv' : 'twelve_lead',iv ? 14 : 17);
        await playTurnRolls([result]);
        printRoll(result);
        if (iv) {
          vitals(2.5,{Rhythm:'vf',ETCO2:17,RR:10});
          selectMonitorWaveform('ecg');
        } else {
          vitals(7.5,{...lastVitals,HR:104,ETCO2:39});
          ecgViewer.update([TwelveLead.create({id:'demo-ecg',patient,minute:currentSceneMinute,vitals:currentVitals,seed:{ecg_pattern:'normal'}})]);
        }
        const note = iv ? 'IV secured in the left arm.\nT+2:30 · RHYTHM CHECK\nDestiny: "Still in V-fib."' : '12-lead recorded. The crew prepares for transport.';
        printReply(note);
        record(action,note,{procedures:[result]});
      } else if (id === 'epi' || id === 'fluid') {
        const fluid = id === 'fluid';
        const result = {procedure_id:'medication_push', intervention:true, no_roll:true,
          administration_route:'IV', outcome:'SUCCESS', medication_kind:fluid ? 'fluid' : 'medication',
          medication_name:fluid ? 'NORMAL SALINE · IV BOLUS' : 'Epinephrine',
          matched_drug:fluid ? null : 'epinephrine'};
        await playTurnRolls([result]);
        if (fluid) {
          vitals(6.5,{HR:108,BP:'96/62',SpO2:95,ETCO2:40,RR:10});
        } else {
          drugPanelBody.scrollTop = 0;
          vitals(3,{ETCO2:18,RR:10});
        }
        const note = fluid ? 'T+6:30 · REASSESSMENT\nDestiny: "Saline bolus complete. Pressure is 96 over 62. Breath sounds are still clear."' :
          'T+3 · Epinephrine given through the IV. Compressions and assisted breaths continue.';
        printReply(note);
        record(action,note,{procedures:[result]});
      } else if (id === 'pulse') {
        vitals(4.5,{HR:112,BP:'82/50',SpO2:94,ETCO2:41,RR:10});
        selectMonitorWaveform('ecg');
        printReply('T+4:30 · NEXT CHECK\nDestiny: "CO₂ just jumped to 41. Organized rhythm … I have a pulse!"\nSam remains unresponsive. His lungs sound clear. Destiny continues assisted breaths. Blood pressure is 82/50.');
        record(action,'Pulse confirmed at the next check. Blood pressure is low.');
      } else if (id === 'depart') {
        playSound('sfx_loading_als');
        await animateLoading(patient);
        window._isMoving = true; playSound('sfx_depart'); await animateDepart();
        renderTransportStatus({phase:'en_route',destination:'Emergency Department',distance_mi:2.4,eta_seconds:360});
        vitals(9,{HR:102,BP:'102/66',SpO2:95,ETCO2:38,RR:10});
        printReply('T+9 · EN ROUTE\nDestiny: "Pressure is up to 102 over 66. I still have to help him breathe."');
        record(action,'Transport with continued assisted ventilation.');
      } else if (id === 'arrival') {
        await animateArrival('arrived'); window._isMoving = false;
        renderTransportStatus({phase:'arrived',destination:'Emergency Department'});
        vitals(15,{HR:98,BP:'108/70',SpO2:96,ETCO2:37,RR:10});
        printReply('T+15 · RESUSCITATION BAY\nNurse: "Who saw him go down? What did you give, and how has his pressure changed?"');
        record(action,'Pulse sustained on arrival. Assisted breaths continue.');
      } else if (id === 'handoff') {
        reportText = String(draft || '').trim().slice(0,600) || handoff();
        print('> ' + reportText,'user');
        printReply('Nurse: "We have him. I’ll stay at the airway while we move him over."');
        record(reportText,'Transfer to the ED team.',{report:true});
      } else if (id === 'review') {
        prepareReview();
        output.replaceChildren();
        output.append(PracticeUI.learning({timeline:turns,
          debriefText:'# What happened before arrival\nA cashier witnessed the collapse and started CPR. The crew saw ventricular fibrillation, delivered two shocks and gave IV epinephrine during CPR. At the next check they confirmed a pulse.\n# What changed\nETCO₂ rose from 18 to 41 mmHg. The first blood pressure after pulse return was 82/50. The crew repeated the assessment after a saline bolus. Sam still needed help breathing.\n# Your handoff\n'+reportText+'\n# About this call\nScripted demonstration with compressed time and fixed outcomes. Fictional case for training only.'}));
      }
      step++;
      showStep();
      if (current() === 'replay') output.scrollTop = 0;
      else scrollBottom();
      return true;
    } catch (err) {
      console.error('Demo playback failed',stage,err);
      showStep(); help.textContent = 'Playback stopped. Try this step again or restart the call.';
      return false;
    } finally { rolling = false; guide.classList.remove('demo-playing'); }
  }
  function cycle() {
    if (isClosed || rolling || !lastVitals.BP || current() === 'review') return false;
    const updateDraft = current() === 'handoff' && userInput.value === handoff();
    const [sys,dia] = lastVitals.BP.split('/').map(Number);
    const delta = sys % 4 ? -2 : 2;
    vitals(currentSceneMinute,{...lastVitals,BP:(sys+delta)+'/'+(dia+delta)});
    print('Repeat BP · ' + lastVitals.BP + ' mmHg','system');
    record('Cycle NIBP','Repeat measurement.');
    if (updateDraft) userInput.value = handoff();
    return true;
  }
  function send(raw) {
    if (raw === 'Cycle NIBP') return cycle();
    if (rolling || isClosed || current() === 'review') return false;
    // A quick SEND may arrive mid-animation. Run the complete scripted command.
    return nextScene(raw);
  }
  function prepareReview() {
    isClosed = true; clearPanels();
    // The transcript follows new messages. Keep the review tabs in view
    // when hiding the action bar triggers the terminal's resize observer.
    outputViewport.followsLatest = false;
    if (outputScrollFrame !== null) {
      cancelAnimationFrame(outputScrollFrame);
      outputScrollFrame = null;
    }
  }
  // Use the local tutorial hook. No server session is created.
  window.EMSTutorial = { active:true, demo:true, send, endCall() { if (current() === 'review') return nextScene(); }, renderPreference() {}, offer() {} };
  startArrest();
})();
