// Service worker della console Nature AI (app-shell, NON offline-first dei dati).
//
// Sicurezza: non intercetta mai API, auth, Socket.io o richieste cross-origin.
// Le risposte /auth/* contengono token di accesso e non devono mai finire in
// Cache Storage; le richieste non-GET passano direttamente alla rete.
// BUILD_ID e PRECACHE vengono iniettati a build time da vite.config.js.
const BUILD_ID = 'dev';
const CACHE_PREFIX = 'nature-shell-';
const CACHE_NAME = `${CACHE_PREFIX}${BUILD_ID}`;
const OFFLINE_SHELL = '/index.html';
const NAVIGATION_TIMEOUT_MS = 4000;
const EXCLUDED_PREFIXES = [
  '/api',
  '/auth',
  '/sensors',
  '/drones',
  '/gemini',
  '/health',
  '/socket.io',
  '/metrics',
];
const PRECACHE = [];

function isExcludedPath(pathname) {
  return EXCLUDED_PREFIXES.some(
    (prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`),
  );
}

function isCacheableResponse(response) {
  if (!response || !response.ok || response.type !== 'basic' || response.redirected) return false;
  const cacheControl = response.headers && typeof response.headers.get === 'function'
    ? String(response.headers.get('cache-control') || '')
    : '';
  return !cacheControl.toLowerCase().includes('no-store');
}

function fetchWithTimeout(request, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('navigation timeout')), timeoutMs);
    fetch(request).then(
      (response) => {
        clearTimeout(timer);
        resolve(response);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

async function cacheFirst(request, cache) {
  const cached = await cache.match(request);
  if (cached) return cached;
  const response = await fetch(request);
  if (isCacheableResponse(response)) {
    cache.put(request, response.clone()).catch(() => undefined);
  }
  return response;
}

async function handleNavigate(request) {
  const cache = await caches.open(CACHE_NAME);
  try {
    const response = await fetchWithTimeout(request, NAVIGATION_TIMEOUT_MS);
    if (isCacheableResponse(response)) {
      cache.put(OFFLINE_SHELL, response.clone()).catch(() => undefined);
    }
    return response;
  } catch {
    const cached = await cache.match(OFFLINE_SHELL);
    return cached || Response.error();
  }
}

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      cache.addAll(PRECACHE.map((entry) => new Request(entry, { cache: 'reload' })))),
  );
  // Niente skipWaiting(): un tab con la versione precedente non deve ricevere
  // chunk nuovi con un index vecchio. L'aggiornamento avviene alla chiusura.
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(
      keys
        .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE_NAME)
        .map((key) => caches.delete(key)),
    );
    if (self.clients && typeof self.clients.claim === 'function') {
      await self.clients.claim();
    }
  })());
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  if (!request || request.method !== 'GET') return;

  let url;
  try {
    url = new URL(request.url);
  } catch {
    return;
  }

  // Solo stessa origine: tile OSM, thumbnail Earth Engine e API esterne
  // restano gestite direttamente dal browser.
  if (url.origin !== self.location.origin) return;
  if (url.pathname === '/sw.js' || isExcludedPath(url.pathname)) return;

  const headers = request.headers;
  if (headers && typeof headers.has === 'function') {
    if (headers.has('authorization') || headers.has('range')) return;
  }

  if (request.mode === 'navigate') {
    event.respondWith(handleNavigate(request));
    return;
  }

  const isShellAsset =
    url.pathname.startsWith('/assets/') ||
    url.pathname.startsWith('/icons/') ||
    url.pathname === '/manifest.webmanifest';
  if (!isShellAsset) return;

  event.respondWith(caches.open(CACHE_NAME).then((cache) => cacheFirst(request, cache)));
});
