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
  } catch {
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
  app.use('/api/fire-events', require('../src/routes/fireEventRoutes'));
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

  test('PATCH /api/incidents/:id aggiorna location e coordinate in modo coerente', async () => {
    const fire = await makeFire({ location: 'Cresta nord', latitude: null, longitude: null });

    const fromLocation = await request(app)
      .patch(`/api/incidents/${fire.id}`)
      .send({ location: ' 37.75, 15.25 ' })
      .expect(200);
    expect(fromLocation.body.incident.location).toBe('37.75, 15.25');
    expect(fromLocation.body.incident.latitude).toBeCloseTo(37.75);
    expect(fromLocation.body.incident.longitude).toBeCloseTo(15.25);

    const explicit = await request(app)
      .patch(`/api/incidents/${fire.id}`)
      .send({ location: 'Versante sud', latitude: 37.7, longitude: 15.1 })
      .expect(200);
    expect(explicit.body.incident).toMatchObject({ location: 'Versante sud' });
    expect(explicit.body.incident.latitude).toBeCloseTo(37.7);
    expect(explicit.body.incident.longitude).toBeCloseTo(15.1);

    const coordsOnly = await request(app)
      .patch(`/api/incidents/${fire.id}`)
      .send({ latitude: 37.8, longitude: 15.2 })
      .expect(200);
    expect(coordsOnly.body.incident).toMatchObject({ location: 'Versante sud' });
    expect(coordsOnly.body.incident.latitude).toBeCloseTo(37.8);
    expect(coordsOnly.body.incident.longitude).toBeCloseTo(15.2);

    const cleared = await request(app)
      .patch(`/api/incidents/${fire.id}`)
      .send({ latitude: null, longitude: null })
      .expect(200);
    expect(cleared.body.incident.latitude).toBeNull();
    expect(cleared.body.incident.longitude).toBeNull();
  });

  test('PATCH /api/incidents/:id rifiuta coppie di coordinate parziali o errate', async () => {
    const fire = await makeFire();
    for (const patch of [
      { latitude: 37.5 },
      { longitude: 15 },
      { latitude: null, longitude: 15 },
      { latitude: 91, longitude: 15 },
      { latitude: '37.5', longitude: '15' },
      { latitude: true, longitude: 15 },
      { location: '  ' },
      { location: 'x'.repeat(256) },
    ]) {
      await request(app).patch(`/api/incidents/${fire.id}`).send(patch).expect(400);
    }
    const stored = await FireEvent.findByPk(fire.id);
    expect(stored.toJSON()).toMatchObject({
      location: 'Cresta nord Etna', latitude: 37.75, longitude: 15,
    });
  });

  test('un incendio con un drone assegnato rifiuta un secondo dispatch', async () => {
    const fire = await makeFire();
    const first = await Drone.create({
      identifier: 'ONE-DRONE-1',
      model: 'Skydio X10',
      status: 'available',
      location: { latitude: 37.75, longitude: 15 },
    });
    const second = await Drone.create({
      identifier: 'ONE-DRONE-2',
      model: 'Skydio X10',
      status: 'available',
      location: { latitude: 37.76, longitude: 15.01 },
    });

    await request(app)
      .post(`/api/incidents/${fire.id}/dispatch`)
      .send({ droneId: first.id })
      .expect(200);
    const secondDispatch = await request(app)
      .post(`/api/incidents/${fire.id}/dispatch`)
      .send({ droneId: second.id })
      .expect(409);
    expect(secondDispatch.body.error).toBeTruthy();

    expect((await Drone.findByPk(first.id)).toJSON()).toMatchObject({
      status: 'in_use', fireEventId: fire.id,
    });
    expect((await Drone.findByPk(second.id)).toJSON()).toMatchObject({
      status: 'available', fireEventId: null,
    });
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
  test('chiusura manuale libera la flotta senza cambiare la manutenzione o la data alla seconda richiesta', async () => {
    const fire = await makeFire({ status: 'in_progress' });
    const drone = await Drone.create({
      model: 'A', status: 'in_use', action: 'extinguish', fireEventId: fire.id,
    });
    const maintenance = await Drone.create({
      model: 'B', status: 'maintenance', fireEventId: fire.id,
    });
    const url = '/api/incidents/' + fire.id;
    const closed = await request(app).patch(url).send({ status: 'extinguished' }).expect(200);
    expect(closed.body.incident.endTime).toBeTruthy();
    await drone.reload();
    await maintenance.reload();
    expect(drone.toJSON()).toMatchObject({ status: 'available', action: 'patrol', fireEventId: null });
    expect(maintenance.toJSON()).toMatchObject({ status: 'maintenance', fireEventId: null });
    const again = await request(app).patch(url).send({ status: 'extinguished' }).expect(200);
    expect(again.body.incident.endTime).toBe(closed.body.incident.endTime);
  });

  test('creazione manuale valida i dati incendio, PUT parziale e DELETE mantengono coerente la flotta', async () => {
    const payload = { areaId: area.id, location: 'Bosco', severity: 'high' };
    const posted = await request(app).post('/api/fire-events').send(payload).expect(201);
    expect(posted.body.fireEvent).toMatchObject({ ...payload, status: 'detected' });
    const id = posted.body.fireEvent.id;
    const url = '/api/fire-events/' + id;
    const moved = await request(app).put(url).send({ location: '37.5, 15.5' }).expect(200);
    expect(moved.body.fireEvent).toMatchObject({ location: '37.5, 15.5' });
    expect(moved.body.fireEvent.latitude).toBeCloseTo(37.5);
    expect(moved.body.fireEvent.longitude).toBeCloseTo(15.5);
    const restored = await request(app).put(url).send({ location: 'Bosco' }).expect(200);
    expect(restored.body.fireEvent.location).toBe('Bosco');
    const closed = await request(app).put(url).send({ status: 'extinguished' }).expect(200);
    expect(closed.body.fireEvent.endTime).toBeTruthy();
    expect(closed.body.fireEvent.location).toBe('Bosco');
    const opened = await request(app).put(url).send({ status: 'in_progress' }).expect(200);
    expect(opened.body.fireEvent.endTime).toBeNull();
    const drone = await Drone.create({ model: 'Demo', status: 'in_use', fireEventId: id });
    await request(app).delete(url).expect(200);
    await drone.reload();
    expect(drone.toJSON()).toMatchObject({ status: 'available', fireEventId: null });
  });

  test('il rilevamento respinge severita, date e riferimenti errati senza creare incidenti', async () => {
    for (const fields of [
      { severity: 'bogus' },
      { areaId: [area.id] },
      { startTime: 'invalid' },
      { detectedBySensorId: 9999 },
    ]) {
      await request(app).post('/api/fire-events/detect')
        .send({ areaId: area.id, location: 'Bosco', ...fields }).expect(400);
    }
    expect(await FireEvent.count()).toBe(0);
  });
  test('due assegnazioni simultanee non sovrascrivono lo stesso drone', async () => {
    const first = await makeFire();
    const second = await makeFire();
    const drone = await Drone.create({ model: 'Demo' });
    const results = await Promise.all([first, second].map(fire =>
      request(app).post('/api/incidents/' + fire.id + '/dispatch').send({ droneId: drone.id }),
    ));
    expect(results.map(result => result.status).sort()).toEqual([200, 409]);
    await drone.reload();
    const assigned = await FireEvent.findAll({ where: { status: 'in_progress' } });
    expect(assigned.map(fire => fire.id)).toEqual([drone.fireEventId]);
  });
});
