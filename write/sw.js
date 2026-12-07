import { engineCache, enginePaths, shellCache, shellPaths } from './resources.mjs';

const site = new URL('../', self.registration.scope);
const urlFor = path => new URL(path, site).href;
const scenesCache = 'gudu-write-scenes-v1';
const imagePath = new URL('assets/posts/', site).pathname;

self.addEventListener('install', event => {
  // Install the new worker atomically. An open editor keeps its running version
  // until its windows have closed, including while a draft is being saved.
  const requests = paths => paths.map(path => new Request(urlFor(path), { cache: 'reload' }));
  event.waitUntil((async () => {
    const shell = await caches.open(shellCache);
    await shell.addAll(requests([...shellPaths, 'write/resources.mjs']));
    // Devices that opted into 3D should still play their saved scenes after
    // an editor update. Keep the old worker active if this download fails.
    for (const name of await caches.keys()) {
      if (!name.startsWith('gudu-write-engine-') || name === engineCache) continue;
      if (await (await caches.open(name)).match(urlFor('js/vendor/mc-engine.mjs'))) {
        const engine = await caches.open(engineCache);
        await engine.addAll(requests(enginePaths));
        break;
      }
    }
  })());
});
self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    for (const name of await caches.keys()) {
      if ((name.startsWith('gudu-write-shell-') && name !== shellCache) ||
          (name.startsWith('gudu-write-engine-') && name !== engineCache)) await caches.delete(name);
    }
    await self.clients.claim();
  })());
});
self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET' || request.headers.has('Authorization')) return;
  const url = new URL(request.url);
  if (url.origin !== site.origin) return;
  const navigation = request.mode === 'navigate' && url.pathname === new URL(self.registration.scope).pathname;
  const key = navigation ? urlFor('write/index.html') : request;
  event.respondWith((async () => {
    if (url.pathname.startsWith(imagePath)) {
      const images = await caches.open(scenesCache);
      let response;
      try { response = await fetch(request); }
      catch (error) {
        const saved = await images.match(request);
        if (saved) return saved;
        throw error;
      }
      if (response.ok && response.headers.get('Content-Type')?.startsWith('image/')) {
        try { await images.put(request, response.clone()); } catch { /* The online image remains usable if storage is full. */ }
      }
      return response;
    }
    for (const name of [shellCache, engineCache, scenesCache]) {
      const hit = await (await caches.open(name)).match(key, { ignoreSearch: request.mode === 'navigate' });
      if (hit) return hit;
    }
    return fetch(request);
  })());
});
