import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source = await readFile(new URL('../js/theme-jets.js', import.meta.url), 'utf8');
const degree = Math.PI / 180;
// The hero's scene camera, as js/black-hole.js reports it, on a 1000x800 page.
const heroCamera = (roll = 0) => ({ x: 400, y: 300, roll, inclination: 81 * degree, azimuth: 0, distance: 31.78443, focal: 4.05, scale: 450 });

// Promise-shaped signals that call back synchronously, so a test drives a
// switch step by step without awaiting. The switch only ever chains
// then/catch on a transition's promises.
function signal() {
  const waiting = [];
  let outcome = null;
  const settle = (state, value) => {
    if (outcome) return;
    outcome = { state, value };
    for (const run of waiting.splice(0)) run();
  };
  const promise = {
    then(fulfilled, rejected) {
      const next = signal();
      const run = () => {
        const handler = outcome.state === 'fulfilled' ? fulfilled : rejected;
        if (!handler) return outcome.state === 'fulfilled' ? next.resolve(outcome.value) : next.reject(outcome.value);
        try { next.resolve(handler(outcome.value)); } catch (error) { next.reject(error); }
      };
      if (outcome) run();
      else waiting.push(run);
      return next.promise;
    },
    catch(rejected) { return promise.then(undefined, rejected); },
  };
  return { promise, resolve: value => settle('fulfilled', value), reject: error => settle('rejected', error) };
}

// A page with a synthetic clock, display frames, a 2D canvas that records
// its fills, and view transitions whose restyle pause ends only when a test
// resolves it.
function loadJets({ theme = 'dark', reduced = false, transitions = true, camera = heroCamera(), drawsWithTheme = true } = {}) {
  let now = 0;
  let switcher = null;
  let drawn = 0;
  const frames = [];
  const sets = [];
  const classes = new Set();
  const animations = [];
  const started = [];
  const listeners = new Set();
  const fills = [];
  const body = { children: [], append(element) { this.children.push(element); } };
  class Path2D {
    constructor() { this.points = []; }
    moveTo(x, y) { this.points.push([x, y]); }
    lineTo(x, y) { this.points.push([x, y]); }
    closePath() {}
  }
  const context = {
    globalAlpha: 1,
    setTransform() {}, clearRect() { fills.length = 0; },
    fill(path) { fills.push({ style: this.fillStyle, alpha: this.globalAlpha, points: path.points }); },
    fillRect(...rect) { fills.push({ style: this.fillStyle, alpha: this.globalAlpha, rect }); },
  };
  const element = tag => ({
    tag, className: '', attributes: {}, children: [], width: 0, height: 0,
    setAttribute(name, value) { this.attributes[name] = value; },
    append(...nodes) { this.children.push(...nodes); },
    remove() { body.children = body.children.filter(child => child !== this); },
    getContext: () => (tag === 'canvas' ? context : null),
  });
  const root = {
    dataset: { theme },
    classList: { add: (...names) => names.forEach(name => classes.add(name)), remove: (...names) => names.forEach(name => classes.delete(name)) },
    animate(keyframes, options) {
      const animation = {
        // Only the first and latest clips are kept, so the test allocates little.
        options, frames: keyframes, paused: false, cancelled: false, first: null, last: null,
        effect: { setKeyframes: next => { animation.frames = next; animation.first ??= next[0].clipPath; animation.last = next[0].clipPath; } },
        pause() { this.paused = true; },
        cancel() { this.cancelled = true; },
      };
      animations.push(animation);
      return animation;
    },
  };
  const document = { documentElement: root, body, createElement: element };
  if (transitions) {
    document.startViewTransition = update => {
      const ready = signal(), finished = signal();
      const transition = {
        ready: ready.promise, finished: finished.promise, skipped: false,
        skipTransition() { this.skipped = true; finished.resolve(); },
        show() { ready.resolve(); },
        abort() { ready.reject(new Error('skipped')); finished.resolve(); },
      };
      started.push(transition);
      // The browser captures the old page, then runs the update.
      update();
      return transition;
    };
  }
  const window = {
    location: { search: '' }, innerWidth: 1000, innerHeight: 800, devicePixelRatio: 1,
    SiteBlackHole: camera && { jetCamera: () => camera, drawn: () => drawn },
    SiteTheme: {
      get current() { return root.dataset.theme; },
      set(next) { sets.push(next); root.dataset.theme = next; },
      useSwitcher(value) { switcher = value; },
    },
    addEventListener(type) { listeners.add(type); },
    removeEventListener(type) { listeners.delete(type); },
  };
  runInNewContext(source, {
    window, document, URLSearchParams, Path2D,
    matchMedia: () => ({ matches: reduced }),
    performance: { now: () => now },
    requestAnimationFrame: callback => frames.push(callback),
    cancelAnimationFrame() {},
  });
  const overlay = () => body.children.find(child => child.className === 'theme-jets');
  return {
    switcher, sets, classes, animations, started, listeners, fills, overlay,
    button: { getBoundingClientRect: () => ({ left: 900, top: 20, width: 40, height: 40 }) },
    run(milliseconds) {
      const end = now + milliseconds;
      while (now < end) {
        now = Math.min(end, now + 16);
        // The black hole draws a frame in the current theme every display frame.
        if (drawsWithTheme) drawn++;
        for (const callback of frames.splice(0)) callback(now);
      }
    },
    finish() {
      for (let i = 0; i < 100 && (overlay() || frames.length); i++) this.run(64);
    },
  };
}

