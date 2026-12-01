(() => {
  const panel = document.createElement('section');
  panel.style.cssText = 'position:fixed;z-index:12000;top:8px;left:8px;right:8px;padding:12px;background:#1a1a1a;color:#eee;border:1px solid #555;font:13px/1.4 monospace';
  panel.innerHTML = `<strong>Black Cloud · disaster animation</strong> <select aria-label="Disaster"><option value="road_blocked">Flooded / blocked road</option><option value="ambulance_crash_no_injuries">Ambulance crash</option><option value="crew_medical_event">Crew incapacitated</option><option value="er_overcrowding">ER has no bed</option></select> <button id="skull-play">Play animation</button> <button id="skull-start">Closed jaw</button> <button id="skull-open">Open jaw</button> <button id="skull-end">Ending</button> <button id="skull-repeat">Same incident again</button> <label><input id="skull-mute" type="checkbox">Mute</label> <button id="skull-close">Back to simulator</button><div id="skull-log" role="status">Ready. The production animation and sound player are loaded.</div>`;
  document.body.append(panel);
  const log = panel.querySelector('#skull-log');
  let epoch = 0, cues = [];
  const controller = BlackCloud.create({
    preload: name => loadSoundBuffer(name).catch(() => {}),
    stopSound,
    playSound: name => {
      const voice = playSound(name);
      if (voice) voice.addEventListener('playing', () => {
        cues.push(Math.round(performance.now() - epoch));
        log.textContent = `Jaw opening / audio start: ${cues.join(', ')} ms · gain ${voice.volume}`;
      });
      return voice;
    },
  });
  const incident = () => ({ id: panel.querySelector('select').value, resolved: false });
  async function run(reset) {
    epoch = performance.now(); cues = [];
    if (reset) controller.reset();
    log.textContent = 'Playing…';
    await controller.reveal('skull-preview', incident());
    log.textContent = cues.length ? `Finished · ${cues.length} cues at ${cues.join(', ')} ms · returned to simulator` : 'Finished · no sound (muted or already seen)';
  }
  panel.querySelector('#skull-play').onclick = () => run(true);
  panel.querySelector('#skull-repeat').onclick = () => run(false);
  panel.querySelector('#skull-start').onclick = () => controller.showFrame(200, incident());
  panel.querySelector('#skull-open').onclick = () => controller.showFrame(520, incident());
  panel.querySelector('#skull-end').onclick = () => controller.showFrame(2170, incident());
  panel.querySelector('#skull-close').onclick = () => controller.cancel();
  panel.querySelector('#skull-mute').checked = !soundEnabled;
  panel.querySelector('#skull-mute').onchange = event => { soundEnabled = !event.target.checked; if (!soundEnabled) stopAllSounds(); };
  panel.querySelector('select').onchange = () => controller.showFrame(200, incident());
  controller.showFrame(200, incident());
})();
