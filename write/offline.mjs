import { engineCache, enginePaths } from './resources.mjs';
import { validateScene } from '../js/mc-replay.mjs';

const site = new URL('../', import.meta.url);
const sceneCache = 'gudu-write-scenes-v1';
const sceneId = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
let installing;
export function prepareOffline() {
  installing ??= install().catch(error => { installing = undefined; throw error; });
  return installing;
}
async function install() {
  if (!navigator.serviceWorker || !window.isSecureContext) throw Error('离线写作需要通过 HTTPS 或 localhost 打开。');
  const registration = await navigator.serviceWorker.register(new URL('sw.js', import.meta.url), { type: 'module', updateViaCache: 'none' });
  if (!registration.active) {
    await new Promise((resolve, reject) => {
      const worker = registration.installing ?? registration.waiting;
      if (!worker) return reject(Error('离线安装尚未完成，请联网重试。'));
      function changed() {
        if (worker.state === 'activated') { worker.removeEventListener('statechange', changed); resolve(); }
        if (worker.state === 'redundant') { worker.removeEventListener('statechange', changed); reject(Error('下载离线编辑器失败，请检查网络和可用空间后重试。')); }
      }
      worker.addEventListener('statechange', changed);
      changed();
    });
  }
  // A new installation claims the open page during activation.
  if (!navigator.serviceWorker.controller) await navigator.serviceWorker.ready;
}

function filesByPath(attachments) {
  return new Map(attachments.map(file => [file.path, file.blob]));
}
function sceneFiles(id, scene) {
  const base = 'assets/minecraft/' + id + '/';
  return [...new Set([scene.schematic, scene.poster, ...Object.values(scene.bookmarks ?? {}).map(mark => mark.poster)]
    .filter(Boolean).map(path => base + path))];
}
async function downloadAsset(path, cache) {
  const url = new URL(path, site).href;
  const fresh = new URL(url);
  fresh.searchParams.set('writer-download', '1');
  let response;
  try {
    response = await fetch(fresh, { cache: 'no-store' });
  } catch (error) {
    response = await cache.match(url);
    if (!response) throw error;
  }
  if (!response.ok) throw Error(`无法下载 ${path}（HTTP ${response.status}）。`);
  return response;
}
async function download(cache, paths, onProgress) {
  let count = 0;
  for (const path of paths) {
    const url = new URL(path, site).href;
    if (!(await cache.match(url))) {
      const response = await fetch(url);
      if (!response.ok) throw Error(`无法下载 ${path}（HTTP ${response.status}）。`);
      await cache.put(url, response);
    }
    onProgress(`正在准备离线资源 ${++count}/${paths.length}`);
  }
}
export async function cacheScene(id, attachments = [], onProgress = () => {}) {
  if (!sceneId.test(id)) throw Error('场景名称只接受小写英文、数字和连字符。');
  await prepareOffline();
  const files = filesByPath(attachments);
  const cache = await caches.open(sceneCache);
  const path = `assets/minecraft/${id}/scene.json`;
  const source = files.has(path) ? new Response(files.get(path)) : await downloadAsset(path, cache);
  const scene = validateScene(await source.clone().json());
  const resources = await caches.open(engineCache);
  await download(resources, enginePaths, onProgress);
  for (const asset of sceneFiles(id, scene)) {
    if (files.has(asset)) continue;
    onProgress(`正在下载 ${asset.split('/').at(-1)}`);
    const response = await downloadAsset(asset, cache);
    await cache.put(new URL(asset, site), response);
  }
  // Imported blobs are already in the draft. Never shadow a published scene
  // with locally edited JSON. Publish the manifest after its companions exist.
  if (!files.has(path)) await cache.put(new URL(path, site), source);
}
export async function isSceneCached(id, attachments = []) {
  if (!globalThis.caches || !sceneId.test(id)) return false;
  try {
    const files = filesByPath(attachments);
    const cache = await caches.open(sceneCache);
    const path = `assets/minecraft/${id}/scene.json`;
    const source = files.has(path) ? new Response(files.get(path)) : await cache.match(new URL(path, site));
    if (!source) return false;
    const scene = validateScene(await source.json());
    const resources = await caches.open(engineCache);
    const present = await Promise.all([
      ...enginePaths.map(path => resources.match(new URL(path, site))),
      ...sceneFiles(id, scene).filter(path => !files.has(path)).map(path => cache.match(new URL(path, site))),
    ]);
    return present.every(Boolean);
  } catch { return false; }
}

const previews = new WeakMap();
const blobKeys = new WeakMap();
let nextBlobKey = 0;
export function showPreview(iframe, { html, title, meta, attachments = [] }) {
  const data = { type: 'writer-preview', html, title, meta, attachments: attachments.map(({path, blob}) => {
    if (!blobKeys.has(blob)) blobKeys.set(blob, ++nextBlobKey);
    return {path, blob, key: blobKeys.get(blob)};
  }) };
  if (!previews.has(iframe)) {
    iframe.addEventListener('load', () => iframe.contentWindow?.postMessage(previews.get(iframe), location.origin));
  }
  previews.set(iframe, data);
  iframe.contentWindow?.postMessage(data, location.origin);
}
