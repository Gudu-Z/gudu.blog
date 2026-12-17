import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { dayColor, dayPaper, nightSky } from './day-palette.mjs';

const root = new URL('../', import.meta.url);
const read = path => readFile(new URL(path, root), 'utf8');
const source = await read('js/site-theme.js');
const pageLens = await read('js/page-lens.js');
const cssFiles = (await readdir(new URL('css/', root))).filter(name => name.endsWith('.css'));

// A minimal document: one toggle button, the theme-color meta and storage.
function loadSiteTheme({ search = '', saved = null, storageBlocked = false } = {}) {
  const classes = new Set();
  const documentListeners = new Map();
  const windowListeners = new Map();
  const storage = new Map(saved === null ? [] : [['gudu-theme', saved]]);
  const writes = [];
  const frames = [];
  const events = [];
  const meta = { setAttribute(name, value) { this[name] = value; } };
  const button = { attributes: {}, setAttribute(name, value) { this.attributes[name] = value; } };
  const document = {
    documentElement: { dataset: {}, classList: { add: name => classes.add(name), remove: name => classes.delete(name) } },
    querySelector: selector => (selector === 'meta[name="theme-color"]' ? meta : null),
    querySelectorAll: selector => (selector === '[data-theme-toggle]' ? [button] : []),
    addEventListener: (type, listener) => documentListeners.set(type, listener),
  };
  const localStorage = {
    getItem(key) { if (storageBlocked) throw new Error('blocked'); return storage.get(key) ?? null; },
    setItem(key, value) { if (storageBlocked) throw new Error('blocked'); writes.push(value); storage.set(key, value); },
  };
  const window = {
    location: { search },
    addEventListener: (type, listener) => windowListeners.set(type, listener),
    dispatchEvent(event) {
      events.push(event);
      windowListeners.get(event.type)?.(event);
    },
  };
  class CustomEvent { constructor(type, init) { this.type = type; this.detail = init?.detail; } }
  const context = {
    window, document, localStorage, URLSearchParams, CustomEvent,
    requestAnimationFrame: callback => frames.push(callback), cancelAnimationFrame() {},
  };
  runInNewContext(source, context);
  return {
    theme: () => document.documentElement.dataset.theme, classes, meta, button, storage, writes, events,
    click: inside => documentListeners.get('click')({ target: { closest: () => (inside ? button : null) } }),
    otherTab: value => windowListeners.get('storage')({ key: 'gudu-theme', newValue: value }),
    ready: () => documentListeners.get('DOMContentLoaded')(),
    flushFrames() { while (frames.length) frames.shift()(); },
    frame(time) { for (const callback of frames.splice(0)) callback(time); },
    context, windowListeners,
    api: window.SiteTheme,
  };
}

await test('night is the default, and a saved day choice applies before the first paint', () => {
  const night = loadSiteTheme();
  assert.equal(night.theme(), 'dark');
  assert.equal(night.meta.content, nightSky);
  const day = loadSiteTheme({ saved: 'light' });
  assert.equal(day.theme(), 'light');
  assert.equal(day.meta.content, dayPaper);
  day.ready();
  assert.equal(day.button.attributes['aria-pressed'], 'true');
  for (const saved of ['', 'LIGHT', 'sepia']) assert.equal(loadSiteTheme({ saved }).theme(), 'dark', saved);
});

await test('a ?theme preview never overwrites the saved choice', () => {
  const preview = loadSiteTheme({ search: '?theme=light', saved: 'dark' });
  assert.equal(preview.theme(), 'light');
  assert.deepEqual(preview.writes, []);
  assert.equal(loadSiteTheme({ search: '?theme=sepia', saved: 'light' }).theme(), 'light');
});

