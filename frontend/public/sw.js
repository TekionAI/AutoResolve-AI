/* eslint-env serviceworker */
/**
 * #60: service worker for the installable technician app.
 *
 * - Pages: network first, so a technician always gets the latest app; if the
 *   shop floor Wi-Fi drops, the last saved app shell opens instead of an error.
 * - Built files (/assets/*, hashed by Vite) and icons: cache first.
 * - API calls, Socket.IO and anything on another origin: never cached, so job
 *   data is always live.
 *
 * Bump CACHE when this file changes; old caches are deleted on activate.
 */
const CACHE = 'autoresolve-v1';
const SHELL = ['/', '/manifest.webmanifest', '/icons/icon-192.png', '/icons/icon-512.png'];

function strategyFor(request, origin) {
  if (request.method !== 'GET') return 'network';
  const url = new URL(request.url);
  if (url.origin !== origin) return 'network';
  if (url.pathname.startsWith('/api/') || url.pathname.startsWith('/socket.io/')) return 'network';
  if (request.mode === 'navigate') return 'page';
  if (url.pathname.startsWith('/assets/') || url.pathname.startsWith('/icons/')) return 'cache-first';
  return 'network';
}

async function pageResponse(request) {
  const cache = await caches.open(CACHE);
  try {
    const response = await fetch(request);
    // Every route serves the same index.html, so keep the newest copy as '/'.
    if (response.ok) cache.put('/', response.clone());
    return response;
  } catch (error) {
    const cached = await cache.match('/');
    if (cached) return cached;
    throw error;
  }
}

async function cacheFirst(request) {
  const cache = await caches.open(CACHE);
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (response.ok) cache.put(request, response.clone());
  return response;
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((key) => key !== CACHE).map((key) => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const strategy = strategyFor(event.request, self.location.origin);
  if (strategy === 'page') event.respondWith(pageResponse(event.request));
  else if (strategy === 'cache-first') event.respondWith(cacheFirst(event.request));
  // 'network': let the browser handle it as normal.
});
