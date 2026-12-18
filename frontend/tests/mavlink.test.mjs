import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mavlinkDecoder, connectMavlink } from '../src/ops/resources/mavlink.js';

// Vettori sintetici, CRC calcolato separatamente bit per bit.
const v1 = 'fe1c21010121000000007058801610c0ef08000000003ae201002c0170fe000041238dfb';
const other = 'fd1c0000210201210000000000007058801610c0ef08000000003ae201002c0170fe000041236acb';
const short = 'fd180000210101210000000000007058801610c0ef08000000003ae201002c0170fefccb';
const noHeading = 'fd1c0000210101210000000000007058801610c0ef08000000003ae201002c0170fe0000ffffcf55';
const battery = 'fd1f0000210101010000000000000000000000000000000000000000000000000000000000000000383687';
const missing = 'fe1f21010101000000000000000000000000000000000000000000000000000000000000ff237b';
const base = { latitude: 37.751, longitude: 14.993, altitude: 123.45, speed: 5 };
const bytes = hex => Buffer.from(hex, 'hex');

test('MAVLink non inizia la lettura dopo Stop durante l’apertura della porta', async t => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const controller = new AbortController();
  const calls = [];
  const port = {
    open() { controller.abort(); },
    get readable() { calls.push('read'); return null; },
    close() { calls.push('close'); },
  };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true, value: { serial: { requestPort: async () => port } },
  });
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'navigator', original);
    else delete globalThis.navigator;
  });
  await assert.rejects(connectMavlink({ signal: controller.signal }), { name: 'AbortError' });
  assert.deepEqual(calls, ['close']);
});

test('MAVLink 1 e 2 frammentati, payload troncato e misure ignote', () => {
  const values = [];
  const parse = mavlinkDecoder(1, item => values.push(item));
  for (const byte of bytes('001122' + v1 + other + short + noHeading + battery + missing)) {
    parse(Uint8Array.of(byte));
  }
  assert.deepEqual(values, [{ ...base, heading: 90.25 }, { ...base, heading: 0 }, base, { batteryLevel: 56 }]);
});

test('scarta errori CRC, frame firmati e altri sistemi, poi riprende la lettura', () => {
  const values = [];
  const parse = mavlinkDecoder(1, item => values.push(item));
  const signed = battery.replace(/^fd1f00/, 'fd1f01') + '00'.repeat(13);
  parse(bytes(other + signed + v1.slice(0, -2) + '01' + battery.slice(0,-2) + '01' + v1));
  assert.deepEqual(values, [{ ...base, heading: 90.25 }]);
  assert.throws(() => mavlinkDecoder(0, () => {}), /ID/);
});

test('header MAVLink non valido non inghiotte il frame valido che contiene', () => {
  // v1 con length 40 e msgid 33: lunghezza incompatibile col formato (28),
  // quindi il vecchio parser saltava 48 byte inghiottendo il frame battery.
  const skipped = new Uint8Array(6 + bytes(battery).length);
  skipped.set(bytes('fe2800010121'), 0);
  skipped.set(bytes(battery), 6);
  const skippedValues = [];
  mavlinkDecoder(1, item => skippedValues.push(item))(skipped);
  assert.deepEqual(skippedValues, [{ batteryLevel: 56 }]);

  // v2 con CRC corrotto: il frame battery inizia dentro i 28 byte dichiarati.
  const badCrc = new Uint8Array(10 + bytes(battery).length);
  badCrc.set(bytes('fd1c0000210101210000'), 0);
  badCrc.set(bytes(battery), 10);
  const crcValues = [];
  mavlinkDecoder(1, item => crcValues.push(item))(badCrc);
  assert.deepEqual(crcValues, [{ batteryLevel: 56 }]);
});

test('Web Serial solo in lettura, disconnessione idempotente', async () => {
  const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const called = [];
  let push;
  const port = {
    readable: new ReadableStream({ start(controller) { push = controller; } }),
    open: opts => called.push(opts),
    close() { assert.equal(this.readable.locked, false); called.push('closed'); },
  };
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true, value: { serial: { requestPort: async () => port } },
  });
  try {
    const link = await connectMavlink({
      baudRate: 115200, systemId: 1,
      onReading: item => called.push(item), onDisconnect: () => called.push('done'),
    });
    push.enqueue(bytes(battery));
    await new Promise(resolve => setImmediate(resolve));
    await Promise.all([link.disconnect(), link.disconnect()]);
    assert.deepEqual(called, [{ baudRate: 115200 }, { batteryLevel: 56 }, 'closed', 'done']);
  } finally {
    if (original) Object.defineProperty(globalThis, 'navigator', original);
    else delete globalThis.navigator;
  }
});
