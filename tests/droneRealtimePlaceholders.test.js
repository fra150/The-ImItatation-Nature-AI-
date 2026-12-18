'use strict';

// Placeholder rimossi: video feed configurabile (null se non configurato),
// sensorData realtime esposto come null invece di un campo inesistente,
// notifica best-effort alla batteria bassa.
const express = require('express');
const request = require('supertest');
const { sequelize } = require('../src/config/database');
const { Drone } = require('../src/models');
const notificationService = require('../src/services/notificationService');
const droneController = require('../src/controllers/droneController');

const ORIGINAL_TEMPLATE = process.env.DRONE_VIDEO_FEED_URL_TEMPLATE;

function buildApp() {
  const app = express();
  app.get('/drones/:droneId/realtime', droneController.getRealtimeData);
  app.use((err, _req, res, _next) => res.status(500).json({ error: err.message }));
  return app;
}

describe('buildVideoFeedUrl', () => {
  afterEach(() => {
    if (ORIGINAL_TEMPLATE === undefined) delete process.env.DRONE_VIDEO_FEED_URL_TEMPLATE;
    else process.env.DRONE_VIDEO_FEED_URL_TEMPLATE = ORIGINAL_TEMPLATE;
  });

  test('senza template configurato ritorna null (nessun URL inventato)', () => {
    delete process.env.DRONE_VIDEO_FEED_URL_TEMPLATE;
    expect(droneController.buildVideoFeedUrl({ id: 1, identifier: 'D1' })).toBeNull();
    process.env.DRONE_VIDEO_FEED_URL_TEMPLATE = '   ';
    expect(droneController.buildVideoFeedUrl({ id: 1 })).toBeNull();
  });

  test('sostituisce {id} con identifier (o PK) codificato e valida http/https', () => {
    process.env.DRONE_VIDEO_FEED_URL_TEMPLATE = 'https://video.example.test/live/{id}?token=abc';
    expect(droneController.buildVideoFeedUrl({ id: 7, identifier: 'DRN 1' }))
      .toBe('https://video.example.test/live/DRN%201?token=abc');
    expect(droneController.buildVideoFeedUrl({ id: 7, identifier: null }))
      .toBe('https://video.example.test/live/7?token=abc');
  });

  test('rifiuta protocolli non http(s) e template malformati', () => {
    process.env.DRONE_VIDEO_FEED_URL_TEMPLATE = 'javascript:alert(1)//{id}';
    expect(droneController.buildVideoFeedUrl({ id: 1 })).toBeNull();
    process.env.DRONE_VIDEO_FEED_URL_TEMPLATE = 'ftp://video.example.test/{id}';
    expect(droneController.buildVideoFeedUrl({ id: 1 })).toBeNull();
    process.env.DRONE_VIDEO_FEED_URL_TEMPLATE = 'not a url {id}';
    expect(droneController.buildVideoFeedUrl({ id: 1 })).toBeNull();
  });
});

afterAll(async () => {
  await sequelize.close();
});

describe('GET /drones/:droneId/realtime', () => {
  beforeAll(async () => {
    await sequelize.sync({ force: true });
  });

  beforeEach(async () => {
    await Drone.destroy({ where: {} });
    delete process.env.DRONE_VIDEO_FEED_URL_TEMPLATE;
  });

  afterEach(() => {
    jest.restoreAllMocks();
    if (ORIGINAL_TEMPLATE === undefined) delete process.env.DRONE_VIDEO_FEED_URL_TEMPLATE;
    else process.env.DRONE_VIDEO_FEED_URL_TEMPLATE = ORIGINAL_TEMPLATE;
  });

  test('ritorna videoFeed null e sensorData null senza configurazione', async () => {
    const drone = await Drone.create({ model: 'X', identifier: 'RT-1', batteryLevel: 80 });
    const res = await request(buildApp()).get(`/drones/${drone.id}/realtime`).expect(200);

    expect(res.body.realtimeData).toMatchObject({
      batteryLevel: 80,
      videoFeed: null,
      sensorData: null,
    });
  });

  test('usa il template configurato per il videoFeed', async () => {
    process.env.DRONE_VIDEO_FEED_URL_TEMPLATE = 'https://video.example.test/{id}';
    const drone = await Drone.create({ model: 'X', identifier: 'RT-2', batteryLevel: 80 });
    const res = await request(buildApp()).get(`/drones/${drone.id}/realtime`).expect(200);
    expect(res.body.realtimeData.videoFeed).toBe('https://video.example.test/RT-2');
  });

  test('404 su drone inesistente', async () => {
    const res = await request(buildApp()).get('/drones/999999/realtime').expect(404);
    expect(res.body.error).toBe('Drone not found');
  });
});

describe('updateDroneStatus — notifica batteria bassa', () => {
  test('chiama notificationService.sendAlert quando batteryLevel < 20', async () => {
    await sequelize.sync({ force: true });
    const spy = jest.spyOn(notificationService, 'sendAlert').mockResolvedValue({ sent: true });
    try {
      const app = express();
      app.use(express.json());
      app.put('/drones/:id/status', droneController.updateDroneStatus);
      app.use((err, _req, res, _next) => res.status(500).json({ error: err.message }));

      const drone = await Drone.create({ model: 'X', identifier: 'LOW-1', batteryLevel: 80 });
      const res = await request(app)
        .put(`/drones/${drone.id}/status`)
        .send({ batteryLevel: 15 })
        .expect(200);

      expect(res.body.drone.batteryLevel).toBe(15);
      expect(spy).toHaveBeenCalledWith({
        message: 'Drone LOW-1 battery low: 15%',
        areaId: null,
        severity: 'high',
      });
    } finally {
      spy.mockRestore();
    }
  });
});
