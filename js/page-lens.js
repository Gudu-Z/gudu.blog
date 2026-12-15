/* Standalone pages share the chapter sky's centred optical axis.
   Only the sky is refracted. Foreground objects keep their own geometry. */
(() => {
  'use strict';
  if (document.querySelector('#hero-stage')) return;
  const root = document.documentElement;
  const button = document.querySelector('.header-theme[data-theme-toggle]');
  const theme = window.SiteTheme;
  if (!button || !theme) return;

  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const smooth = (a, b, x) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  let active, field;

  // R/G encode a radial vector. Scale and translate this same small texture
  // as the wave travels, keeping pixels away from the front stationary.
  function displacement() {
    if (field) return field;
    const n = 192, canvas = document.createElement('canvas');
    canvas.width = canvas.height = n;
    const context = canvas.getContext('2d');
    if (!context) return null;
    const pixels = context.createImageData(n, n);
    for (let i = 0; i < n * n; i++) {
      const x = ((i % n) + 0.5) * 2 / n - 1;
      const y = (Math.floor(i / n) + 0.5) * 2 / n - 1;
      const r = Math.hypot(x, y);
      const d = (r - 0.72) / 0.092;
      const k = 127.5 * Math.exp(-d * d) / r;
      pixels.data[4 * i] = 127.5 + k * x;
      pixels.data[4 * i + 1] = 127.5 + k * y;
      pixels.data[4 * i + 3] = 255;
    }
    context.putImageData(pixels, 0, 0);
    field = canvas.toDataURL();
    return field;
  }

  function refract(layer, sky) {
    if (!sky || !CSS.supports('filter', 'url(#page-field)')) return null;
    const url = displacement();
    if (!url) return null;
    layer.innerHTML = `<svg width="0" height="0" aria-hidden="true">
      <filter id="page-field" x="0" y="0" width="100%" height="100%" color-interpolation-filters="sRGB">
        <feFlood flood-color="rgb(128,128,0)" result="neutral"/>
        <feImage result="wave"/>
        <feMerge result="field"><feMergeNode in="neutral"/><feMergeNode in="wave"/></feMerge>
        <feDisplacementMap in="SourceGraphic" in2="field" scale="0" xChannelSelector="R" yChannelSelector="G"/>
      </filter>
    </svg>`;
    const image = layer.querySelector('feImage'), warp = layer.querySelector('feDisplacementMap');
    image.setAttribute('href', url);
    const previous = sky.style.filter;
    sky.style.filter = 'url(#page-field)';
    return { image, warp, restore() { sky.style.filter = previous; } };
  }

  function draw(state) {
    const { progress: t, layer, filter, x, y, far, destination } = state;
    const radius = (far + 36) * smooth(0.075, 1, t);
    if (filter) {
      const size = Math.max(1, radius / 0.72);
      const { image, warp } = filter;
      image.setAttribute('x', x - size);
      image.setAttribute('y', y - size);
      image.setAttribute('width', 2 * size);
      image.setAttribute('height', 2 * size);
      const pull = (destination === 'light' ? -1 : 1) * Math.min(19, far * 0.021, radius * 0.046)
        * smooth(0.10, 0.35, t) * (1 - smooth(0.74, 1, t));
      warp.setAttribute('scale', 2 * pull);
    }
    layer.style.setProperty('--radius', radius + 'px');
    layer.style.setProperty('--pulse', Math.sin(Math.PI * t) * smooth(0.055, 0.24, t));
    layer.style.setProperty('--source', smooth(0, 0.105, t) * (1 - smooth(0.20, 0.64, t)));

    // Only invalidate inherited colours during the middle 370 ms. Both
    // directions, including a reversal, sample the same palette curve.
    const day = smooth(0.29, 0.71, destination === 'light' ? t : 1 - t);
    const tone = Math.round(day * 1000) / 10 + '%';
    if (state.tone !== tone) {
      for (const page of state.pages) page.style.setProperty('--lens-day', tone);
      state.tone = tone;
    }
    // Logos, stars and native controls change polarity at the midpoint.
    const next = t < 0.5 ? state.from : destination;
    if (theme.current !== next) {
      state.applying = true;
      theme.set(next, { save: false });
      state.applying = false;
    }
  }

  function finish(state, commit = true) {
    if (!state || state !== active) return;
    active = null;
    cancelAnimationFrame(state.frame);
    state.filter?.restore();
    state.layer.remove();
    for (const page of state.pages) {
      page.classList.remove('is-page-lens');
      page.style.removeProperty('--lens-day');
    }
    if (commit) theme.set(state.target, { save: state.target === state.destination });
  }

  function step(now) {
    const state = active;
    if (!state) return;
    const dt = Math.min(90, Math.max(0, now - state.last)) / 880;
    state.last = now;
    state.progress += state.target === state.destination ? dt : -dt;
    if (state.progress >= 1 || state.progress < 0) return finish(state);
    draw(state);
    if (state === active) state.frame = requestAnimationFrame(step);
  }

  // The editor is opaque and has no sky. Mount a faint source behind
  // the paper, inside the active pane, never in front of the iframe.
  function background() {
    const sky = document.querySelector('.article-sky, .lost-sky');
    if (sky) return { sky, box: sky.getBoundingClientRect(), mount: layer => sky.after(layer) };
    const editor = document.querySelector('.edit-pane');
    const box = editor?.getBoundingClientRect();
    const preview = document.querySelector('#preview');
    const frame = preview?.getBoundingClientRect();
    const doc = frame?.width && frame.height ? preview.contentDocument : null;
    if (doc?.body) {
      const css = 'link[href*="css/page-lens.css"]';
      if (!doc.querySelector(css)) doc.head.append(document.querySelector(css).cloneNode());
    }
    if (box?.width && box.height) return { box, doc, mount: layer => editor.append(layer) };
    if (!doc?.body) return null;
    return { box: frame, doc, mount: layer => doc.body.prepend(layer) };
  }

  function request(target) {
    if (active) {
      active.target = target;
      return;
    }
    if (document.hidden || reduced.matches) return theme.set(target);
    const scene = background();
    if (!scene?.box.width || !scene.box.height) return theme.set(target);
    const x = scene.box.width / 2, y = scene.box.height / 2;
    const layer = document.createElement('div');
    layer.className = 'page-lens';
    layer.setAttribute('aria-hidden', 'true');
    layer.style.setProperty('--origin', x + 'px ' + y + 'px');
    layer.style.setProperty('--size', Math.max(22, Math.min(52, x * 0.11, y * 0.12)) + 'px');
    if (!scene.sky) layer.setAttribute('data-paper', '');
    scene.mount(layer);
    const state = active = {
      layer, x, y, far: Math.hypot(x, y), from: theme.current, destination: target, target,
      pages: scene.doc?.body ? [root, scene.doc.documentElement] : [root],
      filter: refract(layer, scene.sky), progress: 0, last: performance.now(),
    };
    for (const page of state.pages) page.classList.add('is-page-lens');
    draw(state);
    state.frame = requestAnimationFrame(step);
  }

  // Let scrolling, navigation or editing continue on the live page.
  const settle = () => finish(active);
  window.addEventListener('site:theme', () => { if (!active?.applying) finish(active, false); });
  for (const event of ['resize', 'pagehide', 'hashchange', 'wheel', 'touchmove', 'beforeinput']) {
    window.addEventListener(event, settle, { capture: true, passive: true });
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden) settle(); });
  reduced.addEventListener('change', settle);
  theme.useSwitcher({ request, get target() { return active?.target; } }, button);
})();
