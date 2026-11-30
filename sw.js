// オフラインでも開けるようにするservice worker。
// 通信できるときは常に最新を取りに行き（network-first）、取れないときだけキャッシュを使う。
const CACHE = 'pocket-sampler-v5';
const ASSETS = [
  './',
  './index.html',
  './style.css',
  './manifest.webmanifest',
  './js/main.js',
  './js/audio.js',
  './js/pitch.js',
  './js/sequencer.js',
  './js/recorder.js',
  './js/recorder-worklet.js',
  './js/store.js',
  './js/ui.js',
  './js/input/bus.js',
  './js/input/touch.js',
  './js/input/keyboard.js',
  './icons/icon-192.png',
  './icons/icon-512.png',
];

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(ASSETS.map((u) => new Request(u, { cache: 'reload' })))));
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
  );
  self.clients.claim();
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== self.location.origin) return;
  event.respondWith(
    // ブラウザのHTTPキャッシュに古いファイルが残っていても、必ずサーバーに確かめる
    fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' })
      .then((res) => {
        if (!res.ok) return res;
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy));
        return res;
      })
      .catch(() => caches.match(req).then((hit) => hit || caches.match('./index.html')))
  );
});