const points = clip => clip.match(/-?[\d.]+px -?[\d.]+px/g)?.map(point => point.split(' ').map(Number.parseFloat)) ?? [];
const area = shape => Math.abs(shape.reduce((sum, [x, y], i) => {
  const [nx, ny] = shape[(i + 1) % shape.length];
  return sum + x * ny - nx * y;
}, 0)) / 2;
// The beam's two ends: the outline's farthest points from the hole, either way along it.
function ends(shape, [x, y]) {
  const far = shape.reduce((best, point) => (Math.hypot(point[0] - x, point[1] - y) > Math.hypot(best[0] - x, best[1] - y) ? point : best));
  const other = shape.reduce((best, point) => {
    const away = (point[0] - x) * (far[0] - x) + (point[1] - y) * (far[1] - y);
    const bestAway = (best[0] - x) * (far[0] - x) + (best[1] - y) * (far[1] - y);
    return away < bestAway ? point : best;
  });
  return far[1] < other[1] ? [far, other] : [other, far];
}

const isClip = animation => animation.frames.some(frame => 'clipPath' in frame);

await test('a switch to day fires a solid white beam out of the hole, swells it into a white-out, and develops the day page out of the white', () => {
  const site = loadJets();
  site.switcher.request('light', site.button);
  assert.equal(site.started.length, 1, 'the one view transition starts at the click');
  assert.equal(site.switcher.target, 'light');
  assert.deepEqual(site.sets, ['light']);
  assert.ok(site.classes.has('is-theme-jets') && site.classes.has('is-theme-jets-opening'));
  assert.ok(['wheel', 'touchmove', 'keydown'].every(type => site.listeners.has(type)), 'the page holds still during the switch');
  assert.equal(site.overlay().attributes['aria-hidden'], 'true');
  site.run(200);
  assert.equal(site.animations.length, 0, 'nothing moves before the restyled page is ready');
  site.started[0].show();
  const [clip, kick] = site.animations;
  assert.equal(clip.options.pseudoElement, '::view-transition-new(root)', 'the new day page lies under the beam');
  assert.ok(clip.paused);
  assert.ok(area(points(clip.first)) < 50, 'the beam starts inside the hole');
  assert.equal(kick.options.pseudoElement, '::view-transition-old(root)', 'the night page kicks as the beam fires');
  assert.deepEqual(Array.from(kick.frames, frame => frame.transform), ['scale(1)', 'scale(1.018)', 'scale(1)']);
  assert.ok(kick.frames.every(frame => frame.transformOrigin === '400px 300px'), 'around the hole');
  site.run(300);
  const shot = points(clip.last);
  const xs = shot.map(point => point[0]), ys = shot.map(point => point[1]);
  assert.ok(Math.min(...ys) < -60 && Math.max(...ys) > 860, 'after its shot the beam runs off both edges');
  assert.ok(Math.max(...xs) - Math.min(...xs) < 160, 'and is still thin');
  assert.equal(site.fills.length, 1);
  const [beam] = site.fills;
  assert.deepEqual([beam.style, beam.alpha, beam.points.length], ['#fff', 1, shot.length], 'the beam is solid white over the clipped day page');
  site.run(530);
  assert.equal(clip.last, 'none', 'from the white-out the whole day page lies beneath');
  assert.ok(site.fills.length === 1 && site.fills[0].rect && site.fills[0].alpha > 0.95, 'the screen is white');
  site.run(200);
  assert.ok(site.fills[0].alpha > 0.05 && site.fills[0].alpha < 0.5, `and the white lifts off the day page: ${site.fills[0].alpha}`);
  site.finish();
  assert.equal(clip.last, 'none');
  assert.ok(site.started[0].skipped);
  assert.ok(clip.cancelled && kick.cancelled, 'the clip and the kick go with their transition');
  assert.equal(site.overlay(), undefined);
  assert.equal(site.classes.size, 0);
  assert.equal(site.listeners.size, 0);
  assert.deepEqual(site.sets, ['light'], 'one theme change');
  assert.equal(site.switcher.target, null);
});

