/* A single front, measured in stage CSS pixels, drives the background,
   the two star fields, the title and the black hole on the scene's clock. */
(() => {
  'use strict';
  const stage = document.querySelector('#hero-stage');
  const sphere = stage?.querySelector('.black-hole-switch');
  const theme = window.SiteTheme;
  if (!sphere || !theme) return;
  const query = new URLSearchParams(location.search);
  if (query.get('beam') === '3d' || query.has('beamhold') || query.get('jets') === 'slow') return;

  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const smooth = (a, b, x) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  let run = null;
  function clear() {
    run = null;
    delete stage.dataset.transition;
    for (const key of ['--incoming', '--reveal', '--coverage', '--cursor-ink', '--clock-ink']) {
      stage.style.removeProperty(key);
    }
  }
  function finish() {
    if (!run) return;
    const { target } = run;
    clear();
    // A reversal all the way back leaves the visitor's preference alone.
    if (target !== theme.current) theme.set(target);
  }
  function request(target, button) {
    if (button !== sphere || sphere.hidden) return false;
    if (run) {
      run.target = target;
      return true;
    }
    const scene = window.SiteBlackHole;
    const camera = scene?.jetCamera();
    if (reduced.matches || document.hidden || !camera || !scene.live() ||
        document.documentElement.dataset.blackHoleStyle === 'ink' ||
        !stage.closest('.intro-complete') || !CSS.supports('mask-image', 'radial-gradient(black, transparent)')) {
      theme.set(target);
      return true;
    }
    const rect = stage.getBoundingClientRect();
    const x = camera.x - rect.left, y = camera.y - rect.top;
    const far = Math.hypot(Math.max(x, rect.width - x), Math.max(y, rect.height - y));
    const distance = selector => {
      const box = stage.querySelector(selector).getBoundingClientRect();
      return Math.hypot(box.left + box.width / 2 - camera.x, box.top + box.height * 0.75 - camera.y);
    };
    const opening = target === 'light';
    const scale = camera.scale;
    run = {
      last: performance.now(), far, target, destination: target,
      cursor: distance('.title-period'), clock: distance('.clock-dot'),
      front: { kind: 'lens', x, y, scale, opening, progress: 0, day: Number(!opening),
        radius: 0, width: Math.max(45, scale * 0.19), pull: 0 },
    };
    return true;
  }
  function step() {
    const { front, far, destination, target, last } = run;
    const now = performance.now();
    run.last = now;
    const dt = Math.min(90, now - last) / 880;
    const t = front.progress += destination === target ? dt : -dt;
    if (t >= 1 || t < 0 || !window.SiteBlackHole.live()) { finish(); return; }
    const { x, y, opening, scale, width } = front;
    const radius = front.radius = (far + width * 0.75) * smooth(0.075, 1, t);
    const diskCoverage = smooth(0.22, 0.92, radius / scale);
    front.day = opening ? diskCoverage : 1 - diskCoverage;
    front.pull = (opening ? -0.038 : 0.055) * scale * smooth(0.1, 0.35, t) * (1 - smooth(0.74, 1, t));
    const edge = scale * 0.025;
    const ink = distance => (distance < radius) === opening ? '#028cac' : '#f06446';
    stage.dataset.transition = 'lens';
    stage.style.setProperty('--incoming', destination);
    stage.style.setProperty('--coverage', smooth(0.075, 0.14, t));
    stage.style.setProperty('--reveal', 'radial-gradient(circle at ' + x + 'px ' + y + 'px, black ' +
      Math.max(0, radius - edge) + 'px, transparent ' + (radius + edge) + 'px)');
    stage.style.setProperty('--cursor-ink', ink(run.cursor));
    stage.style.setProperty('--clock-ink', ink(run.clock));
  }
  window.addEventListener('site:theme', () => { if (run) clear(); });
  window.addEventListener('site:chapter', event => { if (event.detail?.progress > 0) finish(); });
  document.addEventListener('visibilitychange', () => { if (document.hidden) finish(); });
  document.querySelector('#black-hole-canvas').addEventListener('webglcontextlost', finish);
  reduced.addEventListener('change', finish);
  window.addEventListener('resize', finish);
  window.addEventListener('pagehide', finish);
  window.ThemeLens = {
    request, step,
    get target() { return run?.target; },
    get current() { return run?.front; },
  };
})();
