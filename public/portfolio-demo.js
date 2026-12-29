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
  let phase, turns, lastVitals, usedIV, rolling, witnessed, reportText;
  const stages = ['ON SCENE', 'EN ROUTE', 'ED HANDOFF', 'TRANSFER', 'REVIEW'];
  const cases = [
    { HR:112, BP:'148/86', SpO2:91, RR:30, Temp:98.6 },
    { HR:100, BP:'140/82', SpO2:95, RR:24, Temp:98.6 },
    { HR:94, BP:'138/80', SpO2:96, RR:22, Temp:98.6 }
  ];
  const patient = 'Alex Morgan';
  function vitals(minute, readings) {
    currentSceneMinute = monitorSceneMinute = minute;
    lastVitals = { ...readings };
    const raw = { Rhythm: { value:'sinus' } };
    for (const [field, value] of Object.entries(lastVitals)) {
      raw[field] = { value, tMin: field === 'Temp' ? 0 : minute };
    }
    applyVitals(raw);
  }
  function record(action, scene, extras = {}) {
    turns.push({ turn: turns.length + 1, minute: currentSceneMinute, patient, action, scene,
      vitals: { ...lastVitals }, procedures: [], ...extras });
  }
  function button(label, fn, cls = '') {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = label; b.className = cls;
    b.addEventListener('click', fn);
    actions.append(b);
  }
  function clearPanels() {
    hideCrewPanel(); hideDrugPanel(); setVitalsPanelOpen(false);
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
    title.textContent = 'DEMO ' + (phase + 1) + '/5 · ' + stages[phase] + ' · MAXWELL TRAPP, NRP';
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
    caption.className = 'demo-caption'; caption.textContent = 'Scripted practice · No AI or scoring';
    actions.append(caption);
    if (phase !== 4) button('Restart', start, 'demo-restart');
    measure();
  }
  function start() {
    if (rolling) return;
    phase = 0; turns = []; usedIV = false; witnessed = false; reportText = '';
    $('proc-confirm')?.remove(); clearPanels();
    userInput.value = ''; report(false);
    resetToStart(false);
    startScreen.style.display = 'none'; terminal.style.display = 'flex';
    skipBtn.textContent = 'END CALL »';
    skipBtn.title = 'Review this scripted call';
    print('MEDIC 1 · SCRIPTED DEMO · T+0 · FICTIONAL PATIENT', 'system');
    printReply('DISPATCH: Shortness of breath at work. You are on scene.\nAlex: "Can’t … catch … my breath."\nAlex, 54, is sitting upright. Your crew has begun care and attached the monitor.\nDestiny: "I have the first set of vitals. What else would you like me to check?"');
    vitals(0, cases[0]);
    applyPatientRecords([{id:'patient_1', name:patient, age:54, sex:'female', comorbidity:'None reported', source:'your patient'}]);
    populateCrewPanel({partner:{role:'partner',name:'Destiny Okafor',competency:'high',enthusiasm:'high',confrontation:'low',personality_notes:'Your partner for this call. Ready to reassess Alex or talk with the coworker.'}});
    applyCrewStatus({ partner:'on_scene', captain:'not_on_scene' });
    record('Initial assessment','Alex can speak only a few words at a time.');
    page(); userInput.blur(); output.scrollTop = 0;
  }
  function cycle() {
    if (isClosed || rolling || phase > 2 || $('proc-confirm')) return false;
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
    if (phase === 0 && opts.resolved) {
      if (!opts.procAllow?.includes('demo-iv')) {
        print('Discussion only. No procedure attempted.', 'system'); page(); return true;
      }
      rolling = true; setInputEnabled(false); actions.replaceChildren(); highlight();
      help.textContent = 'This demo uses a fixed teaching roll. The full simulator rolls for each attempt.';
      const roll = { procedure_id:'peripheral_iv', intervention:true, roll:14, dc:10, outcome:'SUCCESS' };
      try { await animateDiceRoll('peripheral_iv',14,10,'SUCCESS'); }
      finally {
        rolling = false; usedIV = true; currentSceneMinute = monitorSceneMinute = currentSceneMinute + 2;
        printRoll(roll);
        print('Practice IV placed. Your partner is ready to reassess Alex.', 'narrative');
        record(msg, 'Scripted skill check.', {procedures:[roll]});
        page('IV placed. Choose a question or reassessment below, then press SEND.');
      }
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
  function endCall() {
    if (phase !== 3 || rolling) return;
    phase = 4; isClosed = true; clearPanels();
    // The transcript follows new messages. Keep the review tabs in view
    // when hiding the action bar triggers the terminal's resize observer.
    outputViewport.followsLatest = false;
    if (outputScrollFrame !== null) {
      cancelAnimationFrame(outputScrollFrame);
      outputScrollFrame = null;
    }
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
  start();
})();
