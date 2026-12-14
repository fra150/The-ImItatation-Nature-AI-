import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { subscribeToRefresh } from '../src/ops/realtimeRefresh.js';

test('la console recupera dati alla riconnessione e durante un flusso continuo di eventi', () => {
  const socket = new EventEmitter();
  let time = 0;
  let sequence = 0;
  const timers = new Map();
  const clock = {
    setTimeout(fn, delay) {
      timers.set(++sequence, { fn, due: time + delay });
      return sequence;
    },
    clearTimeout(id) { timers.delete(id); },
    advance(ms) {
      time += ms;
      for (const [id, timer] of timers) {
        if (time >= timer.due) {
          timers.delete(id);
          timer.fn();
        }
      }
    },
  };
  const calls = [];
  const stop = subscribeToRefresh(socket, ['drone:update'], () => calls.push(time), clock);
  socket.emit('connect');
  clock.advance(350);
  assert.deepEqual(calls, [350]);
  for (let i = 0; i < 21; i++) {
    socket.emit('drone:update');
    clock.advance(100);
  }
  assert.deepEqual(calls, [350, 2350]);
  clock.advance(250);
  assert.deepEqual(calls, [350, 2350, 2700]);
  socket.emit('connect');
  stop();
  assert.equal(timers.size, 0);
  assert.deepEqual(socket.eventNames(), []);
});
