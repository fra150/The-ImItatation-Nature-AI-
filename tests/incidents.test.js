const express = require('express');
const request = require('supertest');
const { sequelize } = require('../src/config/database');
const models = require('../src/models');
const { Area, Drone, FireEvent, WeatherData, AuditLog } = models;
const incidentRoutes = require('../src/routes/incidentRoutes');

// Mission è opzionale per il modulo incidenti: se il model esiste lo carichiamo
// PRIMA del sync così la tabella viene creata e i test coprono anche il conteggio.
let Mission = models.Mission || null;
if (!Mission) {
  try {
    Mission = require('../src/models/mission');
  } catch (error) {
    Mission = null;
  }
}

// Mini-app isolata: il router incidenti è "puro" e l'auth dell'app reale è
// simulata qui, così i test coprono solo la logica HTTP del modulo.
function buildApp() {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.userId = 1;
    req.userRole = 'operator';
    next();
  });
  app.use('/api/incidents', incidentRoutes);
  app.use((error, _req, res, _next) => {
    res.status(500).json({ error: error.message });
  });
  return app;
}

describe('Incidents API — console ops', () => {
  let area;
  let app;

  beforeAll(async () => {
    await sequelize.sync({ force: true });
    area = await Area.create({
      name: 'Etna Test',
      location: { latitude: 37.75, longitude: 15.0 },
      riskLevel: 'high',
    });
    app = buildApp();
  });

  afterAll(async () => {
    await sequelize.close();
  });

  beforeEach(async () => {
    if (Mission) await Mission.destroy({ where: {} });
    await Drone.destroy({ where: {} });
    await FireEvent.destroy({ where: {} });
    await WeatherData.destroy({ where: {} });
    if (AuditLog) await AuditLog.destroy({ where: {} });
  });

  const makeFire = (overrides = {}) =>
    FireEvent.create({
      areaId: area.id,
      location: 'Cresta nord Etna',
      latitude: 37.75,
      longitude: 15.0,
      severity: 'high',
      status: 'detected',
      startTime: new Date('2026-01-01T10:00:00.000Z'),
      detectedAt: new Date('2026-01-01T10:00:00.000Z'),
      ...overrides,
    });

  test('GET /api/incidents ordina per detectedAt DESC e arricchisce gli item', async () => {
    const older = await makeFire({
      location: 'Bosco sud',
      detectedAt: new Date('2026-01-01T09:00:00.000Z'),
    });
    const newer = await makeFire({
      location: 'Cresta nord',
      status: 'in_progress',
      detectedAt: new Date('2026-01-02T09:00:00.000Z'),
    });
    const drone = await Drone.create({
      identifier: 'SKYDIO-01',
      model: 'Skydio X10',
      status: 'in_use',
      batteryLevel: 72,
      online: true,
      location: { latitude: 37.76, longitude: 15.01 },
      fireEventId: newer.id,
    });
    if (Mission) {
      await Mission.create({
        name: 'Ricognizione nord',
        droneId: drone.id,
        fireEventId: newer.id,
        waypoints: [{ latitude: 37.76, longitude: 15.01 }],
        status: 'planned',
        createdBy: 1,
      });
    }

    const res = await request(app).get('/api/incidents');

    expect(res.status).toBe(200);
    expect(res.body.count).toBe(2);
    expect(res.body.items.map((item) => item.id)).toEqual([newer.id, older.id]);

    const latest = res.body.items[0];
    expect(latest.areaName).toBe('Etna Test');
    expect(latest.detectedAt).toBeTruthy();
    expect(latest.assignedDrones).toEqual([
      {
        id: drone.id,
        identifier: 'SKYDIO-01',
        model: 'Skydio X10',
        status: 'in_use',
        batteryLevel: 72,
        online: true,
      },
    ]);
    expect(latest.missionCount).toBe(Mission ? 1 : 0);
  });

  test('GET /api/incidents filtra e pagina mantenendo il count totale', async () => {
    const first = await makeFire({ detectedAt: new Date('2026-01-01T09:00:00.000Z') });
    await makeFire({
      status: 'in_progress',
      detectedAt: new Date('2026-01-02T09:00:00.000Z'),
    });

    const filtered = await request(app).get('/api/incidents?status=detected');
    expect(filtered.status).toBe(200);
    expect(filtered.body.count).toBe(1);
    expect(filtered.body.items[0].id).toBe(first.id);

    const page = await request(app).get('/api/incidents?limit=1&offset=1');
    expect(page.status).toBe(200);
    expect(page.body.count).toBe(2);
    expect(page.body.items).toHaveLength(1);
    expect(page.body.items[0].id).toBe(first.id);
  });

  test('GET /api/incidents/:id restituisce dettaglio, meteo e timeline ordinata', async () => {
    const fire = await makeFire({ status: 'in_progress' });
    const drone = await Drone.create({
      identifier: 'SKYDIO-02',
      model: 'Skydio X10',
      status: 'in_use',
      batteryLevel: 64,
      online: true,
      location: { latitude: 37.76, longitude: 15.01 },
      fireEventId: fire.id,
    });
    await WeatherData.create({
      areaId: area.id,
      date: new Date('2026-01-03T08:00:00.000Z'),
      mean_2m_air_temperature: 28,
      u_component_of_wind_10m: 7,
      v_component_of_wind_10m: 2,
    });
    let mission = null;
    if (Mission) {
      mission = await Mission.create({
        name: 'Ricognizione versante nord',
        droneId: drone.id,
        fireEventId: fire.id,
        waypoints: [{ latitude: 37.76, longitude: 15.01, altitude: 100 }],
        status: 'active',
        createdBy: 1,
        startedAt: new Date('2026-01-01T11:00:00.000Z'),
      });
    }
    if (AuditLog) {
      await AuditLog.create({
        actorId: 1,
        actorUsername: 'operatore',
        actorRole: 'operator',
        action: 'fire.update',
        entity: 'FireEvent',
        entityId: String(fire.id),
        detail: { description: 'Aggiornamento operativo' },
      });
    }

    const res = await request(app).get(`/api/incidents/${fire.id}`);

    expect(res.status).toBe(200);
    expect(res.body.incident.id).toBe(fire.id);
    expect(res.body.incident.area).toEqual({
      id: area.id,
      name: 'Etna Test',
      riskLevel: 'high',
    });
    expect(res.body.incident.detectedBySensor).toBeNull();
    expect(res.body.assignedDrones).toHaveLength(1);
    expect(res.body.assignedDrones[0].id).toBe(drone.id);
    expect(res.body.missions).toHaveLength(Mission ? 1 : 0);
    if (Mission) expect(res.body.missions[0].id).toBe(mission.id);
    expect(res.body.weather.mean_2m_air_temperature).toBe(28);

    expect(res.body.timeline.length).toBeGreaterThanOrEqual(2);
    expect(res.body.timeline.some((event) => event.type === 'mission_created')).toBe(
      Boolean(Mission),
    );
    const auditEvent = res.body.timeline.find((event) => event.type === 'audit');
    if (AuditLog) {
      expect(auditEvent).toBeTruthy();
      expect(auditEvent.actor).toBe('operatore');
      expect(auditEvent.detail).toBe('Aggiornamento operativo');
    } else {
      expect(auditEvent).toBeUndefined();
    }
    res.body.timeline.forEach((event) => {
      expect(event).toEqual(
        expect.objectContaining({
          id: expect.any(String),
          type: expect.any(String),
          at: expect.any(String),
          title: expect.any(String),
        }),
      );
      expect(event).toHaveProperty('detail');
      expect(event).toHaveProperty('actor');
    });

    const times = res.body.timeline.map((event) => new Date(event.at).getTime());
    expect(times).toEqual([...times].sort((a, b) => a - b));
  });

  test('GET /api/incidents/:id inesistente -> 404', async () => {
    const res = await request(app).get('/api/incidents/999999');
    expect(res.status).toBe(404);
    expect(res.body.error).toBeTruthy();
  });

  test('PATCH /api/incidents/:id estingue valorizzando endTime e riapre azzerandolo', async () => {
    const fire = await makeFire();

    const closed = await request(app)
      .patch(`/api/incidents/${fire.id}`)
      .send({ status: 'extinguished', severity: 'medium', description: 'Bonificato' });

    expect(closed.status).toBe(200);
    expect(closed.body.incident.status).toBe('extinguished');
    expect(closed.body.incident.severity).toBe('medium');
    expect(closed.body.incident.description).toBe('Bonificato');
    expect(closed.body.incident.endTime).toBeTruthy();

    const stored = await FireEvent.findByPk(fire.id);
    expect(stored.endTime).toBeTruthy();

    const reopened = await request(app)
      .patch(`/api/incidents/${fire.id}`)
      .send({ status: 'in_progress' });

    expect(reopened.status).toBe(200);
    expect(reopened.body.incident.status).toBe('in_progress');
    expect(reopened.body.incident.endTime).toBeNull();

    const storedAgain = await FireEvent.findByPk(fire.id);
    expect(storedAgain.endTime).toBeNull();
  });

  test('PATCH /api/incidents/:id valida gli enum e il 404', async () => {
    const fire = await makeFire();

    const badStatus = await request(app)
      .patch(`/api/incidents/${fire.id}`)
      .send({ status: 'burning' });
    expect(badStatus.status).toBe(400);
    expect(badStatus.body.error).toMatch(/status/i);

    const badSeverity = await request(app)
      .patch(`/api/incidents/${fire.id}`)
      .send({ severity: 'critical' });
    expect(badSeverity.status).toBe(400);
    expect(badSeverity.body.error).toMatch(/severity/i);

    const missing = await request(app)
      .patch('/api/incidents/999999')
      .send({ status: 'extinguished' });
    expect(missing.status).toBe(404);
  });

  test('POST /api/incidents/:id/dispatch assegna il drone disponibile più vicino', async () => {
    const fire = await makeFire({ latitude: 37.75, longitude: 15.0 });
    const near = await Drone.create({
      identifier: 'DISPATCH-NEAR',
      model: 'Skydio X10',
      status: 'available',
      batteryLevel: 88,
      online: true,
      location: { latitude: 37.76, longitude: 15.01 },
    });
    await Drone.create({
      identifier: 'DISPATCH-FAR',
      model: 'Skydio X10',
      status: 'available',
      batteryLevel: 88,
      online: true,
      location: { latitude: 45.0, longitude: 9.0 },
    });

    const res = await request(app)
      .post(`/api/incidents/${fire.id}/dispatch`)
      .send({});

    expect(res.status).toBe(200);
    expect(res.body.dispatched).toBe(true);
    expect(res.body.assignedDrone.id).toBe(near.id);
    expect(res.body.incident.id).toBe(fire.id);
    expect(res.body.incident.status).toBe('in_progress');

    const storedDrone = await Drone.findByPk(near.id);
    expect(storedDrone.status).toBe('in_use');
    expect(storedDrone.fireEventId).toBe(fire.id);
  });

  test('POST /api/incidents/:id/dispatch senza droni disponibili -> 409', async () => {
    const fire = await makeFire();
    await Drone.create({
      identifier: 'DISPATCH-MAINTENANCE',
      model: 'Skydio X10',
      status: 'maintenance',
      batteryLevel: 40,
      online: false,
      location: { latitude: 37.76, longitude: 15.01 },
    });

    const res = await request(app)
      .post(`/api/incidents/${fire.id}/dispatch`)
      .send({});

    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/no available drone/i);
  });
});
