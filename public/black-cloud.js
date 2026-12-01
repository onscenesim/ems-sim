'use strict';

// Original skull art and a single presentation clock for both jaw and sound.
// Only revealed server incidents reach this controller; it never rolls outcomes.
(() => {
  const TITLES = Object.freeze({
    ambulance_wont_start: 'Ambulance will not start', cot_wont_load: 'Cot cannot load',
    patient_dropped: 'Patient dropped during movement', road_blocked: 'Transport trapped indefinitely',
    er_overcrowding: 'ER has no bed', ambulance_crash_no_injuries: 'Ambulance crash — no injuries',
    ambulance_crash_severe_injuries: 'Ambulance crash — others severely injured',
    crew_medical_event: 'Crew member incapacitated', backup_crash: 'Backup crashes on arrival',
  });
  const TIMING = Object.freeze({ duration: 2300, openings: Object.freeze([380, 800, 1220]), laugh: 280, fade: 240 });
  const ART = `<svg class="black-cloud-art" viewBox="0 0 480 500" aria-hidden="true">
    <g fill="none" stroke="currentColor" stroke-linejoin="round" stroke-linecap="round">
      <path stroke-width="4" d="M141 12H339L468 141V359L339 488H141L12 359V141Z"/>
      <path stroke-width="2" d="M146 23H334L457 146V354L334 477H146L23 354V146Z"/>
      <defs>
        <g id="black-cloud-bone">
          <path transform="rotate(-4 -165 0)" d="M-150-10C-167-11-173-18-177-29C-181-41-197-42-203-31C-209-21-203-14-200-10C-216-14-228-4-225 10C-222 24-206 27-195 17C-183 8-169 10-150 10L-143 11L-147-3L-138 2L-145-8L-140-10Z"/>
          <path d="M-125-9L-132-3L-123 2L-130 8L-126 10C-50 5 60 5 150 10C169 10 183 8 195 17C206 27 222 24 225 10C228-4 216-14 200-10C203-14 209-21 203-31C197-42 181-41 177-29C173-18 167-11 150-10C60-5-60-5-125-9Z"/>
          <path stroke-width="2.5" fill="none" d="M158-10L151-3L161 3L155 10M151-3L139-1M191-37L185-24L195-16L186-9M185-24L176-20M-209 20L-201 9L-207-1"/>
        </g>
        <path id="black-cloud-tooth" d="M-3 0Q0-2 3 0L4 15Q4 22 0 23Q-4 22-4 16Z"/>
      </defs>
      <g transform="translate(19.2 20) scale(.92)">
      <g stroke-width="5.5" fill="#050505">
        <use href="#black-cloud-bone" transform="translate(240 298) rotate(20) scale(.98 1.12)"/>
        <use href="#black-cloud-bone" transform="translate(240 298) rotate(-20) scale(-.98 1.12)"/>
      </g>
      <g class="black-cloud-skull" stroke-width="5" fill="#050505">
        <path stroke="none" d="M173 297Q240 310 307 297L290 431H190Z"/>
        <g class="black-cloud-jaw">
          <path d="M149 283Q161 291 174 300L184 344Q190 369 211 379Q238 394 268 380Q290 370 297 346L306 300Q320 292 331 283L327 326L324 334L326 341L325 349Q323 372 310 389L297 400Q286 405 272 408L258 410Q244 415 231 411L215 411Q198 407 185 400Q161 386 155 351L157 340L154 333Z"/>
          <g stroke-width="3.2">
            <use href="#black-cloud-tooth" transform="translate(187 338) rotate(-112) scale(.85 .82)"/>
            <use href="#black-cloud-tooth" transform="translate(192 349) rotate(-131) scale(.85 .94)"/>
            <use href="#black-cloud-tooth" transform="translate(199 360) rotate(-149) scale(.95 .88)"/>
            <use href="#black-cloud-tooth" transform="translate(210 370) rotate(-165) scale(.9 1.02)"/>
            <use href="#black-cloud-tooth" transform="translate(220 374) rotate(-174) scale(.85 .94)"/>
            <use href="#black-cloud-tooth" transform="translate(230 377) rotate(176) scale(.95 1.08)"/>
            <use href="#black-cloud-tooth" transform="translate(240 378) rotate(-177) scale(.85 1)"/>
            <use href="#black-cloud-tooth" transform="translate(250 376) rotate(170) scale(.95 .95)"/>
            <use href="#black-cloud-tooth" transform="translate(260 374) rotate(173) scale(.88 1.04)"/>
            <use href="#black-cloud-tooth" transform="translate(270 367) rotate(154) scale(.9 .9)"/>
            <use href="#black-cloud-tooth" transform="translate(280 356) rotate(139) scale(.92 .96)"/>
            <use href="#black-cloud-tooth" transform="translate(287 344) rotate(117) scale(.88 .82)"/>
            <use href="#black-cloud-tooth" transform="translate(291 333) rotate(105) scale(.9 .75)"/>
          </g>
          <path stroke-width="2.5" fill="none" d="M183 383L196 387L193 397M294 386L282 390L285 398"/>
        </g>
        <path d="M137 246C118 224 112 196 116 166C116 100 169 62 240 62C311 62 364 100 364 166C368 196 362 224 343 246L344 267Q346 285 328 292L303 300Q284 308 283 324Q240 334 197 324Q196 308 177 300L152 292Q134 286 136 267Z"/>
        <path stroke-width="4" d="M151 211C160 202 177 197 197 198C216 197 225 205 225 220C223 240 205 269 186 273C169 276 154 262 147 244C140 228 141 218 151 211ZM329 211C320 202 303 197 283 198C264 197 255 205 255 220C257 240 275 269 294 273C311 276 326 262 333 244C340 228 339 218 329 211Z"/>
        <path stroke-width="3.5" d="M237 267C222 280 214 299 219 313C224 322 235 314 240 305C245 314 256 322 261 313C266 299 258 280 243 267ZM240 271V305"/>
        <g stroke-width="3.2">
          <use href="#black-cloud-tooth" transform="translate(198 321) rotate(10) scale(.9 1.04)"/>
          <use href="#black-cloud-tooth" transform="translate(207 324) rotate(-8) scale(.85 .85)"/>
          <use href="#black-cloud-tooth" transform="translate(216 326) rotate(5) scale(.95 1.08)"/>
          <use href="#black-cloud-tooth" transform="translate(226 328) rotate(-9) scale(.95 .95)"/>
          <use href="#black-cloud-tooth" transform="translate(236 328) rotate(2) scale(1 1.12)"/>
          <use href="#black-cloud-tooth" transform="translate(246 328) rotate(-4) scale(.9 1.02)"/>
          <use href="#black-cloud-tooth" transform="translate(255 327) rotate(8) scale(.85 .9)"/>
          <use href="#black-cloud-tooth" transform="translate(264 326) rotate(-4) scale(1 1.1)"/>
          <use href="#black-cloud-tooth" transform="translate(274 324) rotate(-10) scale(.88 .93)"/>
          <use href="#black-cloud-tooth" transform="translate(282 321) rotate(-7) scale(.8 .87)"/>
        </g>
        <path stroke-width="3.5" fill="none" d="M140 144C130 166 140 184 144 199M340 144C350 166 340 184 336 199M160 294Q177 305 181 328M320 294Q303 305 299 328"/>
        <g stroke-width="3" fill="none">
          <path d="M221 63L214 86L225 98L211 115L222 132L212 151L219 168M225 98L242 105L234 118M222 132L238 143L232 157M211 115L197 119L192 133"/>
          <path d="M291 77L278 94L290 106L276 125L286 138L270 157L279 174M290 106L307 111L301 128M276 125L260 130L264 145M270 157L253 161L247 179"/>
          <path d="M147 103L158 118L149 132L163 143L157 160M163 143L179 147L174 161M116 168L130 177L124 190L141 201M361 180L346 192L353 202L337 214"/>
          <path d="M152 279L168 275L177 285L186 281L198 297M177 285L174 298M331 278L315 274L308 285L297 282L287 300M308 285L310 297"/>
        </g>
      </g>
      </g>
    </g>
  </svg>`;

  function frameAt(elapsed, reduced = false) {
    const opening = TIMING.openings.findIndex(start => elapsed >= start && elapsed < start + TIMING.laugh);
    const progress = opening < 0 ? 0 : (elapsed - TIMING.openings[opening]) / TIMING.laugh;
    const mouth = reduced ? 0.62 : Math.sin(progress * Math.PI) ** 0.65;
    return { opening, mouth, opacity: Math.max(0, Math.min(1, elapsed / 120, (TIMING.duration - elapsed) / TIMING.fade)),
      tilt: reduced ? 0 : Math.sin(elapsed / 115) * (opening < 0 ? 1 : 3) };
  }

  function create({ playSound, stopSound, preload = () => {} } = {}) {
    const seen = new Set();
    let cancel = () => {};
    let overlay;
    function mount() {
      if (overlay) return overlay;
      overlay = document.createElement('div');
      overlay.className = 'black-cloud-overlay';
      overlay.hidden = true;
      overlay.innerHTML = `<div class="black-cloud-scene"><p class="black-cloud-eyebrow" role="status">BLACK CLOUD</p>${ART}<button type="button" class="black-cloud-dismiss">Continue · Esc</button></div>`;
      document.body.append(overlay);
      return overlay;
    }
    function paint(elapsed, reduced = false) {
      const el = mount(), state = frameAt(elapsed, reduced);
      el.style.opacity = state.opacity;
      el.querySelector('.black-cloud-jaw').setAttribute('transform', `translate(0 ${state.mouth * 48})`);
      el.querySelector('.black-cloud-art').style.transform = `rotate(${state.tilt}deg)`;
      return state;
    }
    function play(incident) {
      cancel();
      if (document.hidden) return Promise.resolve();
      preload('black_cloud_laugh');
      const el = mount();
      const reduced = !!window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      el.hidden = false;
      paint(0, reduced);
      return new Promise(resolve => {
        let frame, start;
        const played = new Set();
        const previousFocus = document.activeElement;
        const button = el.querySelector('button');
        const key = event => { if (event.key === 'Escape') { event.preventDefault(); cancel(); } };
        const visibility = () => { if (document.hidden) cancel(); };
        cancel = () => {
          cancelAnimationFrame(frame);
          el.hidden = true;
          stopSound?.('black_cloud_laugh');
          document.removeEventListener('keydown', key);
          document.removeEventListener('visibilitychange', visibility);
          button.removeEventListener('click', cancel);
          if (document.activeElement === button) previousFocus?.focus({ preventScroll: true });
          cancel = () => {};
          resolve();
        };
        button.addEventListener('click', cancel);
        document.addEventListener('keydown', key);
        document.addEventListener('visibilitychange', visibility);
        button.focus({ preventScroll: true });
        const tick = time => {
          start ??= time;
          const elapsed = time - start;
          if (elapsed >= TIMING.duration) { cancel(); return; }
          const state = paint(elapsed, reduced);
          // One cue per opening. A delayed frame never dumps missed laughs.
          if (state.opening >= 0 && !played.has(state.opening) && (!reduced || !played.size)) {
            played.add(state.opening);
            playSound?.('black_cloud_laugh');
          }
          frame = requestAnimationFrame(tick);
        };
        frame = requestAnimationFrame(tick);
      });
    }
    return {
      async reveal(session, incident) {
        if (!incident || !TITLES[incident.id]) return;
        const key = `${session}:${incident.id}`;
        if (seen.has(key)) return;
        seen.add(key);
        if (!incident.resolved) await play(incident);
      },
      restore(session, incident) { cancel(); if (incident) seen.add(`${session}:${incident.id}`); },
      reset() { cancel(); seen.clear(); },
      play,
      // Focused preview uses the exact production art and pose calculation.
      showFrame(elapsed, incident = { id: 'road_blocked' }) {
        cancel(); mount().hidden = false;
        paint(elapsed);
      },
      cancel() { cancel(); if (overlay) overlay.hidden = true; },
    };
  }
  window.BlackCloud = Object.freeze({ create, TIMING, frameAt });
})();
