(() => {
  'use strict';

  const root = document.documentElement;
  const hero = document.querySelector('.hero');
  const stage = document.querySelector('#hero-stage');
  const runway = document.querySelector('#chapter-scroll');
  const viewport = document.querySelector('#chapter-viewport');
  const track = document.querySelector('#chapter-track');
  const chapters = [...document.querySelectorAll('.chapter-section')];
  if (!hero || !stage || !runway || !viewport || !track || !chapters.length) return;

  const sections = [hero, ...chapters];
  const header = document.querySelector('.site-header');
  const progressNav = document.querySelector('.chapter-progress');
  const progressTrack = document.querySelector('.chapter-progress-track');
  const progressRail = document.querySelector('.chapter-progress-rail');
  const progressResponse = document.querySelector('.chapter-progress-response');
  const progressScan = document.querySelector('.chapter-progress-scan');
  const progressMarker = document.querySelector('.chapter-progress-marker');
  const links = [...document.querySelectorAll('[data-chapter-link]')];
  // Each station's quarter of the ruler carries its ticks as marks under a
  // lens (js/ruler-lens.js): ticks per station as css/chapters.css cuts them.
  const scaleCells = [...document.querySelectorAll('.chapter-progress-scales > span')];
  const rulerLens = window.RulerLens && scaleCells.length ? window.RulerLens.create(scaleCells, {
    axis: 'x',
    kind: (j, count) => (j === 0 || j === count / 2 ? 'major' : j % (count / 4) === 0 ? 'mid' : ''),
  }) : null;
  // The widths at which css/chapters.css cuts the ruler finer.
  const ticksPerStation = () => (window.innerWidth >= 2400 ? 32 : window.innerWidth >= 1728 ? 24 : 16);
  const heroText = [...stage.querySelectorAll('.hero-heading')];
  const motion = matchMedia('(prefers-reduced-motion: reduce)');
  const mouseMotion = matchMedia('(hover: hover) and (pointer: fine)');
  let positions = [];
  let panelBounds = [];
  let chapterStops = [];
  let entry = 0;
  let travel = 0;
  let maximum = 0;
  let progressTrackLeft = 0;
  let progressTrackWidth = 0;
  let targetY = 0;
  let smoothY = 0;
  let frame = 0;
  let updateFrame = 0;
  let updatePending = false;
  let pointerTime = 0;
  let pointerPressed = false;
  let pointerInside = false;
  let pointerNavX = 0;
  let pointerNavY = 0;
  const pointerLayer = { x: 0, y: 0, targetX: 0, targetY: 0 };
  let viewYaw = '0.000deg', viewPitch = '0.000deg';
  let lastFrame = 0;
  let active = true;
  let initialized = false;
  let transition = null;
  let lastWheel = -Infinity;
  let entryGesture = false;
  let touch = null;
  let lastProgress = -1;
  let transitionPhase = 0;
  let entranceGlow = 0;
  let lastEntranceGlow = -1;
  let currentIndex = -1;
  let measuring = false;
  let lastIndicatorX = null;
  let movingTimer = 0;
  let arrivalTimer = 0;
  let arrivingLink = null;
  let departingLink = null;
  let idleTimer = 0;
  let lastIdleActivity = performance.now();
  let touching = false;
  let suspendedPosition = null;
  let pendingHash = false;
  let settingScroll = false;
  let renderedScroll = null;
  let interactionKind = null;
  let scrub = null;
  let scrubFrame = 0;
  let railSeek = null;
  let railTarget = null;
  let railHoverX = null;
  // Places along the flat ruler, in pixels, for the lens and its probe.
  let hoverOffset = null;
  let cursorOffset = null;
  let keyboardCursor = false;
  let lastSliderValue = null;
  let lastRevealX = null;
  let lastRevealTime = 0;
  const revealGroups = chapters.map(chapter => ({
    chapter,
    lastScroll: null,
    scrollLimit: 0,
    units: [...chapter.querySelectorAll('.chapter-panel, [data-depth-owner]')]
      .filter(element => element.classList.contains('chapter-panel') || !element.closest('.chapter-panel'))
      .map(element => ({ element, isPanel: element.classList.contains('chapter-panel'), hasParallax: element.classList.contains('chapter-panel') && ['series', 'journal', 'archive'].includes(chapter.id), phase: 'preview', seen: false, exitMinimum: null, exitAxis: 'x', bounds: null, calibrationReady: false, calibrated: false })),
  }));
  const groupsByChapter = new Map(revealGroups.map(group => [group.chapter, group]));
  const revealUnits = revealGroups.flatMap(group => group.units);
  // Outside labels share the spatial plane of the surface they describe;
  // their visibility and text-reveal timing still remain independent.
  const unitsByElement = new Map(revealUnits.map(unit => [unit.element, unit]));
  for (const unit of revealUnits) {
    if (unit.isPanel) unit.lights = unit.element.querySelectorAll('.chapter-panel-light');
    const ownerId = unit.element.dataset.depthOwner;
    const owner = ownerId ? unitsByElement.get(document.getElementById(ownerId)) : null;
    const compactOwnerId = unit.element.dataset.depthOwnerCompact;
    const compactOwner = compactOwnerId ? unitsByElement.get(document.getElementById(compactOwnerId)) : null;
    unit.wideDepthOwner = !unit.isPanel && owner?.isPanel ? owner : unit;
    unit.compactDepthOwner = !unit.isPanel && compactOwner?.isPanel ? compactOwner : unit.wideDepthOwner;
    unit.depthOwner = unit.wideDepthOwner;
  }
  const calibratingPanels = new Set();
  let revealViewport = { top: 0, bottom: window.innerHeight };
  const homeStations = links.map(link => ({
    hash: link.hash,
    name: link.querySelector('.chapter-station-title').textContent.trim(),
    code: link.querySelector('.chapter-station-subtitle').textContent.trim(),
  }));
  const catalogStations = [...document.querySelectorAll('[data-category-slug]')].map(column => ({
    hash: `#catalog-${column.dataset.categorySlug}`,
    name: column.querySelector('.category-name').textContent.trim(),
    code: column.querySelector('.category-code').textContent.trim(),
  }));
  const seriesIndex = sections.findIndex(section => section.id === 'series');
  const seriesUnits = groupsByChapter.get(sections[seriesIndex])?.units || [];
  let chapterLabels = homeStations.map(station => station.name);
  let catalogHeld = false;
  let catalogPointerPoses = null;
  let catalogLabels = false;
  let catalogStarts = [];
  const labelAnimations = new Set();
  let markerGlide = null;
  let glideFrame = 0;
  // The catalog station the ruler last lit, or -1 on the home chapters, and
  // the last catalog paint's place, for settleCatalogRuler.
  let catalogLit = -1;
  let catalogPaint = null;
  // Every inline style and inert state the strip writes, so it can hand the
  // page over clean when the vertical phone page takes it (standDown).
  const styleValues = new Map();
  // These are the only leaves with an internal translate in chapters.css.
  // Search can replace the post cards without changing their parent's size.
  const innerLayers = '.series-path-mark, .series-empty-label, .series-reading-index, .eyebrow, '
    + '.empty-orbit, .empty-kicker, .post-number, .post-card-meta, .archive-year > h3, '
    + '.archive-group > h3, .archive-year time, .archive-item time, .archive-empty, .subscribe-note > svg';
  const inertElements = new Set();
  // Phones read the chapters as one vertical page (js/chapters-vertical.js).
  let verticalMode = false;

  const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
  const y = () => window.scrollY || 0;
  // Read the page and every chapter's native scroll before any style write.
  function readScroll() {
    for (const group of revealGroups) group.nativeScroll = group.chapter.scrollTop;
    return y();
  }
  const available = () => active && !document.hidden && !verticalMode;
  const position = () => y() >= entry ? 1 + coordinateAt(y() - entry) : y() / Math.max(entry, 1);
  const blocked = () => root.classList.contains('is-loading') || document.body.dataset.menuOpen === 'true';
  const interactive = target => target?.closest?.('input, textarea, select, button, [contenteditable="true"], [role="slider"]');

  // The ruler has equal chapter cells, but the actual reading stops can have
  // different spacing. Both directions use the same cached center segments.
  // Extrapolate at the ends so dragging from an outer half-cell stays aligned;
  // only the applied scroll position is clamped to the content range.
  function coordinateAt(offset) {
    if (chapterStops.length < 2) return 0;
    let index = 0;
    while (index < chapterStops.length - 2 && offset >= chapterStops[index + 1]) index++;
    return index + (offset - chapterStops[index]) / Math.max(1, chapterStops[index + 1] - chapterStops[index]);
  }

  function offsetAt(coordinate) {
    if (chapterStops.length < 2) return 0;
    const index = clamp(Math.floor(coordinate), 0, chapterStops.length - 2);
    return chapterStops[index] + (coordinate - index) * Math.max(1, chapterStops[index + 1] - chapterStops[index]);
  }

  // Hovering and clicking the axis are drawn to a chapter center like a magnet.
  // Within a fortieth of a cell the mark rests on the center; out to an eighth
  // it eases back to the pointer's own place on a cubic that leaves the center
  // at rest and meets the pointer at its pace, so the mark never jumps, in
  // place or in speed. A click lands where the mark shows.
  const magnetCore = 0.025;
  const magnetReach = 0.125;
  function magnetCoordinate(coordinate) {
    const clamped = clamp(coordinate, 0, chapters.length - 1);
    const station = Math.round(clamped);
    const away = Math.abs(clamped - station);
    if (away >= magnetReach) return clamped;
    if (away <= magnetCore) return station;
    const s = (away - magnetCore) / (magnetReach - magnetCore);
    return station + Math.sign(clamped - station) * s * s * (2 * magnetReach + magnetCore - (magnetReach + magnetCore) * s);
  }

  // A dragged cursor let go within a tenth of a cell of a chapter center
  // glides onto it; anywhere else it stays where it was let go.
  const stationSnap = 0.1;
  function settleCoordinate(coordinate) {
    const clamped = clamp(coordinate, 0, chapters.length - 1);
    const station = Math.round(clamped);
    return Math.abs(clamped - station) <= stationSnap ? station : clamped;
  }

  function setStyle(element, name, value) {
    if (!element) return;
    let values = styleValues.get(element);
    if (!values) { values = new Map(); styleValues.set(element, values); }
    if (values.get(name) === value) return;
    values.set(name, value);
    element.style.setProperty(name, value);
  }

  function setClass(element, name, enabled) {
    if (element && element.classList.contains(name) !== enabled) element.classList.toggle(name, enabled);
  }

  function setInert(element, inert) {
    if (!element) return;
    if (inert) inertElements.add(element);
    if (element.inert !== inert) element.inert = inert;
  }

  function writeHash(index, mode = 'replace') {
    if (catalogHeld) return;
    if (window.location.hash === `#${sections[index].id}`) return;
    const url = new URL(window.location.href);
    url.hash = sections[index].id;
    if (url.href !== window.location.href) {
      window.history[mode === 'push' ? 'pushState' : 'replaceState'](window.history.state, '', url);
    }
  }

  function clearArrival() {
    clearTimeout(arrivalTimer);
    arrivalTimer = 0;
    setClass(arrivingLink, 'is-arriving', false);
    setClass(departingLink, 'is-departing', false);
    arrivingLink = null;
    departingLink = null;
    setClass(progressMarker, 'is-arriving', false);
  }

  function clearProgressFeedback() {
    clearTimeout(movingTimer);
    movingTimer = 0;
    setClass(progressNav, 'is-chapter-moving', false);
    clearArrival();
  }

  function clearIdle() {
    clearTimeout(idleTimer);
    idleTimer = 0;
    setClass(progressNav, 'is-chapter-idle', false);
  }

  function noteIdleActivity() {
    resetPointerParallax();
    lastIdleActivity = performance.now();
    clearIdle();
    for (const unit of calibratingPanels) setClass(unit.element, 'is-chapter-calibrating', false);
    calibratingPanels.clear();
  }

  // knownScroll avoids reading the position again after this task's style writes.
  function canIdle(knownScroll = null) {
    return progressNav && active && initialized && !document.hidden && !motion.matches
      && !blocked() && !frame && !lastFrame && !transition && !railSeek && !scrub && !touching
      && (knownScroll ?? y()) >= entry - 1;
  }

  function scheduleIdle(knownScroll = null) {
    if (!canIdle(knownScroll)) { clearIdle(); return; }
    if (idleTimer || progressNav.classList.contains('is-chapter-idle')) return;
    // Share the existing quiet-period timer. Each surface calibrates once per
    // visit; the ruler still starts its idle decoration after a full second.
    const pendingCalibration = !catalogHeld && revealUnits.some(unit => unit.calibrationReady && !unit.calibrated);
    idleTimer = setTimeout(() => {
      idleTimer = 0;
      const scroll = y();
      if (!canIdle(scroll)) return;
      for (const unit of revealUnits) {
        if (catalogHeld || !unit.calibrationReady || unit.calibrated) continue;
        unit.calibrated = true;
        calibratingPanels.add(unit);
        setClass(unit.element, 'is-chapter-scanning', false);
        setClass(unit.element, 'is-chapter-calibrating', true);
      }
      if (performance.now() - lastIdleActivity >= 1000) setClass(progressNav, 'is-chapter-idle', true);
      else scheduleIdle(scroll);
    }, Math.max(0, (pendingCalibration ? 120 : 1000) - (performance.now() - lastIdleActivity)));
  }

  function emitChapterState(progress = clamp(y() / Math.max(1, entry), 0, 1)) {
    if (progress === lastProgress && entranceGlow === lastEntranceGlow) return;
    lastProgress = progress;
    lastEntranceGlow = entranceGlow;
    window.dispatchEvent(new CustomEvent('site:chapter', { detail: { progress, entranceGlow } }));
  }

  function setInteraction(kind) {
    if (kind === interactionKind) return;
    const previous = interactionKind;
    interactionKind = kind;
    window.dispatchEvent(new CustomEvent('site:interaction', {
      detail: { active: kind !== null, kind: kind || previous },
    }));
  }

  // Phase changes only update state; update() paints them after its layout
  // reads. These root variables restyle every element, so painting them
  // before a scroll or scrollTop read would force that restyle mid-frame.
  function setTransitionPhase(phase, direction, pulseEnabled = false) {
    transitionPhase = phase;
    const pulse = (phase - 0.18) / 0.6;
    entranceGlow = pulseEnabled && direction === 'entering' && pulse > 0 && pulse < 1
      ? Math.sin(Math.PI * pulse) ** 2 : 0;
  }

  function paintTransitionPhase() {
    setStyle(root, '--chapter-transition-phase', transitionPhase.toFixed(4));
    setStyle(root, '--chapter-entrance-glow', entranceGlow.toFixed(5));
  }

  function updateProgressFeedback(x, visible, changed, index, previous) {
    const moved = lastIndicatorX !== null && Math.abs(x - lastIndicatorX) > 0.01;
    lastIndicatorX = x;
    if (!progressNav || !initialized || !visible || motion.matches || document.hidden || transition?.direction) {
      clearProgressFeedback();
      return;
    }
    if (moved) {
      setClass(progressNav, 'is-chapter-moving', true);
      clearTimeout(movingTimer);
      movingTimer = setTimeout(() => {
        movingTimer = 0;
        setClass(progressNav, 'is-chapter-moving', false);
        if (catalogHeld) paintLens();
      }, 140);
    }
    if (changed && index > 0) {
      clearArrival();
      // The light passes through the stem the cursor crossed, in its direction of travel.
      setClass(progressNav, 'is-moving-back', previous > index);
      arrivingLink = links.find(link => link.hash === `#${sections[index].id}`) || null;
      departingLink = previous > 0 ? links.find(link => link.hash === `#${sections[previous].id}`) || null : null;
      setClass(arrivingLink, 'is-arriving', true);
      setClass(departingLink, 'is-departing', true);
      setClass(progressMarker, 'is-arriving', true);
      arrivalTimer = setTimeout(clearArrival, 400);
    }
  }

  function settleRevealMotion() {
    resetPointerParallax(true);
    for (const unit of revealUnits) {
      const { element } = unit;
      setClass(element, 'is-chapter-immediate', true);
      setClass(element, 'is-chapter-scanning', false);
      setUnitDepth(unit, 0);
      if (unit.hasParallax) setInnerParallax(unit, '0.000px');
    }
  }

  function arcEdge(position, radius, flatWidth, limit) {
    const distance = Math.max(0, Math.abs(position) - flatWidth);
    const angle = Math.min(limit, distance / radius);
    // The extension is wholly offscreen. Keep moving outward there instead of
    // wrapping around the cylinder or ever crossing the camera plane.
    const extension = Math.max(0, distance - radius * limit);
    return {
      x: Math.sign(position) * (Math.min(flatWidth, Math.abs(position))
        + radius * Math.sin(angle) + extension * Math.max(0.15, Math.cos(limit))),
      z: radius * (1 - Math.cos(angle)),
    };
  }

  function setUnitDepth(unit, enabled, left = 0, top = 0) {
    const compact = window.innerWidth <= 720;
    const surface = unit.depthOwner.bounds;
    const perspective = Math.max(700, window.innerWidth * 1.1);
    let yaw = 0;
    let depth = 0;
    let shift = 0;
    let span = 1;
    let cameraX = 0;
    let cameraY = 0;
    if (enabled && surface) {
      const center = left + surface.width / 2 - window.innerWidth / 2;
      const radius = window.innerWidth * (compact ? 0.9 : 0.65);
      const flatWidth = window.innerWidth * (compact ? 0.12 : 0.1);
      // Leave enough arc for the far end of even the widest visible face.
      const limit = compact ? 1.4 : 1.85;
      const start = arcEdge(center - surface.width / 2, radius, flatWidth, limit);
      const end = arcEdge(center + surface.width / 2, radius, flatWidth, limit);
      const dx = end.x - start.x;
      const dz = end.z - start.z;
      // A flat face joins two points of one shared arc. Its angle, depth and
      // span therefore agree: wide cards can turn fully without an inner edge
      // shrinking behind the reading plane or crossing a neighbor's edge.
      yaw = -Math.atan2(dz, dx) * 180 / Math.PI;
      depth = (start.z + end.z) / 2;
      shift = (start.x + end.x) / 2 - center;
      span = Math.hypot(dx, dz) / Math.max(1, surface.width);
      cameraX = -center;
      cameraY = (revealViewport.top + revealViewport.bottom) / 2 - (top + surface.height / 2);
    }
    setStyle(unit.element, '--chapter-camera-x', `${cameraX.toFixed(3)}px`);
    setStyle(unit.element, '--chapter-camera-y', `${cameraY.toFixed(3)}px`);
    setStyle(unit.element, '--chapter-perspective', `${perspective.toFixed(3)}px`);
    setStyle(unit.element, '--chapter-depth-origin-x', surface && unit.bounds
      ? `${(surface.left + surface.width / 2 - unit.bounds.left).toFixed(3)}px` : '50%');
    setStyle(unit.element, '--chapter-depth-origin-y', surface && unit.bounds
      ? `${(surface.top + surface.height / 2 - unit.bounds.top).toFixed(3)}px` : '50%');
    setStyle(unit.element, '--chapter-depth-yaw', `${yaw.toFixed(3)}deg`);
    setStyle(unit.element, '--chapter-depth-z', `${depth.toFixed(2)}px`);
    setStyle(unit.element, '--chapter-depth-x', `${shift.toFixed(3)}px`);
    setStyle(unit.element, '--chapter-depth-span', span.toFixed(6));
    unit.depthYaw = yaw;
    unit.depthEnabled = Boolean(enabled && surface);
    setUnitView(unit);
  }

  function setInnerParallax(unit, offset) {
    if (unit.offset === offset && unit.layers) return;
    unit.offset = offset;
    unit.layers ??= unit.element.querySelectorAll(innerLayers);
    for (const layer of unit.layers) setStyle(layer, '--chapter-parallax-x', offset);
  }

  function setUnitView(unit) {
    setStyle(unit.element, '--chapter-view-yaw', viewYaw);
    setStyle(unit.element, '--chapter-view-pitch', viewPitch);
    setUnitLight(unit);
  }

  function setUnitLight(unit) {
    if (!unit.isPanel) return;
    // One fixed upper-left source lights the rotated normal. The same view
    // rotation applies to every face; the opposite edge receives soft shade.
    const yaw = (unit.depthYaw - pointerLayer.x / 8 * 1.5) * Math.PI / 180;
    const pitch = pointerLayer.y / 5 * 0.8 * Math.PI / 180;
    const facing = -0.48 * Math.sin(yaw)
      + 0.36 * Math.sin(pitch) * Math.cos(yaw)
      + 0.8 * Math.cos(pitch) * Math.cos(yaw);
    const left = (unit.depthEnabled ? clamp((facing - 0.45) / 0.45, 0, 1) : 0).toFixed(3);
    const right = (unit.depthEnabled ? clamp((0.82 - facing) / 0.82, 0, 1) : 0).toFixed(3);
    // Only the light's two pseudo-elements need the opacity, including
    // each independent facet when the category panel unfolds.
    for (const light of unit.lights) {
      setStyle(light, '--chapter-light-left', left);
      setStyle(light, '--chapter-light-right', right);
    }
  }

  function updateUnitDepth(unit, left, top, enabled) {
    if (!enabled) { setUnitDepth(unit, 0); return; }
    const card = unit.depthOwner.bounds;
    left += card.left - unit.bounds.left;
    top += card.top - unit.bounds.top;
    // Use cached layout coordinates, never transformed readbacks. The same
    // owner plane also carries headings/footnotes outside the black surface.
    setUnitDepth(unit, true, left, top);
  }

  function measureReveals() {
    // Layout coordinates exclude each card's animated transform. Positioned
    // wrappers can sit between a card and its scrollable chapter.
    for (const group of revealGroups) {
      const { chapter, units } = group;
      for (const unit of units) {
        // The journal intro sits over the sidebar on desktop, but above the
        // main article surface once the two columns stack at the CSS breakpoint.
        unit.depthOwner = window.innerWidth <= 720 ? unit.compactDepthOwner : unit.wideDepthOwner;
        let left = 0;
        let top = 0;
        for (let node = unit.element; node && node !== chapter; node = node.offsetParent) {
          left += node.offsetLeft;
          top += node.offsetTop;
        }
        unit.bounds = { left, top, width: unit.element.offsetWidth, height: unit.element.offsetHeight };
      }
      // Transformed corners can enlarge scrollHeight. Only real content that
      // exceeds the reading height should turn this chapter into a scrollport.
      const bottomPadding = parseFloat(getComputedStyle(chapter).paddingBottom) || 0;
      const contentBottom = Math.max(0, ...units.map(unit => unit.bounds.top + unit.bounds.height));
      group.scrollLimit = Math.max(0, contentBottom + bottomPadding - chapter.clientHeight);
      group.scrollable = group.scrollLimit > 2;
    }
    // Use the actual clipping boundary shared with the header and ruler.
    const inset = getComputedStyle(viewport).clipPath?.match(/^inset\(([^)]+)/)?.[1]
      .split(/\s+/).map(value => parseFloat(value)) || [];
    revealViewport = { top: inset[0] || 0, bottom: viewport.clientHeight - (inset[2] ?? inset[0] ?? 0) };
  }

  function updateReveal(unit, axes, visible, revealVisible, immediate, skipCalibration) {
    const offscreen = axes.x.intersection <= 1 || axes.y.intersection <= 1;
    const canReveal = Object.values(axes).every(axis => axis.intersection >= Math.min(80, axis.span * 0.1));
    const closing = Object.values(axes).some(axis => axis.intersection <= Math.min(24, axis.span * 0.03));
    const outgoingAxis = ['x', 'y'].find(name => axes[name].movement * axes[name].side < 0
      && axes[name].intersection <= Math.min(320, axes[name].span * 0.35));
    const previous = unit.phase;
    let axisName = previous === 'departing' ? unit.exitAxis : outgoingAxis
      || (axes.y.intersection / axes.y.span < axes.x.intersection / axes.x.span ? 'y' : 'x');
    let scan = false;
    if (immediate) {
      unit.phase = motion.matches || (revealVisible && canReveal) ? 'open' : 'preview';
      if (!revealVisible || offscreen) unit.seen = false;
      else if (unit.phase === 'open') unit.seen = true;
    } else if (offscreen) {
      unit.phase = 'preview';
      unit.seen = false;
    } else if (unit.seen && closing) {
      unit.phase = 'closing';
    } else if (previous === 'departing') {
      const axis = axes[unit.exitAxis];
      unit.exitMinimum = Math.min(unit.exitMinimum, axis.intersection);
      const reversal = Math.max(1, Math.min(24, axis.span * 0.1));
      if (canReveal && (axis.intersection >= unit.exitMinimum + reversal
        || axis.intersection >= Math.min(320, axis.span * 0.35) + reversal)) unit.phase = 'open';
    } else if (previous === 'open' && outgoingAxis) {
      unit.phase = 'departing';
      unit.exitAxis = axisName = outgoingAxis;
      unit.exitMinimum = axes[outgoingAxis].intersection;
    } else if (canReveal) {
      unit.phase = 'open';
      scan = !unit.seen;
      unit.seen = true;
    }
    if (unit.phase !== 'departing') unit.exitMinimum = null;

    const { element } = unit;
    setClass(element, 'chapter-reveal-unit', true);
    setClass(element, 'has-chapter-reveal', true);
    if (immediate || offscreen) {
      setClass(element, 'is-chapter-immediate', true);
      setClass(element, 'is-chapter-scanning', false);
    } else if (unit.phase !== previous) {
      setClass(element, 'is-chapter-immediate', false);
    }
    if (scan) setClass(element, 'is-chapter-scanning', true);
    if (unit.phase !== previous || immediate || offscreen) {
      setStyle(element, '--chapter-reveal-direction', String(axes[axisName].side));
    }
    const readable = unit.phase === 'open' || unit.phase === 'departing';
    setClass(element, 'is-chapter-revealed', readable);
    setClass(element, 'is-chapter-departing', unit.phase === 'departing');
    setClass(element, 'is-chapter-closing', unit.phase === 'closing');
    setInert(element, !visible || !readable || offscreen);
    unit.calibrationReady = unit.isPanel && visible && unit.phase === 'open'
      && Object.values(axes).every(axis => axis.intersection >= axis.span * 0.55);
    if (!revealVisible || offscreen) unit.calibrated = false;
    else if (skipCalibration && unit.calibrationReady) unit.calibrated = true;
    if (!unit.calibrationReady || skipCalibration) {
      setClass(element, 'is-chapter-calibrating', false);
      calibratingPanels.delete(unit);
    }
  }

  function updateReveals(x, visible, instant, calibratePanels) {
    const now = performance.now();
    const movement = lastRevealX === null ? 0 : x - lastRevealX;
    const distance = lastRevealX === null ? 0 : Math.abs(coordinateAt(x) - coordinateAt(lastRevealX));
    const fast = distance > 0.55 || (scrub?.dragging && distance > 0.04
      && distance / Math.max(16, now - lastRevealTime) > 0.0025);
    lastRevealX = x;
    lastRevealTime = now;
    const immediate = instant || fast || !initialized || !available() || blocked()
      || motion.matches || Boolean(transition?.direction) || !visible;
    // Prepare the assembled panels before their track slides in. Reveal bounds
    // stay unshifted, while depth follows the actual position on screen.
    const heroPhase = transition?.direction
      ? transition.direction === 'entering' ? transitionPhase : 1 - transitionPhase : null;
    const skipCalibration = !initialized || !available() || blocked() || motion.matches
      || (instant && heroPhase === null && !calibratePanels);
    const revealVisible = visible || heroPhase !== null;
    const depthEnabled = revealVisible && available() && !blocked() && !motion.matches;
    const heroTravel = heroPhase === null ? 1 : clamp((heroPhase - 0.18) / 0.67, 0, 1);
    const heroSlide = motion.matches ? 0 : (window.innerWidth + Math.min(120, window.innerWidth * 0.08))
      * (1 - heroTravel * heroTravel * (3 - 2 * heroTravel));
    const parallaxPosition = coordinateAt(x - heroSlide);
    setStyle(track, '--chapter-entrance-x', `${heroSlide.toFixed(3)}px`);
    setInert(viewport, !visible || heroPhase !== null);

    revealGroups.forEach((group, index) => {
      const { chapter, units } = group;
      const bounds = panelBounds[index];
      const left = bounds.left - x;
      // Offset from this chapter's reading stop, rather than the asymmetric
      // center of each card: all its text rests at the authored layout on arrival.
      // The Hero displacement shares this coordinate, with no extra animation loop.
      const parallaxPhase = clamp(index - parallaxPosition, -1, 1);
      const parallaxX = depthEnabled ? -Math.sin(parallaxPhase * Math.PI / 2) * (window.innerWidth <= 720 ? 5 : 12) : 0;
      const scroll = group.nativeScroll;
      const verticalMovement = group.lastScroll === null ? 0 : scroll - group.lastScroll;
      group.lastScroll = scroll;
      // A hidden card must not make its still-visible siblings inert.
      group.inView = left + bounds.width > -12 && left < window.innerWidth + 12;
      setInert(chapter, !visible || left + bounds.width <= 1 || left >= window.innerWidth - 1);
      for (const unit of units) {
        const card = unit.bounds;
        const cardLeft = left + card.left;
        const cardTop = card.top - scroll;
        // The whole section clips its children. Keep the last projection
        // while it is outside the strip, but always apply mode changes,
        // the Hero's slide and the first frame back inside the margin.
        if (group.inView || heroPhase !== null || unit.depthEnabled !== depthEnabled) {
          updateUnitDepth(unit, cardLeft + heroSlide, cardTop, depthEnabled);
        }
        if (unit.hasParallax) setInnerParallax(unit, `${parallaxX.toFixed(3)}px`);
        updateReveal(unit, {
          x: {
            intersection: Math.max(0, Math.min(window.innerWidth, left + bounds.width, cardLeft + card.width) - Math.max(0, left, cardLeft)),
            span: Math.max(1, Math.min(card.width, window.innerWidth)),
            side: cardLeft + card.width / 2 >= window.innerWidth / 2 ? 1 : -1,
            movement,
          },
          y: {
            intersection: Math.max(0, Math.min(revealViewport.bottom, cardTop + card.height) - Math.max(revealViewport.top, cardTop)),
            span: Math.max(1, Math.min(card.height, revealViewport.bottom - revealViewport.top)),
            side: cardTop + card.height / 2 >= (revealViewport.top + revealViewport.bottom) / 2 ? 1 : -1,
            movement: verticalMovement,
          },
        }, visible, revealVisible, immediate, skipCalibration);
      }
    });
  }

  // Callers that already read the positions in this task (readScroll) pass
  // the page position as knownScroll: reading again after their style writes
  // would force a synchronous restyle of the whole page.
  function update(syncHash = true, instantPanels = false, calibratePanels = false, knownScroll = null) {
    if (!active || !positions.length || catalogHeld) return;
    const scroll = knownScroll ?? readScroll();
    renderedScroll = scroll;
    const progress = clamp(scroll / Math.max(1, entry), 0, 1);
    const x = clamp(scroll - entry, 0, travel);
    const chapterPosition = coordinateAt(x);
    const siteProgress = chapterPosition / Math.max(1, chapters.length - 1);
    const visible = progress > 0.55;
    setStyle(root, '--chapter-progress', progress.toFixed(4));
    paintTransitionPhase();
    // A local transform avoids inheriting a changing custom property through
    // every panel; navigation-only values belong to the small progress subtree.
    setStyle(track, 'transform', `translate3d(${-x.toFixed(3)}px, 0, 0)`);
    setStyle(progressNav, '--chapter-position', chapterPosition.toFixed(5));
    setStyle(progressNav, '--site-progress', siteProgress.toFixed(5));
    const markerOffset = (chapterPosition + 0.5) * progressTrackWidth / chapters.length;
    placeMarker(markerOffset);
    setClass(root, 'is-content', visible);
    // A partly assembled toolbar must not accept Tab focus before docking.
    setInert(header, !visible || Boolean(transition?.direction));
    setInert(progressNav, !visible);
    for (const element of heroText) setInert(element, progress > 0.12);
    // CSS completes the triggered sequences; geometry uses the existing cache.
    updateReveals(x, visible, instantPanels, calibratePanels);
    emitChapterState(progress);
    const index = visible ? Math.min(chapters.length, 1 + Math.round(chapterPosition)) : 0;
    setStyle(progressNav, '--chapter-active-index', String(clamp(index - 1, 0, chapters.length - 1)));
    // The idle scan runs along the current station, folded with it.
    setFold(progressScan, foldAt((clamp(index - 1, 0, chapters.length - 1) + 0.5) * progressTrackWidth / chapters.length));
    const changed = index !== currentIndex;
    const previousIndex = currentIndex;
    const sliderValue = (siteProgress * 100).toFixed(1);
    if (progressMarker && (sliderValue !== lastSliderValue || changed)) {
      lastSliderValue = sliderValue;
      progressMarker.setAttribute('aria-valuenow', sliderValue);
      progressMarker.setAttribute('aria-valuetext', `${chapterLabels[clamp(index - 1, 0, chapters.length - 1)]}，${Math.round(siteProgress * 100)}%`);
    }
    if (changed) {
      currentIndex = index;
      for (const link of links) {
        if (link.hash === `#${sections[index].id}`) link.setAttribute('aria-current', 'location');
        else link.removeAttribute('aria-current');
      }
    }
    updateProgressFeedback(x, visible, changed, index, previousIndex);
    scheduleIdle(scroll);
    if (syncHash && initialized && !transition && (scroll >= entry - 1 || scroll <= 1)) writeHash(index);
  }

  function measure() {
    if (!available() || measuring || catalogHeld) return;
    measuring = true;
    // Read each slot once: a compact chapter must dock at its own center and
    // must not leave an invisible full-width slot between its neighbors.
    panelBounds = chapters.map(chapter => ({ left: chapter.offsetLeft, width: chapter.offsetWidth }));
    const firstCenter = panelBounds[0].left + panelBounds[0].width / 2;
    chapterStops = panelBounds.map(bounds => bounds.left + bounds.width / 2 - firstCenter);
    measureReveals();
    entry = runway.getBoundingClientRect().top + y();
    travel = chapterStops[chapterStops.length - 1];
    // Finish geometry reads before changing the runway height.
    const figure = document.querySelector('#black-hole')?.getBoundingClientRect();
    const scene = stage.getBoundingClientRect();
    const ruler = progressTrack?.getBoundingClientRect();
    // Cache the layout origin, not the ruler's current mouse displacement.
    progressTrackLeft = (ruler?.left || 0) - pointerNavX;
    progressTrackWidth = ruler?.width || 0;
    measureFolds(ruler);
    if (catalogLabels) measureCatalogStarts();
    // A resize across the widths the CSS cuts finer recuts the lens's marks.
    rulerLens?.build(ticksPerStation());
    paintRailHover();
    for (const group of revealGroups) {
      setClass(group.chapter, 'is-chapter-scrollable', group.scrollable);
      clampChapterScroll(group);
    }
    const runwayHeight = `${window.innerHeight + travel}px`;
    if (runway.style.height !== runwayHeight) runway.style.height = runwayHeight;
    positions = [0, ...chapterStops.map(offset => entry + offset)];
    maximum = entry + travel;
    if (figure) {
      setStyle(root, '--fallback-shift-x', `${scene.left + scene.width / 2 - figure.left - figure.width / 2}px`);
      setStyle(root, '--fallback-shift-y', `${scene.top + scene.height / 2 - figure.top - figure.height / 2}px`);
    }
    targetY = clamp(frame ? targetY : y(), 0, maximum);
    measuring = false;
    update(false, true);
  }

  function canPointerParallax() {
    return available() && !catalogHeld && initialized && mouseMotion.matches && window.innerWidth > 720
      && !motion.matches && !blocked() && !frame && !lastFrame && !transition && !railSeek
      && !scrub && !pointerPressed && !pointerEditing() && !touching && !interactionKind && y() >= entry - 1;
  }

  function pointerEditing() {
    return document.activeElement?.matches?.('input, textarea, select, [contenteditable="true"]');
  }

  function paintPointerParallax() {
    const { x, y: vertical } = pointerLayer;
    const moved = x !== 0 || vertical !== 0;
    // Both HUDs share the foreground plane; the content moves less behind them.
    const hudTranslate = moved ? `${x.toFixed(3)}px ${vertical.toFixed(3)}px` : '';
    // Move only three composed layers. Removing an idle inline translate lets
    // the existing CSS Hero entrance retain sole control of the track.
    setStyle(track, 'translate', moved ? `calc(var(--chapter-entrance-x, 0px) + ${(x * 0.75).toFixed(3)}px) ${(vertical * 0.75).toFixed(3)}px` : '');
    setStyle(header, 'translate', hudTranslate);
    pointerNavX = Number(x.toFixed(3));
    pointerNavY = Number(vertical.toFixed(3));
    setStyle(progressNav, 'translate', hudTranslate);
    paintRailHover();
    // These angles sit inside each unit's shared camera projection, before its
    // world position. Outside text therefore stays on its owner's plane.
    viewYaw = `${(-x / 8 * 1.5).toFixed(3)}deg`;
    viewPitch = `${(vertical / 5 * 0.8).toFixed(3)}deg`;
    // Sections clip their contents. Offscreen planes pick up the same view
    // in setUnitDepth before scrolling can bring them back into view.
    for (const group of revealGroups) {
      if (moved && !group.inView) continue;
      for (const unit of group.units) setUnitView(unit);
    }
  }

  function holdPointerParallax() {
    pointerLayer.targetX = pointerLayer.x;
    pointerLayer.targetY = pointerLayer.y;
    pointerTime = 0;
    if (updateFrame && !updatePending) {
      cancelAnimationFrame(updateFrame);
      updateFrame = 0;
    }
  }

  function resetPointerParallax(force = false) {
    // The vertical page has no parallax; nothing may write the strip's layers.
    if (verticalMode) return;
    if (!force && (pointerPressed || scrub || pointerEditing())) { holdPointerParallax(); return; }
    if (force) pointerPressed = false;
    if (!force && !pointerLayer.x && !pointerLayer.y && !pointerLayer.targetX && !pointerLayer.targetY) return;
    pointerLayer.x = pointerLayer.y = pointerLayer.targetX = pointerLayer.targetY = 0;
    holdPointerParallax();
    paintPointerParallax();
  }

  function releasePointerParallax() {
    if (pointerPressed || scrub || pointerEditing()) return;
    pointerLayer.targetX = pointerLayer.targetY = 0;
    if (pointerLayer.x || pointerLayer.y) queueUpdate(true);
  }

  function tickPointerParallax(now) {
    if (pointerPressed || scrub || pointerEditing()) { holdPointerParallax(); return false; }
    const state = pointerLayer;
    if (state.x === state.targetX && state.y === state.targetY) return false;
    if (!canPointerParallax()) { resetPointerParallax(); return false; }
    const elapsed = pointerTime ? clamp(now - pointerTime, 0, 64) : 16;
    pointerTime = now;
    const ease = 1 - Math.exp(-elapsed / 90);
    state.x += (state.targetX - state.x) * ease;
    state.y += (state.targetY - state.y) * ease;
    const settled = Math.max(Math.abs(state.targetX - state.x), Math.abs(state.targetY - state.y)) < 0.015;
    if (settled) { state.x = state.targetX; state.y = state.targetY; pointerTime = 0; }
    paintPointerParallax();
    return !settled;
  }

  function queueUpdate(pointerOnly = false) {
    if (!available()) return;
    if (!pointerOnly) updatePending = true;
    if (!updateFrame) updateFrame = requestAnimationFrame(now => {
      updateFrame = 0;
      if (!available()) { updatePending = false; return; }
      // Pointer-only frames update the shared view and surface light, never re-run
      // navigation or measure layout. Both inputs share this frame and then stop.
      if (updatePending) { updatePending = false; update(); }
      if (tickPointerParallax(now)) queueUpdate(true);
    });
  }

  window.addEventListener('pointermove', event => {
    // A release outside the browser can omit pointerup for ordinary buttons.
    if (pointerPressed && !scrub && event.pointerType === 'mouse' && event.buttons === 0) pointerPressed = false;
    if (pointerPressed || scrub || pointerEditing()) return;
    if (event.pointerType !== 'mouse' || event.isPrimary === false || event.buttons || !canPointerParallax()) {
      resetPointerParallax();
      return;
    }
    pointerInside = true;
    // The same view coordinate applies over panels, empty sky and both HUDs.
    pointerLayer.targetX = clamp(event.clientX / Math.max(1, window.innerWidth) * 2 - 1, -1, 1) * 8;
    pointerLayer.targetY = clamp(event.clientY / Math.max(1, window.innerHeight) * 2 - 1, -1, 1) * 5;
    queueUpdate(true);
  }, { passive: true });
  window.addEventListener('pointerout', event => {
    if (event.relatedTarget == null) { pointerInside = false; releasePointerParallax(); }
  }, { passive: true });
  document.addEventListener('pointerdown', event => {
    if (event.pointerType !== 'mouse') { resetPointerParallax(true); return; }
    if (event.isPrimary === false || event.button !== 0) return;
    pointerPressed = true;
    holdPointerParallax();
  }, { passive: true });
  document.addEventListener('focusin', () => {
    if (pointerPressed || pointerEditing()) holdPointerParallax();
    else resetPointerParallax();
  });
  document.addEventListener('focusout', releasePointerParallax);
  window.addEventListener('pointercancel', () => resetPointerParallax(true), { passive: true });
  window.addEventListener('blur', () => { pointerInside = false; resetPointerParallax(true); });
  mouseMotion.addEventListener('change', () => { finishScrub(); resetPointerParallax(true); });

  function stop({ preserveInteraction = false, knownScroll = null } = {}) {
    finishScrub();
    noteIdleActivity();
    cancelAnimationFrame(frame);
    frame = 0;
    lastFrame = 0;
    railSeek = null;
    transition = null;
    // Read the position before this stop writes any style.
    targetY = knownScroll ?? y();
    smoothY = targetY;
    setStyle(track, '--chapter-entrance-x', '0.000px');
    setInert(viewport, !available() || !root.classList.contains('is-content'));
    for (const name of ['is-chapter-transitioning', 'is-chapter-entering', 'is-chapter-leaving']) setClass(root, name, false);
    setTransitionPhase(0);
    paintTransitionPhase();
    emitChapterState(clamp(targetY / Math.max(1, entry), 0, 1));
    if (!preserveInteraction) setInteraction(null);
  }

  function setScroll(top, instantPanels = false) {
    noteIdleActivity();
    settingScroll = true;
    window.scrollTo({ top, behavior: 'instant' });
    settingScroll = false;
    cancelAnimationFrame(updateFrame);
    updateFrame = 0;
    updatePending = false;
    update(true, instantPanels);
  }

  function applyScrub(drag = scrub) {
    if (!drag || drag !== scrub) return;
    if (!available() || blocked()) { finishScrub(); return; }
    // Use the grabbed point as the origin: the large hit target must not jump
    // the page when pressed away from the tiny visual cursor. Geometry is cached.
    const coordinate = drag.startPosition + (unfold(drag.latestX - pointerNavX) - drag.startFlat) * drag.positionPerPixel;
    if (catalogHeld) { scrubCatalog(coordinate); return; }
    const top = clamp(entry + offsetAt(coordinate), entry, maximum);
    targetY = smoothY = top;
    if (Math.abs(top - y()) > 0.01) {
      setInteraction('content');
      setScroll(top);
    }
  }

  function seekRail(destination) {
    targetY = clamp(destination, entry, maximum);
    smoothY = y();
    if (motion.matches || Math.abs(targetY - smoothY) < 0.6) {
      setScroll(targetY);
      setInteraction(null);
      scheduleIdle();
      return;
    }
    const seek = { from: smoothY, to: targetY, started: performance.now() };
    const duration = 320 + Math.min(210, Math.abs(coordinateAt(seek.to - entry) - coordinateAt(seek.from - entry)) * 70);
    railSeek = seek;
    setInteraction('content');
    function step(now) {
      if (railSeek !== seek) return;
      frame = 0;
      if (!available() || blocked()) { stop(); return; }
      const t = clamp((now - seek.started) / duration, 0, 1);
      // Start and finish at rest; even a distant click has no first-frame leap.
      const eased = t * t * (3 - 2 * t);
      smoothY = t === 1 ? seek.to : seek.from + (seek.to - seek.from) * eased;
      setScroll(smoothY);
      if (t < 1) frame = requestAnimationFrame(step);
      else {
        railSeek = null;
        setInteraction(null);
        scheduleIdle();
      }
    }
    frame = requestAnimationFrame(step);
  }

  function finishScrub({ commit = false } = {}) {
    if (!scrub) return;
    const drag = scrub;
    cancelAnimationFrame(scrubFrame);
    scrubFrame = 0;
    const canCommit = commit && available() && !blocked();
    if (canCommit && drag.dragging) applyScrub(drag);
    scrub = null;
    targetY = smoothY = y();
    setClass(progressNav, 'is-scrubbing', false);
    paintLens();
    if (progressMarker?.hasPointerCapture?.(drag.pointerId)) progressMarker.releasePointerCapture(drag.pointerId);
    // The press only borrowed focus for Escape. Returning it keeps PageDown,
    // Space and the arrows moving the page, unless the slider already had focus.
    if (!drag.keepFocus && document.activeElement === progressMarker) progressMarker.blur();
    noteIdleActivity();
    if (canCommit) {
      if (catalogHeld) {
        if (!drag.dragging) scrubCatalog(drag.startPosition);
        setInteraction(null);
        scheduleIdle();
        return;
      }
      const reached = drag.dragging ? coordinateAt(y() - entry) : drag.startPosition;
      // A click lands where its preview showed; a drag glides onto a center it was let go near.
      const settled = drag.dragging ? settleCoordinate(reached) : magnetCoordinate(reached);
      if (!drag.dragging || settled !== reached) { seekRail(entry + offsetAt(settled)); return; }
    }
    setInteraction(null);
    scheduleIdle();
  }

  progressTrack?.addEventListener('pointerdown', event => {
    if (!progressMarker || !available() || blocked() || scrub || event.isPrimary === false || event.button !== 0
        || transition?.direction || y() < entry - 1 || !travel || !progressTrackWidth) return;
    event.preventDefault();
    // Freeze before stop() and focus() can run: the pressed ruler must stay
    // under the mouse through the entire drag, including the initial sample.
    if (event.pointerType === 'mouse') { pointerPressed = true; holdPointerParallax(); }
    else resetPointerParallax(true);
    stop({ preserveInteraction: true });
    entryGesture = false;
    touch = null;
    // A press replaces the preview; the next mouse move over the axis brings it back.
    clearRailHover();
    const keepFocus = document.activeElement === progressMarker;
    // Programmatic focus can inherit keyboard focus-visible state. Pointer
    // interaction keeps the focus target without drawing its keyboard outline.
    setClass(progressMarker, 'is-pointer-focused', true);
    progressMarker.focus({ preventScroll: true });
    const grabbedMarker = progressMarker.contains(event.target);
    // Rail presses seek between chapter centers; label links still navigate
    // to exact chapter anchors. Keep the outer half-cells within the content.
    const railPosition = (unfold(event.clientX - pointerNavX) - progressTrackLeft) / progressTrackWidth * chapters.length - 0.5;
    // Clamp only when applying the position so a drag starting in an outer
    // half-cell stays aligned with the pointer as it enters the usable range.
    const startPosition = grabbedMarker
      ? catalogHeld ? cursorOffset / progressTrackWidth * chapters.length - 0.5 : coordinateAt(y() - entry)
      : railPosition;
    // On a fold, equal screen steps are unequal steps along the ruler, so a
    // drag follows the pointer's place on the flat ruler.
    scrub = { pointerId: event.pointerId, startX: event.clientX, latestX: event.clientX, startFlat: unfold(event.clientX - pointerNavX), startPosition, positionPerPixel: chapters.length / progressTrackWidth, dragging: grabbedMarker, keepFocus };
    setClass(progressNav, 'is-scrubbing', grabbedMarker);
    progressMarker.setPointerCapture(event.pointerId);
  });
  progressTrack?.addEventListener('click', event => event.preventDefault());

  function setRailTarget(link) {
    if (link === railTarget) return;
    setClass(railTarget, 'is-rail-target', false);
    railTarget = link;
    setClass(railTarget, 'is-rail-target', true);
  }

  // The HUD folds in with the chapters' arc (css/chapters.css): the ruler's
  // outer stations turn towards the reader about the stems next to them, and
  // the header's brand and tools about their inner edges. Every fold is
  // projected from the middle of the screen, like the panels, so the camera
  // is that point seen from each hinge. The HUD's mouse parallax moves the
  // camera with it, so hinges are measured where the HUD rests.
  let hudFold = null;
  // A turned part comes nearer and grows away from the screen's middle, so a
  // tall screen or a short camera (a narrow screen) can lift a far corner off
  // the screen. The design angle eases off just enough to keep that corner on
  // it: `lever` is how far the corner lies from the middle, `room` how far it
  // may move, `reach` how far it lies from the hinge.
  function foldTurn(design, reach, lever, room, perspective) {
    if (![design, reach, lever, room].every(Number.isFinite) || reach <= 0 || lever <= 0) return design;
    const depth = perspective * Math.max(0, room) / (lever + Math.max(0, room));
    return Math.min(design, Math.asin(Math.min(1, depth / reach)) * 180 / Math.PI);
  }
  const offsetWithin = (element, ancestor) => {
    let top = 0;
    for (let node = element; node && node !== ancestor; node = node.offsetParent) top += node.offsetTop;
    return top;
  };
  // Measured from the page, so it holds whether or not a turned ancestor
  // counts as an offset parent.
  const leftWithin = (element, ancestor) => {
    const pageLeft = node => { let left = 0; for (; node; node = node.offsetParent) left += node.offsetLeft; return left; };
    return pageLeft(element) - pageLeft(ancestor);
  };
  // The same nearness spreads each folded HUD away from the middle: the
  // ruler's ends dip and the header's ends rise. Each HUD therefore sits
  // nearer the middle by half of its far end's drift, so on average it stays
  // where it is laid out. The drift is the lever times the far end's
  // magnification m, and shrinks as the HUD moves in: s = (lever - s) m / 2.
  const hudShift = { ruler: 0, header: 0 };
  const settleShift = (lever, magnification) => Number.isFinite(lever * magnification) && lever > 0
    ? lever * magnification / 2 / (1 + magnification / 2) : 0;
  // The same nearness spreads the far ends sideways, past the frame the flat
  // page draws the HUD in. The ruler is therefore laid out narrower at each
  // end by hudInset (css/chapters.css), and the header's ends are pinned back,
  // so every far end shows where it would lie flat.
  let hudInset = 0;
  function measureFolds(ruler) {
    hudFold = null;
    if (!progressNav || !ruler || !progressTrackWidth) return;
    const perspective = Math.max(700, window.innerWidth * 1.1);
    const centerX = window.innerWidth / 2;
    const centerY = window.innerHeight / 2;
    const px = value => `${value.toFixed(2)}px`;
    const radians = degrees => degrees * Math.PI / 180;
    const nearer = (reach, degrees) => perspective / (perspective - reach * Math.sin(radians(degrees))) - 1;
    // Where the far end of a part turned about `hinge` shows: `reach` away,
    // towards `side` (-1 left, 1 right).
    const farEnd = (hinge, reach, side, degrees) => centerX + (hinge + side * reach * Math.cos(radians(degrees)) - centerX) * (1 + nearer(reach, degrees));
    const folding = !motion.matches;
    setStyle(root, '--hud-perspective', px(perspective));
    // The flat ruler's stations, before the inset below.
    const laidLeft = progressTrackLeft - hudInset;
    const laidCell = (progressTrackWidth + 2 * hudInset) / 4;
    // Hinges lie on the top edge of the 1px axis; laidY is where it is laid
    // out, before the shift below.
    const laidY = ruler.top - pointerNavY + hudShift.ruler;
    // The station labels hang lowest; they keep 4px above the screen's bottom.
    const label = links[0]?.querySelector?.('.chapter-station-subtitle');
    const labelBottom = label ? laidY - offsetWithin(progressTrack, progressNav) + offsetWithin(label, progressNav) + label.offsetHeight : NaN;
    const angle = foldTurn(parseFloat(getComputedStyle(progressNav).getPropertyValue('--hud-fold-ruler')) || 0,
      laidCell, labelBottom - centerY, window.innerHeight - 4 - labelBottom, perspective);
    // The ruler stays centred on the screen. A folded cell c ends c(1 + cos θ)
    // from the middle and shows magnified by P / (P - c sin θ); that must come
    // to where the flat ruler ends, 2 c0 from the middle.
    const sine = Math.sin(radians(angle));
    const cell = folding && angle ? 2 * laidCell * perspective / ((1 + Math.cos(radians(angle))) * perspective + 2 * laidCell * sine) : laidCell;
    hudInset = 2 * (laidCell - cell);
    progressTrackLeft = laidLeft + hudInset;
    progressTrackWidth = cell * 4;
    setStyle(progressNav, '--hud-ruler-inset', px(hudInset));
    const left = progressTrackLeft + cell;
    const right = progressTrackLeft + cell * 3;
    hudShift.ruler = folding && angle ? settleShift(laidY - centerY, nearer(cell, angle)) : 0;
    const axisY = laidY - hudShift.ruler;
    setStyle(progressNav, '--hud-ruler-turn', `${angle.toFixed(3)}deg`);
    setStyle(progressNav, '--hud-ruler-lift', px(hudShift.ruler));
    setStyle(progressNav, '--hud-left-x', px(cell));
    setStyle(progressNav, '--hud-right-x', px(cell * 3));
    setStyle(progressNav, '--hud-left-cx', px(centerX - left));
    setStyle(progressNav, '--hud-right-cx', px(centerX - right));
    setStyle(progressNav, '--hud-left-cy', px(centerY - axisY));
    setStyle(progressNav, '--hud-right-cy', px(centerY - axisY));
    const box = header?.getBoundingClientRect?.();
    const brand = header?.querySelector?.('.site-brand');
    const tools = header?.querySelector?.('.header-tools');
    if (box && brand && tools) {
      const headerLeft = box.left - pointerNavX;
      const laidTop = box.top - pointerNavY - hudShift.header;
      // The tools fold about the left edge of what shows of them, the search
      // icon, which stays put while the search field opens to its left. So
      // both header ends fold about what can be seen of them.
      const shown = [tools.querySelector('.header-search-toggle'), ...tools.children].find(element => element?.offsetWidth > 0);
      const toolsHinge = shown ? leftWithin(shown, tools) : 0;
      const reach = part => part === tools ? tools.offsetWidth - toolsHinge : part.offsetWidth;
      // Both header ends turn alike; their outer top corners keep 4px below the screen's top.
      const design = parseFloat(getComputedStyle(header).getPropertyValue('--hud-fold-header')) || 0;
      const turn = part => foldTurn(design, reach(part), centerY - (laidTop + part.offsetTop), laidTop + part.offsetTop - 4, perspective);
      const headerTurn = Math.min(turn(brand), turn(tools));
      // The header follows the end that rises most.
      const lever = part => centerY - (laidTop + part.offsetTop + part.offsetHeight / 2);
      const drift = part => lever(part) * nearer(reach(part), headerTurn);
      const highest = drift(tools) >= drift(brand) ? tools : brand;
      const turning = folding && headerTurn > 0;
      hudShift.header = turning ? settleShift(lever(highest), nearer(reach(highest), headerTurn)) : 0;
      const headerTop = laidTop + hudShift.header;
      const brandLeft = headerLeft + brand.offsetLeft;
      const brandHinge = brandLeft + brand.offsetWidth;
      const toolsRight = headerLeft + tools.offsetLeft + tools.offsetWidth;
      const toolsAt = toolsRight - reach(tools);
      setStyle(header, '--hud-header-turn', `${headerTurn.toFixed(3)}deg`);
      setStyle(header, '--hud-header-drop', px(hudShift.header));
      setStyle(header, '--hud-tools-hinge', px(toolsHinge));
      // Each far end, turned, is moved back onto the frame.
      setStyle(header, '--hud-brand-pin', px(turning ? brandLeft - farEnd(brandHinge, brand.offsetWidth, -1, headerTurn) : 0));
      setStyle(header, '--hud-tools-pin', px(turning ? toolsRight - farEnd(toolsAt, reach(tools), 1, headerTurn) : 0));
      setStyle(header, '--hud-brand-cx', px(centerX - brandHinge));
      setStyle(header, '--hud-brand-cy', px(centerY - (headerTop + brand.offsetTop + brand.offsetHeight / 2)));
      setStyle(header, '--hud-tools-cx', px(centerX - toolsAt));
      setStyle(header, '--hud-tools-cy', px(centerY - (headerTop + tools.offsetTop + tools.offsetHeight / 2)));
    }
    if (angle && folding) hudFold = { angle: radians(angle), perspective, centerX, centerY, axisY, left, right };
  }

  // Which fold a point along the ruler lies on.
  const foldAt = offset => !hudFold ? '' : offset < progressTrackWidth / 4 ? 'left' : offset > progressTrackWidth * 3 / 4 ? 'right' : '';
  const foldedElements = new Set();
  function setFold(element, side) {
    if (!element || (element.getAttribute('data-fold') || '') === side) return;
    if (side) { element.setAttribute('data-fold', side); foldedElements.add(element); } else element.removeAttribute('data-fold');
  }

  // A screen point on a folded station, back to its place on the flat ruler,
  // and the reverse. A point d from the hinge turns d·sin θ towards the reader.
  function unfold(x) {
    if (!hudFold) return x;
    const { angle, perspective: p, centerX, left, right } = hudFold;
    const u = x - centerX;
    if (x < left) return left - p * (left - centerX - u) / (p * Math.cos(angle) - u * Math.sin(angle));
    if (x > right) return right + p * (u - (right - centerX)) / (p * Math.cos(angle) + u * Math.sin(angle));
    return x;
  }
  // Where a point of the flat axis shows: its x, and how far below the flat
  // axis it appears, since the fold brings it nearer than the screen.
  function onFold(x) {
    if (!hudFold || (x >= hudFold.left && x <= hudFold.right)) return { x, drop: 0 };
    const { angle, perspective: p, centerX, centerY, axisY, left, right } = hudFold;
    const d = x < left ? left - x : x - right;
    const hinge = x < left ? left : right;
    const reach = x < left ? -d * Math.cos(angle) : d * Math.cos(angle);
    const scale = p / (p - d * Math.sin(angle));
    return { x: centerX + (hinge - centerX + reach) * scale, drop: (axisY - centerY) * (scale - 1) };
  }

  // Hovering the axis previews where a click lands, drawn towards a nearby
  // chapter center. Parallax frames and remeasurement redraw it, so the mark
  // stays under a still mouse while the ruler moves; geometry stays cached.
  function paintRailHover() {
    if (railHoverX === null || scrub || !progressTrackWidth) return;
    const raw = (unfold(railHoverX - pointerNavX) - progressTrackLeft) / progressTrackWidth * chapters.length - 0.5;
    const coordinate = catalogHeld ? clamp(raw, -0.5, chapters.length - 0.5) : magnetCoordinate(raw);
    const offset = (coordinate + 0.5) * progressTrackWidth / chapters.length;
    setStyle(progressTrack, '--chapter-hover-x', `${offset.toFixed(3)}px`);
    hoverOffset = offset;
    paintLens();
    // Where the mark shows on a folded station, for the focus-frame cursor.
    const view = onFold(progressTrackLeft + offset);
    setStyle(progressTrack, '--chapter-hover-view-x', `${(view.x - progressTrackLeft).toFixed(3)}px`);
    setStyle(progressTrack, '--chapter-hover-view-y', `${view.drop.toFixed(3)}px`);
    setFold(progressRail, foldAt(offset));
    setRailTarget(links[clamp(Math.round(coordinate), 0, links.length - 1)] || null);
  }

  // The lens swells the ticks near the pointer and around the cursor, more
  // while the cursor travels. The probe, a hairline with a readout, shows
  // where a click lands; while the cursor is dragged, or moved from the
  // keyboard, it rides on the cursor instead. It lives in the station it is
  // over, so it folds with that station.
  const rulerProbe = rulerLens ? makeProbe() : null;
  function makeProbe() {
    const probe = document.createElement('b');
    probe.className = 'chapter-progress-probe';
    probe.setAttribute('aria-hidden', 'true');
    probe.innerHTML = '<output><span></span><b></b><span></span></output>';
    return probe;
  }
  function paintLens() {
    if (!rulerLens || verticalMode) return;
    const travelling = Boolean(scrub) || progressNav?.classList.contains('is-chapter-moving');
    rulerLens.paint(scrub ? null : hoverOffset, cursorOffset, travelling || Boolean(markerGlide), progressTrackWidth / chapters.length);
    const at = scrub?.dragging || keyboardCursor ? cursorOffset : hoverOffset;
    if (at === null || !progressTrackWidth) {
      rulerProbe.remove();
      return;
    }
    const cellWidth = progressTrackWidth / chapters.length;
    const cell = clamp(Math.floor(at / cellWidth), 0, chapters.length - 1);
    if (rulerProbe.parentElement !== scaleCells[cell]) scaleCells[cell].append(rulerProbe);
    rulerProbe.style.left = `${((at - cell * cellWidth) / cellWidth * 100).toFixed(3)}%`;
    // The readout counts as the slider does: 0% at the first station's centre.
    const coordinate = clamp(at / cellWidth - 0.5, 0, chapters.length - 1);
    const index = Math.round(coordinate);
    const [number, title, share] = rulerProbe.firstChild.children;
    number.textContent = String(index + 1).padStart(2, '0');
    title.textContent = chapterLabels[index];
    share.textContent = `${Math.round(coordinate / Math.max(1, chapters.length - 1) * 100)}%`;
  }

  function clearRailHover() {
    railHoverX = null;
    hoverOffset = null;
    paintLens();
    setStyle(progressTrack, '--chapter-hover-x', '');
    setStyle(progressTrack, '--chapter-hover-view-x', '');
    setStyle(progressTrack, '--chapter-hover-view-y', '');
    setFold(progressRail, '');
    setRailTarget(null);
  }

  function placeMarker(offset) {
    const value = `${offset.toFixed(3)}px`;
    setStyle(progressMarker, '--chapter-marker-x', value);
    setStyle(progressTrack, '--chapter-marker-x', value);
    cursorOffset = offset;
    setFold(progressMarker, foldAt(offset));
    setFold(progressResponse, foldAt(offset));
    paintLens();
  }

  function measureCatalogStarts() {
    const stationWidth = progressTrackWidth / links.length;
    catalogStarts = links.map(link => {
      const labelWidth = Math.max(...['.chapter-station-title', '.chapter-station-subtitle'].map(selector =>
        link.querySelector(selector).getBoundingClientRect().width));
      return clamp((labelWidth + 12) / stationWidth, 0.25, 0.5);
    });
  }

  function scrubCatalog(coordinate) {
    const station = clamp(Math.floor(coordinate + 0.5), 0, chapters.length - 1);
    const start = catalogStarts[station];
    window.SiteCatalog?.scrub(station, clamp((coordinate - station + 0.5 - start) / (0.9 - start), 0, 1));
  }

  function swapLabel(element, value, delay, duration) {
    if (duration && element.animate) {
      const old = element.cloneNode(true);
      old.setAttribute('aria-hidden', 'true');
      element.parentElement.append(old);
      const leave = old.animate([{ opacity: 1, translate: '0 0' }, { opacity: 0, translate: '0 -6px' }],
        { duration, delay, easing: 'ease-in', fill: 'both' });
      const enter = element.animate([{ opacity: 0, translate: '0 6px' }, { opacity: 1, translate: '0 0' }],
        { duration, delay: delay + duration, easing: 'ease-out', fill: 'backwards' });
      const finish = () => {
        enter.onfinish = null;
        old.remove();
        leave.cancel();
        enter.cancel();
        labelAnimations.delete(finish);
      };
      labelAnimations.add(finish);
      enter.onfinish = finish;
    }
    element.textContent = value;
  }

  // Lands a running glide at its target, or (land = false) leaves the marker
  // where the glide has carried it.
  function finishMarkerGlide(land = true) {
    if (!markerGlide) return;
    const { animation, to } = markerGlide;
    markerGlide = null;
    cancelAnimationFrame(glideFrame);
    animation.onfinish = null;
    animation.cancel();
    if (land) placeMarker(to);
  }

  function finishCatalogRuler() {
    finishMarkerGlide();
    for (const finish of labelAnimations) finish();
  }

  function catalogFraction(index, progress) {
    const start = catalogStarts[index];
    return progress === null ? 0.5 : start + (0.9 - start) * progress;
  }

  // Scroll moves the marker only as far as the board travels, and the marker
  // crosses into the next station with the reading line. A board that comes
  // to rest just as the line takes another category can leave the marker
  // short of that category's station: then it glides in, as after a step.
  function settleCatalogRuler() {
    const stationWidth = progressTrackWidth / chapters.length;
    if (!catalogPaint || catalogLit < 0 || markerGlide || cursorOffset === null || stationWidth <= 1) return;
    if (cursorOffset > catalogLit * stationWidth && cursorOffset < (catalogLit + 1) * stationWidth) return;
    const [index, progress, options] = catalogPaint;
    setCatalogRuler(index, progress, { ...options, duration: 400 });
  }

  function setCatalogRuler(index, progress = null, {
    duration = 0, delay = 0, swap = false, speed = 1, cursorIndex = index, nextProgress = null, between = 0, travel,
  } = {}) {
    if (verticalMode) return;
    const catalog = index >= 0;
    catalogPaint = catalog ? [index, progress, { speed, cursorIndex, nextProgress, between }] : null;
    const stations = catalog ? catalogStations : homeStations;
    const selected = catalog ? index : seriesIndex - 1;
    if (!stations[selected]) return;
    const animate = !motion.matches && !document.hidden;
    if (catalog !== catalogLabels) {
      for (const finish of labelAnimations) finish();
      catalogLabels = catalog;
      chapterLabels = stations.map(station => station.name);
      progressNav?.setAttribute('aria-label', catalog ? '文章目录分类' : '网站章节');
      links.forEach((link, i) => {
        link.href = stations[i].hash;
        const lag = (delay + 40 * i) * speed;
        const time = animate && swap ? 140 * speed : 0;
        swapLabel(link.querySelector('.chapter-station-title'), stations[i].name, lag, time);
        swapLabel(link.querySelector('.chapter-station-subtitle'), stations[i].code, lag, time);
      });
      if (catalog) measureCatalogStarts();
    }
    links.forEach((link, i) => {
      if ((i === selected) === link.hasAttribute('aria-current')) return;
      if (i === selected) link.setAttribute('aria-current', 'location');
      else link.removeAttribute('aria-current');
    });
    // The reading line selects the station independently of the marker's
    // position between the two categories' reading ranges.
    let coordinate = catalog ? cursorIndex + catalogFraction(cursorIndex, progress) : selected + 0.5;
    if (catalog && between > 0 && stations[cursorIndex + 1]) {
      const end = cursorIndex + 1 + catalogFraction(cursorIndex + 1, nextProgress);
      coordinate += (end - coordinate) * clamp(between, 0, 1);
    }
    const stationWidth = progressTrackWidth / chapters.length;
    let offset = coordinate * stationWidth;
    // The marker aims inside the current category's station, a quarter pixel
    // from its edges: heading on toward the next one, it waits at the edge
    // for the reading line, and scroll carries it across with the line.
    const inStation = catalog && stationWidth > 1;
    const low = selected * stationWidth + 0.25, high = (selected + 1) * stationWidth - 0.25;
    if (inStation) offset = clamp(offset, low, high);
    catalogLit = catalog ? selected : -1;
    // Scroll during a glide, as right after a catalog step, moves the glide's
    // target; the marker keeps gliding instead of stopping short of it.
    const retarget = catalog && !duration && travel !== undefined && markerGlide !== null;
    const from = retarget ? markerGlide.to : cursorOffset;
    if (catalog && travel !== undefined && from !== null && stationWidth > 0) {
      // A barely overflowing row can cover its whole reading range in a few
      // pixels. During scroll, let the marker use only this frame's travel.
      offset = clamp(offset, from + Math.min(0, travel), from + Math.max(0, travel));
    }
    if (catalog && stationWidth > 0) coordinate = offset / stationWidth;
    const percent = (catalog ? offset / Math.max(1, progressTrackWidth) : selected / (chapters.length - 1)) * 100;
    setStyle(progressNav, '--chapter-active-index', String(selected));
    setStyle(progressNav, '--chapter-position', (coordinate - 0.5).toFixed(5));
    setStyle(progressNav, '--site-progress', (percent / 100).toFixed(5));
    setFold(progressScan, foldAt((selected + 0.5) * progressTrackWidth / chapters.length));
    const sliderValue = percent.toFixed(1);
    if (lastSliderValue !== sliderValue) progressMarker?.setAttribute('aria-valuenow', sliderValue);
    lastSliderValue = sliderValue;
    const label = `${stations[selected].name}，${Math.round(Number(sliderValue))}%`;
    if (progressMarker?.getAttribute('aria-valuetext') !== label) progressMarker?.setAttribute('aria-valuetext', label);
    if (markerGlide?.to === offset) return;
    const glide = animate && duration && progressMarker?.animate;
    if (retarget) markerGlide.to = offset;
    // A new glide sets out from wherever the running one has carried the
    // marker, as when the catalog steps faster than the marker glides.
    else finishMarkerGlide(!glide);
    if (catalogHeld && offset !== cursorOffset && !duration) {
      lastIdleActivity = performance.now();
      clearIdle();
      updateProgressFeedback(offset, true, false, currentIndex, currentIndex);
      scheduleIdle(renderedScroll);
    }
    if (retarget) return;
    if (!glide || cursorOffset === offset) { placeMarker(offset); return; }
    const start = cursorOffset;
    // The marker changes projection at each hinge. Sample the same timeline for its fold and lens.
    const animation = progressMarker.animate([], { duration: duration * speed, delay: delay * speed, fill: 'both',
      easing: 'cubic-bezier(0.65, 0, 0.35, 1)' });
    const current = markerGlide = { animation, to: offset };
    const paint = () => {
      const progress = animation.effect.getComputedTiming().progress ?? 0;
      placeMarker(start + (current.to - start) * progress);
      glideFrame = requestAnimationFrame(paint);
    };
    animation.onfinish = () => finishMarkerGlide();
    paint();
  }

  function measureCatalogDock() {
    if (verticalMode) {
      window.dispatchEvent(new CustomEvent('site:catalog-layout', { detail: { dock: true } }));
      return;
    }
    const held = catalogHeld;
    catalogHeld = false;
    resetPointerParallax(true);
    goTo(seriesIndex, { historyMode: null, instant: true });
    catalogHeld = held;
    setClass(root, 'has-flat-catalog', true);
    setStyle(track, 'transform', `translateX(${-Math.round(clamp(renderedScroll - entry, 0, travel))}px)`);
  }

  function animateCatalogPose(opening, animate) {
    const chapter = sections[seriesIndex];
    const left = panelBounds[seriesIndex - 1].left - clamp(renderedScroll - entry, 0, travel);
    const top = chapter.scrollTop;
    seriesUnits.forEach((unit, i) => {
      // The chapter can scroll vertically while held. Its cached rest bounds
      // and current scroll reproduce the camera it will have on release.
      if (!opening) updateUnitDepth(unit, left + unit.bounds.left, unit.bounds.top - top, true);
      const arc = { transform: (opening && catalogPointerPoses?.[i]) || 'var(--chapter-plate-transform)' };
      const flat = { transform: 'none' };
      const animation = animate(unit.element, opening ? [arc, flat] : [flat, arc]);
      // At the end of the board motion, release the interpolated matrix so
      // the CSS 'none' applies while the remaining cards are fading in.
      if (opening) animation.effect.updateTiming({ fill: 'backwards' });
    });
    catalogPointerPoses = null;
  }

  window.SiteChapters = {
    get catalogHeld() { return catalogHeld; },
    get catalogStationWidth() { return progressTrackWidth / chapters.length; },
    scrollCatalogChapter(delta) {
      const chapter = scrollableChapter(sections[seriesIndex], Math.sign(delta));
      if (!chapter || !delta) return false;
      chapter.scrollTop = clamp(chapter.scrollTop + delta, 0, groupsByChapter.get(chapter).scrollLimit);
      return true;
    },
    holdCatalog() {
      if (catalogHeld) return;
      if (!verticalMode) {
        // Preserve the image under the pointer as the strip hands its camera
        // to the board; docking clears the track's fractional mouse offset.
        if ((pointerLayer.x || pointerLayer.y) && Math.abs(y() - positions[seriesIndex]) < 1) {
          const shift = `translate(${pointerLayer.x * 0.75}px, ${pointerLayer.y * 0.75}px)`;
          catalogPointerPoses = seriesUnits.map(unit => `${shift} ${getComputedStyle(unit.element).transform}`);
        }
        measureCatalogDock();
      }
      catalogHeld = true;
    },
    releaseCatalog() {
      if (!catalogHeld) return;
      finishCatalogRuler();
      setCatalogRuler(-1);
      catalogHeld = false;
      catalogPointerPoses = null;
      setClass(root, 'has-flat-catalog', false);
      if (verticalMode) window.dispatchEvent(new CustomEvent('site:catalog-layout'));
      else if (available()) measure();
    },
    measureCatalogDock, animateCatalogPose, setCatalogRuler, settleCatalogRuler, finishCatalogRuler,
  };

  function hoverRail(event) {
    if (!available() || event.pointerType !== 'mouse' || event.buttons) { clearRailHover(); return; }
    railHoverX = event.clientX;
    paintRailHover();
  }
  progressRail?.addEventListener('pointerenter', hoverRail);
  progressRail?.addEventListener('pointermove', hoverRail);
  progressRail?.addEventListener('pointerleave', clearRailHover);

  window.addEventListener('pointermove', event => {
    if (!scrub || event.pointerId !== scrub.pointerId) return;
    if (!available() || blocked()) { finishScrub(); return; }
    event.preventDefault();
    scrub.latestX = event.clientX;
    if (!scrub.dragging) {
      if (Math.abs(scrub.latestX - scrub.startX) <= 5) return;
      scrub.dragging = true;
      setClass(progressNav, 'is-scrubbing', true);
    }
    const drag = scrub;
    if (!scrubFrame) scrubFrame = requestAnimationFrame(() => {
      if (scrub !== drag) return;
      scrubFrame = 0;
      applyScrub(drag);
    });
  }, { passive: false });
  window.addEventListener('pointerup', event => {
    if (!scrub || event.pointerId !== scrub.pointerId) return;
    scrub.latestX = event.clientX;
    if (Math.abs(scrub.latestX - scrub.startX) > 5) scrub.dragging = true;
    finishScrub({ commit: true });
  });
  window.addEventListener('pointerup', event => {
    if (event.isPrimary === false) return;
    pointerPressed = false;
    if (!pointerInside) releasePointerParallax();
  });
  window.addEventListener('pointercancel', event => {
    if (scrub?.pointerId === event.pointerId) finishScrub();
  });
  progressMarker?.addEventListener('lostpointercapture', event => {
    if (scrub?.pointerId === event.pointerId) { finishScrub(); resetPointerParallax(true); }
  });
  window.addEventListener('blur', () => finishScrub());
  progressMarker?.addEventListener('blur', () => setClass(progressMarker, 'is-pointer-focused', false));

  progressMarker?.addEventListener('keydown', event => {
    if (!['Shift', 'Control', 'Alt', 'Meta'].includes(event.key)) setClass(progressMarker, 'is-pointer-focused', false);
    if (event.code === 'Escape' && scrub) { event.preventDefault(); finishScrub(); resetPointerParallax(true); return; }
    if (!available() || blocked() || transition?.direction || y() < entry - 1
        || event.altKey || event.ctrlKey || event.metaKey) return;
    if (catalogHeld) {
      if (window.SiteCatalog?.markerKey(event.code)) event.preventDefault();
      return;
    }
    // Space has no slider meaning; it must not scroll the page between chapters.
    if (event.code === 'Space') { event.preventDefault(); return; }
    const deltas = { ArrowLeft: -0.05, ArrowDown: -0.05, ArrowRight: 0.05, ArrowUp: 0.05, PageDown: -1, PageUp: 1 };
    if (!(event.code in deltas) && event.code !== 'Home' && event.code !== 'End') return;
    event.preventDefault();
    stop();
    entryGesture = false;
    const destination = event.code === 'Home' ? entry : event.code === 'End' ? maximum
      : clamp(entry + offsetAt(coordinateAt(y() - entry) + deltas[event.code]), entry, maximum);
    targetY = smoothY = destination;
    if (Math.abs(destination - y()) > 0.01) {
      setInteraction('content');
      setScroll(destination);
      setInteraction(null);
    }
    scheduleIdle();
  });

  function focusSection(index) {
    const target = sections[index];
    if (!target.hasAttribute('tabindex')) target.setAttribute('tabindex', '-1');
    target.focus({ preventScroll: true });
  }

  function goTo(index, { historyMode = 'push', focus = false, instant = false, entrance = false } = {}) {
    if (!available() || index < 0 || index >= sections.length) return;
    const previousDirection = transition?.direction;
    const previousPhase = transitionPhase;
    // Retargeting an animation keeps its activity continuous until the new
    // mode is known; main must not briefly resume a paused background frame.
    stop({ preserveInteraction: true });
    measure();
    if (historyMode) writeHash(index, historyMode);
    const start = readScroll();
    const destination = positions[index];
    const started = performance.now();
    entrance = entrance || index === 0 || (start < entry - 2 && index > 0);
    const direction = index === 0 && (start > 1 || previousDirection) ? 'leaving'
      : index > 0 && (start < entry - 2 || previousDirection) ? 'entering' : null;
    entrance = entrance || Boolean(direction);
    // Both CSS directions share one visual coordinate. Preserve it when a new
    // destination interrupts the layered transition, including a quick reversal.
    const phaseStart = direction && previousDirection
      ? direction === previousDirection ? previousPhase : 1 - previousPhase : 0;
    const pulseEnabled = direction === 'entering' && !previousDirection && start <= 1;
    targetY = destination;
    transition = { index, destination, focus, entrance, direction };
    clearIdle();
    // A completed step has already scrolled here. Scrolling again after its
    // style writes would force a synchronous restyle of the whole page.
    const finish = (scrolled = false) => {
      if (scrolled) update(true, instant || Boolean(direction), false, renderedScroll);
      else setScroll(destination, instant || Boolean(direction));
      stop({ knownScroll: renderedScroll });
      update(false, instant || Boolean(direction), direction === 'entering' && !instant, renderedScroll);
      if (focus) focusSection(index);
    };
    if (instant || motion.matches || document.hidden || (!previousDirection && Math.abs(start - destination) < 1)) { finish(); return; }
    setInteraction(direction ? 'hero' : 'content');
    root.classList.add('is-chapter-transitioning');
    if (direction) {
      setTransitionPhase(phaseStart, direction, pulseEnabled);
      root.classList.add(`is-chapter-${direction}`);
      clearProgressFeedback();
      update(false, true, false, start);
      emitChapterState(clamp(start / Math.max(1, entry), 0, 1));
    }
    const duration = Math.max(1, Math.round((direction === 'entering' ? 900 : direction === 'leaving' ? 680 : 640) * (1 - phaseStart)));
    function step(now) {
      if (!available() || !transition) return;
      const t = clamp((now - started) / duration, 0, 1);
      if (direction) setTransitionPhase(phaseStart + (1 - phaseStart) * t, direction, pulseEnabled);
      setScroll(start + (destination - start) * (1 - Math.pow(1 - t, 4)));
      if (t < 1) frame = requestAnimationFrame(step);
      else finish(true);
    }
    frame = requestAnimationFrame(step);
  }

  function smoothTick(now) {
    frame = 0;
    if (!available()) return;
    const elapsed = lastFrame ? Math.min(64, now - lastFrame) : 16;
    lastFrame = now;
    // Keep subpixel state: browsers can round scrollY to whole CSS pixels.
    const next = smoothY + (targetY - smoothY) * (1 - Math.exp(-elapsed / 85));
    smoothY = next;
    if (Math.abs(targetY - next) < 0.6) {
      setScroll(targetY);
      lastFrame = 0;
      setInteraction(null);
      scheduleIdle();
    } else {
      setScroll(next);
      frame = requestAnimationFrame(smoothTick);
    }
  }

  function advance(delta) {
    if (railSeek) stop({ preserveInteraction: true });
    // Only the boundary around the hero snaps; the content rail stays continuous.
    const intended = frame && !transition ? targetY : y();
    if (delta < 0 && intended + delta < entry - 2) {
      goTo(0, { historyMode: 'replace', entrance: true });
      return true;
    }
    if (transition) stop({ preserveInteraction: true });
    if (!frame) smoothY = y();
    // Add to the intended position so quick wheel events retain their distance.
    targetY = clamp((frame ? targetY : y()) + delta, 0, maximum);
    if (motion.matches) { setScroll(targetY); setInteraction(null); return; }
    if (targetY === y()) { stop(); scheduleIdle(); return false; }
    // A horizontal touch can move through the hero without taking its vertical
    // entrance snap. Keep its camera live while either end is in that range.
    setInteraction(y() < entry || targetY < entry ? 'hero' : 'content');
    if (!frame) frame = requestAnimationFrame(smoothTick);
    return false;
  }

  function clampChapterScroll(group) {
    // CSS projection contributes to scrollHeight even though it adds no text.
    // Keep native scrolling within the measured, untransformed reading area.
    const top = clamp(group.chapter.scrollTop, 0, group.scrollLimit);
    if (top !== group.chapter.scrollTop) group.chapter.scrollTop = top;
  }

  function scrollableChapter(target, direction, keyboard = false) {
    const chapter = target?.closest?.('.chapter-section') || (keyboard ? chapters[Math.max(0, currentIndex - 1)] : null);
    if (!chapter || chapter.inert || !chapter.classList.contains('is-chapter-scrollable')) return null;
    const bottom = groupsByChapter.get(chapter)?.scrollLimit || 0;
    return bottom > 2 && (direction > 0 ? chapter.scrollTop < bottom - 2 : chapter.scrollTop > 2) ? chapter : null;
  }

  window.addEventListener('wheel', event => {
    if (!available() || catalogHeld) return;
    if (scrub) { if (!event.ctrlKey && !event.metaKey) event.preventDefault(); return; }
    noteIdleActivity();
    scheduleIdle();
    if (!active || blocked() || event.ctrlKey || event.metaKey
        || (interactive(event.target) && !event.target.closest('.chapter-progress'))) return;
    const vertical = Math.abs(event.deltaY) >= Math.abs(event.deltaX);
    const raw = vertical ? event.deltaY : event.deltaX;
    if (!raw) return;
    const delta = raw * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? window.innerHeight : 1);
    const now = performance.now();
    const sameGesture = now - lastWheel < 220;
    lastWheel = now;
    // Entering and leaving the hero are discrete. Ignore that gesture's tail.
    if (transition?.entrance || (entryGesture && sameGesture)) {
      event.preventDefault();
      entryGesture = true;
      return;
    }
    entryGesture = false;
    if (y() < entry - 2 && delta > 0) {
      event.preventDefault();
      entryGesture = true;
      goTo(1, { historyMode: 'replace', entrance: true });
      return;
    }
    if (vertical && scrollableChapter(event.target, Math.sign(delta))) {
      stop();
      scheduleIdle();
      return;
    }
    event.preventDefault();
    if (advance(delta)) entryGesture = true;
  }, { passive: false });

  document.addEventListener('keydown', event => {
    if (!available() || catalogHeld) return;
    if (['Home', 'End', 'ArrowDown', 'ArrowRight', 'PageDown', 'Space', 'ArrowUp', 'ArrowLeft', 'PageUp'].includes(event.code)) {
      noteIdleActivity();
      scheduleIdle();
    }
    if (!active || event.defaultPrevented || blocked() || interactive(event.target)
        || event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.code === 'Space' && event.target?.closest?.('a')) return;
    if (event.code === 'Home' || event.code === 'End') {
      event.preventDefault();
      goTo(event.code === 'Home' ? 0 : sections.length - 1, { focus: true });
      return;
    }
    const directions = { ArrowDown: 1, ArrowRight: 1, PageDown: 1, Space: event.shiftKey ? -1 : 1, ArrowUp: -1, ArrowLeft: -1, PageUp: -1 };
    const direction = directions[event.code];
    if (!direction) return;
    event.preventDefault();
    if (transition?.entrance || (event.repeat && entryGesture)) return;
    entryGesture = false;
    if (y() < entry - 2 && direction > 0) {
      if (!event.repeat) goTo(1, { focus: true, entrance: true });
      return;
    }
    const vertical = !['ArrowLeft', 'ArrowRight'].includes(event.code);
    const inside = vertical && scrollableChapter(event.target, direction, true);
    if (inside) {
      stop();
      const readingDistance = event.code.startsWith('Arrow') ? 100 : inside.clientHeight * 0.65;
      const destination = clamp(inside.scrollTop + direction * readingDistance, 0, groupsByChapter.get(inside).scrollLimit);
      inside.scrollBy({ top: destination - inside.scrollTop, behavior: motion.matches ? 'instant' : 'smooth' });
      scheduleIdle();
    } else {
      const intended = frame && !transition && !railSeek ? targetY : y();
      const delta = event.code.startsWith('Arrow') ? direction * 100
        : entry + offsetAt(coordinateAt(intended - entry) + direction * 0.6) - intended;
      if (advance(delta)) entryGesture = true;
    }
  });

  window.addEventListener('touchstart', event => {
    if (!available() || catalogHeld) return;
    touching = event.touches.length > 0;
    noteIdleActivity();
    touch = event.touches.length === 1 && !scrub && !interactive(event.target) && !blocked()
      ? { x: event.touches[0].clientX, y: event.touches[0].clientY, scroll: y(), axis: null, entrance: false, native: false } : null;
    if (touch && !transition?.entrance) stop();
  }, { passive: true });
  window.addEventListener('touchmove', event => {
    if (!available() || catalogHeld) return;
    noteIdleActivity();
    if (!active || !touch || blocked() || event.touches.length !== 1) return;
    const dx = touch.x - event.touches[0].clientX;
    const dy = touch.y - event.touches[0].clientY;
    if (touch.entrance || transition?.entrance) {
      if (event.cancelable) event.preventDefault();
      return;
    }
    if (!touch.axis && Math.max(Math.abs(dx), Math.abs(dy)) < 14) return;
    if (!touch.axis) {
      touch.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
      touch.native = touch.axis === 'y' && Boolean(scrollableChapter(event.target, Math.sign(dy)));
    }
    if (touch.native || !event.cancelable) return;
    if (touch.scroll < entry - 2 && dy > 0) {
      event.preventDefault();
      touch.entrance = true;
      goTo(1, { historyMode: 'replace', entrance: true });
      return;
    }
    event.preventDefault();
    const destination = clamp(touch.scroll + (touch.axis === 'x' ? dx : dy), 0, maximum);
    if (advance(destination - (frame ? targetY : y()))) touch.entrance = true;
  }, { passive: false });
  const endTouch = event => {
    if (!available()) return;
    touch = null;
    touching = Boolean(event.touches?.length);
    noteIdleActivity();
    scheduleIdle();
  };
  window.addEventListener('touchend', endTouch, { passive: true });
  window.addEventListener('touchcancel', endTouch, { passive: true });

  document.addEventListener('click', event => {
    if (!available() || event.defaultPrevented || event.button > 0 || event.metaKey || event.ctrlKey
        || event.shiftKey || event.altKey) return;
    const link = event.target.closest?.('a[href]');
    if (!link || link.hasAttribute('download') || link.target === '_blank') return;
    const url = new URL(link.href, window.location.href);
    if (url.origin !== window.location.origin || url.pathname !== window.location.pathname
        || url.search !== window.location.search) return;
    const index = sections.findIndex(section => `#${section.id}` === url.hash);
    if (index < 0) return;
    event.preventDefault();
    goTo(index, { focus: true, entrance: index === 0 || (y() < entry - 2 && index > 0) });
  });

  document.addEventListener('submit', event => {
    if (!available() || blocked() || event.target.id !== 'post-search') return;
    const index = sections.findIndex(section => section.id === 'journal');
    if (index < 0) return;
    event.preventDefault();
    sections[index].scrollTop = 0;
    goTo(index);
  });

  function restoreHash() {
    if (catalogHeld) return;
    if (!available()) { pendingHash = true; return; }
    pendingHash = false;
    const hash = window.location.hash;
    const index = catalogStations.some(station => station.hash === hash)
      ? seriesIndex : sections.findIndex(section => `#${section.id}` === hash);
    if (index >= 0) goTo(index, { historyMode: null, instant: true });
    else { stop(); queueUpdate(); }
  }

  function reflow() {
    if (!available() || catalogHeld) return;
    resetPointerParallax(true);
    if (!positions.length) { measure(); return; }
    const previousPosition = suspendedPosition ?? position();
    suspendedPosition = null;
    const navigation = transition;
    stop({ preserveInteraction: true });
    measure();
    if (navigation) {
      goTo(navigation.index, {
        historyMode: null, focus: navigation.focus, entrance: navigation.entrance,
        // A changed viewport finishes the layered entrance instead of replaying it.
        instant: Boolean(navigation.direction),
      });
    } else {
      const destination = previousPosition >= 1 ? entry + offsetAt(previousPosition - 1) : previousPosition * entry;
      if (Math.abs(destination - y()) > 0.5) setScroll(destination, true);
      setInteraction(null);
    }
  }

  function resumeLayout() {
    if (!available()) return;
    const firstMeasure = !positions.length;
    noteIdleActivity();
    if (pendingHash || (firstMeasure && window.location.hash)) {
      suspendedPosition = null;
      measure();
      restoreHash();
    } else reflow();
    observeLayout();
  }

  setStyle(root, '--chapter-count', String(chapters.length));
  setTransitionPhase(0);
  paintTransitionPhase();
  root.classList.add('has-chapters');
  measure();
  if (window.location.hash) restoreHash();
  initialized = true;
  scheduleIdle();
  window.addEventListener('scroll', () => {
    // Programmatic movement updates synchronously. Its later native scroll
    // event must not create a second animation chain for the same position.
    if (!available() || settingScroll || y() === renderedScroll) return;
    if (catalogHeld) {
      if (positions[seriesIndex] !== undefined) window.scrollTo({ top: positions[seriesIndex], behavior: 'instant' });
      return;
    }
    noteIdleActivity();
    queueUpdate();
  }, { passive: true });
  document.addEventListener('scroll', event => {
    if (!available() || catalogHeld) return;
    const group = groupsByChapter.get(event.target?.closest?.('.chapter-section'));
    if (!group) return;
    clampChapterScroll(group);
    noteIdleActivity();
    // The coalesced update refreshes each card's visibility before deciding
    // whether the quiet period needs a short calibration or the idle delay.
    queueUpdate();
  }, { passive: true, capture: true });
  window.addEventListener('resize', reflow, { passive: true });
  window.addEventListener('hashchange', restoreHash);
  window.addEventListener('popstate', () => { if (available() && !catalogHeld) { stop(); queueUpdate(); } });
  window.addEventListener('site:revealed', () => {
    if (!available() || catalogHeld) return;
    if (suspendedPosition !== null || !positions.length) { resumeLayout(); return; }
    noteIdleActivity(); measure(); if (window.location.hash) restoreHash();
  });
  window.addEventListener('pageshow', () => { active = true; resumeLayout(); });
  window.addEventListener('pagehide', () => {
    if (!active || verticalMode) return;
    if (positions.length) suspendedPosition = position();
    active = false;
    settleRevealMotion();
    layoutObserver.disconnect();
    stop();
    clearProgressFeedback();
    cancelAnimationFrame(updateFrame);
    updateFrame = 0;
    updatePending = false;
    touch = null;
    touching = false;
  });
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) { resumeLayout(); return; }
    if (!active || verticalMode) return;
    layoutObserver.disconnect();
    const destination = transition?.destination ?? targetY;
    const focusIndex = transition?.focus ? transition.index : null;
    const wasMoving = Boolean(frame || transition);
    stop({ preserveInteraction: true });
    if (wasMoving) setScroll(destination);
    settleRevealMotion();
    setInteraction(null);
    if (focusIndex !== null) focusSection(focusIndex);
    if (positions.length) suspendedPosition = position();
    clearProgressFeedback();
    cancelAnimationFrame(updateFrame);
    updateFrame = 0;
    updatePending = false;
    touch = null;
    touching = false;
  });
  motion.addEventListener('change', () => {
    if (!available()) return;
    finishScrub();
    resetPointerParallax(true);
    noteIdleActivity();
    if (motion.matches) clearProgressFeedback();
    if (motion.matches && frame) {
      const destination = transition?.destination ?? targetY;
      const focusIndex = transition?.focus ? transition.index : null;
      stop({ preserveInteraction: true });
      setScroll(destination);
      setInteraction(null);
      if (focusIndex !== null) focusSection(focusIndex);
    }
    update(false, true);
  });
  const layoutObserver = new ResizeObserver(reflow);
  const postList = document.querySelector('#posts-list');
  if (postList) {
    const unit = unitsByElement.get(postList.closest('.chapter-panel'));
    if (unit?.hasParallax) new MutationObserver(() => {
      for (const layer of unit.layers || []) if (!layer.isConnected) styleValues.delete(layer);
      unit.layers = null;
      if (!verticalMode && unit.offset) setInnerParallax(unit, unit.offset);
    }).observe(postList, { childList: true });
  }
  function observeLayout() {
    layoutObserver.observe(viewport);
    for (const chapter of chapters) layoutObserver.observe(chapter);
    // Content/search results and fonts can resize cards inside a fixed chapter.
    for (const { element } of revealUnits) layoutObserver.observe(element);
  }
  if (available()) observeLayout();

  // Below the phone breakpoint js/chapters-vertical.js runs the chapters as
  // one vertical page. It announces each change of mode: the strip stands
  // down and removes everything it wrote, then later reopens on the chapter
  // the vertical page names in the URL hash.
  function standDown() {
    setClass(root, 'has-flat-catalog', false);
    catalogPointerPoses = null;
    finishScrub();
    stop();
    clearProgressFeedback();
    clearIdle();
    clearRailHover();
    resetPointerParallax(true);
    layoutObserver.disconnect();
    cancelAnimationFrame(updateFrame);
    updateFrame = 0;
    updatePending = false;
    touch = null;
    touching = false;
    entryGesture = false;
    for (const unit of revealUnits) {
      unit.layers = null;
      for (const name of ['is-chapter-immediate', 'is-chapter-scanning', 'is-chapter-departing', 'is-chapter-closing', 'is-chapter-calibrating']) {
        setClass(unit.element, name, false);
      }
      Object.assign(unit, { phase: 'preview', seen: false, exitMinimum: null, calibrationReady: false, calibrated: false });
    }
    calibratingPanels.clear();
    for (const chapter of chapters) setClass(chapter, 'is-chapter-scrollable', false);
    for (const [element, values] of styleValues) for (const name of values.keys()) element.style.removeProperty(name);
    styleValues.clear();
    for (const element of inertElements) element.inert = false;
    inertElements.clear();
    for (const element of foldedElements) element.removeAttribute('data-fold');
    foldedElements.clear();
    hudFold = null;
    // The shifts and the ruler's inset went with the inline styles above.
    hudShift.ruler = hudShift.header = hudInset = 0;
    runway.style.height = '';
    positions = [];
    currentIndex = -1;
    lastProgress = lastEntranceGlow = -1;
    lastIndicatorX = lastRevealX = lastSliderValue = renderedScroll = suspendedPosition = null;
  }

  window.addEventListener('site:chapter-mode', event => {
    const vertical = Boolean(event.detail?.vertical);
    if (vertical === verticalMode) return;
    if (vertical) {
      finishCatalogRuler();
      if (catalogLabels) setCatalogRuler(-1);
      standDown();
      verticalMode = true;
      rulerProbe?.remove();
      return;
    }
    verticalMode = false;
    setStyle(root, '--chapter-count', String(chapters.length));
    setTransitionPhase(0);
    paintTransitionPhase();
    pendingHash = true;
    resumeLayout();
  });

  // The lens's marks, cut as finely as the screen's tick spacing asks; a
  // station pointed at or focused runs a wave through its ticks; a cursor
  // moved from the keyboard carries the probe's readout.
  if (rulerLens) {
    rulerLens.build(ticksPerStation());
    for (const [index, link] of links.entries()) {
      for (const type of ['pointerenter', 'focus']) link.addEventListener(type, () => { if (!verticalMode) rulerLens.wave(index); });
    }
    progressMarker?.addEventListener('focus', () => { keyboardCursor = progressMarker.matches(':focus-visible'); paintLens(); });
    progressMarker?.addEventListener('blur', () => { keyboardCursor = false; paintLens(); });
    paintLens();
  }
})();
