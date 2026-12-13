// Lite speed pass (2026-12-14): cache-first app shell with background
// revalidation so repeat visits open instantly even on very slow mobile
// data; live data stays network-first with a cached fallback offline.
const CACHE = 'klfp-shell-v4';
const DATA_CACHE = 'klfp-data-v4';
const SHELL = ['/', '/app.js', '/header-lion.png', '/hero.webp', '/hero.jpg', '/trophy.png', '/favicon.png'];
self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k !== CACHE && k !== DATA_CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/') || url.pathname.endsWith('.json')) {
    e.respondWith(fetch(e.request).then(res => {
      const copy = res.clone();
      caches.open(DATA_CACHE).then(c => c.put(e.request, copy));
      return res;
    }).catch(() => caches.match(e.request)));
    return;
  }
  e.respondWith(caches.match(e.request).then(hit => {
    const network = fetch(e.request).then(res => {
      const copy = res.clone();
      caches.open(CACHE).then(c => c.put(e.request, copy));
      return res;
    }).catch(() => hit);
    return hit || network;
  }));
});
