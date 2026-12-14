const request = require('supertest');
const jwt = require('jsonwebtoken');
const { sequelize } = require('../src/config/database');
const { Area, Sensor } = require('../src/models');
const { jwtSecret } = require('../src/config/environment');
const app = require('../src/app');

const route = '/api/areas/areas';
const auth = { Authorization: 'Bearer ' + jwt.sign({ id: 1, role: 'admin' }, jwtSecret) };
const location = { latitude: 38, longitude: 15 };
const create = body => request(app).post(route).set(auth).send(body);
const update = (id, body) => request(app).put(route + '/' + id).set(auth).send(body);

beforeAll(async () => { await sequelize.sync({ force: true }); });
afterAll(async () => { await sequelize.close(); });

test.each([
  { name: 'No position' },
  { name: 'Invalid risk', location, riskLevel: ['low'] },
  { name: '   ', location },
  { name: 'x'.repeat(256), location },
  { name: 'Missing longitude', location: { latitude: 42 } },
  { name: 'Invalid sensors', location, sensorIds: [[1]] },
])('invalid area returns 400 and creates no row %#', async body => {
  await create(body).expect(400);
  expect(await Area.count()).toBe(0);
});

test.each(['0', '-1', '1.5', 'abc', '2147483648'])('invalid area ID %s is rejected before lookup', async id => {
  await request(app).get(route + '/' + id).expect(400);
});

test('missing sensors prevent creation and leave previous associations unchanged on update', async () => {
  const area = await Area.create({ name: 'Original', location });
  const sensor = await Sensor.create({ name: 'A', type: 'thermal', location, AreaId: area.id });
  await create({ name: 'Partial', location, sensorIds: [sensor.id, 99999] }).expect(400);
  expect(await Area.findOne({ where: { name: 'Partial' } })).toBeNull();
  await update(area.id, { name: 'Changed', sensorIds: [99999] }).expect(400);
  expect((await area.reload()).name).toBe('Original');
  expect((await sensor.reload()).AreaId).toBe(area.id);
});

test('duplicate names return 409, sensor lists distinguish omitted and empty', async () => {
  const sensor = await Sensor.create({ name: 'B', type: 'thermal', location });
  const { body: area } = await create({ name: 'Site', location, sensorIds: [String(sensor.id)] }).expect(201);
  expect((await sensor.reload()).AreaId).toBe(area.id);
  await create({ name: 'Site', location }).expect(409);
  await Area.create({ name: 'Taken', location });
  await update(area.id, { name: 'Taken', sensorIds: [] }).expect(409);
  await update(area.id, { name: 'Renamed' }).expect(200);
  expect((await sensor.reload()).AreaId).toBe(area.id);
  await update(area.id, { name: 'Renamed', sensorIds: [] }).expect(200);
  expect((await sensor.reload()).AreaId).toBeNull();
});

test.each([
  ['application/json', '{"password":"private"oops}', 400],
  ['application/json', JSON.stringify({ value: 'x'.repeat(1024 * 1024) }), 413],
  ['application/json; charset=iso-8859-1', '{}', 415],
])('JSON parsing failure returns a safe HTTP response %#', async (type, input, status) => {
  const response = await request(app).post('/auth/login').set('Content-Type', type).send(input).expect(status);
  expect(response.body.requestId).toBe(response.headers['x-request-id']);
  expect(response.text).not.toContain('private');
});

test('rejects dimensions instead of silently discarding them', async () => {
  const dimensions = { width: 10, length: 20 };
  await create({ name: 'Dimensions', location, dimensions }).expect(400);
  const area = await Area.create({ name: 'No dimensions', location });
  await update(area.id, { name: 'Changed', dimensions }).expect(400);
  expect((await area.reload()).name).toBe('No dimensions');
});
