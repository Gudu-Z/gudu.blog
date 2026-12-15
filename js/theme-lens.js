/* A single front, measured in stage CSS pixels, drives the background,
   the two star fields, the title and the black hole on the scene's clock. */
(() => {
  'use strict';
  const stage = document.querySelector('#hero-stage');
  const sphere = stage?.querySelector('.black-hole-switch');
  const header = document.querySelector('.header-theme[data-theme-toggle]');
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
  // Invert the radius easing once per visible surface. This gives glass
  // the same response time near the hole and at the far edges of the sky.
  function surfaces(camera, rect, near, travel) {
    const parts = [];
    const vertical = document.documentElement.classList.contains('has-vertical-chapters');
    const arrival = distance => {
      const fraction = Math.max(0, Math.min(1, (distance - near) / travel));
      return 0.075 + 0.925 * (0.5 - Math.sin(Math.asin(1 - 2 * fraction) / 3));
    };
    // The phone's bottom fade is a body pseudo-element, separate from the
    // toolbar and the vertical ruler. Change only its own background.
    if (vertical) {
      const bottom = Math.hypot(rect.left + rect.width / 2 - camera.x, rect.top + rect.height - camera.y);
      parts.push({ element: document.body, center: Math.min(0.91, arrival(bottom)), span: 0.09, edge: true });
    }
    const tools = vertical ? '.site-header' : '.site-header > .site-brand, .catalog-back, .header-tools > *';
    for (const element of document.querySelectorAll(
      tools + ', .chapter-panel, ' +
      '.category-heading, .journal-heading-part, .connection-heading, .connection-footnote, ' +
      '.site-footer > *, .chapter-progress-track, .chapter-progress-links a'
    )) {
      const panel = element.classList.contains('chapter-panel');
      const anchor = panel ? element : element.querySelector('h2, .chapter-station-title') || element;
      const bounds = anchor.getBoundingClientRect();
      const left = Math.max(rect.left, bounds.left), top = Math.max(rect.top, bounds.top);
      const right = Math.min(rect.left + rect.width, bounds.right);
      const bottom = Math.min(rect.top + rect.height, bounds.bottom);
      if (right <= left || bottom <= top) continue;
      // A wide sheet responds to light across its area. Loose type tracks
      // the light at the glyphs rather than the full link's hit area.
      const distance = Math.hypot((left + right) / 2 - camera.x, (top + bottom) / 2 - camera.y,
        panel ? (right - left) * 0.36 : 0, panel ? (bottom - top) * 0.36 : 0);
      const span = panel ? 0.21 : 0.095;
      const center = Math.min(1 - span, Math.max(span, arrival(distance)));
      parts.push({ element, center, span, panel });
    }
    return parts;
  }
  function illuminate(parts, t, destination) {
    for (const part of parts) {
      const { element, center, span, panel } = part;
      const amount = smooth(center - span, center + span, t);
      if (amount === part.amount) continue;
      part.amount = amount;
      const day = destination === 'light' ? amount : 1 - amount;
      element.style.setProperty(part.edge ? '--lens-edge-day' : '--lens-day', (day * 100).toFixed(2) + '%');
      if (part.edge) continue;
      // Shorter ink response avoids leaving grey text on grey glass.
      const ink = smooth(panel ? 0.34 : 0.16, panel ? 0.60 : 0.84, day);
      element.style.setProperty('--lens-ink', (ink * 100).toFixed(2) + '%');
      const tone = ink >= 0.5 ? 'light' : 'dark';
      if (element.dataset.lensTone !== tone) element.dataset.lensTone = tone;
    }
  }
  function clear() {
    for (const { element, edge } of run.parts) {
      if (edge) {
        element.style.removeProperty('--lens-edge-day');
        continue;
      }
      delete element.dataset.lensTone;
      element.style.removeProperty('--lens-day');
      element.style.removeProperty('--lens-ink');
    }
    if (run.chapter) document.documentElement.classList.remove('is-chapter-lens');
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
    const chapter = !!header && button === header;
    if (!chapter && (button !== sphere || sphere.hidden)) return false;
    if (run) {
      // A reversal can land between two scene draws. Retrace from the
      // last displayed palette, without jumping back to the last GPU frame.
      if (run.chapter && run.painted != null) {
        run.last = performance.now();
        run.front.progress = run.painted;
      }
      run.target = target;
      return true;
    }
    const scene = window.SiteBlackHole;
    const camera = chapter ? scene?.lensCamera?.() : scene?.jetCamera();
    if (reduced.matches || document.hidden || !camera || !scene.live() ||
        document.documentElement.dataset.blackHoleStyle === 'ink' ||
        (!chapter && !stage.closest('.intro-complete')) || !CSS.supports('mask-image', 'radial-gradient(black, transparent)')) {
      theme.set(target);
      return true;
    }
    const rect = stage.getBoundingClientRect();
    const x = camera.x - rect.left, y = camera.y - rect.top;
    const near = Math.hypot(Math.max(0, -x, x - rect.width), Math.max(0, -y, y - rect.height));
    const far = Math.hypot(Math.max(x, rect.width - x), Math.max(y, rect.height - y));
    const distance = selector => {
      const box = stage.querySelector(selector).getBoundingClientRect();
      return Math.hypot(box.left + box.width / 2 - camera.x, box.top + box.height * 0.75 - camera.y);
    };
    const opening = target === 'light';
    const scale = camera.scale;
    const width = Math.max(45, scale * 0.19);
    const travel = far - near + width * 0.75;
    run = {
      last: performance.now(), near, travel, target, destination: target,
      chapter, progress: camera.chapterProgress, parts: chapter ? surfaces(camera, rect, near, travel) : [],
      cursor: distance('.title-period'), clock: distance('.clock-dot'),
      front: { kind: 'lens', x, y, scale, opening, progress: 0, day: Number(!opening),
        radius: near, width, pull: 0 },
    };
    if (chapter) {
      illuminate(run.parts, 0, target);
      document.documentElement.classList.add('is-chapter-lens');
    }
    return true;
  }
  function progressAt(now) {
    const dt = Math.min(90, now - run.last) / 880;
    return run.front.progress + (run.destination === run.target ? dt : -dt);
  }
  // The DOM can keep up with the display even when the GPU needs more
  // than one refresh to render the disk. Never advance the scene here.
  function paintPanels() {
    if (!run?.chapter) return;
    run.painted = progressAt(performance.now());
    illuminate(run.parts, run.painted, run.destination);
  }
  function step() {
    const { front, near, travel, destination } = run;
    const now = performance.now();
    const t = front.progress = progressAt(now);
    run.painted = null;
    run.last = now;
    if (t >= 1 || t < 0 || !window.SiteBlackHole.live()) { finish(); return; }
    const { x, y, opening, scale } = front;
    const radius = front.radius = near + travel * smooth(0.075, 1, t);
    illuminate(run.parts, t, destination);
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
  window.addEventListener('site:chapter', event => {
    if (run && event.detail?.progress !== (run.progress ?? 0)) finish();
  });
  window.addEventListener('site:interaction', event => { if (run?.chapter && event.detail?.active) finish(); });
  window.addEventListener('hashchange', finish);
  document.addEventListener('visibilitychange', () => { if (document.hidden) finish(); });
  document.querySelector('#black-hole-canvas').addEventListener('webglcontextlost', finish);
  reduced.addEventListener('change', finish);
  window.addEventListener('resize', finish);
  window.addEventListener('pagehide', finish);
  window.ThemeLens = {
    request, step, paintPanels,
    get target() { return run?.target; },
    get current() { return run?.front; },
  };
  if (header) theme.useSwitcher(window.ThemeLens, header);
})();