// A clip is set on the root for a transition pseudo-element, so it outlives
// its transition unless cancelled: a switch back to night left its empty
// final clip on the old page image, and the next switch to day then showed
// only the beam on a blank page.
await test('each switch takes its clip away with it, so the next switch keeps the page around its beam', () => {
  const site = loadJets({ theme: 'light' });
  site.switcher.request('dark', site.button);
  site.started[0].show();
  site.finish();
  site.switcher.request('light', site.button);
  site.started[1].show();
  site.run(200);
  const [back, forth] = site.animations;
  assert.ok(back.cancelled, 'the switch back took its clip of the old page away');
  assert.equal(site.animations.filter(animation => isClip(animation) && !animation.cancelled
    && animation.options.pseudoElement === '::view-transition-old(root)').length, 0, 'nothing clips the night page around the beam');
  assert.equal(forth.options.pseudoElement, '::view-transition-new(root)');
  site.finish();
  assert.ok(site.animations.every(animation => animation.cancelled));
});

await test('switching back turns the day page white, then the beam shrinks back into the hole', () => {
  const site = loadJets({ theme: 'light' });
  site.switcher.request('dark', site.button);
  assert.equal(site.started.length, 1);
  assert.ok(site.classes.has('is-theme-jets-closing'));
  site.started[0].show();
  assert.equal(site.animations.length, 1, 'no kick on the way back');
  const [clip] = site.animations;
  assert.equal(clip.options.pseudoElement, '::view-transition-old(root)', 'the old day page lies under the beam');
  assert.equal(clip.first, 'none', 'at first the day page still covers the screen');
  assert.ok(site.fills[0].rect && site.fills[0].alpha < 0.01, 'as it is');
  site.run(320);
  assert.ok(site.fills[0].rect && site.fills[0].alpha > 0.95, 'then turns white');
  site.finish();
  assert.ok(area(points(clip.last)) < 50, 'the beam ends inside the hole');
  assert.ok(site.started[0].skipped);
  assert.deepEqual(site.sets, ['dark']);
});

await test('a toggle midway turns the beam back, and the first theme returns once its image covers the screen', () => {
  const site = loadJets();
  site.switcher.request('light', site.button);
  site.started[0].show();
  site.run(300);
  site.switcher.request('dark', site.button);
  assert.equal(site.switcher.target, 'dark');
  site.run(200);
  assert.deepEqual(site.sets, ['light'], 'the page keeps its restyle while the beam retreats');
  site.finish();
  assert.equal(site.started.length, 1, 'no second transition');
  assert.deepEqual(site.sets, ['light', 'dark']);
  assert.ok(site.started[0].skipped);
  assert.equal(site.overlay(), undefined);
});

await test('the live page waits for the black hole to draw in the restored theme', () => {
  const site = loadJets({ drawsWithTheme: false });
  site.switcher.request('light', site.button);
  site.started[0].show();
  site.run(100);
  site.switcher.request('dark', site.button);
  site.run(140);
  assert.deepEqual(site.sets, ['light', 'dark']);
  assert.equal(site.started[0].skipped, false, 'no frame in the restored theme yet');
  site.run(300);
  assert.ok(site.started[0].skipped, 'but it never waits for long');
});

await test('a toggle while the switch completes waits, then switches again', () => {
  const site = loadJets({ drawsWithTheme: false });
  site.switcher.request('light', site.button);
  site.started[0].show();
  site.run(80);
  site.switcher.request('dark', site.button);
  site.run(120);
  // Restoring night: the switch is ending, so this request queues.
  site.switcher.request('light', site.button);
  assert.equal(site.switcher.target, 'light');
  site.run(400);
  assert.equal(site.started.length, 2);
  site.started[1].show();
  site.finish();
  assert.deepEqual(site.sets, ['light', 'dark', 'light']);
});

await test('a transition the browser skips still lands on the requested theme', () => {
  const site = loadJets();
  site.switcher.request('light', site.button);
  site.started[0].abort();
  assert.deepEqual(site.sets, ['light']);
  assert.equal(site.overlay(), undefined);
  assert.equal(site.listeners.size, 0);
  assert.equal(site.classes.size, 0);
});

await test('reduced motion crossfades; without view transitions the theme changes at once', () => {
  const calm = loadJets({ reduced: true });
  calm.switcher.request('light', calm.button);
  assert.equal(calm.started.length, 1);
  assert.equal(calm.overlay(), undefined);
  assert.ok(calm.classes.has('is-theme-fade'));
  calm.started[0].skipTransition();
  assert.equal(calm.classes.size, 0);
  assert.deepEqual(calm.sets, ['light']);

  const legacy = loadJets({ transitions: false });
  legacy.switcher.request('light', legacy.button);
  assert.deepEqual(legacy.sets, ['light']);
  assert.equal(legacy.overlay(), undefined);
});

