/* The header launches the same 880 ms wave as the hero. Only the live
   refraction layer is animated. No cloned articles or editor contents. */
(() => {
  'use strict';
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

  function refract(layer) {
    if (!CSS.supports('backdrop-filter', 'url(#page-field)')) return null;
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
    layer.style.backdropFilter = 'url(#page-field)';
    return { image, warp };
  }

  function draw(state) {
    const { progress: t, layer, filter, x, y, far, origin, destination } = state;
    const light = destination === 'light';
    const radius = (far + 36) * smooth(0.075, 1, t);
    let pull = 0;
    if (filter) {
      const size = Math.max(1, radius / 0.72);
      const { image, warp } = filter;
      image.setAttribute('x', x - size);
      image.setAttribute('y', y - size);
      image.setAttribute('width', 2 * size);
      image.setAttribute('height', 2 * size);
      pull = (light ? -1 : 1) * Math.min(19, far * 0.014, radius * 0.046)
        * smooth(0.10, 0.35, t) * (1 - smooth(0.74, 1, t));
      warp.setAttribute('scale', 2 * pull);
    }
    // The backdrop also deflects the color boundary. Compensate at the
    // peak of the field so it stays beneath the warm or cool highlight.
    root.style.setProperty('--lens-clip', 'circle(' + (radius + pull) + 'px at ' + origin + ')');
    const hue = light ? '255 214 151' : '112 163 224';
    const glow = Math.sin(Math.PI * t) * smooth(0.06, 0.18, t);
    layer.style.setProperty('--radius', radius + 'px');
    layer.style.setProperty('--rim', 'rgb(' + hue + ' / ' + 0.77 * glow + ')');
    layer.style.setProperty('--haze', 'rgb(' + hue + ' / ' + 0.22 * glow + ')');
  }

  function finish(state, commit = true) {
    if (!state || state !== active) return;
    active = null;
    cancelAnimationFrame(state.frame);
    state.transition?.skipTransition();
    state.layer.remove();
    root.classList.remove('is-page-lens');
    root.style.removeProperty('--lens-clip');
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
    state.frame = requestAnimationFrame(step);
  }

  function request(target) {
    if (active) {
      active.target = target;
      return;
    }
    if (document.hidden || reduced.matches || !document.startViewTransition) return theme.set(target);
    const { left, top, width, height } = button.getBoundingClientRect();
    const x = left + width / 2, y = top + height / 2;
    const origin = x + 'px ' + y + 'px';
    const far = Math.hypot(Math.max(x, innerWidth - x), Math.max(y, innerHeight - y));
    const layer = document.createElement('div');
    layer.className = 'page-lens';
    layer.setAttribute('aria-hidden', 'true');
    layer.style.setProperty('--origin', origin);
    const state = active = {
      layer, x, y, width, height, far, origin, destination: target, target, progress: 0,
      filter: refract(layer),
    };
    root.classList.add('is-page-lens');
    document.body.append(layer);
    state.transition = document.startViewTransition(() => {
      if (active !== state) return;
      state.applying = true;
      theme.set(target, { save: false });
      state.applying = false;
    });
    state.transition.ready.then(() => {
      if (active !== state) return;
      state.last = performance.now();
      state.frame = requestAnimationFrame(step);
    }, () => finish(state));
    state.transition.finished.then(() => finish(state), () => finish(state));
  }

  // During a view transition Chromium can retarget clicks on the snapshot
  // to <html>. Only the original toggle's hit box should reverse the wave.
  window.addEventListener('click', event => {
    if (!active || event.target !== root) return;
    const { x, y, width, height } = active;
    if (Math.abs(event.clientX - x) <= width / 2 && Math.abs(event.clientY - y) <= height / 2) {
      event.stopImmediatePropagation();
      button.click();
    }
  }, true);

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
