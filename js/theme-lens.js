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
  // Loose headings and controls follow the sky. Each glass face keeps its
  // original pigment until the lens has cleared the entire viewport.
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
      if (panel) {
        parts.push({ element, panel });
        continue;
      }
      const distance = Math.hypot((left + right) / 2 - camera.x, (top + bottom) / 2 - camera.y);
      const span = 0.095;
      const center = Math.min(1 - span, Math.max(span, arrival(distance)));
      parts.push({ element, center, span, panel });
    }
    return parts;
  }
  function fieldLayer(camera, opening) {
    const layer = document.createElement('div');
    layer.className = opening ? 'field-optics field-day' : 'field-optics field-night';
    layer.hidden = true;
    layer.setAttribute('aria-hidden', 'true');
    layer.style.setProperty('--source-x', camera.x + 'px');
    layer.style.setProperty('--source-y', camera.y + 'px');
    document.body.append(layer);
    return layer;
  }

  // One optical response for the composed page, including the header and
  // ruler. The disk's afterimage and the stars use this same clock in WebGL.
  function expose(t, ms, pigment) {
    const { layer, front, change, recovery } = run;
    const light = front.opening;
    const onset = smooth(0.10, 1, smooth(0.075, 1, t));
    const peak = change * 0.53;
    const shock = smooth(-221, peak, ms);
    const age = Math.max(0, ms - peak);
    const tail = 1 - smooth(change + 0.70 * recovery, change + recovery, ms);
    const decay = tau => Math.exp(-age / tau) * tail;
    const gain = (0.21 * onset + 0.79 * shock) * (0.74 * decay(light ? 136 : 205) + 0.26 * decay(light ? 384 : 530));
    const focus = (0.10 * onset + 0.90 * shock) * decay(light ? 173 : 238);
    const edge = (0.15 * onset + 0.85 * shock) * decay(light ? 318 : 460);
    front.afterimage = (light ? 0.74 : 1) * shock * decay(light ? 174 : 405);
    front.starLoss = focus * 0.75;
    layer.hidden = edge < 0.0005 && gain < 0.0005;
    if (layer.hidden) return;

    const contrast = 1 - (light ? 0.83 - 0.21 * pigment : 0.11) * gain;
    const brightness = light ? 1 + (0.86 - 0.21 * pigment) * gain : 1 - 0.80 * gain;
    const saturation = 1 - (light ? 0.64 : 0.81) * gain;
    const blur = (light ? 3.55 : 2.65) * focus + edge * 0.38;
    layer.style.setProperty('--optics', 'blur(' + blur.toFixed(2) + 'px) saturate(' + saturation.toFixed(4)
      + ') contrast(' + contrast.toFixed(4) + ') brightness(' + brightness.toFixed(4) + ')');
    layer.style.setProperty('--bloom', gain.toFixed(4));
    layer.style.setProperty('--edge', edge.toFixed(4));
    // Central vision recovers first. The light source still follows the hole
    // even when its projected centre falls below the open catalog.
    const core = smooth(29, 29 + (light ? 260 : 370), age);
    const middle = smooth(85, 85 + (light ? 342 : 493), age);
    layer.classList.toggle('field-recovering', core > 0);
    layer.style.setProperty('--core', (1 - core).toFixed(4));
    layer.style.setProperty('--mid', (1 - middle * 0.91).toFixed(4));
  }

  function illuminate(elapsed) {
    const { parts, front, sweep, change } = run;
    const ms = elapsed - sweep;
    const t = Math.min(1, elapsed / sweep);
    const pigment = smooth(8, change, ms);
    expose(t, ms, pigment);
    const alpha = (front.opening ? 0.88 : 0.88 - 0.35 * pigment * front.afterimage).toFixed(4);
    for (const part of parts) {
      const { element, center, span, panel } = part;
      const amount = panel ? pigment : smooth(center - span, center + span, t);
      if (panel && part.alpha !== alpha) {
        element.style.setProperty('--lens-alpha', alpha);
        part.alpha = alpha;
      }
      if (amount === part.amount) continue;
      part.amount = amount;
      const day = front.opening ? amount : 1 - amount;
      element.style.setProperty(part.edge ? '--lens-edge-day' : '--lens-day', (day * 100).toFixed(2) + '%');
      if (part.edge) continue;
      let ink = smooth(0.16, 0.84, day);
      if (panel) {
        // Account for the incoming sky through the glass at the ink crossover.
        const luma = (12 + 222 * day) * 0.88 + (front.opening ? 239 : 11) * 0.12;
        ink = Number(luma >= 117);
        const contrast = 1 - smooth(0, 72, Math.abs(luma - 117));
        element.style.setProperty('--lens-contrast', (contrast * 100).toFixed(2) + '%');
      }
      element.style.setProperty('--lens-ink', (ink * 100).toFixed(2) + '%');
      const tone = ink >= 0.5 ? 'light' : 'dark';
      if (element.dataset.lensTone !== tone) element.dataset.lensTone = tone;
    }
  }
  function clear() {
    run.layer?.remove();
    for (const { element, edge, panel } of run.parts) {
      if (edge) {
        element.style.removeProperty('--lens-edge-day');
        continue;
      }
      delete element.dataset.lensTone;
      element.style.removeProperty('--lens-day');
      element.style.removeProperty('--lens-ink');
      if (panel) {
        element.style.removeProperty('--lens-alpha');
        element.style.removeProperty('--lens-contrast');
      }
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
        run.elapsed = run.painted;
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
    const sweep = chapter ? 740 : 880;
    const change = opening ? 102 : 122;
    const recovery = opening ? 805 : 1060;
    run = {
      last: performance.now(), elapsed: 0, near, travel, target, destination: target,
      sweep, change, recovery, duration: chapter ? sweep + change + recovery : sweep,
      chapter, progress: camera.chapterProgress, parts: chapter ? surfaces(camera, rect, near, travel) : [],
      cursor: distance('.title-period'), clock: distance('.clock-dot'),
      front: { kind: 'lens', x, y, scale, opening, progress: 0, day: Number(!opening),
        radius: near, width, pull: 0 },
    };
    if (chapter) {
      run.layer = fieldLayer(camera, opening);
      illuminate(0);
      document.documentElement.classList.add('is-chapter-lens');
    }
    return true;
  }
  function elapsedAt(now) {
    const forward = run.destination === run.target;
    const dt = now - run.last;
    // Show at least one fully swept frame before changing the glass, even
    // under GPU load. Once the lens rests, recover at display cadence.
    if (forward && run.chapter) {
      if (run.elapsed >= run.sweep) return Math.min(run.duration, run.elapsed + dt);
      return Math.min(run.sweep, run.elapsed + Math.min(90, dt));
    }
    return run.elapsed + (forward ? 1 : -1) * Math.min(90, dt);
  }
  // The DOM can keep up with the display even when the GPU needs more
  // than one refresh to render the disk. Never advance the scene here.
  function paintPanels() {
    if (!run?.chapter) return;
    run.painted = Math.max(0, elapsedAt(performance.now()));
    illuminate(run.painted);
  }
  function step() {
    const { front, near, travel, destination } = run;
    const now = performance.now();
    const elapsed = run.elapsed = elapsedAt(now);
    run.painted = null;
    run.last = now;
    if (elapsed >= run.duration || elapsed < 0 || !window.SiteBlackHole.live()) { finish(); return; }
    const t = front.progress = Math.min(1, elapsed / run.sweep);
    const { x, y, opening, scale } = front;
    const radius = front.radius = near + travel * smooth(0.075, 1, t);
    if (run.chapter) {
      illuminate(elapsed);
      const coverage = smooth(0.12, 0.96, t);
      front.skyDay = opening ? coverage : 1 - coverage;
    }
    const diskCoverage = t === 1 ? 1 : smooth(0.22, 0.92, radius / scale);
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
