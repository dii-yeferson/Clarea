const CACHE_NAME = 'clarea-offline-v1';
const OFFLINE_PATH = '/offline.html';
const OFFLINE_STYLE = '/offline.css';

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_NAME);
    const resources = [OFFLINE_PATH, OFFLINE_STYLE].map(path =>
      new Request(new URL(path, self.location.origin), {cache: 'reload'}));
    await cache.addAll(resources);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => {
  event.waitUntil((async () => {
    const cacheNames = await caches.keys();
    await Promise.all(cacheNames.filter(name => (name.startsWith('hemovia-offline-') || name.startsWith('clarea-offline-')) && name !== CACHE_NAME)
      .map(name => caches.delete(name)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', event => {
  const {request} = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  const fromCache = path => caches.open(CACHE_NAME).then(cache => cache.match(new URL(path, url.origin)));
  if (url.pathname === OFFLINE_STYLE && !url.search) {
    event.respondWith(fromCache(OFFLINE_STYLE).then(response => response || fetch(request)));
  } else if (request.mode === 'navigate' && ['/', '/index.html'].includes(url.pathname)) {
    // The only cached content is the generic guide and its styles.
    event.respondWith(fetch(request).catch(async () =>
      await fromCache(OFFLINE_PATH) || Response.error()));
  }
});
