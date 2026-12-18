// Service worker PWA in sandbox vm: precache, fallback offline app-shell,
// esclusioni API/auth/cross-origin, cache versionata e pulizia vecchie cache.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import test from 'node:test';
import vm from 'node:vm';

const ORIGIN = 'https://app.example.test';
const PRECACHE = [
  '/index.html',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/assets/app-abc123.js',
  '/assets/app-def456.css',
];

const template = await fs.readFile(new URL('../src/pwa/sw.js', import.meta.url), 'utf8');

class FakeHeaders {
  constructor(init = {}) {
    this.map = new Map(Object.entries(init).map(([key, value]) => [key.toLowerCase(), String(value)]));
  }

  get(name) {
    return this.map.get(String(name).toLowerCase()) ?? null;
  }

  has(name) {
    return this.map.has(String(name).toLowerCase());
  }
}

class FakeRequest {
  constructor(url, { method = 'GET', mode = 'cors', headers = {}, cache = 'default' } = {}) {
    this.url = new URL(url, ORIGIN).href;
    this.method = method;
    this.mode = mode;
    this.headers = new FakeHeaders(headers);
    this.cache = cache;
  }
}

class FakeResponse {
  constructor(body = '', { status = 200, type = 'basic', redirected = false, headers = {} } = {}) {
    this.body = body;
    this.status = status;
    this.ok = status >= 200 && status < 300;
    this.type = type;
    this.redirected = redirected;
    this.headers = new FakeHeaders(headers);
  }

  clone() {
    return new FakeResponse(this.body, {
      status: this.status,
      type: this.type,
      redirected: this.redirected,
      headers: Object.fromEntries(this.headers.map),
    });
  }

  static error() {
    return new FakeResponse('', { status: 0 });
  }
}

function createWorker({
  buildId = 'abc123def456',
  precache = PRECACHE,
  fetchImpl,
  timer = (fn, ms) => setTimeout(fn, ms),
} = {}) {
  const listeners = new Map();
  const storage = new Map();
  const networkCalls = [];
  let claimed = false;

  const networkFetch = async (request) => {
    networkCalls.push({
      url: request.url,
      method: request.method,
      mode: request.mode,
      headers: request.headers,
    });
    if (!fetchImpl) return new FakeResponse(`network:${new URL(request.url).pathname}`);
    return fetchImpl(request, networkCalls.length);
  };

  class FakeCache {
    constructor() {
      this.entries = new Map();
    }

    key(request) {
      return typeof request === 'string' ? new URL(request, ORIGIN).href : request.url;
    }

    async match(request) {
      const entry = this.entries.get(this.key(request));
      return entry ? entry.clone() : undefined;
    }

    async put(request, response) {
      this.entries.set(this.key(request), response.clone());
    }

    async addAll(requests) {
      for (const request of requests) {
        const url = typeof request === 'string' ? request : request.url;
        const response = await networkFetch(new FakeRequest(url));
        if (!response.ok) throw new Error(`precache failed: ${url}`);
        await this.put(url, response);
      }
    }
  }

  const caches = {
    async open(name) {
      if (!storage.has(name)) storage.set(name, new FakeCache());
      return storage.get(name);
    },
    async keys() {
      return [...storage.keys()];
    },
    async delete(name) {
      return storage.delete(name);
    },
    async match(request) {
      for (const cache of storage.values()) {
        const hit = await cache.match(request);
        if (hit) return hit;
      }
      return undefined;
    },
  };

  const self = {
    location: { origin: ORIGIN },
    clients: {
      claim: async () => {
        claimed = true;
      },
    },
    addEventListener(type, handler) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(handler);
    },
  };

  const code = template
    .replace("const BUILD_ID = 'dev';", `const BUILD_ID = '${buildId}';`)
    .replace('const PRECACHE = [];', `const PRECACHE = ${JSON.stringify(precache)};`);

  const context = vm.createContext({
    self,
    caches,
    fetch: networkFetch,
    Request: FakeRequest,
    Response: FakeResponse,
    URL,
    setTimeout: timer,
    clearTimeout,
    console,
  });
  new vm.Script(code, { filename: 'sw.js' }).runInContext(context);

  async function dispatchLifecycle(type) {
    const waits = [];
    const event = { waitUntil: (promise) => waits.push(Promise.resolve(promise)) };
    for (const handler of listeners.get(type) || []) handler(event);
    await Promise.all(waits);
  }

  async function dispatchFetch(request, { respondWithTimeoutMs = 1000 } = {}) {
    const responses = [];
    const event = {
      request,
      respondWith: (promise) => responses.push(Promise.resolve(promise)),
    };
    for (const handler of listeners.get('fetch') || []) handler(event);
    if (responses.length === 0) return { intercepted: false, response: null };
    const timeout = new Promise((_, reject) => {
      setTimeout(() => reject(new Error('respondWith timeout')), respondWithTimeoutMs);
    });
    const response = await Promise.race([responses[0], timeout]);
    return { intercepted: true, response };
  }

  return {
    caches,
    storage,
    networkCalls,
    dispatchLifecycle,
    dispatchFetch,
    isClaimed: () => claimed,
  };
}

