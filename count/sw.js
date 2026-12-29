// Stock count counter app: keeps the page available with no signal. Only our own files are cached;
// data calls go to the network, and unsent counts live in IndexedDB (never touched here).
const CACHE = 'sc-count-v10';
const SHELL = ['./', 'index.html', 'app.js', 'count.css', 'manifest.webmanifest', '../assets/dfl-logo-white.png', 'icon-192.png', 'apple-touch-icon.png', '../assets/favicon.png'];
self.addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => Promise.all(SHELL.map(u =>
  c.add(new Request(u, { cache: 'reload' })).catch(() => {})))).then(() => self.skipWaiting())));
self.addEventListener('activate', e => e.waitUntil(caches.keys()
  .then(ks => Promise.all(ks.filter(k => k.startsWith('sc-count-') && k !== CACHE).map(k => caches.delete(k))))
  .then(() => self.clients.claim())));
self.addEventListener('fetch', e => {
  const req = e.request, url = new URL(req.url);
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;
  // Network first so a fix shows up straight away; cache when offline.
  e.respondWith(fetch(req).then(res => {
    if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)).catch(() => {}); }
    return res;
  }).catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match('index.html'))));
});
