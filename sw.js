// Keeps the site working without internet: fresh version when online, the saved one when not.
const CACHE = 'cutout-v2';
const FILES = ['./', './manifest.webmanifest', './icon-192.png', './icon-512.png', './hand/worker.js', './hand/nails.bin'];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith('cutout-') && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  // Pictures by link and other sites go straight to the network
  if (e.request.method !== 'GET' || url.origin !== location.origin || !url.href.startsWith(self.registration.scope)) return;
  const key = e.request.mode === 'navigate' ? './' : e.request;
  e.respondWith((async () => {
    const cache = await caches.open(CACHE);
    const saved = await cache.match(key, { ignoreSearch: true });
    const fresh = fetch(e.request).then(res => {
      if (res.ok && !res.redirected) cache.put(key, res.clone());
      return res;
    });
    if (!saved) return fresh;
    // A weak connection must not hold up the start
    const wait = new Promise(done => setTimeout(done, 3000, saved));
    e.waitUntil(fresh.catch(() => {}));
    return Promise.race([fresh.catch(() => saved), wait]);
  })());
});