await test('the beam leaves the hole along the spin axis, rolled with the disk, or the toggle where there is none', () => {
  for (const [roll, label] of [[0, 'level'], [18 * degree, 'rolled like the hero']]) {
    const site = loadJets({ camera: heroCamera(roll) });
    site.switcher.request('light', site.button);
    site.started[0].show();
    site.run(400);
    const [top, bottom] = ends(points(site.animations[0].last), [400, 300]);
    const lean = Math.atan2(top[0] - bottom[0], bottom[1] - top[1]);
    assert.ok(Math.abs(lean + roll) < 2 * degree, `${label}: the beam's top leans left by the roll, got ${(lean / degree).toFixed(2)}°`);
    site.finish();
  }
  const page = loadJets({ camera: null });
  page.switcher.request('light', page.button);
  page.started[0].show();
  page.run(120);
  const shape = points(page.animations[0].last);
  const [cx, cy] = shape.reduce(([sx, sy], [x, y]) => [sx + x / shape.length, sy + y / shape.length], [0, 0]);
  assert.ok(Math.hypot(cx - 920, cy - 40) < 140, 'the beam starts at the toggle');
  page.run(300);
  const [top, bottom] = ends(points(page.animations[0].last), [920, 40]);
  assert.ok(top[0] > bottom[0], 'from the top right corner it leans so as to cross the page');
  page.finish();
});

// Exercise the actual site click handler and switcher on the hero's clock.
const previewSource = (await Promise.all(['site-theme', 'theme-preview'].map(name =>
  readFile(new URL(`../js/${name}.js`, import.meta.url), 'utf8')))).concat(source).join('\n');

function loadPreview(search, reduced = false, camera = heroCamera(18 * degree)) {
  let now = 0;
  const writes = [], assets = [], styles = new Map();
  const sphere = { setAttribute() {} };
  const canvas = new EventTarget(), motion = Object.assign(new EventTarget(), { matches: reduced });
  const stage = Object.assign(new EventTarget(), {
    style: { setProperty: (k, v) => styles.set(k, v), removeProperty: k => styles.delete(k) },
    dataset: {}, closest: () => stage,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 800 }),
    querySelector: selector => selector === '.black-hole-switch' ? sphere : stage,
  });
  const document = Object.assign(new EventTarget(), {
    documentElement: { dataset: {}, classList: { add() {}, remove() {} } },
    createElement: () => ({}), head: { append: (...nodes) => assets.push(...nodes) },
    querySelectorAll: () => [sphere],
    querySelector: selector => selector === '#hero-stage' ? stage : selector === '#black-hole-canvas' ? canvas : null,
    closest: () => sphere,
  });
  const window = Object.assign(new EventTarget(), {
    location: { search }, SiteBlackHole: { live: () => true, jetCamera: () => camera },
  });
  runInNewContext(previewSource, {
    window, location: window.location, document, CustomEvent, URLSearchParams,
    localStorage: { getItem: () => 'dark', setItem: (key, value) => writes.push([key, value]) },
    matchMedia: () => motion, performance: { now: () => now },
    requestAnimationFrame() {}, cancelAnimationFrame() {},
  });
  const preview = window.ThemePreview;
  return {
    preview, assets, styles,
    click() { document.dispatchEvent(new Event('click')); },
    frame() { now += 32; preview.step(); },
    finish() { for (let i = 0; i < 160 && preview.target; i++) this.frame(); },
    resize() { window.dispatchEvent(new Event('resize')); },
    assertSettled(theme) {
      assert.equal(window.SiteTheme.current, theme);
      assert.equal(preview.target, undefined);
      assert.equal(preview.current, undefined);
      assert.equal(stage.dataset.transition, undefined);
      assert.equal(styles.size, 0, 'no temporary mask survives a switch');
      assert.deepEqual(writes, [], 'preview leaves the saved theme alone');
    },
  };
}

await test('unrelated and unknown query parameters leave the preview unloaded', () => {
  for (const query of ['', '?effects=preview', '?transition=other']) {
    const site = loadPreview(query);
    assert.equal(site.preview, undefined);
    assert.equal(site.assets.length, 0);
  }
});

