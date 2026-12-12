/* Mr.Complément — service worker (rend le site installable en PWA).
   - la page : réseau d'abord (une nouvelle version publiée s'affiche tout de suite), copie gardée si le téléphone est hors ligne ;
   - les gros fichiers fixes (three.min.js, icônes) : copie locale d'abord ;
   - JAMAIS touchés : /api/, /admin, /catalog.json, /config.js (prix, connexion admin) et toute requête autre que GET. */
var CACHE = 'mm-v1';
var STATIC = ['/three.min.js', '/icons/icon-192.png', '/icons/icon-512.png', '/icons/apple-touch-icon.png', '/manifest.webmanifest'];

self.addEventListener('install', function (e) {
  e.waitUntil(caches.open(CACHE).then(function (c) { return c.addAll(STATIC); }).catch(function () {}).then(function () { return self.skipWaiting(); }));
});
self.addEventListener('activate', function (e) {
  e.waitUntil(caches.keys().then(function (ks) {
    return Promise.all(ks.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
  }).then(function () { return self.clients.claim(); }));
});
self.addEventListener('fetch', function (e) {
  var r = e.request, u = new URL(r.url);
  if (r.method !== 'GET' || u.origin !== location.origin) return;
  if (/^\/(api|admin|catalog\.json|config\.js)/.test(u.pathname)) return;
  if (r.mode === 'navigate') {
    e.respondWith(fetch(r).then(function (res) {
      if (res && res.ok && (u.pathname === '/' || u.pathname === '/index.html')) { var cp = res.clone(); caches.open(CACHE).then(function (c) { c.put('/', cp); }); }
      return res;
    }).catch(function () { return caches.match('/').then(function (m) { return m || Response.error(); }); }));
    return;
  }
  if (STATIC.indexOf(u.pathname) >= 0) {
    e.respondWith(caches.match(r).then(function (m) { return m || fetch(r); }));
  }
});
