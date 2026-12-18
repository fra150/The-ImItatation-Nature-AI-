import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { setImmediate as tick } from 'node:timers/promises';
import { connectDevice, supportFor } from '../src/ops/resources/deviceAdapters.js';

const original = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
afterEach(() => {
  delete globalThis.isSecureContext;
  if (original) Object.defineProperty(globalThis, 'navigator', original);
  else delete globalThis.navigator;
});
function browser(nav) {
  globalThis.isSecureContext = true;
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: nav });
}
function observer(profile) {
  const values = [], errors = [];
  let ended = 0;
  return {
    values, errors, ended: () => ended,
    connect: () => connectDevice({
      profile,
      onReading: value => values.push(value),
      onError: error => errors.push(error),
      onDisconnect: () => ended++,
    }),
  };
}
const bytes = s => new TextEncoder().encode(s);
function simulateBLE(initial, properties = { notify: true, read: !!initial }) {
  const device = new EventTarget();
  const characteristic = Object.assign(new EventTarget(), {
    properties, readValue: async () => initial, startNotifications: async () => {},
  });
  const calls = [];
  const service = { getCharacteristic: async id => { calls.push(id); return characteristic; } };
  device.gatt = {
    connect: async () => { device.gatt.connected = true; return device.gatt; },
    getPrimaryService: async () => service,
    disconnect: () => { device.gatt.connected = false; device.dispatchEvent(new Event('gattserverdisconnected')); },
  };
  browser({ bluetooth: { requestDevice: async opts => { calls.push(opts.filters[0].services[0]); return device; } } });
  function notify(arr) {
    characteristic.value = new DataView(arr.buffer, arr.byteOffset, arr.length);
    characteristic.dispatchEvent(new Event('characteristicvaluechanged'));
  }
  return { device, calls, notify, characteristic };
}

test('richiede contesto sicuro e supporto per il profilo', async () => {
  browser({ serial: { requestPort() {} } });
  assert.equal(supportFor('unknown'), false);
  assert.equal(supportFor('battery'), false);
  assert.equal(supportFor('serial'), true);
  globalThis.isSecureContext = false;
  await assert.rejects(observer('serial').connect(), /non disponibile/);
});

test('Stop durante la scelta Bluetooth o USB impedisce l’apertura tardiva', async () => {
  let opened = 0;
  browser({
    bluetooth: { requestDevice: async () => Object.assign(new EventTarget(), { gatt: { connect() { opened++; } } }) },
    serial: { requestPort: async () => ({ open() { opened++; } }) },
  });
  for (const profile of ['battery', 'serial']) {
    const controller = new AbortController();
    const attempt = connectDevice({ profile, signal: controller.signal });
    controller.abort();
    await assert.rejects(attempt, { name: 'AbortError' });
  }
  assert.equal(opened, 0);
});

test('Stop mentre GATT si collega libera il dispositivo prima di leggere', async () => {
  const ble = simulateBLE();
  const controller = new AbortController();
  const connect = ble.device.gatt.connect;
  ble.device.gatt.connect = () => {
    controller.abort();
    return connect();
  };
  await assert.rejects(connectDevice({ profile: 'battery', signal: controller.signal }), { name: 'AbortError' });
  assert.equal(ble.device.gatt.connected, false);
  assert.deepEqual(ble.calls, [0x180f]);
});

test('temperatura BLE con segno e centesimi, stop manuale idempotente', async () => {
  const ble = simulateBLE(new DataView(Uint8Array.of(0x9c, 0xff).buffer));
  const result = observer('temperature');
  const session = await result.connect();
  assert.deepEqual(ble.calls, [0x181a, 0x2a6e]);
  ble.notify(Uint8Array.of(0, 0x80));
  ble.notify(Uint8Array.of(0x29, 0x09));
  assert.equal(result.errors.length, 1);
  await Promise.all([session.disconnect(), session.disconnect()]);
  ble.notify(Uint8Array.of(0, 0));
  assert.deepEqual(result.values, [{ temperature: -1 }, { temperature: 23.45 }]);
  assert.equal(result.ended(), 1);
  assert.equal(ble.device.gatt.connected, false);
});

test('batteria BLE, misura fuori intervallo e perdita del collegamento', async () => {
  const ble = simulateBLE();
  const result = observer('battery');
  await result.connect();
  assert.deepEqual(ble.calls, [0x180f, 0x2a19]);
  ble.notify(Uint8Array.of(101));
  ble.notify(Uint8Array.of(0));
  ble.device.gatt.disconnect();
  await tick();
  ble.notify(Uint8Array.of(60));
  assert.deepEqual(result.values, [{ batteryLevel: 0 }]);
  assert.equal(result.errors.length, 1);
  assert.equal(result.ended(), 1);
});

test('GATT viene chiuso se il dispositivo rifiuta le notifiche', async () => {
  const ble = simulateBLE();
  ble.characteristic.startNotifications = async () => { throw new Error('rifiuto'); };
  await assert.rejects(observer('uart').connect(), /rifiuto/);
  assert.equal(ble.device.gatt.connected, false);
});

test('Nordic UART accetta notifiche intere e UTF-8 frammentato, ignora overflow', async () => {
  const ble = simulateBLE();
  const result = observer('uart');
  const connection = await result.connect();
  ble.notify(bytes('{"temperature":0}'));
  const utf = bytes('{"unit":"°C"}\n{"speed":1}\r\n');
  ble.notify(utf.subarray(0, 10));
  ble.notify(utf.subarray(10));
  ble.notify(bytes('a'.repeat(4097) + '{"speed":77}\n{"speed":2}\n'));
  assert.deepEqual(result.values, [{ temperature: 0 }, { unit: '°C' }, { speed: 1 }, { speed: 2 }]);
  assert.equal(result.errors.length, 1);
  await connection.disconnect();
});

test('overflow BLE senza newline non blocca le notifiche successive', async () => {
  const ble = simulateBLE();
  const result = observer('uart');
  const connection = await result.connect();
  ble.notify(bytes('x'.repeat(4097)));
  ble.notify(bytes('{"speed":5}'));
  assert.deepEqual(result.values, [{ speed: 5 }]);
  assert.equal(result.errors.length, 1);
  await connection.disconnect();
});

test('seriale a 115200 baud, recupera dopo dati malformati e rilascia il reader', async () => {
  let stream, closed = 0;
  const port = Object.assign(new EventTarget(), {
    readable: new ReadableStream({ start(controller) { stream = controller; } }),
    open: async opts => assert.equal(opts.baudRate, 115200),
    close: async () => { closed++; },
  });
  browser({ serial: { requestPort: async () => port } });
  const result = observer('serial');
  const connection = await result.connect();
  stream.enqueue(bytes('[]\nnull\n!\n{"spe'));
  stream.enqueue(bytes('ed":10}\n'));
  await tick();
  await connection.disconnect();
  assert.equal(closed, 1);
  assert.equal(port.readable.locked, false);
  assert.deepEqual(result.values, [{ speed: 10 }]);
  assert.equal(result.errors.length, 3);
});