test('install precachea tutti gli asset nella cache versionata', async () => {
  const worker = createWorker();
  await worker.dispatchLifecycle('install');

  assert.deepEqual(await worker.caches.keys(), ['nature-shell-abc123def456']);
  const cache = await worker.caches.open('nature-shell-abc123def456');
  assert.deepEqual(
    [...cache.entries.keys()].map((url) => new URL(url).pathname).sort(),
    [...PRECACHE].sort(),
  );
  assert.equal(worker.networkCalls.length, PRECACHE.length);
});

test('navigazione online aggiorna /index.html; offline restituisce la shell', async () => {
  let online = true;
  const worker = createWorker({
    fetchImpl: () => {
      if (!online) return Promise.reject(new TypeError('Failed to fetch'));
      return new FakeResponse('<html>fresh-shell</html>', {
        headers: { 'cache-control': 'no-cache' },
      });
    },
  });
  await worker.dispatchLifecycle('install');

  const first = await worker.dispatchFetch(new FakeRequest('/ops?tab=1', { mode: 'navigate' }));
  assert.equal(first.intercepted, true);
  assert.equal(first.response.body, '<html>fresh-shell</html>');

  const cache = await worker.caches.open('nature-shell-abc123def456');
  // Solo la copia canonica /index.html è in cache, mai l'URL della rotta.
  const keys = [...cache.entries.keys()].map((url) => new URL(url).pathname);
  assert.ok(keys.includes('/index.html'));
  assert.ok(!keys.includes('/ops'));

  online = false;
  const offline = await worker.dispatchFetch(new FakeRequest('/ops', { mode: 'navigate' }));
  assert.equal(offline.intercepted, true);
  assert.equal(offline.response.body, '<html>fresh-shell</html>');
  assert.equal(offline.response.status, 200);

  // Anche una seconda rotta offline riceve la stessa shell.
  const offline2 = await worker.dispatchFetch(new FakeRequest('/dashboard', { mode: 'navigate' }));
  assert.equal(offline2.response.body, '<html>fresh-shell</html>');
});

test('navigazione con rete appesa usa il timeout e cade sulla shell in cache', async () => {
  const worker = createWorker({
    fetchImpl: (request) => {
      if (request.mode === 'navigate') return new Promise(() => {}); // rete che non risponde mai
      if (new URL(request.url).pathname === '/index.html') {
        return Promise.resolve(new FakeResponse('<html>cached-shell</html>'));
      }
      return Promise.resolve(new FakeResponse('asset'));
    },
    timer: (fn, ms) => setTimeout(fn, Math.min(ms, 15)),
  });
  await worker.dispatchLifecycle('install');

  const result = await worker.dispatchFetch(new FakeRequest('/ops', { mode: 'navigate' }));
  assert.equal(result.intercepted, true);
  assert.equal(result.response.body, '<html>cached-shell</html>');
});

test('senza shell in cache e offline la navigazione restituisce Response.error', async () => {
  const worker = createWorker({
    precache: [], // nessuna precache: cache vuota
    fetchImpl: () => Promise.reject(new TypeError('offline')),
  });
  await worker.dispatchLifecycle('install');
  const result = await worker.dispatchFetch(new FakeRequest('/ops', { mode: 'navigate' }));
  assert.equal(result.response.status, 0);
});

