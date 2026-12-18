'use strict';

// Metriche Prometheus senza dipendenze: registro in memoria, middleware HTTP
// (normalizzazione route, esclusioni) ed endpoint /metrics con auth opzionale.
const express = require('express');
const request = require('supertest');

const metricsService = require('../src/services/metricsService');
const {
  metricsMiddleware,
  metricsHandler,
  resolveRoute,
  REQUESTS_METRIC,
  DURATION_METRIC,
  IN_FLIGHT_METRIC,
} = require('../src/middleware/metrics');

const flush = () => new Promise((resolve) => setImmediate(resolve));

function buildApp(env = {}) {
  const app = express();
  app.use(metricsMiddleware());

  const items = express.Router();
  items.get('/:id', (req, res) => res.json({ id: req.params.id }));
  app.use('/api/items', items);

  app.get('/fail', (_req, res) => res.status(503).json({ error: 'down' }));
  app.get('/metrics', metricsHandler({ env }));
  app.use((_req, res) => res.status(404).json({ error: 'Route not found' }));
  return app;
}

describe('metricsService', () => {
  beforeEach(() => {
    metricsService.resetMetrics();
  });

  test('counter, gauge e istogramma sono serializzati nel formato Prometheus', () => {
    metricsService.incrementCounter('test_requests_total', { status: 200, method: 'GET' });
    metricsService.incrementCounter('test_requests_total', { method: 'GET', status: 200 }, 2);
    metricsService.setGauge('test_temperature', 21.5, { sensor: 's1' });
    metricsService.adjustGauge('test_temperature', -1.5, { sensor: 's1' });
    metricsService.observeHistogram('test_latency_seconds', 0.02, { route: '/a' });
    metricsService.observeHistogram('test_latency_seconds', 2, { route: '/a' });

    const output = metricsService.renderMetrics();

    expect(output).toContain('# TYPE test_requests_total counter');
    expect(output).toContain('test_requests_total{method="GET",status="200"} 3');
    expect(output).toContain('# TYPE test_temperature gauge');
    expect(output).toContain('test_temperature{sensor="s1"} 20');
    expect(output).toContain('# TYPE test_latency_seconds histogram');
    expect(output).toContain('test_latency_seconds_bucket{route="/a",le="0.005"} 0');
    expect(output).toContain('test_latency_seconds_bucket{route="/a",le="0.025"} 1');
    expect(output).toContain('test_latency_seconds_bucket{route="/a",le="2.5"} 2');
    expect(output).toContain('test_latency_seconds_bucket{route="/a",le="+Inf"} 2');
    expect(output).toContain('test_latency_seconds_sum{route="/a"} 2.02');
    expect(output).toContain('test_latency_seconds_count{route="/a"} 2');
    // Metriche di runtime sempre presenti.
    expect(output).toContain('# TYPE nature_build_info gauge');
    expect(output).toContain('nature_process_start_time_seconds');
    expect(output.endsWith('\n')).toBe(true);
  });

  test('escape dei label e ordinamento stabile', () => {
    expect(metricsService.escapeLabelValue('a"b\\c\nd')).toBe('a\\"b\\\\c\\nd');
    expect(metricsService.formatLabels([['z', '1'], ['a', '2']])).toBe('{z="1",a="2"}');
    expect(metricsService.formatLabels([])).toBe('');

    metricsService.incrementCounter('test_escaped_total', { path: 'C:\\tmp\\"x"' });
    expect(metricsService.renderMetrics()).toContain(
      'test_escaped_total{path="C:\\\\tmp\\\\\\"x\\""} 1',
    );
  });

  test('snapshot espone struttura e reset azzera solo il registro', () => {
    metricsService.incrementCounter('test_snapshot_total', { a: 1 });
    metricsService.observeHistogram('test_hist', 0.5);

    const snapshot = metricsService.snapshotMetrics();
    expect(snapshot.counters['test_snapshot_total{a="1"}']).toBe(1);
    expect(snapshot.histograms).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'test_hist', count: 1, sum: 0.5 }),
      ]),
    );

    metricsService.resetMetrics();
    const after = metricsService.snapshotMetrics();
    expect(after.counters).toEqual({});
    expect(after.gauges).toEqual({});
    expect(after.histograms).toEqual([]);
  });

  test('valori non validi e nomi metrici errati non corrompono il registro', () => {
    expect(() => metricsService.incrementCounter('not valid!')).toThrow(/Invalid metric name/);
    expect(() => metricsService.setGauge('', 1)).toThrow(/Invalid metric name/);
    metricsService.incrementCounter('test_invalid_total', {}, -5);
    metricsService.incrementCounter('test_invalid_total', {}, Number.NaN);
    metricsService.setGauge('test_gauge_nan', Number.NaN);
    metricsService.observeHistogram('test_hist_negative', -1);

    expect(metricsService.snapshotMetrics()).toMatchObject({
      counters: {},
      gauges: {},
      histograms: [],
    });
  });
});

