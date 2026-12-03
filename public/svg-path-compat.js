'use strict';
// Older iOS WebKit animates SVG transforms but ignores CSS path geometry. Keep
// the production CSS cascade and animation clocks, painting geometry through
// the SVG attribute on those renderers instead.
(() => {
  const property = '--ems-svg-path';
  const number = /[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:e[-+]?\d+)?/gi;
  function interpolate(from, to, progress) {
    const a = from.match(number) || [], b = to.match(number) || [];
    if (a.length !== b.length || from.replace(number, '').replace(/\s/g, '') !== to.replace(number, '').replace(/\s/g, '')) return progress < .5 ? from : to;
    let i = 0;
    return to.replace(number, value => String(+a[i] + (+value - +a[i++]) * progress));
  }
  function ease(value, easing = 'linear') {
    const presets = { ease: [.25,.1,.25,1], 'ease-in': [.42,0,1,1], 'ease-out': [0,0,.58,1], 'ease-in-out': [.42,0,.58,1] };
    const curve = presets[easing] || (easing.startsWith('cubic-bezier(') ? easing.match(number).map(Number) : null);
    if (!curve) return value;
    const [x1,y1,x2,y2] = curve, cubic = (t,a,b) => 3*(1-t)**2*t*a + 3*(1-t)*t*t*b + t**3;
    let lo = 0, hi = 1;
    for (let i = 0; i < 24; i++) { const mid = (lo+hi)/2; if (cubic(mid,x1,x2) < value) lo = mid; else hi = mid; }
    return cubic((lo+hi)/2,y1,y2);
  }
  if (typeof module !== 'undefined' && module.exports) { module.exports = { interpolate, ease }; return; }

  function supported() {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    const path = document.createElementNS(svg.namespaceURI, 'path');
    svg.style.cssText = 'position:absolute;width:1px;height:1px;opacity:0;pointer-events:none';
    path.setAttribute('d', 'M0 0H1V1H0Z');
    path.style.d = 'path("M0 0H10V1H0Z")';
    svg.append(path); document.body.append(svg);
    let animation, result = false;
    try {
      animation = path.animate([{ d: 'path("M0 0H10V1H0Z")' }, { d: 'path("M0 0H20V1H0Z")' }], { duration: 1000, fill: 'both' });
      animation.pause(); animation.currentTime = 500;
      result = Math.abs(path.getBBox().width - 15) < .1;
    } catch (_) { /* Unsupported geometry uses the attribute renderer below. */ }
    animation?.cancel(); svg.remove();
    return result;
  }
  let enabled;
  function enable() {
    if (enabled) return enabled;
    enabled = (async () => {
      // Preserve source order, media queries, custom properties and keyframes.
      // Read source text because unsupported declarations are lost from CSSOM.
      const sheets = [...document.querySelectorAll('link[rel="stylesheet"]')];
      const sources = await Promise.all(sheets.map(async link => {
        const response = await fetch(link.href);
        if (!response.ok) throw new Error('Unable to load SVG animation styles: ' + response.status);
        return response.text();
      }));
      const definitions = new Map();
      function collect(rules) {
        for (const rule of rules) {
          if (rule.type === CSSRule.KEYFRAMES_RULE) {
            definitions.set(rule.name, [...rule.cssRules].flatMap(frame => {
              const value = frame.style.getPropertyValue(property);
              return value ? frame.keyText.split(',').map(offset => ({offset:parseFloat(offset)/100, value, easing:frame.style.animationTimingFunction})) : [];
            }).sort((a,b) => a.offset-b.offset));
          } else if (rule.cssRules && (!rule.media || matchMedia(rule.conditionText).matches)) collect(rule.cssRules);
        }
      }
      sheets.forEach((link, i) => {
        const text = sources[i];
        if (!/(?:[;{])\s*d\s*:/.test(text)) return;
        const style = document.createElement('style');
        style.media = link.media;
        style.textContent = ':where(path){' + property + ':initial}\n' + text.replace(/([;{]\s*)d\s*:/g, '$1' + property + ':');
        link.after(style); link.disabled = true;
        collect(style.sheet.cssRules);
      });
      const originals = new WeakMap(), frames = new WeakMap();
      const unwrap = value => value.trim().match(/^path\(\s*(['"])([\s\S]*)\1\s*\)$/)?.[2];
      function paint(path) {
        let record = originals.get(path);
        if (!record) { record = { original: path.getAttribute('d'), painted: null }; originals.set(path, record); }
        if (record.painted !== null && path.getAttribute('d') !== record.painted) record.original = path.getAttribute('d');
        let shape = unwrap(getComputedStyle(path).getPropertyValue(property));
        for (const animation of path.getAnimations()) {
          const progress = animation.effect.getComputedTiming().progress;
          if (progress === null) continue;
          let keys = frames.get(animation);
          if (!keys) {
            const nativeKeys = animation.effect.getKeyframes();
            keys = (definitions.get(animation.animationName) || []).map(key => {
              // Custom properties in keyframes may refer to patient contours.
              path.style.setProperty('--ems-svg-resolve', key.value);
              const value = unwrap(getComputedStyle(path).getPropertyValue('--ems-svg-resolve'));
              path.style.removeProperty('--ems-svg-resolve');
              return { offset: key.offset, easing: key.easing || nativeKeys.find(frame => frame.computedOffset === key.offset)?.easing || 'linear', value };
            });
            frames.set(animation, keys);
          }
          if (!keys.length || keys.some(key => !key.value)) continue;
          const poses = [...keys];
          if (poses[0].offset > 0) poses.unshift({offset:0, value:record.original, easing:'linear'});
          if (poses.at(-1).offset < 1) poses.push({offset:1, value:record.original});
          let left = poses[0], right = poses.at(-1);
          for (let i = 1; i < poses.length; i++) if (progress <= poses[i].offset) { left = poses[i-1]; right = poses[i]; break; }
          const local = right.offset === left.offset ? 1 : Math.max(0, Math.min(1, (progress-left.offset)/(right.offset-left.offset)));
          shape = interpolate(left.value, right.value, ease(local, left.easing));
        }
        const value = shape || record.original;
        if (value !== null && path.getAttribute('d') !== value) path.setAttribute('d', value);
        record.painted = value;
      }
      document.querySelectorAll('svg path').forEach(paint);
      let scheduled = false;
      function tick() {
        scheduled = false;
        const overlays = document.querySelectorAll('[id$="-overlay"].visible');
        overlays.forEach(overlay => overlay.querySelectorAll('path').forEach(paint));
        if (overlays.length) schedule();
      }
      function schedule() { if (!scheduled) { scheduled = true; requestAnimationFrame(tick); } }
      // Path writes do not wake the observer; only scene/profile state does.
      new MutationObserver(schedule).observe(document.body, { subtree: true, attributes: true, attributeFilter: ['class', 'data-airway-profile'], childList: true });
      schedule();
      document.documentElement.dataset.svgPathCompat = 'active';
    })();
    return enabled;
  }
  window.SvgPathCompat = Object.freeze({ enable, ready: supported() ? Promise.resolve() : enable() });
})();