test('API, auth, socket, health, metrics e richieste non-GET non vengono mai intercettate', async () => {
  const worker = createWorker();
  await worker.dispatchLifecycle('install');
  const before = worker.networkCalls.length;

  const urls = [
    '/api/ops/summary',
    '/auth/refresh',
    '/auth/login',
    '/sensors/1',
    '/drones/2',
    '/gemini/generate',
    '/health/ready',
    '/socket.io/?EIO=4&transport=polling',
    '/metrics',
    '/sw.js',
    'https://tile.openstreetmap.org/10/512/340.png',
    'https://earthengine.googleapis.com/thumb.png',
  ];
  for (const url of urls) {
    const result = await worker.dispatchFetch(new FakeRequest(url));
    assert.equal(result.intercepted, false, `non doveva intercettare ${url}`);
  }
  const post = await worker.dispatchFetch(new FakeRequest('/assets/app-abc123.js', { method: 'POST' }));
  assert.equal(post.intercepted, false);

  const authorized = await worker.dispatchFetch(new FakeRequest('/assets/app-abc123.js', {
    headers: { Authorization: 'Bearer token' },
  }));
  assert.equal(authorized.intercepted, false);

  const range = await worker.dispatchFetch(new FakeRequest('/assets/app-abc123.js', {
    headers: { Range: 'bytes=0-100' },
  }));
  assert.equal(range.intercepted, false);

  assert.equal(worker.networkCalls.length, before);
  const cacheKeys = [...(await worker.caches.open('nature-shell-abc123def456')).entries.keys()];
  assert.ok(cacheKeys.every((url) => !new URL(url).pathname.startsWith('/api')));
  assert.ok(cacheKeys.every((url) => !new URL(url).pathname.startsWith('/auth')));
});

test('asset shell: cache-first, poi rete; risposte no-store/non-base non vengono cachate', async () => {
  let mode = 'ok';
  const worker = createWorker({
    fetchImpl: (request) => {
      const path = new URL(request.url).pathname;
      if (path === '/assets/app-abc123.js') {
        return Promise.resolve(new FakeResponse(`js:${mode}`, { headers: { 'cache-control': 'public' } }));
      }
      if (path === '/icons/icon-192.png') {
        return Promise.resolve(new FakeResponse('png', { headers: { 'cache-control': 'no-store' } }));
      }
      return Promise.resolve(new FakeResponse('x', { type: 'cors' }));
    },
  });
  await worker.dispatchLifecycle('install');
  const cache = await worker.caches.open('nature-shell-abc123def456');
  const countSince = (start, suffix) => worker.networkCalls
    .slice(start)
    .filter((call) => call.url.endsWith(suffix)).length;

  // Asset già precacheato: la seconda richiesta non tocca la rete.
  const cachedStart = worker.networkCalls.length;
  await worker.dispatchFetch(new FakeRequest('/assets/app-abc123.js'));
  await worker.dispatchFetch(new FakeRequest('/assets/app-abc123.js'));
  assert.equal(countSince(cachedStart, '/assets/app-abc123.js'), 0);

  // Asset rimosso dalla cache: primo fetch di rete, poi cache-first.
  await cache.entries.delete(`${ORIGIN}/assets/app-abc123.js`); // simula asset non ancora in cache
  const jsStart = worker.networkCalls.length;
  const first = await worker.dispatchFetch(new FakeRequest('/assets/app-abc123.js'));
  assert.equal(first.response.body, 'js:ok');
  const second = await worker.dispatchFetch(new FakeRequest('/assets/app-abc123.js'));
  assert.equal(second.response.body, 'js:ok'); // dalla cache anche se la rete è cambiata
  assert.equal(countSince(jsStart, '/assets/app-abc123.js'), 1);

  // no-store non deve essere salvato: due richieste => due fetch di rete.
  await cache.entries.delete(`${ORIGIN}/icons/icon-192.png`);
  const iconStart = worker.networkCalls.length;
  await worker.dispatchFetch(new FakeRequest('/icons/icon-192.png'));
  await worker.dispatchFetch(new FakeRequest('/icons/icon-192.png'));
  assert.equal(countSince(iconStart, '/icons/icon-192.png'), 2);

  // Risposta non "basic" (es. cors/opaque) non viene cachata.
  await cache.entries.delete(`${ORIGIN}/manifest.webmanifest`);
  const manifestStart = worker.networkCalls.length;
  await worker.dispatchFetch(new FakeRequest('/manifest.webmanifest'));
  await worker.dispatchFetch(new FakeRequest('/manifest.webmanifest'));
  assert.equal(countSince(manifestStart, '/manifest.webmanifest'), 2);
});

test('activate elimina solo le cache con lo stesso prefisso e reclama i client', async () => {
  const worker = createWorker({ buildId: 'newbuild0001' });
  await worker.caches.open('nature-shell-oldbuild');
  await worker.caches.open('unrelated-cache');
  await worker.dispatchLifecycle('install');
  await worker.dispatchLifecycle('activate');

  const keys = await worker.caches.keys();
  assert.ok(keys.includes('nature-shell-newbuild0001'));
  assert.ok(keys.includes('unrelated-cache'));
  assert.ok(!keys.includes('nature-shell-oldbuild'));
  assert.equal(worker.isClaimed(), true);
});