for (const kind of ['lens', 'jets', 'column', 'eclipse']) {
  await test(`${kind} previews both directions and reverses on the same timeline`, () => {
    const site = loadPreview(`?intro=short&transition=${kind}`);
    for (const target of ['light', 'dark']) {
      site.click();
      assert.equal(site.preview.target, target);
      site.frame();
      assert.equal(site.preview.current.kind, kind);
      assert.equal(site.preview.current.opening, target === 'light');
      site.finish();
      site.assertSettled(target);
    }
    site.click();
    for (let i = 0; i < 6; i++) site.frame();
    const before = site.preview.current.progress;
    site.click();
    assert.equal(site.preview.target, 'dark');
    assert.equal(site.preview.current.progress, before);
    site.frame();
    assert.ok(site.preview.current.progress < before);
    site.finish();
    site.assertSettled('dark');
  });
}

await test('the jet comparison changes the ray path while preserving the paused volume', () => {
  const site = loadPreview('?transition=jets');
  const { preview, styles } = site;
  preview.seek(0.59);
  site.frame();
  assert.equal(preview.paused, true);
  assert.equal(preview.current.bending, true);
  const { physical, reach, nozzle, lag } = preview.current;
  for (const bending of [false, true]) {
    preview.setBending(bending);
    site.frame();
    const front = preview.current;
    assert.equal(front.bending, bending);
    assert.equal(front.progress, 0.59);
    assert.ok(lag > 0);
    assert.deepEqual([front.physical, front.reach, front.nozzle, front.lag], [physical, reach, nozzle, bending ? lag : 0]);
    assert.equal(styles.has('--jet-clip'), false);
    assert.equal(styles.has('--jet-overlap'), false);
  }
  site.click();
  assert.equal(preview.paused, false);
  assert.equal(preview.target, 'dark');
  site.frame();
  assert.ok(preview.current.progress < 0.59);
  site.finish();
  site.assertSettled('dark');
});

await test('a straight jet holds the final frame until playback resumes', () => {
  const site = loadPreview('?transition=jets&bending=off');
  site.preview.seek(1);
  site.frame();
  assert.equal(site.preview.current.bending, false);
  assert.equal(site.preview.current.progress, 1);
  assert.equal(site.preview.paused, true);
  site.preview.pause(false);
  site.finish();
  site.assertSettled('light');
});

await test('changing jet speed mid-flight preserves the current phase', () => {
  const site = loadPreview('?transition=jets');
  const { preview } = site;
  site.click();
  site.frame();
  const delta = preview.current.progress;
  preview.setSlow(true);
  for (let i = 0; i < 3; i++) site.frame();
  assert.ok(Math.abs(preview.current.progress - 2 * delta) < 1e-10);
  preview.pause(true);
  preview.setSlow(false);
  site.frame();
  preview.pause(false);
  site.frame();
  assert.ok(Math.abs(preview.current.progress - 3 * delta) < 1e-10);
  site.finish();
  site.assertSettled('light');
});

await test('the jet reaches the corner rays without enclosing the observer', () => {
  for (const scale of [280, 450, 800]) {
    const camera = { ...heroCamera(), scale };
    const site = loadPreview('?transition=jets', false, camera);
    // The most distant corner on the mock stage is the bottom right.
    // Its impact parameter is the closest approach of its straight ray.
    const corner = Math.hypot(1000 - camera.x, 800 - camera.y) / scale;
    const impact = camera.distance * corner / Math.hypot(camera.focal, corner);
    for (const progress of [0.389, 0.59, 0.955]) {
      site.preview.seek(progress);
      site.frame();
      const { physical, reach, nozzle } = site.preview.current;
      assert.ok(reach > impact && reach < camera.distance);
      assert.equal(nozzle, 0.62);
      if (progress === 0.389) assert.equal(physical, 0);
      if (progress === 0.955) assert.equal(physical, Math.PI / 2);
    }
  }
});

await test('the cone opens after the jet launches, with the same timing in both directions', () => {
  const site = loadPreview('?transition=jets&speed=slow');
  for (const target of ['light', 'dark']) {
    site.click();
    for (let i = 0; i < 44; i++) site.frame();
    const front = site.preview.current;
    assert.equal(front.physical, 0);
    assert.ok(front.reach > 0);
    assert.equal(front.nozzle, 0.62, 'the cylinder reaches full width before the cone opens');
    assert.equal(front.coverage, 0);
    assert.equal(front.day, Number(target === 'dark'));
    for (let i = 0; i < 47; i++) site.frame();
    assert.ok(front.physical > 0 && front.physical < Math.PI / 2);
    assert.ok(front.coverage > 0 && front.coverage < 1);
    site.finish();
    site.assertSettled(target);
  }
});

