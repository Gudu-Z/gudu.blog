import { isSceneCached } from './offline.mjs';

const article = document.querySelector('article');
const heading = document.querySelector('h1');
const deck = document.querySelector('.article-deck');
const facts = document.querySelector('.article-facts');
const category = facts.querySelector('.article-category');
const date = facts.querySelector('time');
const objects = new Map(), figures = new Map();
let latest, revision = 0;

// Keep the embedded article on the writer's current theme, including a URL
// override. The site's theme event updates any running replay in place.
if (window.frameElement && parent.SiteTheme) {
  const syncTheme = () => window.SiteTheme.set(parent.SiteTheme.current, { save: false });
  syncTheme();
  addEventListener('pageshow', () => {
    syncTheme();
    parent.addEventListener('site:theme', syncTheme);
  });
  addEventListener('pagehide', () => parent.removeEventListener('site:theme', syncTheme));
}
// This preview has no navigation of its own except internal heading links.
function keepPreview(event) {
  const link = event.target.closest?.('a');
  if (!link) return;
  event.preventDefault();
  if (link.getAttribute('href')?.startsWith('#')) {
    try { document.getElementById(decodeURIComponent(link.hash.slice(1)))?.scrollIntoView(); } catch {}
  }
}
document.addEventListener('click', keepPreview);
document.addEventListener('auxclick', keepPreview);

function syncFiles(attachments) {
  const assets = new Map();
  for (const { path, blob, key } of attachments) {
    if (!(blob instanceof Blob) || !path.startsWith('assets/')) continue;
    const href = new URL('../' + path, document.baseURI).href;
    if (objects.get(href)?.key !== key) {
      if (objects.has(href)) URL.revokeObjectURL(objects.get(href).url);
      objects.set(href, { key, url: URL.createObjectURL(blob) });
    }
    assets.set(href, objects.get(href).url);
  }
  for (const [href, { url }] of objects) if (!assets.has(href)) {
    URL.revokeObjectURL(url);
    objects.delete(href);
  }
  return assets;
}
async function update(data) {
  const sequence = ++revision;
  const assets = syncFiles(data.attachments);
  const template = document.createElement('template');
  template.innerHTML = data.html;
  const fragment = template.content;
  for (const image of fragment.querySelectorAll('img[src]')) {
    try {
      const path = new URL(image.getAttribute('src'), document.baseURI).href;
      image.src = assets.get(path) ?? path;
    } catch { image.removeAttribute('src'); }
  }
  const next = new Map();
  const reuse = [];
  for (const figure of fragment.querySelectorAll('figure.mc-scene')) {
    // parseMarkdown emits this path only for a validated mc-scene fence.
    const id = figure.dataset.src.split('/').at(-2);
    figure.dataset.mcManual = '';
    const prefix = new URL('../assets/minecraft/' + id + '/', document.baseURI).href;
    const attached = [...assets].filter(([path]) => path.startsWith(prefix));
    const signature = JSON.stringify([figure.outerHTML, attached, navigator.onLine]);
    const prior = figures.get(figure.id);
    if (prior?.signature === signature && prior.dispose) {
      next.set(figure.id, prior);
      reuse.push([figure, prior.figure]);
      continue;
    }
    const allowed = navigator.onLine || await isSceneCached(id, data.attachments);
    if (sequence !== revision) return;
    let mount;
    if (allowed) {
      try { mount = (await import('../js/mc-article.mjs')).mountReplayFigure; }
      catch { /* A partial connection can still show the rest of the article. */ }
    }
    if (sequence !== revision) return;
    next.set(figure.id, { figure, signature, mount, assets });
    if (!mount) figure.querySelector('[data-mc-status]').textContent = '此录像尚未准备好。联网后可下载供离线预览。';
  }
  if (sequence !== revision) return;
  const scrollTop = window.scrollY;
  for (const [key, item] of figures) if (next.get(key) !== item) item.dispose?.();
  figures.clear();
  for (const [key, item] of next) figures.set(key, item);
  for (const [replacement, original] of reuse) replacement.replaceWith(original);
  heading.textContent = data.title;
  heading.hidden = !data.title;
  const meta = data.meta ?? {};
  deck.textContent = meta.deck ?? '';
  deck.hidden = !meta.deck;
  category.textContent = meta.category ?? '';
  category.closest('div').hidden = !meta.category;
  date.dateTime = meta.date ?? '';
  date.textContent = date.dateTime.replaceAll('-', '.');
  date.closest('div').hidden = !meta.date;
  facts.hidden = !meta.date && !meta.category;
  article.replaceChildren(fragment);
  for (const item of figures.values()) if (item.mount && !item.dispose) {
    item.dispose = item.mount(item.figure, item.assets);
  }
  window.scrollTo(0, scrollTop);
}
function refresh() {
  if (latest) update(latest).catch(error => {
    console.warn('写作预览失败', error);
  });
}
addEventListener('message', event => {
  if (event.source !== parent || event.origin !== location.origin || event.data?.type !== 'writer-preview') return;
  latest = event.data;
  refresh();
});
addEventListener('online', refresh);
addEventListener('offline', refresh);
