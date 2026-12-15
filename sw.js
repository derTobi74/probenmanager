// Probenmanager – Service Worker: App offline verfügbar machen.
// Die Daten selbst laufen über api.php (POST) und werden nie hier zwischengespeichert.
const CACHE = 'probenmanager-b0ce218c6c26';
const SHELL = [
  './', './index.html', './css/style.css', './css/app.css',
  './js/config.js', './js/common.js', './js/app.js', './manifest.webmanifest',
  './icon.svg', './icon-192.png', './icon-512.png', './icon-180.png',
  './admin.html', './admin.webmanifest', './js/admin.js', './js/xlsx.js',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});

// Netz zuerst (damit Updates sofort ankommen), bei Offline aus dem Cache
self.addEventListener('fetch', e => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(
    fetch(req, { cache: 'no-cache' }).then(res => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then(c => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then(r => r || caches.match('./index.html')))
  );
});