await test('the toggle saves the choice, announces it once, and skips transitions for one frame', () => {
  const site = loadSiteTheme();
  site.click(false);
  assert.equal(site.theme(), 'dark', 'clicks elsewhere do nothing');
  site.click(true);
  assert.equal(site.theme(), 'light');
  assert.equal(site.storage.get('gudu-theme'), 'light');
  assert.equal(site.button.attributes['aria-pressed'], 'true');
  assert.deepEqual(site.events.map(event => [event.type, event.detail.theme]), [['site:theme', 'light']]);
  assert.ok(site.classes.has('is-theme-switching'));
  site.flushFrames();
  assert.ok(!site.classes.has('is-theme-switching'));
  site.api.set('light');
  assert.equal(site.events.length, 1, 'an unchanged theme is not announced again');
  site.api.toggle();
  assert.equal(site.theme(), 'dark');
  assert.equal(site.meta.content, nightSky);
});

await test('another tab\'s choice applies here without writing it back', () => {
  const site = loadSiteTheme();
  site.otherTab('light');
  assert.equal(site.theme(), 'light');
  assert.deepEqual(site.writes, []);
});

await test('blocked storage still allows a session-only switch', () => {
  const site = loadSiteTheme({ storageBlocked: true });
  assert.equal(site.theme(), 'dark');
  assert.equal(site.api.set('light'), 'light');
  assert.equal(site.theme(), 'light');
});

function headerPage({ reduced = false, scene = 'sky', filter = false, hidden = false } = {}) {
  const site = loadSiteTheme();
  const { document } = site.context;
  const layers = new Set(), styles = new Map(), attrs = new Map();
  const palette = () => {
    const values = new Map();
    return {
      setProperty(name, value) { values.set(name, value); },
      removeProperty(name) { values.delete(name); },
      get day() { return values.get('--lens-day'); },
    };
  };
  const page = document.documentElement.style = palette();
  const proof = { documentElement: { style: palette(), classList: new Set() }, body: {}, querySelector: () => true };
  proof.documentElement.classList.remove = name => proof.documentElement.classList.delete(name);
  const sky = {
    style: { filter: 'none' },
    getBoundingClientRect: () => ({ width: 1000, height: 800 }),
    after: layer => layers.add(layer),
  };
  const editor = {
    getBoundingClientRect: () => ({ width: 480, height: 720 }),
    append: layer => layers.add(layer),
  };
  const elements = new Map([
    ['.header-theme[data-theme-toggle]', site.button],
    ['#hero-stage', scene === 'hero' && {}],
    ['.article-sky, .lost-sky', scene === 'sky' && sky],
    ['.edit-pane', (scene === 'editor' || scene === 'split') && editor],
    ['#preview', scene === 'split' && { contentDocument: proof, getBoundingClientRect: editor.getBoundingClientRect }],
  ]);
  document.hidden = hidden;
  document.querySelector = selector => elements.get(selector) || null;
  document.createElement = name => {
    if (name === 'canvas') return {
      getContext: () => ({
        createImageData: (w, h) => ({ data: new Uint8ClampedArray(w * h * 4) }),
        putImageData() {},
      }),
      toDataURL: () => 'data:image/png;base64,',
    };
    return {
      style: { setProperty: (k, v) => styles.set(k, v) },
      setAttribute: (k, v) => attrs.set(k, v),
      querySelector: tag => ({ setAttribute: (k, v) => attrs.set(tag + '.' + k, v) }),
      remove() { layers.delete(this); },
    };
  };
  site.button.getBoundingClientRect = () => assert.fail('the toggle must not locate the wave');
  site.button.click = () => site.click(true);
  runInNewContext(pageLens, {
    ...site.context, innerWidth: 1200, innerHeight: 900,
    CSS: { supports: () => filter }, performance: { now: () => 0 },
    matchMedia: () => ({ matches: reduced, addEventListener() {} }),
  });
  return { ...site, sky, layers, styles, attrs, page, proof: proof.documentElement };
}

await test('the standalone lens never takes the chapter switch away from the live black hole', () => {
  const site = headerPage({ scene: 'hero' });
  let clicked;
  site.api.useSwitcher({ request(target, button) { clicked = { target, button }; } });
  site.button.click();
  assert.deepEqual(clicked, { target: 'light', button: site.button });
  assert.equal(site.layers.size, 0);
  assert.deepEqual(site.writes, []);
});

