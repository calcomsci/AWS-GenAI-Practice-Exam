const CACHE_NAME = 'aip-c01-exam-v73';
const ASSETS = [
  './',
  './index.html',
  './privacy.html',
  './styles.css',
  './sync-config.js',
  './qrcode-lite.js',
  './auth-sync.js',
  './app.js',
  './data/questions.json',
  './manifest.json',
  './favicon.png',
  './apple-touch-icon.png',
  './aws-genai-pro-badge.png',
  './aws-logo-black-text.png',
  './aws-logo-white-text.png'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  event.respondWith(
    fetch(event.request)
      .then((res) => {
        if (res && res.status === 200 && res.type === 'basic') {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return res;
      })
      .catch(() => caches.match(event.request))
  );
});