await test('the world cone opens independently of camera inclination with monotonic daylight', () => {
  const views = [77, 85].map(pitch =>
    loadPreview('?transition=jets&speed=slow', false, { ...heroCamera(), inclination: pitch * degree }));
  for (const target of ['light', 'dark']) {
    for (const site of views) site.click();
    let previous = { physical: 0, outer: 0, coverage: 0, day: Number(target === 'dark') };
    for (let frame = 0; frame < 160; frame++) {
      for (const site of views) site.frame();
      const [first, second] = views.map(site => site.preview.current);
      assert.equal(first?.physical, second?.physical);
      if (!first) break;
      const { physical, lag, coverage, day } = first;
      assert.equal(lag, second.lag);
      const outer = physical - Math.atan(lag);
      assert.ok(outer >= previous.outer - 1e-12 && outer <= physical);
      if (first.progress > 0.5 && first.progress < 0.8) assert.ok(outer < physical);
      assert.ok(physical >= previous.physical && physical <= Math.PI / 2);
      assert.ok(coverage >= previous.coverage);
      assert.ok(target === 'light' ? day >= previous.day : day <= previous.day);
      previous = { physical, outer, coverage, day };
    }
    assert.equal(previous.physical, Math.PI / 2);
    assert.equal(previous.outer, Math.PI / 2);
    assert.equal(previous.coverage, 1);
    assert.equal(previous.day, Number(target === 'light'));
    for (const site of views) site.assertSettled(target);
  }
});

await test('reversing during charge, launch, expansion or recovery retraces the same jet', () => {
  const site = loadPreview('?transition=jets');
  for (const start of ['dark', 'light']) {
    for (const phase of [0.12, 0.32, 0.65, 0.95]) {
      site.click();
      const frames = [];
      while (site.preview.current.progress < phase) {
        assert.ok(frames.length < 160, 'jet advances to the requested phase');
        site.frame();
        frames.push({ ...site.preview.current });
      }
      site.click();
      assert.equal(site.preview.target, start);
      assert.deepEqual({ ...site.preview.current }, frames.pop(), 'reversal preserves the displayed frame');
      for (const expected of frames.reverse()) {
        site.frame();
        const front = site.preview.current;
        assert.equal(front.opening, expected.opening);
        for (const key of ['progress', 'physical', 'lag', 'reach', 'nozzle', 'coverage', 'day']) {
          assert.ok(Math.abs(front[key] - expected[key]) < 1e-10, key);
        }
      }
      site.finish();
      site.assertSettled(start);
    }
    site.click();
    site.finish();
  }
});

await test('slow preview stretches the same animation to three times its duration', () => {
  const normal = loadPreview('?transition=lens');
  const slow = loadPreview('?transition=lens&speed=slow');
  normal.click();
  slow.click();
  for (let i = 0; i < 15; i++) {
    normal.frame();
    for (let j = 0; j < 3; j++) slow.frame();
  }
  assert.ok(Math.abs(normal.preview.current.radius - slow.preview.current.radius) < 1e-6);
  slow.finish();
  slow.assertSettled('light');
});

await test('reduced motion switches immediately and resizing settles an active preview', () => {
  const calm = loadPreview('?transition=lens', true);
  calm.click();
  calm.assertSettled('light');
  const site = loadPreview('?transition=jets');
  site.click();
  site.frame();
  site.resize();
  site.assertSettled('light');
});


// Load the same click handler and controllers used by the home page.
const lensScripts = (await Promise.all(['site-theme', 'theme-lens'].map(name =>
  readFile(new URL(`../js/${name}.js`, import.meta.url), 'utf8')))).concat(source).join('\n');