await test('full-field optics cover the page without intercepting input and restore the original chapter glass', async () => {
  const glass = css => css.match(/--chapter-panel:\s*([^;]+);/)[1];
  const endpoints = glass(await read('css/chapters.css')).match(/rgb\([^)]+\)/g);
  const css = await read('css/theme-lens.css');
  const fallback = /var\(--lens-alpha,\s*0?\.88\)/g;
  const animated = glass(css);
  assert.match(animated, /color-mix\(in srgb/);
  assert.match(animated, fallback);
  assert.deepEqual(new Set(animated.replace(fallback, '88%').match(/rgb\([^)]+\)/g)), new Set(endpoints));
  for (const color of endpoints) assert.match(color, /\/ 88%\)/);
  const field = css.match(/\.field-optics\s*\{([^}]+)\}/)[1];
  assert.match(field, /position:\s*fixed/);
  assert.match(field, /inset:\s*0/);
  assert.match(field, /pointer-events:\s*none/);
  assert.match(field, /backdrop-filter:\s*var\(--optics\)/);
});

await test('only the sky refracts, from its own centre, and the page changes palette as one', async () => {
  const css = await read('css/page-lens.css');
  assert.match(css, /\.page-lens\s*\{[^}]*z-index:\s*-\d+/);
  assert.doesNotMatch(css, /::view-transition|backdrop-filter/);
  const site = headerPage({ filter: true });
  for (const target of ['light', 'dark']) {
    const from = site.theme();
    site.button.click();
    assert.equal(site.page.day, target === 'light' ? '0%' : '100%');
    assert.equal(site.layers.size, 1);
    assert.ok(site.classes.has('is-page-lens'));
    assert.equal(site.styles.get('--origin'), '500px 400px');
    assert.equal(site.sky.style.filter, 'url(#page-field)');
    site.frame(80);
    const early = parseFloat(site.styles.get('--radius'));
    for (let time = 160; time <= 400; time += 80) site.frame(time);
    assert.ok(parseFloat(site.styles.get('--radius')) > early);
    assert.ok(Math.abs(site.attrs.get('feDisplacementMap.scale')) > 0);
    assert.equal(site.theme(), from);
    const before = parseFloat(site.page.day);
    assert.ok(before > 0 && before < 100);
    site.frame(480);
    const after = parseFloat(site.page.day);
    assert.ok(after > 0 && after < 100);
    assert.equal(after > before, target === 'light');
    assert.equal(site.theme(), target);
    assert.notEqual(site.storage.get('gudu-theme'), target);
    for (let time = 560; time <= 960; time += 80) site.frame(time);
    assert.equal(site.theme(), target);
    assert.equal(site.storage.get('gudu-theme'), target);
    assert.ok(!site.classes.has('is-page-lens'));
    assert.equal(site.layers.size, 0);
    assert.equal(site.page.day, undefined);
    assert.equal(site.sky.style.filter, 'none');
  }
  assert.deepEqual(site.writes, ['light', 'dark']);
});

await test('editor and preview share one continuous tone, including reversal and cancellation', () => {
  const site = headerPage({ scene: 'split' });
  site.button.click();
  for (let time = 80; time <= 400; time += 80) site.frame(time);
  const sample = site.page.day;
  site.frame(480);
  assert.notEqual(site.page.day, sample);
  assert.equal(site.proof.style.day, site.page.day);
  assert.ok(site.proof.classList.has('is-page-lens'));
  site.button.click();
  site.frame(560);
  assert.equal(site.page.day, sample);
  assert.equal(site.proof.style.day, sample);
  site.windowListeners.get('beforeinput')();
  assert.equal(site.page.day, undefined);
  assert.equal(site.proof.style.day, undefined);
  assert.ok(!site.proof.classList.has('is-page-lens'));
  assert.deepEqual(site.writes, []);
});

