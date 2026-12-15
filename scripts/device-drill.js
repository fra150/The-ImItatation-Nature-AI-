'use strict';

// Prova isolata: nessun server, account, database o broker preesistente.
const { execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const assert = require('node:assert/strict');
const path = require('node:path');
const http = require('node:http');
const mqtt = require('mqtt');
const jwt = require('jsonwebtoken');
const { io } = require(require.resolve('socket.io-client', { paths: [path.resolve(__dirname, '../frontend')] }));

Object.assign(process.env, {
  NODE_ENV: 'test', DB_DIALECT: 'sqlite', DB_STORAGE: ':memory:', DATABASE_URL: '',
  JWT_SECRET: randomBytes(32).toString('hex'), MQTT_BROKER_URL: '', LOG_SILENT: 'true',
  FORCE_HTTPS: 'false', LOG_TO_FILES: 'false', DEVICE_BRIDGE_ENABLED: 'false',
});
const app = require('../src/app');
const { sequelize } = require('../src/config/database');
const { Drone, DroneData, FireEvent, Sensor } = require('../src/models');
const gateway = require('../src/services/iotGateway');
const realtime = require('../src/services/realtimeService');

const docker = (...args) => execFileSync('docker', args, { encoding: 'utf8', windowsHide: true, timeout: 30000 }).trim();
async function until(predicate) {
  const end = Date.now() + 15000;
  while (!predicate()) {
    if (Date.now() > end) throw new Error('Timeout broker MQTT');
    await delay(80);
  }
}

async function drill() {
  const server = http.createServer(app);
  let container, subscriber, publisher, socket, hub;
  try {
    assert.equal(sequelize.getDialect(), 'sqlite');
    assert.equal(sequelize.options.storage, ':memory:');
    await sequelize.sync();
    await Drone.create({ model: 'Demo', identifier: 'DEMO' });
    const sensor = await Sensor.create({ name: 'Test', type: 'thermal', location: { latitude: 0, longitude: 0 } });
    container = docker('run', '--rm', '-d', '-p', '127.0.0.1::1883', 'eclipse-mosquitto:2',
      'sh', '-c', "printf 'listener 1883\\nallow_anonymous true\\n' >/tmp/test.conf && exec mosquitto -c /tmp/test.conf");
    const address = docker('port', container, '1883/tcp');
    assert.match(address, /^127\.0\.0\.1:\d+$/);
    const url = 'mqtt://' + address;
    subscriber = mqtt.connect(url, { resubscribe: false, reconnectPeriod: 300 });
    gateway.init(subscriber);
    publisher = mqtt.connect(url, { reconnectPeriod: 300 });
    publisher.on('error', () => {});
    await until(() => gateway.getConnectionStatus().subscribed && publisher.connected);
    hub = realtime.initRealtime(server);
    await once(server.listen(0, '127.0.0.1'), 'listening');
    const base = 'http://127.0.0.1:' + server.address().port;
    const token = jwt.sign({ id: 1, role: 'viewer' }, process.env.JWT_SECRET, { expiresIn: '2m' });
    socket = io(base, { transports: ['websocket'], auth: { token }, autoConnect: false });
    const next = event => once(socket, event, { signal: AbortSignal.timeout(8000) });
    const ready = next('connect');
    socket.connect();
    await ready;
    const sample = next('drone:update');
    publisher.publish('drones/DEMO/telemetry', JSON.stringify({
      latitude: 37.75, longitude: 15, batteryLevel: 81.7, altitude: 45, speed: 0,
    }));
    assert.equal((await sample)[0].batteryLevel, 82);
    assert.equal(await DroneData.count(), 1);
    console.log('OK MQTT → drone → storico → Socket.IO');
    const reconnected = once(subscriber, 'connect', { signal: AbortSignal.timeout(12000) });
    subscriber.reconnect();
    await reconnected;
    await until(() => gateway.getConnectionStatus().subscribed);
    const reading = next('sensor:reading');
    publisher.publish(gateway.topics.sensorTelemetry(sensor.id), JSON.stringify({ temperature: 0, humidity: 45 }));
    assert.equal((await reading)[0].humidity, 45);
    const result = await fetch(base + '/api/ops/devices', {
      headers: { authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(5000),
    });
    assert.equal(result.status, 200);
    const inventory = await result.json();
    assert.equal(inventory.mqtt.subscribed, true);
    assert.equal(inventory.sensors[0].last.data.temperature, 0);
    assert.equal(inventory.drones[0].online, true);
    assert.equal(await FireEvent.count(), 0);
    console.log('OK riconnessione MQTT → sensore → Socket.IO → inventario HTTP');
  } finally {
    socket?.disconnect();
    hub?.close();
    server.close();
    subscriber?.end(true);
    publisher?.end(true);
    gateway.stop();
    if (container && /^[a-f0-9]{64}$/.test(container)) docker('stop', '-t', '2', container);
    await sequelize.close();
  }
}
drill().catch(error => { console.error(error.message); process.exitCode = 1; });
