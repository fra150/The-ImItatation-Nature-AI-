const request = require('supertest');
const jwt = require('jsonwebtoken');
const { sequelize } = require('../src/config/database');
const { Drone, DroneData, FireEvent, Sensor } = require('../src/models');
const { jwtSecret } = require('../src/config/environment');
const gateway = require('../src/services/iotGateway');
const app = require('../src/app');

const route = '/api/ops/devices';
const auth = role => ({ Authorization: 'Bearer ' + jwt.sign({ id: 1, role }, jwtSecret) });
const post = (url, body, role = 'operator') => request(app).post(route + url).set(auth(role)).send(body);
const location = { latitude: 0, longitude: 0 };
let drone, sensor;
beforeAll(async () => {
  await sequelize.sync({ force: true });
  drone = await Drone.create({ model: 'Demo', identifier: 'DEMO' });
  await Drone.create({ model: 'Collision', identifier: String(drone.id) });
  sensor = await Sensor.create({ name: 'S', type: 'thermal', location });
});
beforeEach(() => {
  gateway._reset();
  process.env.DEVICE_BRIDGE_ENABLED = 'true';
});
afterAll(async () => {
  gateway._reset();
  await sequelize.close();
});

test('inventory and preview require authentication', async () => {
  await request(app).get(route).expect(401);
  await request(app).post(route + '/preview').send({}).expect(401);
  const { body } = await request(app).get(route).set(auth('viewer')).expect(200);
  expect(body.mqtt).toEqual({ configured: false, connected: false, subscribed: false });
  expect(body.drones[0].topic).toBe('drones/DEMO/telemetry');
  expect(body.sensors[0].last).toBeNull();
});

test('preview never updates an existing device or triggers alerts', async () => {
  await post('/preview', { domain: 'sensors', id: sensor.id, data: { temperature: 101 } }, 'viewer').expect(200);
  expect(gateway.getSensorReading(sensor.id)).toBeNull();
  expect(await FireEvent.count()).toBe(0);
  const before = (await drone.reload()).batteryLevel;
  await post('/preview', { domain: 'drones', data: { batteryLevel: 31 } }).expect(200);
  expect((await drone.reload()).batteryLevel).toBe(before);
});

test('live ingestion is opt-in and restricted', async () => {
  const url = '/drones/' + drone.id + '/telemetry';
  await post(url, { batteryLevel: 52 }, 'viewer').expect(403);
  delete process.env.DEVICE_BRIDGE_ENABLED;
  await post(url, { batteryLevel: 52 }, 'admin').expect(403);
});

test.each([{ latitude: 1 }, { latitude: 91, longitude: 0 }, { speed: -1 }, { batteryLevel: 101 },
  { heading: '0' }, { command: 'test' }, [], null])('reject invalid samples %j', async data => {
  await post('/preview', { domain: 'drones', data }).expect(422);
});

test.each([[['drones']], [{ toString: null }]])('preview rejects a non-string domain %j', async domain => {
  await post('/preview', { domain, data: { batteryLevel: 55.8 } }).expect(422);
});

test('HTTP uses primary key, records history and discards operational fields', async () => {
  await post('/drones/' + drone.id + '/telemetry', {
    ...location, speed: 0, altitude: 0, batteryLevel: 53.8, status: 'maintenance',
  }).expect(200);
  expect((await drone.reload()).toJSON()).toMatchObject({ location, batteryLevel: 54, status: 'available', online: true });
  expect(await DroneData.count({ where: { droneId: 'DEMO' } })).toBe(1);
  await post('/drones/999/telemetry', { speed: 1 }).expect(404);
  await post('/sensors/0/telemetry', { temperature: 10 }).expect(400);
});

test('sensor bridge only monitors, ignores spoofed identities and returns last reading', async () => {
  await post('/sensors/' + sensor.id + '/telemetry', { temperature: 101, sensorId: 99, type: 'gas' }).expect(200);
  expect(await FireEvent.count()).toBe(0);
  const { body } = await request(app).get(route).set(auth('viewer')).expect(200);
  expect(body.sensors[0].last.data).toEqual({ temperature: 101 });
});

test('a shared legacy key hides ambiguous history and disables both telemetry topics', async () => {
  const first = await Drone.create({ model: 'Fallback' });
  const key = String(first.id);
  const second = await Drone.create({ model: 'Conflict', identifier: key });
  const sample = { latitude: 0, longitude: 0, speed: 0, altitude: 0 };
  await DroneData.create({ droneId: key, ...sample });
  const { body } = await request(app).get(route).set(auth('viewer')).expect(200);
  await gateway.onMessage('drones/' + key + '/telemetry', JSON.stringify(sample));
  for (const device of [first, second]) {
    expect(body.drones.find(d => d.id === device.id).topic).toBeNull();
    await post('/drones/' + device.id + '/telemetry', sample).expect(409);
    const detail = await request(app).get('/drones/' + device.id).expect(200);
    expect(detail.body.telemetry).toEqual([]);
    await request(app).get('/drones/' + device.id + '/history').expect(409);
    expect((await device.reload()).online).toBe(false);
  }
  expect(await DroneData.count({ where: { droneId: key } })).toBe(1);
});
