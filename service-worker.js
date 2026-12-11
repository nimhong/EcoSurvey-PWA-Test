const CACHE_NAME = 'ecosurvey-pwa-v17-session-copy-behavior-options';
const APP_SHELL = [
  './',
  './index.html',
  './style.css',
  './app.js',
  './v2.html',
  './v2-style.css',
  './v2-app.js',
  './v2-manifest.json',
  './project-service.js',
  './task-service.js',
  './transect-service.js',
  './session-service.js',
  './animal-service.js',
  './draft-service.js',
  './db.js',
  './backup-service.js',
  './integrity-service.js',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png'
];

const APP_SHELL_PATHS = new Set(
  APP_SHELL.map(path => new URL(path, self.registration.scope).pathname)
);

self.addEventListener('install', event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(
        keys.filter(key => key.startsWith('ecosurvey-pwa-') && key !== CACHE_NAME)
          .map(key => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  const isAppShellAsset = APP_SHELL_PATHS.has(url.pathname);
  if (!isAppShellAsset) return;

  // Online: prefer the current server file and refresh the cache.
  // Offline: fall back to the last successfully cached response.
  event.respondWith((async () => {
    try {
      const response = await fetch(request);
      if (response && response.ok) {
        const cache = await caches.open(CACHE_NAME);
        await cache.put(request, response.clone());
      }
      return response;
    } catch (error) {
      const cached = await caches.match(request);
      if (cached) return cached;

      if (request.mode === 'navigate') {
        const fallbackPath = url.pathname.endsWith('/v2.html')
          ? './v2.html'
          : './index.html';
        return (await caches.match(fallbackPath)) || Response.error();
      }
      return Response.error();
    }
  })());
});
