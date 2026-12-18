const request = require('supertest');
const express = require('express');
const { sequelize } = require('../src/config/database');
const { Area, Sensor, Drone, FireEvent } = require('../src/models');
const opsRoutes = require('../src/routes/opsRoutes');

// opsRoutes -> opsController -> opsService risolve (in modo tollerante) anche
// il model Mission: va letto DOPO il require delle route, così il test vede
// esattamente ciò che vede il servizio.
const Mission = sequelize.models.Mission || null;

const buildApp = () => {
  const app = express();
  app.use(express.json());
  // Middleware auth finto: qui interessa verificare il montaggio del router,
  // non il middleware JWT reale (coperto dai test auth/RBAC esistenti).
  app.use((req, res, next) => {
    if (req.headers.authorization !== 'Bearer ops-test-token') {
      return res.status(401).json({ error: 'Token mancante' });
    }
    req.userId = 1;
    req.userRole = 'admin';
    next();
  });
  app.use('/api/ops', opsRoutes);
  app.use((error, _req, res, _next) => {
    res.status(500).json({ error: error.message });
  });
  return app;
};

const app = buildApp();

describe('GET /api/ops/summary (SQLite in-memory)', () => {
  let fireDetected;
  let fireInProgress;
  let offlineDrone;
  let lowBatteryDrone;

  beforeAll(async () => {
    // Se Mission è disponibile viene registrata prima del sync, quindi la
    // tabella esiste; se non lo è, sync la ignora e la summary deve degradare.
    await sequelize.sync({ force: true });

    const area = await Area.create({
      name: 'Etna Test',
      location: { latitude: 37.75, longitude: 15.0 },
      riskLevel: 'high',
    });

    await Sensor.create({
      name: 'Sensore termico attivo',
      type: 'thermal',
      status: 'active',
      location: { latitude: 37.751, longitude: 15.001 },
      AreaId: area.id,
    });
    await Sensor.create({
      name: 'Sensore fumo guasto',
      type: 'smoke',
      status: 'error',
      location: { latitude: 37.752, longitude: 15.002 },
      AreaId: area.id,
    });

    const now = new Date();
    const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);
    const twoDaysAgo = new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000);

    fireDetected = await FireEvent.create({
      areaId: area.id,
      location: 'Cresta nord',
      latitude: 37.76,
      longitude: 15.01,
      startTime: twoDaysAgo,
      severity: 'high',
      status: 'detected',
      detectedAt: twoDaysAgo,
    });

    fireInProgress = await FireEvent.create({
      areaId: area.id,
      location: 'Versante sud',
      latitude: 37.74,
      longitude: 15.02,
      startTime: new Date(now.getTime() - 60 * 60 * 1000),
      severity: 'medium',
      status: 'in_progress',
    });

    await FireEvent.create({
      areaId: area.id,
      location: 'Focolaio spento oggi',
      startTime: new Date(now.getTime() - 3 * 60 * 60 * 1000),
      endTime: now,
      severity: 'low',
      status: 'extinguished',
    });

    await FireEvent.create({
      areaId: area.id,
      location: 'Focolaio spento ieri',
      startTime: yesterday,
      endTime: yesterday,
      severity: 'low',
      status: 'extinguished',
    });

    // 4 droni: available/in_use/maintenance, uno offline e uno sotto batteria.
    const availableDrone = await Drone.create({
      model: 'Skydio X10',
      identifier: 'SKYDIO-01',
      status: 'available',
      batteryLevel: 88,
      online: true,
      lastSeenAt: now,
      linkQuality: 75,
      fireEventId: fireInProgress.id,
    });

    lowBatteryDrone = await Drone.create({
      model: 'DJI Matrice 350',
      identifier: 'DJI-02',
      status: 'in_use',
      batteryLevel: 15,
      online: true,
      lastSeenAt: now,
      linkQuality: 20,
      fireEventId: fireInProgress.id,
    });

    offlineDrone = await Drone.create({
      model: 'Autel EVO Max',
      identifier: 'AUTEL-03',
      status: 'maintenance',
      batteryLevel: 95,
      online: false,
      lastSeenAt: twoDaysAgo,
      linkQuality: null,
    });

    const secondAvailable = await Drone.create({
      model: 'Parrot Anafi USA',
      identifier: 'PARROT-04',
      status: 'available',
      batteryLevel: 42,
      online: true,
      lastSeenAt: now,
      linkQuality: 60,
    });

    if (Mission) {
      const waypoints = [{ latitude: 37.76, longitude: 15.0, altitude: 100 }];
      await Mission.create({
        name: 'Ricognizione pianificata',
        droneId: availableDrone.id,
        fireEventId: fireInProgress.id,
        waypoints,
        status: 'planned',
      });
      await Mission.create({
        name: 'Missione attiva senza telemetria',
        droneId: offlineDrone.id,
        fireEventId: fireDetected.id,
        waypoints,
        status: 'active',
        startedAt: twoDaysAgo,
      });
      await Mission.create({
        name: 'Missione completata oggi',
        droneId: secondAvailable.id,
        fireEventId: fireInProgress.id,
        waypoints,
        status: 'completed',
        startedAt: now,
        completedAt: now,
      });
      await Mission.create({
        name: 'Missione completata ieri',
        droneId: availableDrone.id,
        fireEventId: fireInProgress.id,
        waypoints,
        status: 'completed',
        startedAt: yesterday,
        completedAt: yesterday,
      });
    }
  });

  afterAll(async () => {
    await sequelize.close();
  });

  test('restituisce i contatori aggregati della console', async () => {
    const res = await request(app)
      .get('/api/ops/summary')
      .set('Authorization', 'Bearer ops-test-token');

    expect(res.status).toBe(200);
    expect(typeof res.body.generatedAt).toBe('string');
    expect(Number.isNaN(Date.parse(res.body.generatedAt))).toBe(false);

    expect(res.body.areas).toEqual({ total: 1 });
    expect(res.body.sensors).toEqual({ total: 2, active: 1, error: 1 });
    expect(res.body.drones).toEqual({
      total: 4,
      available: 2,
      in_use: 1,
      maintenance: 1,
      online: 3,
      offline: 1,
      lowBattery: 1,
    });
    expect(res.body.incidents).toEqual({
      active: 2,
      detected: 1,
      in_progress: 1,
      extinguishedToday: 1,
    });

    // Se il model Mission non esiste ancora la summary deve restare a zero
    // senza errori; se esiste deve contare solo la finestra odierna.
    if (Mission) {
      expect(res.body.missions).toEqual({ planned: 1, active: 1, completedToday: 1 });
    } else {
      expect(res.body.missions).toEqual({ planned: 0, active: 0, completedToday: 0 });
    }
  });

  test('espone gli alert derivati con id univoci e forma coerente', async () => {
    const res = await request(app)
      .get('/api/ops/summary')
      .set('Authorization', 'Bearer ops-test-token');

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.alerts)).toBe(true);

    const alerts = res.body.alerts;
    const ids = alerts.map((alert) => alert.id);
    expect(new Set(ids).size).toBe(ids.length);

    for (const alert of alerts) {
      expect(typeof alert.id).toBe('string');
      expect(typeof alert.type).toBe('string');
      expect(['high', 'medium', 'low']).toContain(alert.severity);
      expect(typeof alert.title).toBe('string');
      expect(typeof alert.detail).toBe('string');
      expect(typeof alert.at).toBe('string');
      expect(Number.isNaN(Date.parse(alert.at))).toBe(false);
    }

    const offline = alerts.find((alert) => alert.type === 'drone_offline');
    expect(offline).toMatchObject({
      severity: 'high',
      title: 'Drone offline',
      droneId: offlineDrone.id,
    });
    expect(offline.detail).toContain('AUTEL-03');

    const lowBattery = alerts.find((alert) => alert.type === 'drone_low_battery');
    expect(lowBattery).toMatchObject({
      severity: 'medium',
      droneId: lowBatteryDrone.id,
    });

    expect(alerts.some((alert) => alert.type === 'drone_link_quality')).toBe(true);

    const unassigned = alerts.filter((alert) => alert.type === 'fire_unassigned');
    expect(unassigned).toHaveLength(1);
    expect(unassigned[0].detail).toContain('Cresta nord');

    if (Mission) {
      const stale = alerts.find((alert) => alert.type === 'mission_stale');
      expect(stale).toBeDefined();
      expect(stale.droneId).toBe(offlineDrone.id);
    } else {
      expect(alerts.some((alert) => alert.type === 'mission_stale')).toBe(false);
    }
  });

  test('il router è raggiungibile solo dietro il middleware montato', async () => {
    const res = await request(app).get('/api/ops/summary');
    expect(res.status).toBe(401);
  });
  test('segnala anche una missione attiva che non ha mai ricevuto telemetria', async () => {
    const drone = await Drone.create({ model: 'Demo', lastSeenAt: null });
    const startedAt = new Date(Date.now() - 6 * 60 * 1000);
    const mission = await Mission.create({
      droneId: drone.id, waypoints: [], status: 'active', startedAt,
    });
    const res = await request(app).get('/api/ops/summary')
      .set('Authorization', 'Bearer ops-test-token').expect(200);
    expect(res.body.alerts).toContainEqual(expect.objectContaining({
      type: 'mission_stale', droneId: drone.id, at: startedAt.toISOString(),
    }));
    await mission.destroy();
    await drone.destroy();
  });
  test('il riepilogo di oggi esclude le chiusure future', async () => {
    const tomorrow = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const fire = await FireEvent.create({
      areaId: fireDetected.areaId, location: 'Futuro', status: 'extinguished',
      severity: 'low', startTime: new Date(), endTime: tomorrow,
    });
    const mission = await Mission.create({
      droneId: offlineDrone.id, waypoints: [], status: 'completed', completedAt: tomorrow,
    });
    const res = await request(app).get('/api/ops/summary')
      .set('Authorization', 'Bearer ops-test-token').expect(200);
    expect(res.body.incidents.extinguishedToday).toBe(1);
    expect(res.body.missions.completedToday).toBe(1);
    await mission.destroy();
    await fire.destroy();
  });
});
