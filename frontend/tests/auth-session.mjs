// Eseguire con node --test frontend/tests/auth-session.mjs (Node 20+).
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { transformWithEsbuild } from 'vite';

const source = await readFile(new URL('../src/api.js', import.meta.url), 'utf8');
const { code } = await transformWithEsbuild(source, 'api.js', {
  define: { 'import.meta.env': JSON.stringify({
    VITE_CSRF_COOKIE_NAME: 'pilot.token',
    VITE_CSRF_HEADER_NAME: 'X-Pilot-CSRF',
  }) },
});

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

async function setup(t, fetch) {
  const storage = new Map();
  const mocks = {
    fetch,
    document: { cookie: 'pilot.token=initial' },
    window: new EventTarget(),
    localStorage: {
      getItem: key => storage.get(key) ?? null,
      setItem: (key, value) => storage.set(key, value),
      removeItem: key => storage.delete(key),
    },
  };
  for (const [key, value] of Object.entries(mocks)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else delete globalThis[key];
    });
  }
  const client = await import('data:text/javascript;base64,' + Buffer.from(code).toString('base64') + '#' + encodeURIComponent(t.name));
  client.setAccessToken('old');
  return client;
}

test('logout immediato, revoca dopo la rotazione e nessuna sessione ripristinata', async t => {
  const started = deferred();
  const refresh = deferred();
  const requests = [];
  const client = await setup(t, (url, { headers }) => {
    requests.push([new URL(url).pathname, headers['X-Pilot-CSRF']]);
    if (url.endsWith('/auth/refresh')) {
      started.resolve();
      return refresh.promise;
    }
    return Response.json({});
  });
  localStorage.setItem('user', '{"username":"old"}');
  const restore = client.restoreSession();
  await started.promise;
  const logout = client.logoutSession();
  assert.equal(client.logoutSession(), logout);
  assert.equal(client.getAccessToken(), null);
  assert.equal(client.readUser(), null);
  assert.equal(requests.length, 1);
  globalThis.document.cookie = 'pilot-token=wrong; pilot.token=rotated';
  refresh.resolve(Response.json({ token: 'stale', user: { username: 'old' } }));
  assert.equal(await restore, null);
  await logout;
  assert.equal(client.getAccessToken(), null);
  assert.equal(client.readUser(), null);
  assert.deepEqual(requests, [['/auth/refresh', 'initial'], ['/auth/logout', 'rotated']]);
});

test('un 401 tardivo non ripete la mutazione sotto un altro account', async t => {
  const response = deferred();
  let count = 0;
  const client = await setup(t, () => {
    count++;
    return response.promise;
  });
  const pending = client.api('/api/example', { method: 'POST' });
  client.setAccessToken('other');
  response.resolve(Response.json({}, { status: 401 }));
  await assert.rejects(pending, /401/);
  assert.equal(count, 1);
  assert.equal(client.getAccessToken(), 'other');
});

test('il login successivo attende il logout anche quando la revoca fallisce', async t => {
  const revoke = deferred();
  const requests = [];
  const client = await setup(t, url => {
    requests.push(new URL(url).pathname);
    if (url.endsWith('/logout')) return revoke.promise;
    return Response.json({ token: 'new' });
  });
  const logout = client.logoutSession();
  const login = client.api('/auth/login', { method: 'POST', auth: false });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(requests, ['/auth/logout']);
  revoke.reject(new Error('offline'));
  await logout;
  assert.equal((await login).token, 'new');
  assert.deepEqual(requests, ['/auth/logout', '/auth/login']);
});