describe('metricsMiddleware', () => {
  beforeEach(() => {
    metricsService.resetMetrics();
  });

  test('conta richieste e durata con route normalizzata (parametri non etichettati per valore)', async () => {
    const app = buildApp();

    await request(app).get('/api/items/1').expect(200);
    await request(app).get('/api/items/2').expect(200);
    await flush();

    const counters = metricsService.snapshotMetrics().counters;
    expect(counters[`${REQUESTS_METRIC}{method="GET",route="/api/items/:id",status="200"}`]).toBe(2);
    expect(Object.keys(counters).some((key) => key.includes('/api/items/1'))).toBe(false);

    const histogram = metricsService
      .snapshotMetrics()
      .histograms.find((series) => series.name === DURATION_METRIC && series.labels.route === '/api/items/:id');
    expect(histogram).toBeDefined();
    expect(histogram.count).toBe(2);
    expect(histogram.sum).toBeGreaterThanOrEqual(0);

    const gauges = metricsService.snapshotMetrics().gauges;
    expect(gauges[IN_FLIGHT_METRIC]).toBe(0);
  });

  test('etichetta le route non trovate come unmatched e registra errori 5xx/503', async () => {
    const app = buildApp();

    await request(app).get('/does-not-exist?token=secret').expect(404);
    await request(app).get('/fail').expect(503);
    await flush();

    const counters = metricsService.snapshotMetrics().counters;
    expect(counters[`${REQUESTS_METRIC}{method="GET",route="unmatched",status="404"}`]).toBe(1);
    expect(counters[`${REQUESTS_METRIC}{method="GET",route="/fail",status="503"}`]).toBe(1);
    // La query string non finisce nelle label.
    expect(JSON.stringify(counters)).not.toContain('secret');
  });

  test('GET /metrics è escluso dal conteggio e restituisce il testo Prometheus', async () => {
    const app = buildApp();
    metricsService.incrementCounter('test_custom_total', {}, 7);

    const res = await request(app).get('/metrics').expect(200);
    await flush();

    expect(res.headers['content-type']).toContain('text/plain');
    expect(res.headers['content-type']).toContain('version=0.0.4');
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.text).toContain('test_custom_total 7');

    const keys = Object.keys(metricsService.snapshotMetrics().counters);
    expect(keys.some((key) => key.includes('route="/metrics"'))).toBe(false);
  });

  test('endpoint disabilitato con METRICS_ENABLED=false -> 404', async () => {
    const app = buildApp({ METRICS_ENABLED: 'false' });
    const res = await request(app).get('/metrics').expect(404);
    expect(res.body.error).toBe('Route not found');
  });

  test('METRICS_TOKEN richiede Bearer o X-Metrics-Token con confronto sicuro', async () => {
    const app = buildApp({ METRICS_TOKEN: 's3cret-token' });

    const missing = await request(app).get('/metrics').expect(401);
    expect(missing.headers['www-authenticate']).toContain('Bearer');

    await request(app).get('/metrics').set('Authorization', 'Bearer wrong').expect(401);
    await request(app).get('/metrics').set('Authorization', 'Basic s3cret-token').expect(401);

    const bearer = await request(app)
      .get('/metrics')
      .set('Authorization', 'Bearer s3cret-token')
      .expect(200);
    expect(bearer.text).toContain('nature_build_info');

    const header = await request(app)
      .get('/metrics')
      .set('X-Metrics-Token', 's3cret-token')
      .expect(200);
    expect(header.text).toContain('nature_build_info');
  });

  test('resolveRoute degrada a unmatched senza route Express', () => {
    expect(resolveRoute({})).toBe('unmatched');
    expect(resolveRoute(null)).toBe('unmatched');
    expect(resolveRoute({ baseUrl: '/api', route: { path: ['/a', '/b'] } }).length).toBeLessThanOrEqual(160);
  });

  test('un errore del registro non propaga nella richiesta', async () => {
    const spy = jest.spyOn(metricsService, 'incrementCounter').mockImplementation(() => {
      throw new Error('metrics broken');
    });
    try {
      const app = express();
      app.use(metricsMiddleware());
      app.get('/ok', (_req, res) => res.json({ ok: true }));
      const res = await request(app).get('/ok').expect(200);
      await flush();
      expect(res.body.ok).toBe(true);
    } finally {
      spy.mockRestore();
    }
  });
});
