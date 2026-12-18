// Registrazione PWA: solo produzione, contesto sicuro, errori assorbiti,
// single-flight. Eseguire con: node --test tests/*.mjs
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  registerServiceWorker,
  resetServiceWorkerRegistrationForTests,
  SERVICE_WORKER_URL,
  SERVICE_WORKER_SCOPE,
} from '../src/pwa/register.js';

function fakeNavigator(registerImpl) {
  const calls = [];
  const nav = {
    serviceWorker: {
      register: (...args) => {
        calls.push(args);
        return registerImpl(...args);
      },
    },
  };
  return { nav, calls };
}

test('non registra in dev (PROD false/assente) né senza API serviceWorker', () => {
  resetServiceWorkerRegistrationForTests();
  const { nav, calls } = fakeNavigator(() => Promise.resolve({}));
  assert.equal(registerServiceWorker({ env: { PROD: false }, navigatorRef: nav }), null);
  assert.equal(registerServiceWorker({ env: {}, navigatorRef: nav }), null);
  assert.equal(registerServiceWorker({ env: { PROD: true }, navigatorRef: null }), null);
  assert.equal(registerServiceWorker({ env: { PROD: true }, navigatorRef: {} }), null);
  assert.equal(calls.length, 0);
});

test('non registra fuori da contesto sicuro (HTTP non-localhost)', () => {
  resetServiceWorkerRegistrationForTests();
  const { nav, calls } = fakeNavigator(() => Promise.resolve({}));
  assert.equal(registerServiceWorker({
    env: { PROD: true },
    navigatorRef: nav,
    windowRef: { isSecureContext: false },
  }), null);
  assert.equal(calls.length, 0);
});

test('in produzione registra /sw.js con scope root e updateViaCache none, una sola volta', async () => {
  resetServiceWorkerRegistrationForTests();
  const registration = { scope: '/' };
  const { nav, calls } = fakeNavigator(() => Promise.resolve(registration));

  const first = registerServiceWorker({
    env: { PROD: true },
    navigatorRef: nav,
    windowRef: { isSecureContext: true },
  });
  const second = registerServiceWorker({
    env: { PROD: true },
    navigatorRef: nav,
    windowRef: { isSecureContext: true },
  });

  assert.equal(first, second);
  assert.equal(await first, registration);
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0], [
    SERVICE_WORKER_URL,
    { scope: SERVICE_WORKER_SCOPE, updateViaCache: 'none' },
  ]);
  assert.equal(SERVICE_WORKER_URL, '/sw.js');
  assert.equal(SERVICE_WORKER_SCOPE, '/');
});

test('una promise rifiutata viene assorbita e non produce errori non gestiti', async () => {
  resetServiceWorkerRegistrationForTests();
  const { nav } = fakeNavigator(() => Promise.reject(new Error('SW install failed')));
  const result = registerServiceWorker({
    env: { PROD: true },
    navigatorRef: nav,
    windowRef: { isSecureContext: true },
  });
  assert.equal(await result, null);
});

test('un errore sincrono di register non propaga eccezioni', () => {
  resetServiceWorkerRegistrationForTests();
  const { nav } = fakeNavigator(() => {
    throw new Error('SecurityError');
  });
  assert.equal(registerServiceWorker({
    env: { PROD: true },
    navigatorRef: nav,
    windowRef: { isSecureContext: true },
  }), null);
});

test('register che risolve undefined ritorna null', async () => {
  resetServiceWorkerRegistrationForTests();
  const { nav } = fakeNavigator(() => Promise.resolve(undefined));
  const result = registerServiceWorker({
    env: { PROD: true },
    navigatorRef: nav,
    windowRef: { isSecureContext: true },
  });
  assert.equal(await result, null);
});
