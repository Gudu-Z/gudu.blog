/* The comparison lives on the real hero. No screenshots, extra rendering
   clock, or writes to the visitor's saved theme are needed. */
(() => {
  'use strict';
  const durations = new Map([['lens', 880], ['jets', 1660], ['column', 1020], ['eclipse', 680]]);
  const selected = () => new URLSearchParams(location.search).get('transition');
  if (!durations.has(selected())) return;
  const query = new URLSearchParams(location.search);
  let bending = query.get('bending') !== 'off';
  let slow = query.get('speed') === 'slow';

  const theme = window.SiteTheme;
  const stage = document.querySelector('#hero-stage');
  const sphere = stage.querySelector('.black-hole-switch');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = './css/theme-preview-controls.css?v=20261223-jet-geometry';
  const controls = document.createElement('script');
  controls.src = './js/theme-preview-controls.js?v=20261223-jet-geometry';
  document.head.append(css, controls);

  const smooth = (a, b, x) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  let run = null;
  const style = stage.style;
  const notify = () => stage.dispatchEvent(new CustomEvent('jet:frame'));
  const clear = () => {
    const jets = run?.front.kind === 'jets';
    const letters = run?.letters;
    if (letters) letters.replaceWith(letters.firstChild);
    run = null;
    delete stage.dataset.transition;
    for (const property of ['--incoming', '--reveal', '--coverage', '--cursor-ink', '--clock-ink']) style.removeProperty(property);
    if (jets) notify();
  };
  function finish() {
    if (!run) return;
    const target = run.target;
    clear();
    theme.set(target, { save: false });
  }

  function request(target, button) {
    const kind = selected();
    if (!durations.has(kind) || button !== sphere || sphere.hidden) return false;
    if (run && run.front.kind !== kind) finish();
    if (run) {
      run.target = target;
      if (run.paused) pause(false);
      return true;
    }
    const scene = window.SiteBlackHole;
    const camera = scene?.jetCamera();
    if (reduced.matches || !camera || !scene.live() || document.hidden ||
        document.documentElement.dataset.blackHoleStyle === 'ink' ||
        !stage.closest('.intro-complete')) {
      theme.set(target, { save: false });
      return true;
    }
    const opening = target === 'light';
    run = {
      last: performance.now(), duration: durations.get(kind), target, destination: target, paused: false, dirty: true,
      front: { kind, opening, bending, progress: 0, day: Number(!opening), radius: 0, pull: 0 },
    };
    if (kind === 'jets') {
      // Only the lettering inverts over the rendered jet. Leave the live
      // cursor in place so even a paused comparison keeps its blink phase.
      const text = stage.querySelector('.title-second-content')?.firstChild;
      if (text?.nodeType === 3) {
        run.letters = document.createElement('span');
        run.letters.className = 'jet-title-text';
        text.replaceWith(run.letters);
        run.letters.append(text);
      }
    }
    frameCamera(camera);
    return true;
  }

  function frameCamera(camera) {
    const { front } = run;
    const { kind } = front;
    const rect = stage.getBoundingClientRect();
    const x = camera.x - rect.left, y = camera.y - rect.top;
    const dx = Math.max(x, rect.width - x), dy = Math.max(y, rect.height - y);
    const { scale, roll } = camera;
    const far = kind === 'column' ? dx * Math.abs(Math.cos(roll)) + dy * Math.abs(Math.sin(roll)) : Math.hypot(dx, dy);
    const offset = selector => {
      const box = stage.querySelector(selector).getBoundingClientRect();
      return [box.left + box.width / 2 - camera.x, box.top + box.height * 0.75 - camera.y];
    };
    run.far = far;
    run.distance = camera.distance;
    run.focal = camera.focal;
    if (kind !== 'jets') {
      run.cursor = offset('.title-period');
      run.clock = offset('.clock-dot');
    }
    run.axis = x * Math.cos(roll) + (rect.height - y) * Math.sin(roll);
    Object.assign(front, { x, y, roll, scale, inclination: camera.inclination, width: Math.max(45, scale * 0.19) });
  }

  function pause(value) {
    if (run?.front.kind !== 'jets' || run.paused === value) return;
    run.paused = value;
    run.last = performance.now();
    notify();
  }
  function seek(progress) {
    if (selected() !== 'jets' || !Number.isFinite(progress)) return;
    if (!run) request(theme.current === 'dark' ? 'light' : 'dark', sphere);
    if (!run) return;
    run.paused = true;
    run.front.progress = Math.min(1, Math.max(0, progress));
    run.dirty = true;
    notify();
  }

  // t is local to this switch. A repeated click retraces the current motion
  // without changing the wave's polarity or starting a second animation.
  function step() {
    if (!run || (run.paused && !run.dirty)) return;
    const { front, far, destination, target, duration, last } = run;
    const now = performance.now();
    run.last = now;
    const dt = run.paused ? 0 : Math.min(90, now - last) / (duration * (slow ? 3 : 1));
    const t = front.progress += destination === target ? dt : -dt;
    if ((!run.paused && (t >= 1 || t < 0)) || !window.SiteBlackHole.live()) { finish(); return; }
    run.dirty = false;
    front.bending = bending;
    const { x, y, roll, opening, kind, scale, width } = front;
    const phase = kind === 'jets' || opening ? t : 1 - t;
    let reveal, coverage = 1, isLight;
    if (kind === 'lens') {
      const sweep = smooth(0.075, 1, t);
      const radius = front.radius = (far + width * 0.75) * sweep;
      const diskCoverage = smooth(0.22, 0.92, radius / scale);
      front.day = opening ? diskCoverage : 1 - diskCoverage;
      front.pull = (opening ? -0.038 : 0.055) * scale * smooth(0.1, 0.35, t) * (1 - smooth(0.74, 1, t));
      const edge = scale * 0.025;
      reveal = 'radial-gradient(circle at ' + x + 'px ' + y + 'px, black ' +
        Math.max(0, radius - edge) + 'px, transparent ' + (radius + edge) + 'px)';
      coverage = smooth(0.075, 0.14, t);
      isLight = ([dx, dy]) => (Math.hypot(dx, dy) < radius) === opening;
    } else if (kind === 'jets') {
      // Distances in the disk's world units. Grow to the outermost
      // sight line without enclosing the observer as the cone opens.
      const { distance, focal } = run;
      const corner = far / scale;
      const impact = distance * corner / Math.hypot(focal, corner);
      const extent = Math.min(distance - 0.01, Math.max(16, impact + 1.6));
      front.reach = extent * smooth(0.202, 0.389, phase);
      // The pressure front starts at the nozzle. Distant cross sections
      // follow about 120 ms later and catch up as the sweep closes.
      front.nozzle = 0.62 * smooth(0.205, 0.264, phase);
      coverage = smooth(0.389, 0.92, phase);
      front.physical = Math.PI * 0.5 * coverage;
      const outer = Math.PI * 0.5 * smooth(0.463, 0.955, phase);
      // B is the geometric control. Its pulse travels along a straight
      // generator, without changing the opening angle at different heights.
      front.lag = bending ? Math.tan(front.physical - outer) : 0;
      const lit = smooth(0.53, 0.95, phase);
      front.day = opening ? lit : 1 - lit;
      // The renderer supplies the entire background.
      reveal = 'none';
    } else if (kind === 'column') {
      const spread = smooth(0.30, 1, phase);
      const radius = front.radius = (far + scale * 0.12) * spread;
      front.day = smooth(0, 1.12, radius / scale);
      const center = run.axis;
      const edge = 0.055 * scale;
      reveal = 'linear-gradient(' + (Math.PI / 2 - roll) + 'rad, transparent ' +
        (center - radius - edge) + 'px, black ' + (center - radius) + 'px, black ' +
        (center + radius) + 'px, transparent ' + (center + radius + edge) + 'px)';
      coverage = smooth(0.30, 0.39, phase);
      isLight = ([dx, dy]) => Math.abs(dx * Math.cos(roll) - dy * Math.sin(roll)) < radius;
    } else {
      // A broad penumbra slips across the orbit while the bead follows
      // the actual shadow. Keep the two sides legible throughout totality.
      front.day = smooth(0.15, 0.96, phase);
      const radius = front.radius = 2.4 * far;
      const edge = front.width = Math.min(0.28 * scale, far * 0.20);
      const shift = front.shift = (1 - 2 * front.day) * (far + edge + 0.32 * scale) - radius;
      reveal = 'radial-gradient(circle at ' + (x + shift) + 'px ' + (y - scale * 0.3) + 'px, transparent ' +
        (radius - edge) + 'px, black ' + (radius + edge) + 'px)';
      isLight = ([dx, dy]) => Math.hypot(dx - shift, dy + scale * 0.3) > radius;
    }
    front.coverage = coverage;
    stage.dataset.transition = kind;
    style.setProperty('--incoming', kind === 'lens' || kind === 'jets' ? destination : 'light');
    style.setProperty('--coverage', kind === 'jets' ? 0 : coverage);
    style.setProperty('--reveal', reveal);
    if (kind === 'jets') notify();
    else {
      style.setProperty('--cursor-ink', isLight(run.cursor) ? '#028cac' : '#f06446');
      style.setProperty('--clock-ink', isLight(run.clock) ? '#028cac' : '#f06446');
    }
  }

  // The global theme is applied only after the last frame. Cancel the
  // local clip if another tab or navigation replaces the underlying scene.
  window.addEventListener('site:theme', () => { if (run) clear(); });
  window.addEventListener('site:chapter', event => { if (event.detail?.progress > 0) finish(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden && !run?.paused) finish(); });
  document.querySelector('#black-hole-canvas').addEventListener('webglcontextlost', finish);
  reduced.addEventListener('change', finish);
  window.addEventListener('resize', () => { if (!run?.paused) finish(); });
  window.addEventListener('pagehide', finish);
  window.ThemePreview = {
    request, step, seek, pause,
    reframe() {
      // Wait for the renderer's resize observer to update the crop.
      if (!run?.paused) return;
      const camera = window.SiteBlackHole?.jetCamera();
      if (!camera) { finish(); return; }
      frameCamera(camera);
      run.dirty = true;
    },
    setBending(value) {
      bending = Boolean(value);
      if (run?.front.kind === 'jets' && run.front.bending !== bending) run.dirty = true;
    },
    setSlow(value) { slow = Boolean(value); },
    get paused() { return Boolean(run?.paused); },
    get dirty() { return Boolean(run?.dirty); },
    get target() { return run?.target; },
    get current() { return run?.front; },
  };
  if (selected() === 'jets' && query.has('at') && !reduced.matches) {
    const until = performance.now() + 20000;
    requestAnimationFrame(function showFrame() {
      if (run || performance.now() > until || (location.hash && location.hash !== '#home')) return;
      if (!sphere.hidden && stage.closest('.intro-complete') && window.SiteBlackHole?.live()) {
        seek(Number(query.get('at')));
      } else requestAnimationFrame(showFrame);
    });
  }
})();
