// Service Worker: hält die App offline verfügbar. Bei jeder Veröffentlichung VERSION erhöhen.
const VERSION = 'drops-1.2.0';
const SOUNDS = ['airhorn', 'applaus', 'sirene', 'rewind', 'scratch', 'bassdrop', 'laser', 'trommelwirbel', 'badumtss'];
const ASSETS = [
  ...SOUNDS.map((s) => `./sounds/${s}.mp3`),
  './',
  './index.html',
  './manifest.webmanifest',
  './css/app.css',
  './js/app.js',
  './js/audio.js',
  './js/dsp.js',
  './js/fx.js',
  './js/icons.js',
  './js/recorder.js',
  './js/spotify.js',
  './js/store.js',
  './js/ui.js',
  './icons/icon-180.png',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(VERSION)
      .then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

// Erst aus dem Speicher, im Hintergrund aktualisieren. Fremde Adressen (Spotify) gehen direkt ins Netz.
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  const isPage = req.mode === 'navigate';
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const hit = await cache.match(isPage ? './index.html' : req, { ignoreSearch: isPage });
    const net = fetch(req).then((res) => {
      if (res.ok && !isPage) cache.put(req, res.clone());
      return res;
    }).catch(() => null);
    if (hit) { e.waitUntil(net); return hit; }
    return (await net) || new Response('Offline', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  })());
});
