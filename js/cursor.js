(() => {
  'use strict';

  // Four corners open around ordinary controls. On the black hole the ring
  // opens instead, leaving the corners and the point at the mouse.
  // Text fields, the ruler axis and the ruler cursor draw their own pointer
  // (text cursor, landing hairline, triangle), so there the frame only holds them.
  // Touch, pen and coarse pointers keep the system cursor.
  const root = document.documentElement;
  const finePointer = matchMedia('(hover: hover) and (pointer: fine)');
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const editable = 'input:not([type="checkbox"]):not([type="radio"]):not([type="range"]):not([type="button"]):not([type="submit"]):not([type="reset"]), textarea, [contenteditable="true"]';
  const clickable = 'a[href], button:not(:disabled), [role="slider"], [role="button"], summary, label[for]';
  // Panels keep moving briefly after the mouse (HUD parallax, hover transitions),
  // so a locked frame re-reads its target for this long after the last movement.
  const settleTime = 400;
  const scrollRest = 120;
  // A frame that takes the ruler's shape glides into it, its lag shrinking to
  // nothing over this long, before it sticks to the ruler without lag.
  const morphTime = 120;
  const ringOpenTime = 380;
  const ringCloseTime = 260;
  const ringPadding = 11;
  const ringLag = 30;
  // The ring must clear the pressed dot and thick stroke even on release.
  const ringClearance = (3 * 1.1 + 1.5) / 2 + 0.125;
  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

  const layer = document.createElement('div');
  layer.className = 'site-cursor';
  layer.setAttribute('aria-hidden', 'true');
  const [topLeft, topRight, bottomLeft, bottomRight, dot] = ['tl', 'tr', 'bl', 'br', 'dot'].map(name => {
    const part = document.createElement('i');
    part.className = `site-cursor-${name}`;
    layer.append(part);
    return part;
  });
  // Keep translation and rotation on separate elements. Resizing the SVG
  // leaves the stroke width independent of the sphere's diameter.
  const ring = document.createElement('span');
  ring.className = 'site-cursor-ring';
  const svgNS = 'http://www.w3.org/2000/svg';
  const rotor = document.createElementNS(svgNS, 'svg');
  rotor.setAttribute('viewBox', '-1 -1 2 2');
  // Explicit quarter arcs keep the three 30° gaps independent of stroke
  // scaling, even at the smallest diameter.
  for (const angle of [0, 120, 240]) {
    const arc = document.createElementNS(svgNS, 'path');
    arc.setAttribute('d', 'M1 0 A1 1 0 0 1 0 1');
    arc.setAttribute('transform', `rotate(${angle})`);
    rotor.append(arc);
  }
  ring.append(rotor);
  layer.append(ring);
  document.body.append(layer);

  // A single animation keeps its phase across locks. The cursor's own
  // animation loop can sleep once its position and playback rate settle.
  const spin = rotor.animate([{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }],
    { duration: 8000, iterations: Infinity });
  spin.pause();

  const styleValues = new WeakMap();
  let visible = false;
  let x = 0;
  let y = 0;
  let kind = 'point';
  let target = null;
  let box = null;
  let sphere = null;
  let spread = 0;
  let compression = 0;
  let pressPending = false;
  let ringX = 0;
  let ringY = 0;
  let recheck = false;
  let hoverX = NaN;
  let hoverDrop = 0;
  let pressed = false;
  let frame = null;
  let lastMove = 0;
  let scrollTimer = 0;
  let animation = 0;
  let lastFrame = 0;
  let morphStart = -Infinity;

  function setStyle(element, name, value) {
    let values = styleValues.get(element);
    if (!values) { values = new Map(); styleValues.set(element, values); }
    if (values.get(name) === value) return;
    values.set(name, value);
    element.style.setProperty(name, value);
  }

  function place(element, left, top) {
    setStyle(element, 'transform', `translate3d(${Math.round(left)}px, ${Math.round(top)}px, 0)`);
  }

  function classify(element) {
    const node = element?.nodeType === 1 ? element : element?.parentElement || null;
    if (!node) return ['point', null];
    // The header search is one control: its icon, field and clear button share
    // one frame, which also follows the field while it opens.
    const search = node.closest('.header-search');
    if (search) return [node.closest(editable) ? 'field' : 'target', search];
    const field = node.closest(editable);
    if (field) return ['field', field];
    // The track carries the axis line and the landing point of the rail preview.
    // The vertical phone tape has no landing preview; its axis is plain page.
    const rail = node.closest('.chapter-progress-rail');
    if (rail) return document.documentElement.classList.contains('has-vertical-chapters') ? ['point', null] : ['axis', rail.parentElement];
    const link = node.closest(clickable);
    if (!link) return ['point', null];
    if (link.matches('.chapter-progress-marker')) return ['grip', link];
    if (link.matches('.black-hole-switch')) {
      return root.classList.contains('is-intro') ? ['point', null] : ['sphere', link];
    }
    // A ruler station link fills its whole cell, so the frame holds that segment.
    return ['target', link];
  }

  function scrubbing(node) {
    return Boolean(node?.closest('.chapter-progress')?.classList.contains('is-scrubbing'));
  }

  function measure() {
    const rect = target?.isConnected ? target.getBoundingClientRect() : null;
    box = rect && (rect.width || rect.height) ? rect : null;
    if (kind === 'sphere' && box) {
      // The last rendered camera includes parallax. The button also covers
      // the static fallback and has a different size for the ink scene.
      const camera = window.SiteBlackHole?.lensCamera?.();
      sphere = {
        x: camera?.x ?? box.left + box.width / 2,
        y: camera?.y ?? box.top + box.height / 2,
        diameter: Math.min(box.width, box.height) + 2 * ringPadding,
      };
    }
    if (kind !== 'axis' || !target) return;
    // chapters.js writes the settled landing point of a click and clears it from a
    // press until the next move, while its click eases there; the caliper waits on it.
    // On a folded station the mark shows where the fold projects it, a little
    // below the flat axis.
    const landing = parseFloat(target.style.getPropertyValue('--chapter-hover-view-x') || target.style.getPropertyValue('--chapter-hover-x'));
    if (!Number.isFinite(landing)) return;
    hoverX = landing;
    hoverDrop = parseFloat(target.style.getPropertyValue('--chapter-hover-view-y')) || 0;
  }

  function setKind(nextKind, nextTarget) {
    const changed = nextKind !== kind;
    kind = nextKind;
    if (nextTarget !== target || changed) {
      target = nextTarget;
      box = null;
      hoverX = NaN;
      hoverDrop = 0;
      if (target) measure();
    }
    if (!changed) return;
    morphStart = performance.now();
    layer.classList.toggle('is-locked', kind === 'target' || kind === 'sphere');
    layer.classList.toggle('is-field', kind === 'field');
    layer.classList.toggle('is-axis', kind === 'axis');
    layer.classList.toggle('is-grip', kind === 'grip');
    syncSpin();
  }

  function syncSpin() {
    if (visible && !motion.matches && (kind === 'point' || kind === 'target' || kind === 'sphere')) spin.play();
    else spin.pause();
  }

  function drawRing(elapsed) {
    const opening = kind === 'sphere' && !!box;
    const dest = opening ? 1 : 0;
    const previous = spread;
    spread = motion.matches ? dest
      : clamp(spread + (opening ? elapsed / ringOpenTime : -elapsed / ringCloseTime), 0, 1);
    // Reverse from the current size and speed even on a quick boundary crossing.
    const t = spread * spread * (3 - 2 * spread);
    if (previous !== spread) spin.updatePlaybackRate(1 - 0.9 * t);

    // The dot is pixel-aligned. Let the ring trail it independently of
    // the corners, which can be far behind or still closing over a link.
    const dotX = Math.round(x);
    const dotY = Math.round(y);
    let dx = 0;
    let dy = 0;
    // Even a tap between two frames gets one short contraction. Keep it
    // independent of the sphere animation so the spin and lock never restart.
    const tightening = pressed || pressPending;
    compression = motion.matches ? Number(pressed)
      : clamp(compression + (tightening ? elapsed / 65 : -elapsed / 110), 0, 1);
    if (compression === 1 || motion.matches) pressPending = false;
    const squeeze = compression * compression * (3 - 2 * compression);
    let diameter = 8 - 2 * squeeze;
    if (t > 0) {
      dx = (sphere.x - dotX) * t;
      dy = (sphere.y - dotY) * t;
      diameter += (sphere.diameter - 6 * squeeze - diameter) * t;
    } else if (kind === 'point' && !motion.matches) {
      const lag = Math.exp(-elapsed / ringLag);
      dx = (ringX - dotX) * lag;
      dy = (ringY - dotY) * lag;
    }
    // Bound the radial offset even on diagonal flicks and while retracting.
    // A sphere lock still follows the camera during a captured press.
    const distance = Math.hypot(dx, dy);
    const maxOffset = Math.max(0, diameter / 2 - ringClearance);
    const scale = opening ? 1 : distance < 0.02 ? 0 : Math.min(1, maxOffset / distance);
    ringX = dotX + dx * scale;
    ringY = dotY + dy * scale;
    setStyle(ring, 'transform', `translate3d(${ringX.toFixed(2)}px, ${ringY.toFixed(2)}px, 0)`);
    setStyle(ring, 'width', `${diameter.toFixed(2)}px`);
    return spread !== dest || compression !== Number(pressed) || (!opening && scale > 0);
  }

  function goal() {
    const inset = pressed ? 3 : 0;
    if (box && kind === 'axis') {
      // A narrow caliper around the ruler's own landing hairline (13px tall).
      const center = Number.isFinite(hoverX) ? box.left + hoverX : x;
      const axis = box.top + box.height / 2 + hoverDrop;
      return { l: center - 5, t: axis - 10 + inset, r: center + 5, b: axis + 10 - inset, arm: 4 };
    }
    if (box && kind === 'grip') {
      // The ruler cursor's triangle overhangs its 2px stem by 4.5px and rises 4.5px above it.
      return { l: box.left - 8.5 + inset, t: box.top - 8.5 + inset, r: box.right + 8.5 - inset, b: box.bottom + 4 - inset, arm: 5 };
    }
    if (box && (kind === 'target' || kind === 'field')) {
      const pad = 5 - inset;
      return { l: box.left - pad, t: box.top - pad, r: box.right + pad, b: box.bottom + pad, arm: clamp(Math.min(box.width, box.height) * 0.18, 6, 12) };
    }
    const half = 9 - inset;
    return { l: x - half, t: y - half, r: x + half, b: y + half, arm: 5 };
  }

  function schedule() {
    if (!animation && visible) animation = requestAnimationFrame(draw);
  }

  // The sphere can move or disappear under a stationary mouse. Recheck
  // once on the next frame after the scene has applied its new geometry.
  function recheckSphere() {
    if (!visible || pressed || (kind !== 'sphere' && kind !== 'point')) return;
    recheck = true;
    schedule();
  }

  function draw(now) {
    animation = 0;
    if (!visible) return;
    if (recheck) {
      recheck = false;
      if (!pressed) {
        setKind(...classify(document.elementFromPoint(x, y)));
        lastMove = now;
      }
    }
    const elapsed = lastFrame ? Math.min(64, now - lastFrame) : 16;
    lastFrame = now;
    // chapters.js moves a dragged ruler cursor in its own frames after the pointer
    // event, so a held grip keeps reading it until the drag ends.
    const dragging = kind === 'grip' && scrubbing(target);
    const refreshing = kind !== 'point' && (dragging || now - lastMove < settleTime);
    if (refreshing) measure();
    const next = goal();
    // The frame trails the point slightly and opens onto targets a little slower.
    // On the ruler it glides into its caliper or grip, then sticks to the
    // hairline and the dragged cursor without lag. A frame that appears does so
    // in place, with nothing to glide from.
    const ruler = kind === 'axis' || kind === 'grip';
    if (!frame) morphStart = -Infinity;
    const morph = clamp((now - morphStart) / morphTime, 0, 1);
    const snap = motion.matches || !frame || (ruler && morph === 1);
    const lag = kind === 'point' || kind === 'sphere' ? 50 : ruler ? 36 * (1 - morph) : 80;
    const ease = snap ? 1 : 1 - Math.exp(-elapsed / lag);
    frame ||= { ...next };
    let moving = false;
    for (const side of ['l', 't', 'r', 'b']) {
      const value = frame[side] + (next[side] - frame[side]) * ease;
      const settled = Math.abs(next[side] - value) < 0.05;
      frame[side] = settled ? next[side] : value;
      moving ||= !settled;
    }
    place(topLeft, frame.l, frame.t);
    place(topRight, frame.r, frame.t);
    place(bottomLeft, frame.l, frame.b);
    place(bottomRight, frame.r, frame.b);
    place(dot, x, y);
    setStyle(layer, '--site-cursor-arm', `${Math.round(next.arm)}px`);
    const ringMoving = drawRing(elapsed);
    if (moving || refreshing || ringMoving) schedule();
    else lastFrame = 0;
  }

  function show() {
    if (visible) return;
    visible = true;
    // A frame returning to the window appears in place instead of sliding in.
    frame = null;
    ringX = Math.round(x);
    ringY = Math.round(y);
    lastFrame = 0;
    root.classList.add('has-site-cursor');
    layer.classList.add('is-visible');
    syncSpin();
  }

  function hide() {
    if (!visible) return;
    visible = false;
    recheck = false;
    pressed = false;
    layer.classList.remove('is-pressed');
    spread = 0;
    compression = 0;
    pressPending = false;
    spin.pause();
    spin.updatePlaybackRate(1);
    cancelAnimationFrame(animation);
    animation = 0;
    clearTimeout(scrollTimer);
    scrollTimer = 0;
    layer.classList.remove('is-visible');
  }

  function restoreSystemCursor() {
    hide();
    root.classList.remove('has-site-cursor');
  }

  addEventListener('pointermove', event => {
    // A pen or finger on a hybrid device gets the system cursor back until the mouse returns.
    if (event.pointerType !== 'mouse' || !finePointer.matches) { restoreSystemCursor(); return; }
    x = event.clientX;
    y = event.clientY;
    recheck = false;
    lastMove = performance.now();
    // A press keeps what it started on. A captured ruler press reports the ruler
    // cursor as its target before any drag begins, which would jump the frame to
    // it; the frame takes the cursor only once the ruler is actually dragged.
    if (!pressed) setKind(...classify(event.target));
    else if (kind !== 'grip' && scrubbing(event.target)) setKind('grip', event.target.closest('.chapter-progress-marker'));
    show();
    schedule();
  }, { passive: true });

  addEventListener('pointerdown', event => {
    if (event.pointerType !== 'mouse' || event.button !== 0) return;
    pressed = true;
    pressPending = visible && !motion.matches;
    layer.classList.add('is-pressed');
    schedule();
  }, { passive: true });

  for (const type of ['pointerup', 'pointercancel']) {
    addEventListener(type, () => {
      if (!pressed) return;
      pressed = false;
      if (type === 'pointercancel') pressPending = false;
      layer.classList.remove('is-pressed');
      if (kind === 'sphere') recheckSphere();
      schedule();
    }, { passive: true });
  }

  // The strip and long chapters move under a still mouse. Release the lock while
  // they move and hit-test once they rest, instead of forcing layout every frame.
  addEventListener('scroll', () => {
    if (!visible) return;
    // The header and the ruler stay fixed and keep their lock. Only the ruler
    // cursor travels with the strip, so its grip holds just while it is dragged;
    // dragging and click easing scroll the page continuously.
    // On the vertical phone tape the station names slide with the page.
    const sliding = document.documentElement.classList.contains('has-vertical-chapters') && target?.closest('.chapter-progress-links');
    const fixed = Boolean(target?.closest('.site-header') || (target?.closest('.chapter-progress') && !sliding));
    if (kind !== 'point' && (!fixed || (kind === 'grip' && !scrubbing(target)))) setKind('point', null);
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => {
      scrollTimer = 0;
      // A held press keeps its target; the first move after release reclassifies.
      if (!visible || pressed) return;
      setKind(...classify(document.elementFromPoint(x, y)));
      lastMove = performance.now();
      schedule();
    }, scrollRest);
    schedule();
  }, { capture: true, passive: true });

  // A target can keep moving after the mouse stops (the search box opening, slow
  // frames): when its own transition or an ancestor's ends, read it once more.
  document.addEventListener('transitionend', event => {
    if (!visible || !target || !(event.target === target || event.target.contains?.(target))) return;
    lastMove = performance.now();
    schedule();
  }, true);

  for (const type of ['resize', 'site:theme', 'site:intro-complete']) addEventListener(type, recheckSphere);
  addEventListener('site:chapter', event => {
    if (kind !== 'sphere' || !(event.detail?.progress > 0)) return;
    setKind('point', null);
    schedule();
  });
  document.addEventListener('pointerout', event => { if (!event.relatedTarget) hide(); });
  addEventListener('blur', hide);
  document.addEventListener('visibilitychange', () => { if (document.hidden) hide(); });
  motion.addEventListener('change', () => { syncSpin(); schedule(); });
  finePointer.addEventListener('change', () => { if (!finePointer.matches) restoreSystemCursor(); });
})();
