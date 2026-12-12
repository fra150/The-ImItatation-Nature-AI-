const request = require('supertest');
const { sequelize } = require('../src/config/database');
const { FireEvent, Area } = require('../src/models');
const app = require('..');

beforeAll(async () => { await sequelize.sync({ force: true }); });
afterAll(async () => { await sequelize.close(); });

test('la durata include giorni e ore intere', () => {
  const event = FireEvent.build({ startTime: new Date('2026-01-01T10:00:00Z') });
  expect(event.getDuration()).toBeNull();
  event.endTime = new Date('2026-01-02T11:15:00Z');
  expect(event.getDuration()).toBe(1515);
});

test('monitoraggio: conta solo gli incendi attivi della zona richiesta', async () => {
  const area = await Area.create({ name: 'Test monitor', location: { latitude: 38, longitude: 15 }, riskLevel: 'low' });
  const path = '/api/areas/areas/' + area.id + '/monitor';
  const empty = await request(app).get(path).expect(200);
  expect(empty.body.simulated).toBe(true);
  expect(empty.body.analysis.fireDetected).toBe(false);
  await FireEvent.bulkCreate(['detected', 'in_progress', 'extinguished'].map(status => ({
    areaId: area.id, location: 'test', severity: 'low', startTime: new Date(), detectedAt: new Date(), status,
  })));
  const response = await request(app).get(path).expect(200);
  expect(response.body.analysis).toEqual({ fireDetected: true, activeCount: 2, source: 'database' });
});

test('il servizio di previsione non salva una previsione simulata senza vento', async () => {
  const { predictFireSpread } = require('../src/services/aiAnalysisService');
  const event = { areaId: 55555, save: jest.fn() };
  expect(await predictFireSpread(event)).toMatchObject({ available: false });
  expect(event.save).not.toHaveBeenCalled();
});
