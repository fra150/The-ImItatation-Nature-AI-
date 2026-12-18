import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { watchSocketSession } from '../src/hooks/socketSession.js';

function setup({ initial = 'old', renew, options, target = new EventTarget() } = {}) {
  const socket = new EventEmitter();
  const sent = [];
  let token = initial;
  let renewals = 0;
  const renewImpl = typeof renew === 'function' ? renew : () => {};
  const stop = watchSocketSession(socket, () => token, () => {
    renewals++;
    return renewImpl();
  }, target, options);
  socket.connect = () => {
    socket.active = true;
    socket.auth(data => sent.push(data.token));
  };
  socket.connect();
  return {
    socket, sent, stop, renewals: () => renewals,
    setToken(value) { token = value; },
    reject(message = 'unauthorized: invalid token') {
      socket.active = false;
      socket.emit('connect_error', new Error(message));
    },
    refresh(value) {
      token = value;
      target.dispatchEvent(new Event('auth:refresh'));
    },
  };
}

test('JWT rifiutato, rinnovo condiviso e nessun ciclo se anche il nuovo token è rifiutato', () => {
  const session = setup();
  session.socket.emit('connect_error', new Error('transport error'));
  assert.equal(session.renewals(), 0);
  session.reject();
  assert.equal(session.renewals(), 1);
  session.refresh('renewed');
  session.reject();
  assert.equal(session.renewals(), 1);
  assert.deepEqual(session.sent, ['old', 'renewed']);
  session.refresh('later');
  session.socket.emit('connect');
  session.reject();
  assert.equal(session.renewals(), 2);
  session.stop();
  session.refresh('after-stop');
  assert.deepEqual(session.sent, ['old', 'renewed', 'later']);
  assert.deepEqual(session.socket.eventNames(), []);
});

test('se il rinnovo precede il rifiuto del socket si riutilizza il token nuovo', () => {
  const session = setup();
  session.refresh('new');
  session.reject();
  assert.equal(session.renewals(), 0);
  assert.deepEqual(session.sent, ['old', 'new']);
  session.stop();
});

test('token mancante: anche senza token corrente si tenta il rinnovo condiviso', () => {
  const session = setup({ initial: null });
  session.reject('unauthorized: missing token');
  assert.equal(session.renewals(), 1);
  assert.deepEqual(session.sent, [null]);
  session.refresh('fresh');
  assert.deepEqual(session.sent, [null, 'fresh']);
  session.stop();
});

test('rinnovo transitorio: retry con backoff limitato, senza unhandled rejection', async () => {
  const delays = [];
  for (const renew of [
    async () => { throw new Error('offline'); },
    async () => {},
  ]) {
    let renewals = 0;
    const session = setup({
      renew: async () => { renewals++; return renew(); },
      options: {
        maxRenewAttempts: 3,
        retryDelay: 100,
        delay: async ms => { delays.push(ms); },
      },
    });
    session.reject();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(session.renewals(), 3);
    assert.equal(renewals, 3);
    session.reject();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(session.renewals(), 3);
    session.stop();
  }
  assert.deepEqual(delays, [100, 200, 100, 200]);
});

test('il retry riparte quando il rinnovo produce un nuovo token senza evento', async () => {
  let attempts = 0;
  const session = setup({
    options: {
      maxRenewAttempts: 3,
      retryDelay: 10,
      delay: async () => {},
    },
    renew: async () => {
      attempts++;
      if (attempts === 2) session.setToken('recovered');
    },
  });
  session.reject('unauthorized: missing token');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(session.renewals(), 2);
  assert.deepEqual(session.sent, ['old', 'recovered']);
  session.stop();
});

test('target assente (SSR) e ripristino sicuro di socket.auth', () => {
  const socket = new EventEmitter();
  const previousAuth = { token: 'prev' };
  socket.auth = previousAuth;
  const stop = watchSocketSession(socket, () => 'token', async () => {});
  assert.equal(typeof socket.auth, 'function');
  stop();
  assert.equal(socket.auth, previousAuth);
  assert.deepEqual(socket.eventNames(), []);

  socket.auth = previousAuth;
  const stopAgain = watchSocketSession(socket, () => 'token', async () => {});
  const replacement = { token: 'other' };
  socket.auth = replacement;
  stopAgain();
  assert.equal(socket.auth, replacement);
  assert.deepEqual(socket.eventNames(), []);
});