function loadLens({ reduced = false, live = true, style = 'minimal', chapter = false, y = 400 } = {}) {
  let now = 0;
  const writes = [], styles = new Map(), layers = new Set(), rootClasses = new Set();
  const sphere = { hidden: chapter, setAttribute() {} };
  const header = { setAttribute() {} };
  const panel = {
    style: { setProperty: (key, value) => styles.set(key, value), removeProperty: key => styles.delete(key) },
    dataset: {}, classList: { contains: name => name === 'chapter-panel' }, querySelector: () => null,
    getBoundingClientRect: () => ({ left: 100, top: 100, right: 900, bottom: 700 }),
  };
  const canvas = new EventTarget(), motion = Object.assign(new EventTarget(), { matches: reduced });
  const stage = {
    style: { setProperty: (key, value) => styles.set(key, value), removeProperty: key => styles.delete(key) },
    dataset: {}, closest: () => stage,
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 1000, height: 800 }),
    querySelector: selector => selector === '.black-hole-switch' ? sphere : stage,
  };
  const document = Object.assign(new EventTarget(), {
    documentElement: {
      dataset: { blackHoleStyle: style },
      classList: { add: key => rootClasses.add(key), remove: key => rootClasses.delete(key), contains: key => rootClasses.has(key) },
    },
    body: { append: layer => layers.add(layer) },
    createElement(tag) {
      assert.equal(tag, 'div');
      const values = new Map(), classes = new Set();
      return {
        values, classes,
        style: { setProperty: (key, value) => values.set(key, String(value)), removeProperty: key => values.delete(key) },
        set className(value) { classes.clear(); for (const key of value.split(/\s+/)) classes.add(key); },
        classList: { toggle: (key, on) => on ? classes.add(key) : classes.delete(key) },
        setAttribute(key, value) { this[key] = value; },
        remove() { layers.delete(this); },
      };
    },
    querySelectorAll: selector => selector === '[data-theme-toggle]' ? [sphere, header] : [panel],
    querySelector: selector => selector === '#hero-stage' ? stage : selector === '#black-hole-canvas' ? canvas
      : selector === '.header-theme[data-theme-toggle]' ? header : null,
    closest: () => chapter ? header : sphere,
  });
  const window = Object.assign(new EventTarget(), {
    location: { search: '' }, SiteBlackHole: {
      live: () => live, jetCamera: () => heroCamera(18 * degree),
      lensCamera: () => ({ x: 500, y, scale: 400, chapterProgress: 1 }),
    },
  });
  runInNewContext(lensScripts, {
    window, location: window.location, document, CustomEvent, URLSearchParams, CSS: { supports: () => true },
    localStorage: { getItem: () => 'dark', setItem: (key, value) => writes.push([key, value]) },
    matchMedia: () => motion, performance: { now: () => now },
    requestAnimationFrame() {}, cancelAnimationFrame() {},
  });
  const lens = window.ThemeLens;
  return {
    lens, writes, stage, panel, styles, layers,
    get field() { return layers.values().next().value; },
    betweenFrames(ms) { now += ms; lens.paintPanels(); },
    chapter(progress) { window.dispatchEvent(new CustomEvent('site:chapter', { detail: { progress } })); },
    click() { document.dispatchEvent(new Event('click')); },
    frame(ms = 32) { now += ms; lens.step(); },
    finish() { for (let i = 0; i < 70 && lens.target; i++) this.frame(); },
    resize() { window.dispatchEvent(new Event('resize')); },
    reduce() { motion.matches = true; motion.dispatchEvent(new Event('change')); },
    assertSettled(theme) {
      assert.equal(window.SiteTheme.current, theme);
      assert.equal(lens.target, undefined);
      assert.equal(lens.current, undefined);
      assert.equal(stage.dataset.transition, undefined);
      assert.equal(panel.dataset.lensTone, undefined);
      assert.equal(rootClasses.has('is-chapter-lens'), false);
      assert.equal(layers.size, 0);
      assert.equal(styles.size, 0);
    },
  };
}

