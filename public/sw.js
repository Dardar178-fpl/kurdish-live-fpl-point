// Network-first everywhere (owner audit 2026-12-14): visitors always get the
// freshest page/code; cache is only an offline fallback, never stale shell.
const CACHE = 'klfp-shell-v10';
const DATA_CACHE = 'klfp-data-v10';
self.addEventListener('install', e => { self.skipWaiting(); });
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(ks => Promise.all(ks.filter(k => k !== CACHE && k !== DATA_CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin) return;
  const cacheName = (url.pathname.startsWith('/api/') || url.pathname.endsWith('.json')) ? DATA_CACHE : CACHE;
  e.respondWith(fetch(e.request).then(res => {
    const copy = res.clone();
    caches.open(cacheName).then(c => c.put(e.request, copy));
    return res;
  }).catch(() => caches.match(e.request)));
});
