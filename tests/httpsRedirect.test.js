'use strict';

const express = require('express');
const request = require('supertest');

const { buildHttpsRedirect, httpsForced } = require('../src/middleware/httpsRedirect');

function createApp(env, { trustProxy } = {}) {
  const app = express();
  if (trustProxy !== undefined) app.set('trust proxy', trustProxy);
  app.use(buildHttpsRedirect(env));
  app.get('/ping', (_req, res) => res.json({ ok: true }));
  app.post('/mutate', (_req, res) => res.json({ ok: true }));
  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  app.get('/health/ready', (_req, res) => res.json({ status: 'ok' }));
  return app;
}

const FORCED = { FORCE_HTTPS: 'true' };

describe('HTTPS redirect', () => {
  test('disattivato di default: HTTP passa', async () => {
    const res = await request(createApp({})).get('/ping');
    expect(res.status).toBe(200);
    expect(res.headers.location).toBeUndefined();
  });

  test('FORCE_HTTPS=true: GET in chiaro -> 308 verso https conservando path e query', async () => {
    const res = await request(createApp(FORCED))
      .get('/ping?a=1&b=2')
      .set('Host', 'app.example.test');

    expect(res.status).toBe(308);
    expect(res.headers.location).toBe('https://app.example.test/ping?a=1&b=2');
  });

  test('FORCE_HTTPS=true: POST in chiaro -> 308 (metodo preservato dal client)', async () => {
    const res = await request(createApp(FORCED))
      .post('/mutate')
      .set('Host', 'app.example.test')
      .send({});

    expect(res.status).toBe(308);
    expect(res.headers.location).toBe('https://app.example.test/mutate');
  });

  test.each(['https', 'https, http'])(
    'senza proxy fidato X-Forwarded-Proto=%s non evita il redirect',
    async (proto) => {
      const res = await request(createApp(FORCED))
        .get('/ping')
        .set('Host', 'app.example.test')
        .set('X-Forwarded-Proto', proto);

      expect(res.status).toBe(308);
      expect(res.headers.location).toBe('https://app.example.test/ping');
    }
  );

  test('X-Forwarded-Proto=https con trust proxy lascia passare', async () => {
    const res = await request(createApp(FORCED, { trustProxy: 1 }))
      .get('/ping')
      .set('X-Forwarded-Proto', 'https');

    expect(res.status).toBe(200);
  });

  test('X-Forwarded-Proto=http resta in redirect anche dietro proxy', async () => {
    const res = await request(createApp(FORCED, { trustProxy: 1 }))
      .get('/ping')
      .set('X-Forwarded-Proto', 'http');

    expect(res.status).toBe(308);
  });

  test('health probe esclusi dal redirect di default', async () => {
    const app = createApp(FORCED);
    expect((await request(app).get('/health')).status).toBe(200);
    expect((await request(app).get('/health/ready')).status).toBe(200);
  });

  test('HTTPS_REDIRECT_INCLUDE_HEALTH=true include anche i probe', async () => {
    const app = createApp({ ...FORCED, HTTPS_REDIRECT_INCLUDE_HEALTH: 'true' });
    const res = await request(app).get('/health').set('Host', 'app.example.test');
    expect(res.status).toBe(308);
    expect(res.headers.location).toBe('https://app.example.test/health');
  });

  test('httpsForced accetta solo "true" (case-insensitive)', () => {
    expect(httpsForced({ FORCE_HTTPS: 'true' })).toBe(true);
    expect(httpsForced({ FORCE_HTTPS: 'TRUE' })).toBe(true);
    expect(httpsForced({ FORCE_HTTPS: ' true ' })).toBe(true);
    expect(httpsForced({ FORCE_HTTPS: '1' })).toBe(false);
    expect(httpsForced({})).toBe(false);
  });
});
