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
  let arrest, step;
  let phase, turns, lastVitals, usedIV, rolling, witnessed, reportText;
  const stages = ['ON SCENE', 'EN ROUTE', 'ED HANDOFF', 'TRANSFER', 'REVIEW'];
  const cases = [
    { HR:112, BP:'148/86', SpO2:91, ETCO2:31, RR:30, Temp:98.6 },
    { HR:100, BP:'140/82', SpO2:95, ETCO2:34, RR:24, Temp:98.6 },
    { HR:94, BP:'138/80', SpO2:96, ETCO2:36, RR:22, Temp:98.6 }
  ];
  const patient = 'Alex Morgan';
  function vitals(minute, readings, source = arrest ? 'mask' : 'nasal') {
    currentSceneMinute = monitorSceneMinute = minute;
    lastVitals = { ...readings };
    const raw = { Capnography: {status:'connected', source, rate:readings.RR,
      etco2:readings.ETCO2, shape:readings.ETCO2 <= 16 ? 'low_flow' : 'normal'} };
    if (readings.HR) raw.Rhythm = {value:readings.HR > 100 ? 'sinus_tach' : 'sinus'};
    for (const [field, value] of Object.entries(lastVitals)) {
      raw[field] = { value, tMin: field === 'Temp' ? 0 : minute };
    }
    applyVitals(raw);
  }
  function record(action, scene, extras = {}) {
    turns.push({ turn: turns.length + 1, minute: currentSceneMinute, patient:arrest ? arrestPatient.name : patient, action, scene,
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
  function sample(label, text) {
    button(label, () => {
      clearPanels();
      report(phase === 2);
      userInput.value = text;
      highlight(sendBtn);
      help.textContent = 'Edit the example if you like, then press SEND. Use fictional details only.';
      if (!window.matchMedia('(any-pointer: coarse)').matches) focusActionInput(true);
    });
  }
  function page(message) {
    title.textContent = 'Scripted demonstration · ' + (phase + 1) + '/5 · ' + stages[phase];
    actions.replaceChildren(); guide.scrollTop = 0;
    setInputEnabled(phase < 3);
    skipBtn.style.display = phase === 3 ? '' : 'none';
    skipBtn.disabled = phase !== 3;
    reportBtn.disabled = phase !== 2;
    $('input-row').style.display = phase === 4 ? 'none' : '';
    if (phase === 0) {
      help.textContent = 'Explore CREW, MONITOR or MORE VITALS. Choose an example below, then press SEND in the terminal.';
      highlight(crewBtn, $('monitor-btn'), $('vitals-expand'));
      sample('Ask about onset', 'Partner, ask the coworker when this started.');
      sample('Recheck vitals', 'Partner, reassess Alex and repeat the vitals.');
      if (!usedIV) sample('Try an IV roll', 'I place an IV.');
    } else if (phase === 1) {
      help.textContent = 'Open MONITOR to see the BP trend, or tap BP to cycle it. Send a transport update to reach the ED.';
      highlight($('monitor-btn'), bp);
      sample('Monitor to arrival', 'I monitor Alex until we reach the hospital.');
    } else if (phase === 2) {
      help.textContent = 'Tap REPORT to type your own fictional handoff, or choose a draft. Press SEND to give your report.';
      highlight(reportBtn);
      sample('Current findings', 'Alex is still short of breath. SpO₂ is 96% and respirations are 22.');
      sample('Include the trend', 'Alex could barely get two words out at first. Now it’s full sentences, but there’s still shortness of breath. SpO₂ went from 91% to 96%.');
    } else if (phase === 3) {
      help.textContent = 'The nurse has your report. Press END CALL to see your timeline, vital signs and handoff feedback.';
      highlight(skipBtn);
    } else {
      help.textContent = 'Explore Timeline and Vitals above. The patient’s course was scripted. The review reflects your actions and report.';
      highlight();
      button('Replay call', start, 'demo-primary');
    }
    if (message) help.textContent = message;
    const caption = document.createElement('span');
    caption.className = 'demo-caption'; caption.textContent = 'Maxwell Trapp, NRP';
    actions.append(caption);
    if (phase === 0 || phase === 4) button('Cardiac arrest', startArrest, 'demo-restart');
    else button('Restart', start, 'demo-restart');
    measure();
  }
  function resetCall(person, notes) {
    $('proc-confirm')?.remove(); clearPanels();
    userInput.value = ''; report(false);
    resetToStart(false);
    startScreen.style.display = 'none'; terminal.style.display = 'flex';
    skipBtn.textContent = 'END CALL »';
    skipBtn.title = 'Review this scripted call';
    applyPatientRecords([person]);
    populateCrewPanel({partner:{role:'partner',name:'Destiny Okafor',competency:'high',enthusiasm:'high',confrontation:'low',personality_notes:notes}});
    applyCrewStatus({ partner:'on_scene', captain:'not_on_scene' });
  }
  function start() {
    if (rolling) return;
    arrest = false; phase = 0; turns = []; usedIV = false; witnessed = false; reportText = '';
    resetCall({id:'patient_1', name:patient, age:54, sex:'female', comorbidity:'None reported', source:'your patient'},
      'Your partner for this call. Ready to reassess Alex or talk with the coworker.');
    print('MEDIC 1 · SCRIPTED DEMO · T+0 · FICTIONAL PATIENT', 'system');
    printReply('DISPATCH: Shortness of breath at work. You are on scene.\nAlex: "Can’t … catch … my breath."\nAlex, 54, is sitting upright. Your crew has begun care and attached the monitor.\nDestiny: "I have the first set of vitals. What else would you like me to check?"');
    vitals(0, cases[0]);
    record('Initial assessment','Alex can speak only a few words at a time.');
    page(); userInput.blur(); output.scrollTop = 0;
  }
  // Fixed, fictional playback. The simulator owns the visuals, sounds and monitor.
  const arrestPatient = {id:'patient_1', name:'Sam Ellis', age:58, sex:'male', source:'your patient'};
  const afterPulse = {HR:112, BP:'96/62', SpO2:94, ETCO2:41, RR:10};
  const bedside = {HR:98, BP:'108/70', SpO2:96, ETCO2:37, RR:10};
  const steps = [
    ['Witnessed collapse', 'Take over CPR', 'Your crew is already on scene. Click through the call or open MONITOR to inspect the waveforms.'],
    ['Rhythm check', 'Charge defibrillator', 'The crew identifies ventricular fibrillation. Charge the simulator, then press the red shock button when it lights up.'],
    ['Pulse restored', 'Place an IV', 'Destiny confirms a pulse. The crew continues assisted breaths while you establish IV access.'],
    ['Reassessment', 'Record a 12-lead', 'The pulse is holding. Capture an ECG for the receiving team.'],
    ['Transfer', 'Load and depart', 'The tracing is ready. Open the ECG to inspect it or follow the crew into the ambulance.'],
    ['En route', 'Arrive at the ED', 'Compare the repeat vitals with the first readings after the pulse returned.'],
    ['ED handoff', 'Give bedside report', 'Give the scripted report or edit it in the terminal first. Use fictional details only.'],
    ['Transfer of care', 'Review call', 'The ED team has taken over. Review the timeline, interventions and vital signs.'],
    ['Review', 'Replay arrest', 'Explore the Timeline and Vitals tabs, or try the shorter handoff exercise.']
  ];
  const handoff = 'Sam, 58, witnessed collapse with immediate bystander CPR. VF on our first check. One shock, pulse back two minutes after the shock. Still unresponsive with assisted breaths. BP up from 96/62 to 108/70, ETCO₂ 37. IV in place. Here’s the 12-lead.';
  function showStep() {
    const [stage,label,instruction] = steps[step];
    title.textContent = 'Scripted demonstration · ' + (step+1) + '/' + steps.length + ' · ' + stage;
    help.textContent = instruction;
    actions.replaceChildren(); guide.scrollTop = 0;
    const input = step === 6;
    setInputEnabled(input); report(input);
    reportBtn.disabled = true;
    skipBtn.disabled = true; skipBtn.style.display = 'none';
    $('input-row').style.display = input ? '' : 'none';
    if (input) {
      userInput.value = handoff;
      print('DRAFT · ' + handoff,'system');
    }
    highlight(...(step === 0 ? [crewBtn, $('monitor-btn'), $('vitals-expand')] : []));
    button(label, nextScene, 'demo-primary');
    if (step === 4) button('View ECG', () => $('ecg-open').click());
    if (step === 0 || step === 8) button('Try the handoff case', start);
    const byline = document.createElement('span');
    byline.className = 'demo-caption'; byline.textContent = 'Maxwell Trapp, NRP · Fictional case';
    actions.append(byline);
    if (step > 0 && step < 8) button('Restart', startArrest, 'demo-restart');
    measure();
  }
  function startArrest() {
    if (rolling) return;
    arrest = true; step = 0; phase = -1; turns = []; reportText = '';
    resetCall(arrestPatient, 'Destiny is managing the airway and tracking the monitor during the resuscitation.');
    print('MEDIC 1 · CARDIAC ARREST · T+0 · FICTIONAL CASE', 'system');
    printReply('DISPATCH: A man collapsed on a grocery store floor. CPR in progress.\nCashier: "He was talking to me. Then he just dropped."\nSam Ellis, 58, is unresponsive and pulseless. The cashier started compressions immediately. Your crew has the pads on.\nDestiny: "I’ve got the bag. ETCO₂ is 14. Can you take over compressions?"');
    vitals(0,{ETCO2:14, RR:10},'mask');
    selectMonitorWaveform('capno');
    record('Witnessed collapse','Bystander CPR in progress. Crew assisting ventilations with a bag-mask device.');
    showStep(); userInput.blur(); output.scrollTop = 0;
  }
  function skill(id,roll) {
    return {procedure_id:id, intervention:true, roll, dc:10, outcome:'SUCCESS'};
  }
  async function nextScene() {
    if (!arrest || rolling) return;
    if (step === 8) return startArrest();
    if (step === 6) return send(userInput.value.trim() || handoff.replace('108/70',lastVitals.BP));
    rolling = true;
    clearPanels(); highlight(); userInput.blur();
    actions.replaceChildren(); setInputEnabled(false);
    const [stage,action] = steps[step];
    help.textContent = step === 1 ? 'The crew is clear. Press the red shock button once charged.' : action + '…';
    guide.classList.add('demo-playing');
    try {
      if (step < 7) print('> ' + action, 'user');
      if (step === 0) {
        await animateCPR('SUCCESS');
        await animateBVM('SUCCESS');
        vitals(0.5,{Rhythm:'vf', ETCO2:16, RR:10},'mask');
        selectMonitorWaveform('ecg');
        printReply('T+0:30 · RHYTHM CHECK\nDestiny: "V-fib. Pads are connected."');
        record(action,'Crew CPR and bag-mask ventilation. Ventricular fibrillation on the monitor.',
          {procedures:[{procedure_id:'cpr',outcome:'SUCCESS',intervention:true},{procedure_id:'bvm',outcome:'SUCCESS',intervention:true}]});
      } else if (step === 1) {
        printReply('Crew: "Everybody clear!"');
        await animateDefib('defibrillation','SUCCESS',{manual:true});
        await animateCPR('SUCCESS');
        printReply('One shock delivered. Compressions resume immediately.\nT+2:30 · NEXT CHECK\nDestiny: "CO₂ just jumped to 41. Organized rhythm … I have a pulse!"\nSam remains unresponsive. Destiny continues assisted breaths.');
        vitals(2.5,afterPulse,'mask');
        record('Defibrillation and immediate CPR','One shock. At the next check, the crew confirms a pulse.',
          {procedures:[{procedure_id:'defibrillation',outcome:'SUCCESS',intervention:true},{procedure_id:'cpr',outcome:'SUCCESS',intervention:true}]});
      } else if (step === 2 || step === 3) {
        const iv = step === 2;
        const result = skill(iv ? 'peripheral_iv' : 'twelve_lead',iv ? 14 : 17);
        await playTurnRolls([result]);
        printRoll(result);
        vitals(iv ? 3.5 : 4.5,{...lastVitals,HR:iv ? 108 : 104, ETCO2:iv ? 40 : 39},'mask');
        if (!iv) ecgViewer.update([TwelveLead.create({id:'demo-ecg',patient:arrestPatient,minute:currentSceneMinute,vitals:currentVitals,seed:{ecg_pattern:'normal'}})]);
        const note = iv ? 'IV secured in the left arm. Sam still needs help breathing.' : '12-lead recorded. The crew prepares for transport.';
        printReply(note);
        record(action,note,{procedures:[result]});
      } else if (step === 4) {
        playSound('sfx_loading_als');
        await animateLoading(arrestPatient);
        window._isMoving = true; playSound('sfx_depart'); await animateDepart();
        renderTransportStatus({phase:'en_route',destination:'Emergency Department',distance_mi:2.4,eta_seconds:360});
        vitals(6,{HR:102,BP:'102/66',SpO2:95,ETCO2:38,RR:10},'mask');
        printReply('T+6 · EN ROUTE\nDestiny: "Pressure is up to 102 over 66. I still have to help him breathe."');
        record(action,'Transport with continued assisted ventilation.');
      } else if (step === 5) {
        await animateArrival('arrived'); window._isMoving = false;
        renderTransportStatus({phase:'arrived',destination:'Emergency Department'});
        vitals(12,bedside,'mask');
        printReply('T+12 · RESUSCITATION BAY\nNurse: "We have a pulse now. Who saw him go down? How long was he down and what did you do?"');
        record(action,'Pulse sustained on arrival. Assisted breaths continue.');
      } else if (step === 7) {
        prepareReview();
        output.replaceChildren();
        output.append(PracticeUI.learning({timeline:turns,
          debriefText:'# What happened before arrival\nThe cashier witnessed the collapse and began CPR. The crew saw ventricular fibrillation, delivered one shock and resumed CPR. Two minutes later they confirmed a pulse.\n# What changed\nETCO₂ rose from 16 to 41 mmHg. The crew checked for a pulse. By the ED handoff, pressure had improved but Sam still needed help breathing.\n# Your handoff\n'+reportText+'\n# About this call\nScripted demonstration with compressed time and fixed outcomes. Fictional case for training only.'}));
      }
      step++;
      showStep();
      if (step === 8) output.scrollTop = 0;
      else scrollBottom();
    } catch (err) {
      console.error('Demo playback failed',stage,err);
      showStep(); help.textContent = 'Playback stopped. Try this step again or restart the call.';
    } finally { rolling = false; guide.classList.remove('demo-playing'); }
  }
  function cycle() {
    if (isClosed || rolling || phase > 2 || $('proc-confirm')) return false;
    if (arrest) {
      if (!lastVitals.BP || step >= 7) return false;
      const [sys,dia] = lastVitals.BP.split('/').map(Number);
      const delta = sys % 4 ? -2 : 2;
      vitals(currentSceneMinute,{...lastVitals,BP:(sys+delta)+'/'+(dia+delta)});
      print('Repeat BP · ' + lastVitals.BP + ' mmHg','system');
      record('Cycle NIBP','Repeat measurement.');
      if (step === 6 && userInput.value === handoff.replace('108/70',sys+'/'+dia)) userInput.value = handoff.replace('108/70',lastVitals.BP);
      return true;
    }
    const value = ['146/84','138/82','136/80'][phase];
    const newBP = lastVitals.BP === value ? cases[phase].BP : value;
    vitals(currentSceneMinute + 0.5, { ...lastVitals, BP:newBP });
    print('Repeat BP · ' + newBP + ' mmHg', 'system');
    record('Cycle NIBP','Repeat measurement.');
    return true;
  }
  async function send(raw, opts = {}) {
    const msg = String(raw).trim().slice(0,600);
    if (msg === 'Cycle NIBP') return cycle();
    if (!msg || rolling || phase >= 3 || $('proc-confirm')) return false;
    clearPanels();
    if (arrest) {
      if (step !== 6) return false;
      reportText = msg;
      print('> ' + msg,'user');
      printReply('Nurse: "We have him. I’ll stay at the airway while we move him over."');
      record(msg,'Transfer to the ED team.',{report:true});
      userInput.value = ''; step = 7; showStep(); scrollBottom(); return true;
    }
    if (phase === 0 && opts.resolved) {
      if (!opts.procAllow?.includes('demo-iv')) {
        print('Discussion only. No procedure attempted.', 'system'); page(); return true;
      }
      rolling = true; setInputEnabled(false); actions.replaceChildren(); highlight();
      help.textContent = 'This demo uses a fixed teaching roll. The full simulator rolls for each attempt.';
      const roll = skill('peripheral_iv',14);
      guide.classList.add('demo-playing');
      try {
        await playTurnRolls([roll]);
        usedIV = true; currentSceneMinute = monitorSceneMinute = currentSceneMinute + 2;
        printRoll(roll);
        print('Practice IV placed. Your partner is ready to reassess Alex.', 'narrative');
        record(msg, 'Scripted skill check.', {procedures:[roll]});
        page('IV placed. Choose a question or reassessment below, then press SEND.');
      } catch (err) {
        console.error('IV playback failed',err);
        page('IV playback stopped. Please try again.'); return false;
      } finally { rolling = false; guide.classList.remove('demo-playing'); }
      return true;
    }
    if (phase === 0 && !usedIV && /\b(iv|intravenous)\b/i.test(msg) && !/\b(no|not|avoid)\b/i.test(msg)) {
      print('> ' + msg, 'user');
      showProcConfirm(msg, {}, [{key:'demo-iv',procedure_id:'peripheral_iv',matched:'IV'}]);
      actions.replaceChildren(); highlight($('proc-confirm'));
      help.textContent = 'Use the order card above. Confirm the IV to see a skill roll, or select JUST TALK to skip it.';
      return true;
    }
    if (phase === 0) {
      witnessed = /\b(onset|history|started|start|when|coworker|bystander|happened|ask)\b/i.test(msg);
      if (!witnessed && !/vitals?|reassess|check|monitor|breath|transport|bp|pressure|observe|spo2/i.test(msg)) {
        page('This demo understands onset, vital signs and one practice IV. Try an example below.'); return false;
      }
      print('> ' + msg,'user');
      printReply(witnessed ? 'Destiny: "Her coworker says she was speaking normally ten minutes before we got here."' :
        'Destiny: "Respirations are down from 30 to 24. Oxygen saturation is up from 91% to 95%."');
      phase = 1; vitals(Math.max(5, currentSceneMinute + 1), cases[1]);
      printReply('EN ROUTE · Alex can now finish a short sentence.\nAlex: "It’s a little easier. I still feel winded."');
      record(msg,witnessed?'Coworker described a change in speech.':'Crew repeated vital signs during transport.');
    } else if (phase === 1) {
      if (!/monitor|transport|arrival|arrive|hospital|observe|reassess|wait|continue|recheck|\bed\b/i.test(msg)) {
        page('For this time jump, send “I monitor until arrival.”'); return false;
      }
      print('> ' + msg,'user'); phase = 2; vitals(Math.max(10,currentSceneMinute+1), cases[2]);
      printReply('ED ARRIVAL · Alex is speaking in full sentences.\nAlex: "I can breathe better now, but I still feel short of breath."\nNurse: "What’s changed since you got there?"');
      record(msg, 'Alex can speak in full sentences at the ED.');
    } else {
      if (!reportMode) { userInput.value = msg; page('Your draft is still here. Tap REPORT and then SEND.'); return false; }
      reportText = msg;
      print('> ' + msg, 'user'); report(false); phase = 3;
      printReply('Nurse: "Thank you. I’ll take it from here."');
      record(msg,'Bedside handoff.',{ report:true });
    }
    page(); scrollBottom(); return true;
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
  function endCall() {
    if (phase !== 3 || rolling || arrest) return;
    phase = 4; prepareReview();
    const trend = /\b(from|initially|initial|earlier|before|first|was|were|improved|improving|changed|previously|91)\b/i.test(reportText);
    const feedback = trend ? 'Your report mentions an earlier finding or a change. Compare the wording with the timeline. Could the nurse picture Alex at first contact?' :
      'Try adding an explicit comparison. Alex could barely get two words out at first and spoke in full sentences on arrival.';
    const partner = witnessed ? 'Your partner asked a coworker about the onset.' : 'Your partner repeated the vital signs.';
    output.replaceChildren();
    output.append(PracticeUI.learning({
      timeline: turns,
      debriefText: '# Your handoff\n' + feedback +
        '\n# What the monitor can’t show\nThe receiving nurse can see 96% now. Your team saw 91% and heard how hard it was for Alex to speak.' +
        '\n# Crew communication\n' + partner +
        (usedIV ? '\n# Skill check\nThe IV roll was fixed for this demonstration.' : '') +
        '\n# About this demo\nFeedback uses simple keyword matching. This exercise is ungraded and the patient is fictional.'
    }));
    page(); output.scrollTop = 0;
  }
  document.addEventListener('click', event => {
    if (phase === 0 && event.target.closest('.proc-confirm-cancel')) page();
  });
  reportBtn.addEventListener('click', () => {
    if (phase === 2) { highlight(reportMode ? sendBtn : reportBtn); help.textContent = reportMode ?
      'Type a fictional bedside report or choose a draft, then press SEND.' : 'Turn on REPORT or choose a draft.'; }
  });
  // Use the local tutorial hook. No server session is created.
  window.EMSTutorial = { active:true, demo:true, send, endCall, renderPreference() {}, offer() {} };
  startArrest();
})();