await test('the editor lens fits the writing pane and settles before input', () => {
  const site = headerPage({ scene: 'editor' });
  site.button.click();
  assert.equal(site.layers.size, 1);
  assert.ok(site.attrs.has('data-paper'));
  assert.equal(site.styles.get('--origin'), '240px 360px');
  site.windowListeners.get('beforeinput')();
  assert.equal(site.layers.size, 0);
  assert.deepEqual(site.writes, ['light']);
});

await test('a second press can reverse after the palette changes, even without SVG filters', () => {
  const site = headerPage();
  site.button.click();
  for (let time = 80; time <= 560; time += 80) site.frame(time);
  assert.equal(site.theme(), 'light');
  const radius = parseFloat(site.styles.get('--radius'));
  site.button.click();
  site.frame(640);
  assert.equal(site.layers.size, 1);
  assert.ok(parseFloat(site.styles.get('--radius')) < radius);
  for (let time = 720; time <= 1200; time += 80) site.frame(time);
  assert.equal(site.layers.size, 0);
  assert.ok(!site.classes.has('is-page-lens'));
  assert.equal(site.theme(), 'dark');
  assert.deepEqual(site.writes, []);
});

await test('no background, reduced motion, hidden tabs and interruptions settle immediately', () => {
  for (const settings of [{ scene: 'none' }, { reduced: true }, { hidden: true }, { event: 'wheel' }, { event: 'resize' }]) {
    const site = headerPage(settings);
    site.button.click();
    if (settings.event) site.windowListeners.get(settings.event)();
    assert.equal(site.theme(), 'light');
    assert.deepEqual(site.writes, ['light']);
    assert.equal(site.layers.size, 0);
    assert.ok(!site.classes.has('is-page-lens'));
  }
});