test('il cambio di account in un’altra scheda non trasferisce una mutazione al nuovo utente', async t => {
  const calls = [];
  const other = { id: 2, username: 'other', role: 'admin' };
  const client = await setup(t, (url, options) => {
    calls.push([new URL(url).pathname, options.headers.Authorization]);
    if (url.endsWith('/auth/refresh')) return Response.json({ token: 'new', user: other });
    return Response.json({}, { status: 401 });
  });
  client.setAccessToken('old', { id: 1, username: 'first', role: 'operator' });
  localStorage.setItem('user', JSON.stringify(other));
  let logouts = 0;
  globalThis.window.addEventListener('auth:logout', () => logouts++);
  await assert.rejects(client.api('/api/example', { method: 'PATCH' }), /401/);
  assert.deepEqual(calls, [['/api/example', 'Bearer old'], ['/auth/refresh', undefined]]);
  assert.equal(logouts, 1);
  assert.equal(client.getAccessToken(), null);
  assert.equal(client.readUser(), null);
});

test('interrompere una lettura durante il rinnovo non la ritrasmette né annulla il rinnovo condiviso', async t => {
  const started = deferred();
  const refreshed = deferred();
  const sent = [];
  const client = await setup(t, (url, { headers, signal }) => {
    const path = new URL(url).pathname;
    sent.push([path, signal]);
    if (path === '/auth/refresh') {
      started.resolve();
      return refreshed.promise;
    }
    return headers.Authorization === 'Bearer renewed' ? Response.json({ ok: true }) : Response.json({}, { status: 401 });
  });
  const controller = new AbortController();
  const path = '/api/ops/devices/preview';
  const reading = client.api(path, { method: 'POST', signal: controller.signal });
  const inventory = client.api('/api/ops/devices');
  await started.promise;
  controller.abort();
  refreshed.resolve(Response.json({ token: 'renewed' }));
  await assert.rejects(reading, { name: 'AbortError' });
  assert.deepEqual(await inventory, { ok: true });
  assert.deepEqual(sent.filter(([url]) => url === path), [[path, controller.signal]]);
  assert.equal(sent.filter(([url]) => url === '/auth/refresh').length, 1);
});

test('una risposta valida della vecchia sessione non viene consegnata dopo un cambio account', async t => {
  const response = deferred();
  const client = await setup(t, () => response.promise);
  const pending = client.api('/api/ops/devices');
  client.setAccessToken('other');
  response.resolve(Response.json({ drones: ['previous'] }));
  await assert.rejects(pending, { name: 'AbortError' });
  assert.equal(client.getAccessToken(), 'other');
});

test('con cookie e Web Locks inaccessibili il ripristino usa il token CSRF della risposta', async t => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const blocked = () => { throw new DOMException('Access denied', 'SecurityError'); };
  const calls = [];
  const client = await setup(t, async (url, { headers }) => {
    calls.push([new URL(url).pathname, headers?.['X-Pilot-CSRF']]);
    if (url.endsWith('/csrf')) return Response.json({ csrfToken: 'bootstrap' });
    if (url.endsWith('/refresh')) return Response.json({ token: 'renewed', csrfToken: 'rotated' });
    return Response.json({});
  });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { get locks() { return blocked(); } } });
  Object.defineProperty(globalThis.document, 'cookie', { get: blocked });
  t.after(() => {
    if (previous) Object.defineProperty(globalThis, 'navigator', previous);
    else delete globalThis.navigator;
  });
  assert.equal((await client.restoreSession()).token, 'renewed');
  await client.logoutSession();
  assert.deepEqual(calls, [
    ['/auth/csrf', undefined],
    ['/auth/refresh', 'bootstrap'],
    ['/auth/logout', 'rotated'],
  ]);
});

test('la sessione e il logout locale funzionano con lo storage disabilitato', async t => {
  const user = { id: 1, username: 'first', role: 'operator' };
  const client = await setup(t, url => url.endsWith('/auth/refresh')
    ? Response.json({ token: 'renewed', user })
    : Response.json({}));
  localStorage.setItem = localStorage.removeItem = () => { throw new Error('Storage disabled'); };
  client.setAccessToken('old', user);
  assert.deepEqual(client.readUser(), user);
  assert.deepEqual(await client.restoreSession(), { token: 'renewed', user });
  let loggedOut = false;
  globalThis.window.addEventListener('auth:logout', () => { loggedOut = true; });
  await client.logoutSession();
  assert.equal(loggedOut, true);
  assert.equal(client.readUser(), null);
});
