'use strict';

// Prove di resilienza: carico HTTP reale sull'app, degradazione DB,
// fallimento rendering metriche, job retention che sopravvive a un errore,
// burst di comandi IoT con outbox limitata e messaggi MQTT malformati.
const { EventEmitter } = require('node:events');
const http = require('node:http');
const express = require('express');
const request = require('supertest');

const app = require('../src/app');
const { sequelize } = require('../src/config/database');
const { DroneData, RefreshToken } = require('../src/models');
const metricsService = require('../src/services/metricsService');
const { metricsHandler } = require('../src/middleware/metrics');
const retention = require('../src/services/retentionService');
const iotGateway = require('../src/services/iotGateway');
const logger = require('../src/utils/logger');
const { runLoadTest } = require('../scripts/load-test');

function httpGet(url) {
  return new Promise((resolve, reject) => {
    const req = http.get(url, { agent: false, headers: { connection: 'close' } }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () =>
        resolve({
          status: res.statusCode,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8'),
        }),
      );
      res.on('error', reject);
    });
    req.on('error', reject);
  });
}

afterAll(async () => {
  iotGateway._reset();
  retention.stopRetentionJob();
  await sequelize.close();
});

describe('resilienza - app sotto carico concorrente e degrado DB', () => {
  let server;
  let baseUrl;

  beforeAll(async () => {
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  afterAll(async () => {
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => {
    metricsService.resetMetrics();
  });

  test('48 richieste concorrenti a /health completano senza errori e le metriche tornano a zero in-flight', async () => {
    const summary = await runLoadTest({
      url: `${baseUrl}/health`,
      requests: 48,
      concurrency: 12,
      timeoutMs: 5000,
    });
    expect(summary.ok).toBe(48);
    expect(summary.errors).toBe(0);
    expect(summary.errorRate).toBe(0);
    expect(summary.maxConcurrency).toBeLessThanOrEqual(12);

    const snapshot = metricsService.snapshotMetrics();
    expect(
      snapshot.counters['nature_http_requests_total{method="GET",route="/health",status="200"}'],
    ).toBe(48);
    expect(snapshot.gauges['nature_http_requests_in_flight']).toBe(0);

    const scrape = await httpGet(`${baseUrl}/metrics`);
    expect(scrape.status).toBe(200);
    expect(scrape.headers['cache-control']).toBe('no-store');
    expect(scrape.headers['content-type']).toMatch(/text\/plain/);
    expect(scrape.body).toContain(
      'nature_http_requests_total{method="GET",route="/health",status="200"} 48',
    );
    expect(scrape.body).toContain('nature_http_requests_in_flight 0');
  });

  test('/health/ready degrada a 503 se il DB fallisce e recupera senza riavvio', async () => {
    const spy = jest.spyOn(sequelize, 'query').mockRejectedValueOnce(new Error('DB down'));
    try {
      const degraded = await httpGet(`${baseUrl}/health/ready`);
      expect(degraded.status).toBe(503);
      const body = JSON.parse(degraded.body);
      expect(body.status).toBe('degraded');
      expect(body.checks.database.status).toBe('error');
      expect(body.checks.database.error).toMatch(/DB down/);
    } finally {
      spy.mockRestore();
    }

    const recovered = await httpGet(`${baseUrl}/health/ready`);
    expect(recovered.status).toBe(200);
    const body = JSON.parse(recovered.body);
    expect(body.status).toBe('ok');
    expect(body.checks.database.status).toBe('ok');
  });
});

describe('resilienza - metriche', () => {
  test('se il rendering Prometheus fallisce /metrics risponde 500 JSON senza crash', async () => {
    const appMetrics = express();
    appMetrics.get('/metrics', metricsHandler({ env: {} }));
    const spy = jest
      .spyOn(metricsService, 'renderMetrics')
      .mockImplementation(() => {
        throw new Error('render failed');
      });
    try {
      const res = await request(appMetrics).get('/metrics').expect(500);
      expect(res.body).toEqual({ error: 'Metrics rendering failed' });
    } finally {
      spy.mockRestore();
    }
  });
});

describe('resilienza - retention', () => {
  afterEach(() => {
    retention.stopRetentionJob();
    jest.useRealTimers();
  });

  test('un tick fallito viene loggato e il job continua a girare al tick successivo', async () => {
    metricsService.resetMetrics();
    retention.stopRetentionJob();
    jest.useFakeTimers();
    const errorSpy = jest.spyOn(logger, 'error').mockImplementation(() => {});
    const infoSpy = jest.spyOn(logger, 'info').mockImplementation(() => {});
    const findAllDrone = jest
      .spyOn(DroneData, 'findAll')
      .mockRejectedValueOnce(new Error('SQLITE_BUSY'))
      .mockResolvedValue([]);
    const findAllTokens = jest.spyOn(RefreshToken, 'findAll').mockResolvedValue([]);
    try {
      const timer = retention.startRetentionJob({
        env: {
          TELEMETRY_RETENTION_ENABLED: 'true',
          TELEMETRY_RETENTION_DAYS: '30',
          TELEMETRY_RETENTION_INTERVAL_MS: '1000',
        },
        intervalMs: 1000,
      });
      expect(timer).not.toBeNull();

      await jest.advanceTimersByTimeAsync(1000);
      await Promise.resolve();
      expect(findAllDrone).toHaveBeenCalledTimes(1);
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('Retention job failed'));
      expect(metricsService.snapshotMetrics().counters).toEqual(
        expect.objectContaining({ 'nature_retention_runs_total{result="error"}': 1 }),
      );

      await jest.advanceTimersByTimeAsync(1000);
      await Promise.resolve();
      expect(findAllDrone).toHaveBeenCalledTimes(2);
      expect(findAllTokens).toHaveBeenCalledTimes(1);
      expect(metricsService.snapshotMetrics().counters).toEqual(
        expect.objectContaining({
          'nature_retention_runs_total{result="error"}': 1,
          'nature_retention_runs_total{result="ok"}': 1,
        }),
      );
    } finally {
      retention.stopRetentionJob();
      findAllDrone.mockRestore();
      findAllTokens.mockRestore();
      errorSpy.mockRestore();
      infoSpy.mockRestore();
    }
  });
});

describe('resilienza - IoT', () => {
  beforeEach(() => {
    iotGateway._reset();
    metricsService.resetMetrics();
  });

  afterEach(() => {
    iotGateway._reset();
  });

  test('burst di 105 comandi senza broker: outbox limitata a 100 e 5 scartati con metrica', () => {
    const warnSpy = jest.spyOn(logger, 'warn').mockImplementation(() => {});
    try {
      for (let index = 0; index < 105; index += 1) {
        const result = iotGateway.sendCommand(
          'DRONE-BURST',
          { type: 'goto', latitude: 37.5, longitude: 15.0 },
          null,
          { commandId: `burst-${index}` },
        );
        expect(result).toBe(false);
      }
    } finally {
      warnSpy.mockRestore();
    }
    const outbox = iotGateway.getOutboxCommands();
    expect(outbox).toHaveLength(100);
    expect(outbox[0]).toMatchObject({ commandId: 'burst-5', status: 'queued' });
    expect(outbox[99]).toMatchObject({ commandId: 'burst-104', status: 'queued' });
    expect(iotGateway.getCommandStatus('burst-0')).toMatchObject({ status: 'dropped', commandId: 'burst-0' });
    expect(iotGateway.getCommandStatus('burst-104')).toMatchObject({ status: 'queued' });
    expect(metricsService.snapshotMetrics().counters).toEqual(
      expect.objectContaining({
        'nature_iot_commands_total{result="dropped",type="goto"}': 5,
        'nature_iot_commands_total{result="queued",type="goto"}': 105,
      }),
    );
  });

  test('messaggi MQTT malformati, retained o oversize vengono ignorati senza eccezioni', async () => {
    await expect(
      iotGateway.onMessage('drones/D1/telemetry', Buffer.from('{non-json')),
    ).resolves.toBeUndefined();
    await expect(
      iotGateway.onMessage('drones/D1/telemetry', Buffer.from('[1,2,3]')),
    ).resolves.toBeUndefined();
    await expect(
      iotGateway.onMessage('topic-invalido', Buffer.from('{"battery":10}')),
    ).resolves.toBeUndefined();
    await expect(
      iotGateway.onMessage('drones/D1/telemetry', Buffer.from('{"battery":10}'), { retain: true }),
    ).resolves.toBeUndefined();
    await expect(
      iotGateway.onMessage('drones/D1/telemetry', Buffer.alloc(20000, 65)),
    ).resolves.toBeUndefined();
  });

  test('un errore di processing MQTT viene catturato dal listener senza unhandled rejection', async () => {
    const client = new EventEmitter();
    client.connected = false;
    client.disconnect = () => {};
    const errorSpy = jest.spyOn(logger, 'error').mockImplementation(() => {});
    try {
      iotGateway.init(client);
      // DB non inizializzato in questo file: il processing fallisce e deve
      // essere assorbito dal listener con log, senza far cadere il processo.
      client.emit('message', 'drones/UNKNOWN/telemetry', Buffer.from('{"batteryLevel":50}'));
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('IoT: message processing failed'));
    } finally {
      errorSpy.mockRestore();
    }
  });
});
