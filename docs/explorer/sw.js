// Service worker of Mapsmith: keeps the app files so it opens offline.
// Network first, so a new version arrives as soon as you are online; ECU files are never cached
// (they are read by the page itself and never fetched).
const CACHE = 'mapsmith-1.4.0';
const FILES = ['./', './index.html', './core.js', './ppc.js', './tricore.js', './c167.js', './vle.js', './ecu-ui.css', './ecu-ui-r2.css', './ecu-ui-r3.css', './ecu-ui-r4.css', './ecu-ui-r5.css', './manifest.webmanifest', './icon.svg', './icon-192.png', './icon-512.png'];
const OPTIONAL = ['./labels/local.js'];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(CACHE).then(async (c) => {
    await c.addAll(FILES);
    for (const f of OPTIONAL) { try { await c.add(f); } catch (err) { /* not shipped */ } }
  }).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => (k.startsWith('ecu-explorer-') || k.startsWith('mapsmith-')) && k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== self.location.origin) return;   // other sites: untouched
  // links with a query (?demo, ?a=...): fresh from the server, not stored; offline the stored page without the query
  if (u.search) { e.respondWith(fetch(e.request, { cache: 'no-cache' }).catch(() => caches.match(e.request, { ignoreSearch: true }))); return; }
  // 'no-cache': always ask the server whether the file changed (a cheap 304 when not), never take the browser's
  // HTTP cache as it is, so a new version shows on the next load
  e.respondWith(fetch(e.request, { cache: 'no-cache' }).then((r) => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true }).then((r) => r || caches.match('./index.html'))));
});
