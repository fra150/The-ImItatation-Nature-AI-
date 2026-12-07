'use strict';

const express = require('express');
const cookieParser = require('cookie-parser');
const request = require('supertest');

const {
  issueCsrfToken,
  buildCsrfGuard,
  cookieName,
  headerName,
  tokensMatch,
} = require('../src/middleware/csrf');

function createApp(env) {
  const app = express();
  app.use(cookieParser());
  app.use(buildCsrfGuard(env));
  app.use(express.json());

  app.get('/csrf', (_req, res) => {
    res.json({ csrfToken: issueCsrfToken(res, 60000, env) });
  });
  app.post('/mutate', (_req, res) => res.json({ ok: true }));

  return app;
}

const app = createApp({});

describe('csrf double-submit (unit)', () => {
  test('GET /csrf emette un cookie leggibile da JS e il token nel body', async () => {
    const res = await request(app).get('/csrf');

    expect(res.status).toBe(200);
    expect(typeof res.body.csrfToken).toBe('string');
    expect(res.body.csrfToken).toHaveLength(64);

    const cookie = (res.headers['set-cookie'] || []).find((c) => c.startsWith('csrf_token='));
    expect(cookie).toBeTruthy();
    expect(cookie).not.toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Path=\//i);
  });

  test('mutazione senza cookie di refresh passa (nessuna credenziale ambientale)', async () => {
    const res = await request(app).post('/mutate').send({});
    expect(res.status).toBe(200);
  });

  test('mutazione con cookie di refresh ma senza X-CSRF-Token -> 403', async () => {
    const res = await request(app)
      .post('/mutate')
      .set('Cookie', 'refresh_token=whatever')
      .send({});

    expect(res.status).toBe(403);
    expect(res.body.message).toBe('Invalid CSRF token');
  });

  test('mutazione con cookie di refresh e token coerente -> passa', async () => {
    const token = 'a'.repeat(64);
    const res = await request(app)
      .post('/mutate')
      .set('Cookie', `refresh_token=whatever; csrf_token=${token}`)
      .set('X-CSRF-Token', token)
      .send({});

    expect(res.status).toBe(200);
  });

  test('token diverso dal cookie -> 403', async () => {
    const res = await request(app)
      .post('/mutate')
      .set('Cookie', `refresh_token=whatever; csrf_token=${'a'.repeat(64)}`)
      .set('X-CSRF-Token', 'b'.repeat(64))
      .send({});

    expect(res.status).toBe(403);
  });

  test('header name case-insensitive', async () => {
    const token = 'c'.repeat(64);
    const res = await request(app)
      .post('/mutate')
      .set('Cookie', `refresh_token=whatever; csrf_token=${token}`)
      .set('x-csrf-token', token)
      .send({});

    expect(res.status).toBe(200);
  });

  test('metodi safe non sono mai bloccati', async () => {
    const res = await request(app)
      .get('/csrf')
      .set('Cookie', 'refresh_token=whatever');
    expect(res.status).toBe(200);
  });

  test('tokensMatch è timing-safe e rifiuta input non stringa o di lunghezza diversa', () => {
    expect(tokensMatch('abc', 'abc')).toBe(true);
    expect(tokensMatch('abc', 'abd')).toBe(false);
    expect(tokensMatch('abc', 'abcd')).toBe(false);
    expect(tokensMatch('', '')).toBe(false);
    expect(tokensMatch(undefined, 'abc')).toBe(false);
    expect(tokensMatch('abc', 123)).toBe(false);
  });

  test('nome cookie/header configurabile da env', () => {
    expect(cookieName({ CSRF_COOKIE_NAME: 'x_csrf' })).toBe('x_csrf');
    expect(headerName({ CSRF_HEADER_NAME: 'X-XSRF' })).toBe('x-xsrf');
    expect(cookieName({ CSRF_COOKIE_NAME: undefined })).toBe('csrf_token');
    expect(headerName({ CSRF_HEADER_NAME: undefined })).toBe('x-csrf-token');
  });
});

// Integrazione sull'app reale: verifica che il guard sia montato dopo
// cookieParser e PRIMA delle route (nessun DB necessario per questi casi).
describe('csrf montato in src/app.js', () => {
  const realApp = require('../src/app');

  test('GET /auth/csrf emette cookie + token senza autenticazione', async () => {
    const res = await request(realApp).get('/auth/csrf');

    expect(res.status).toBe(200);
    expect(typeof res.body.csrfToken).toBe('string');
    expect((res.headers['set-cookie'] || []).join(';')).toMatch(/csrf_token=/);
    expect(res.headers['cache-control']).toBe('no-store');
  });

  test('POST /auth/refresh con refresh cookie ma senza CSRF -> 403 prima del controller', async () => {
    const res = await request(realApp)
      .post('/auth/refresh')
      .set('Cookie', 'refresh_token=fake-token')
      .send({});

    expect(res.status).toBe(403);
    expect(res.body.message).toBe('Invalid CSRF token');
  });

  test('POST senza cookie (client legacy) non è bloccato dal guard CSRF', async () => {
    const res = await request(realApp).post('/auth/refresh').send({});
    // Arriva alla validazione/controller (400), NON al 403 CSRF.
    expect(res.status).toBe(400);
  });

  test('login/register sono esenti dal CSRF anche con cookie di sessione attivo', async () => {
    const res = await request(realApp)
      .post('/auth/login')
      .set('Cookie', 'refresh_token=fake-token; csrf_token=abc')
      .send({});
    // Arriva alla validazione (400), non al 403 CSRF: il re-login resta possibile.
    expect(res.status).toBe(400);
  });
});