await test('the field follows the projected hole and leaves panel pigment alone until the sky settles', () => {
  for (const y of [400, 1280]) {
    const site = loadLens({ chapter: true, y });
    site.click();
    site.frame();
    site.chapter(1);
    const front = site.lens.current;
    assert.equal(front.x, 500);
    assert.equal(front.y, y);
    assert.equal(front.radius, Math.max(0, y - 800));
    assert.equal(site.layers.size, 1);
    assert.ok(site.field.classes.has('field-optics'));
    assert.equal(site.field['aria-hidden'], 'true');
    assert.equal(site.field.values.get('--source-x'), '500px');
    assert.equal(site.field.values.get('--source-y'), y + 'px');
    assert.equal(site.panel.dataset.lensTone, 'dark');
    const daylight = () => parseFloat(site.styles.get('--lens-day'));
    const ink = () => parseFloat(site.styles.get('--lens-ink'));
    for (let i = 0; i < 23; i++) {
      site.frame();
      assert.equal(daylight(), 0);
      assert.equal(ink(), 0);
      if (i < 22) assert.ok(front.progress < 1);
    }
    assert.equal(front.progress, 1);
    assert.equal(front.day, 1);
    assert.ok(front.pull === 0);
    assert.match(site.field.values.get('--optics'), /blur\(.+brightness\(/);
    assert.ok(front.starLoss > 0 && front.afterimage > 0);
    const { radius } = front;
    const steps = [];
    for (let i = 0; i < 8; i++) {
      site.frame(16);
      assert.equal(front.radius, radius);
      assert.equal(front.progress, 1);
      steps.push(daylight());
      assert.ok([0, 100].includes(ink()));
    }
    assert.ok(steps[0] > 0 && steps[0] < 100);
    assert.deepEqual(steps, [...steps].sort((a, b) => a - b));
    assert.equal(steps.at(-1), 100);
    assert.equal(site.panel.dataset.lensTone, 'light');
    site.click();
    for (let i = 1; i < steps.length; i++) {
      site.frame(16);
      assert.equal(daylight(), steps.at(-1 - i));
    }
    site.finish();
    site.assertSettled('dark');
    assert.equal(site.panel.dataset.lensTone, undefined);
    assert.deepEqual(site.writes, []);
    site.click();
    site.chapter(0.9);
    site.assertSettled('light');
    assert.deepEqual(site.writes, [['gudu-theme', 'light']]);
  }
});

await test('a delayed GPU frame cannot start the panel transition early', () => {
  const site = loadLens({ chapter: true });
  site.click();
  for (let i = 0; i < 23; i++) site.frame();
  site.betweenFrames(64);
  assert.ok(site.lens.current.progress < 1);
  assert.equal(parseFloat(site.styles.get('--lens-day')), 0);
  site.frame();
  const { radius, progress } = site.lens.current;
  assert.equal(progress, 1);
  const day = () => parseFloat(site.styles.get('--lens-day'));
  let previous = day();
  for (let i = 0; i < 4; i++) {
    site.betweenFrames(16);
    assert.ok(day() > previous);
    assert.equal(site.lens.current.radius, radius);
    assert.equal(site.lens.current.progress, progress);
    previous = day();
  }
  site.click();
  site.betweenFrames(1);
  assert.ok(day() <= previous && previous - day() < 2);
  site.finish();
  site.assertSettled('dark');
  assert.deepEqual(site.writes, []);
});

await test('full-field recovery outlasts the glass transition, then saves just the final preference', () => {
  const site = loadLens({ chapter: true });
  for (const [i, target] of ['light', 'dark'].entries()) {
    site.click();
    for (let frame = 0; frame < 24; frame++) site.frame();
    const front = site.lens.current;
    const alpha = () => parseFloat(site.styles.get('--lens-alpha'));
    assert.equal(front.progress, 1);
    assert.equal(front.day, Number(!i));
    assert.equal(alpha(), 0.88);
    for (let frame = 0; frame < 4; frame++) site.frame();
    const peak = alpha(), loss = front.starLoss;
    assert.equal(site.panel.dataset.lensTone, target);
    if (i) assert.ok(peak > 0.5 && peak < 0.65);
    else assert.equal(peak, 0.88);
    for (let frame = 0; frame < 7; frame++) site.frame();
    assert.ok(site.field.classes.has('field-recovering'));
    assert.ok(front.starLoss < loss && front.starLoss > 0);
    if (i) assert.ok(alpha() > peak && alpha() < 0.88);
    assert.equal(site.writes.length, i);
    site.finish();
    site.assertSettled(target);
    assert.deepEqual(site.writes[i], ['gudu-theme', target]);
  }
  assert.equal(site.writes.length, 2);
});

await test('reducing motion or resizing during recovery removes the field and restores clean styles', () => {
  for (const interrupt of ['reduce', 'resize']) {
    const site = loadLens({ chapter: true });
    site.click();
    for (let i = 0; i < 28; i++) site.frame();
    assert.equal(site.layers.size, 1);
    site[interrupt]();
    site.assertSettled('light');
    assert.deepEqual(site.writes, [['gudu-theme', 'light']]);
  }
});

await test('the default hero lens saves only completed switches, in both directions', () => {
  const site = loadLens();
  for (const [i, target] of ['light', 'dark'].entries()) {
    site.click();
    site.frame();
    assert.equal(site.lens.target, target);
    assert.equal(site.stage.dataset.transition, 'lens');
    assert.equal(site.layers.size, 0);
    assert.equal(site.lens.current.opening, target === 'light');
    assert.equal(site.writes.length, i);
    site.finish();
    site.assertSettled(target);
    assert.deepEqual(site.writes[i], ['gudu-theme', target]);
  }
});

await test('a second click retraces the lens without writing a transient theme', () => {
  const site = loadLens();
  site.click();
  for (let i = 0; i < 9; i++) site.frame();
  const radius = site.lens.current.radius;
  site.click();
  assert.equal(site.lens.current.radius, radius);
  site.frame();
  assert.ok(site.lens.current.radius < radius);
  site.finish();
  site.assertSettled('dark');
  assert.deepEqual(site.writes, []);
});

await test('reduced motion, static scenes, ink and resize settle the requested theme', () => {
  for (const chapter of [true, false]) {
    for (const settings of [{ reduced: true }, { live: false }, { style: 'ink' }, {}]) {
      const site = loadLens({ chapter, ...settings });
      site.click();
      if (!Object.keys(settings).length) { site.frame(); site.resize(); }
      site.assertSettled('light');
      assert.deepEqual(site.writes, [['gudu-theme', 'light']]);
    }
  }
});
