const jwt = require('jsonwebtoken');
const request = require('supertest');
const { sequelize } = require('../src/config/database');
const { jwtSecret } = require('../src/config/environment');
const { Area, Sensor, WeatherData } = require('../src/models');
const app = require('../src/app');

const auth = { Authorization: 'Bearer ' + jwt.sign({ id: 1, role: 'operator' }, jwtSecret) };
const post = (url, body) => request(app).post(url).set(auth).send(body);
const put = (url, body) => request(app).put(url).set(auth).send(body);
const location = { latitude: 0, longitude: 0 };
const sensor = {
  name: 'S1', type: 'thermal', status: 'active', location,
  manufacturer: 'Acme', model: 'Thermal', serialNumber: 'SN1',
  description: 'Probe', firmwareVersion: '1', hardwareVersion: '1', softwareVersion: '1',
};
let areaId;
beforeAll(async () => {
  await sequelize.sync({ force: true });
  areaId = (await Area.create({ name: 'Site', location })).id;
});
afterAll(() => sequelize.close());

test.each([
  { location: { latitude: 45 } }, { location: { latitude: true, longitude: 100 } },
  { location: { latitude: -91, longitude: 15 } }, { location: { latitude: 0, longitude: [0] } },
  { location: { latitude: ' ', longitude: 14 } }, { location: 'station' },
  { name: 'x'.repeat(256) }, { serialNumber: ['no'] }, { model: '   ' },
])('invalid sensor input rejected on create and update %#', async patch => {
  const { body } = await post('/sensors', { ...sensor, areaId }).expect(201);
  const changes = { areaId: null, ...patch };
  await put('/sensors/' + body.sensor.id, changes).expect(400);
  const row = await Sensor.findByPk(body.sensor.id);
  expect(row.AreaId).toBe(areaId);
  expect(row.location).toEqual(location);
  await post('/sensors', { ...sensor, ...changes }).expect(400);
});

test('sensor decimal coordinates, zero and partial updates are preserved', async () => {
  const { body } = await post('/sensors', { ...sensor, location: { latitude: '0', longitude: '-180' } }).expect(201);
  const result = await put('/sensors/' + body.sensor.id, { status: 'inactive' }).expect(200);
  expect(result.body.sensor.location).toEqual({ latitude: 0, longitude: -180 });
  await put('/sensors/' + body.sensor.id, { unknown: 1 }).expect(400);
});

test('sensor update clears nullable optional fields but keeps name required', async () => {
  const { body } = await post('/sensors', { ...sensor, areaId }).expect(201);
  const id = body.sensor.id;
  const cleared = await put('/sensors/' + id, {
    manufacturer: '', model: null, description: '',
    firmwareVersion: null, serialNumber: '',
  }).expect(200);
  expect(cleared.body.sensor).toMatchObject({
    name: 'S1', manufacturer: null, model: null, description: null,
    firmwareVersion: null, serialNumber: null,
  });
  for (const patch of [
    { name: '' }, { name: null }, { name: '   ' },
    { manufacturer: '   ' }, { manufacturer: 'x'.repeat(256) },
    { model: ['x'] }, { description: { text: 'x' } },
  ]) {
    await put('/sensors/' + id, patch).expect(400);
  }
  await post('/sensors', { ...sensor, manufacturer: '' }).expect(400);
  await post('/sensors', { ...sensor, manufacturer: null }).expect(400);
  const stored = await Sensor.findByPk(id);
  expect(stored.toJSON()).toMatchObject({
    name: 'S1', manufacturer: null, model: null, description: null,
  });
});

test.each(['/api/weather', '/api/data', '/sensors'])('invalid keys rejected for %s', async path => {
  await put(path + '/-1', {}).expect(400);
  await request(app).delete(path + '/2147483648').set(auth).expect(400);
});

test('weather rejects invalid observations without changing the last good record', async () => {
  const data = { areaId, date: '2026-12-01', u_component_of_wind_10m: -2.5, v_component_of_wind_10m: 0 };
  const { body } = await post('/api/weather', { ...data, id: 999 }).expect(201);
  expect(body.id).not.toBe(999);
  const url = '/api/weather/' + body.id;
  for (const patch of [
    { date: '2026-02-31' }, { date: '2026-12' }, { date: '2026' }, { date: '2026-12-1' },
    { areaId: [areaId] }, { areaId: 2147483648 },
    { areaId: 7777 }, { u_component_of_wind_10m: 'NaN' }, { surface_pressure: false },
    { surface_pressure: 1e100 }, { v_component_of_wind_10m: [1] },
  ]) {
    await post('/api/weather', { ...data, ...patch }).expect(400);
    await put(url, { date: '2026-12-02', ...patch }).expect(400);
  }
  await put(url, { id: 4 }).expect(400);
  expect(await WeatherData.count()).toBe(1);
  const updated = await put(url, { total_precipitation: 0 }).expect(200);
  expect(updated.body).toMatchObject({ areaId, total_precipitation: 0, u_component_of_wind_10m: -2.5 });
  expect(updated.body.date).toMatch(/^2026-12-01/);
});

test('forest insert requires all bands and partial updates enforce the same types and ranges', async () => {
  const data = { treeCover2000: 0, loss: false, gain: false, lossYear: 0 };
  await post('/api/data', data).expect(400);
  const { body } = await post('/api/data', {
    ...data, firstB30: 1, firstB40: 2, firstB50: 3, firstB70: 4,
    lastB30: 1, lastB40: 2, lastB50: 3, lastB70: 4, dataMask: 1, id: 600,
  }).expect(201);
  expect(body.id).not.toBe(600);
  const url = '/api/data/' + body.id;
  for (const patch of [{ treeCover2000: 101 }, { gain: ['false'] }, { lastB70: 1.1 }, { lossYear: null }]) {
    await put(url, patch).expect(400);
  }
  const result = await put(url, { gain: true }).expect(200);
  expect(result.body).toMatchObject({ gain: true, loss: false, treeCover2000: 0, lastB70: 4 });
});