// Every color the CSS paints must name both of its themes.
function colorLiterals(text) {
  const comments = [...text.matchAll(/\/\*[\s\S]*?\*\//g)].map(match => [match.index, match.index + match[0].length]);
  const outside = index => !comments.some(([start, end]) => index >= start && index < end);
  const spans = [];
  for (const match of text.matchAll(/light-dark\(/g)) {
    let depth = 0, end = match.index + 'light-dark'.length;
    for (; end < text.length; end++) {
      if (text[end] === '(') depth++;
      else if (text[end] === ')' && --depth === 0) break;
    }
    if (outside(match.index)) spans.push([match.index, end, text.slice(match.index + 'light-dark('.length, end)]);
  }
  const literals = [...text.matchAll(/(?<![\w-])(#(?:[0-9a-f]{8}|[0-9a-f]{6}|[0-9a-f]{3,4})(?![\w-])|rgba?\()/gi)]
    .filter(match => outside(match.index)).map(match => match.index);
  return { spans, literals };
}

function declaration(text, index) {
  for (let i = index - 1, depth = 0; i >= 0; i--) {
    if (text[i] === ')') depth++;
    else if (text[i] === '(') depth--;
    else if (depth <= 0 && '{;}'.includes(text[i])) {
      const head = text.slice(i + 1, index);
      return text[i] === "}" ? `prelude ${head.trim()}` : head.slice(0, head.indexOf(":")).trim();
    }
  }
  return '';
}

await test('every CSS color pairs a day value with its night value', async () => {
  const exempt = /^(-webkit-)?mask(-image)?$|-mask$|^initial-value$|^prelude @supports/;
  for (const name of cssFiles) {
    const text = await read(`css/${name}`);
    const { spans, literals } = colorLiterals(text);
    for (const index of literals) {
      if (spans.some(([start, end]) => index > start && index < end)) continue;
      const property = declaration(text, index);
      assert.match(property, exempt, `${name}: ${text.slice(index, index + 24)} in "${property}" needs light-dark(day, night)`);
    }
    for (const [, , inner] of spans) {
      const parts = [];
      let depth = 0, from = 0;
      for (let i = 0; i < inner.length; i++) {
        if (inner[i] === '(') depth++;
        else if (inner[i] === ')') depth--;
        else if (inner[i] === ',' && depth === 0) { parts.push(inner.slice(from, i)); from = i + 1; }
      }
      parts.push(inner.slice(from));
      assert.equal(parts.length, 2, `${name}: light-dark(${inner}) needs exactly a day and a night color`);
      for (const part of parts) assert.match(part.trim(), /^(#[0-9a-f]{3,8}|rgba?\(.+\))$/i, `${name}: ${part}`);
    }
  }
});

await test('pages pick their theme before any stylesheet and pair every logo with its day artwork', async () => {
  const posts = (await readdir(new URL('posts/', root)).catch(() => [])).filter(name => name.endsWith('.html')).map(name => `posts/${name}`);
  for (const path of ['index.html', '404.html', 'write/index.html', ...posts]) {
    const html = await read(path);
    const script = html.indexOf('js/site-theme.js');
    assert.ok(script > 0 && script < html.indexOf('rel="stylesheet"'), `${path} must apply the theme before its first stylesheet`);
    // Every header has the toggle; on the home page the hero's black sphere is one too.
    assert.equal(html.match(/data-theme-toggle/g)?.length, path === 'index.html' ? 2 : 1, `${path} theme toggles`);
    if (path === 'index.html') {
      assert.match(html, /<figure class="black-hole"[^>]*>(?:(?!<\/figure>)[\s\S])*<button class="black-hole-switch" type="button" data-theme-toggle aria-label="日间模式" aria-pressed="false"><\/button>\s*<\/figure>/,
        'the black sphere is a labelled button inside the black hole figure');
      assert.match(html, /js\/theme-lens\.js/, 'the hero retains its own lens');
      assert.match(html, /css\/theme-lens\.css/, 'the hero uses its background lens styles');
      assert.doesNotMatch(html, /(?:js|css)\/page-lens\./, 'chapters share the live scene');
    } else {
      assert.doesNotMatch(html, /js\/theme-jets\.js/, `${path} needs no beam controller`);
      assert.match(html, /<script src="[^"]*js\/page-lens\.js[^"]*" defer><\/script>/, `${path} animates its header toggle`);
      assert.match(html, /href="[^"]*css\/page-lens\.css/, `${path} loads the lens styles`);
    }
    const logos = html.match(/<img class="brand-logo"/g)?.length ?? 0;
    assert.ok(logos > 0);
    assert.equal(html.match(/<img class="brand-logo brand-logo-day"/g)?.length, logos, `${path} pairs each logo`);
  }
});

const luminance = hex => {
  const channels = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map(c => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
};
const contrast = (a, b) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

await test('the day palette mirrors night contrast and keeps the brand orange and shadows', () => {
  assert.equal(dayColor(nightSky), dayPaper);
  assert.equal(dayColor('#f06446'), '#f06446');
  assert.equal(dayColor('#f0644633'), '#f0644633');
  assert.equal(dayColor('rgb(0 0 0 / 24%)'), 'rgb(0 0 0 / 10.8%)');
  assert.equal(dayColor('#9d9da33d').slice(-2), '3d', 'a tint keeps its opacity');
  assert.equal(dayColor('rgb(170 188 202 / var(--opacity))').endsWith('/ var(--opacity))'), true);
  // Night text against the sky, and its day counterpart against the paper.
  for (const [text, minimum] of [['#e6e9ec', 12], ['#a0a0aa', 6], ['#f69b85', 4.5]]) {
    const day = dayColor(text);
    assert.ok(contrast(day, dayPaper) >= minimum, `${text} → ${day} on paper: ${contrast(day, dayPaper).toFixed(2)}`);
  }
  assert.ok(Math.abs(contrast(dayColor('#a0a0aa'), dayPaper) - contrast('#a0a0aa', nightSky)) < 1.5,
    'secondary text keeps about the same contrast in both themes');
});
