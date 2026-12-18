import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { setImmediate as flush } from 'node:timers/promises';
import { dashboardRequest, startDashboardSync } from '../src/hooks/dashboardSync.js';

function setup(request) {
  const socket = new EventEmitter();
  socket.connect = () => socket.emit('connect');
  socket.disconnect = () => socket.emit('disconnect');
  let state;
  const session = startDashboardSync(request, socket, (next) => { state = next; });
  return { ...session, socket, current: () => state };
}

test('Una risposta lenta conserva gli aggiornamenti realtime e i campi della lista', async () => {
  let finish;
  const session = setup((path) => path === '/drones'
    ? new Promise((resolve) => { finish = resolve; })
    : []);
  session.socket.emit('fire:dispatch', {
    assignedDrone: { id: '1', status: 'in_use' },
    fireEvent: { id: 2, status: 'in_progress' },
  });
  session.socket.emit('drone:update', { id: 1, batteryLevel: 42 });
  session.socket.emit('fire:resolved', { id: 2, status: 'extinguished' });
  assert.equal(session.current().loading, true);
  finish([{ id: 1, model: 'Demo', status: 'available' }]);
  await flush();
  assert.deepEqual(session.current().drones, [{ id: 1, model: 'Demo', status: 'in_use', batteryLevel: 42 }]);
  assert.deepEqual(session.current().fires, [{ id: 2, status: 'extinguished' }]);
  assert.ok(session.current().updatedAt instanceof Date);
  session.stop();
});

test('Riconnessione, risposta sorpassata e smontaggio', async () => {
  let finish;
  let calls = 0;
  const session = setup((path) => {
    if (path !== '/api/fire-events') return [];
    if (++calls === 1) return new Promise((resolve) => { finish = resolve; });
    return [{ id: 7, status: 'extinguished' }];
  });
  session.socket.disconnect();
  assert.equal(session.current().live, false);
  session.socket.connect();
  await flush();
  assert.equal(session.current().loading, false);
  assert.equal(session.current().live, true);
  finish([{ id: 7, status: 'detected' }]);
  await flush();
  assert.equal(session.current().fires[0].status, 'extinguished');
  const pending = session.refresh();
  session.stop();
  const stopped = session.current();
  session.socket.emit('fire:new', { id: 9 });
  await pending;
  assert.equal(session.current(), stopped);
  assert.equal(session.socket.eventNames().length, 0);
});

test('Errori distinti, conservazione dati e ripristino dopo un nuovo tentativo', async () => {
  let fail = false;
  const session = setup((path) => {
    if (path === '/sensors') return fail ? {} : { sensors: [{ id: 4 }] };
    if (path === '/drones' && fail) throw new Error('Droni indisponibili');
    return [];
  });
  await flush();
  const previous = session.current().updatedAt;
  fail = true;
  await session.refresh();
  assert.deepEqual(session.current().errors, {
    sensors: 'Risposta del server non valida', drones: 'Droni indisponibili',
  });
  assert.equal(session.current().updatedAt, previous);
  assert.deepEqual(session.current().sensors, [{ id: 4 }]);
  fail = false;
  await session.refresh();
  assert.deepEqual(session.current().errors, {});
  assert.notEqual(session.current().updatedAt, previous);
  session.stop();
});

test('Una richiesta bloccata scade', async () => {
  let signal;
  await assert.rejects(dashboardRequest((_, options) => {
    signal = options?.signal;
    return new Promise(() => {});
  }, '/sensors', 5), /scaduto/);
  assert.equal(signal.aborted, true);
});

test('aggiornare la dashboard interrompe le richieste precedenti e lo smontaggio è definitivo', async () => {
  const signals = [];
  const session = setup((_, options) => {
    signals.push(options?.signal);
    return new Promise(() => {});
  });
  const pending = session.refresh();
  session.stop();
  await session.refresh();
  await pending;
  assert.equal(signals.length, 8);
  assert.ok(signals.every(signal => signal.aborted));
});

test('Primo handshake tardivo recupera le modifiche successive alla lettura iniziale', async () => {
  const socket = new EventEmitter();
  socket.connect = () => {};
  socket.disconnect = () => {};
  let state;
  let calls = 0;
  const session = startDashboardSync((path) => {
    if (path !== '/api/fire-events') return [];
    return [{ id: 1, status: ++calls === 1 ? 'detected' : 'extinguished' }];
  }, socket, (next) => { state = next; });
  await flush();
  assert.equal(state.fires[0].status, 'detected');
  socket.emit('connect');
  await flush();
  assert.equal(state.fires[0].status, 'extinguished');
  assert.equal(calls, 2);
  session.stop();
});

test('Il connect sincrono carica una volta, il rientro sulla scheda solo se attiva', async () => {
  const socket = new EventEmitter();
  socket.connect = () => socket.emit('connect');
  socket.disconnect = () => socket.emit('disconnect');
  const page = new EventTarget();
  let calls = 0;
  const session = startDashboardSync(() => {
    calls++;
    return [];
  }, socket, () => {}, page);
  await flush();
  assert.equal(calls, 4);
  page.visibilityState = 'hidden';
  page.dispatchEvent(new Event('visibilitychange'));
  assert.equal(calls, 4);
  page.visibilityState = 'visible';
  page.dispatchEvent(new Event('visibilitychange'));
  await flush();
  assert.equal(calls, 8);
  session.stop();
  page.dispatchEvent(new Event('visibilitychange'));
  assert.equal(calls, 8);
});
