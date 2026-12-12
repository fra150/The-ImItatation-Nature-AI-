'use strict';

const express = require('express');
const cors = require('cors');
const request = require('supertest');

const {
  securityHeaders,
  buildCorsOptions,
  buildOriginGuard,
  isAllowedOrigin,
} = require('../src/middleware/security');

const ALLOWED_ORIGIN = 'http://localhost:5173';
const SECOND_ALLOWED_ORIGIN = 'http://localhost:4173';
const TEST_CORS_ENV = {
  CORS_ORIGINS: `${ALLOWED_ORIGIN}, ${SECOND_ALLOWED_ORIGIN}`,
};

function createTestApp(env = TEST_CORS_ENV) {
  const app = express();
  // Stesso ordine documentato per src/app.js: helmet -> cors -> origin guard.
  app.use(securityHeaders);
  app.use(cors(buildCorsOptions(env)));
  app.use(buildOriginGuard(env));
  app.use(express.json());

  app.get('/ping', (_req, res) => res.json({ ok: true }));
  app.post('/actions', (req, res) => res.status(201).json({ ok: true, body: req.body }));

  return app;
}

const app = createTestApp();

const ORIGINAL_ENV = {
  NODE_ENV: process.env.NODE_ENV,
  ENABLE_HSTS: process.env.ENABLE_HSTS,
};

beforeEach(() => {
  process.env.NODE_ENV = 'test';
  delete process.env.ENABLE_HSTS;
});

afterAll(() => {
  if (ORIGINAL_ENV.NODE_ENV === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = ORIGINAL_ENV.NODE_ENV;

  if (ORIGINAL_ENV.ENABLE_HSTS === undefined) delete process.env.ENABLE_HSTS;
  else process.env.ENABLE_HSTS = ORIGINAL_ENV.ENABLE_HSTS;
});

describe('securityHeaders', () => {
  test('sets a restrictive CSP and the core Helmet headers on a JSON response', async () => {
    const res = await request(app).get('/ping');

    expect(res.status).toBe(200);
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.headers['content-security-policy']).toContain("base-uri 'none'");
    expect(res.headers['content-security-policy']).toContain("form-action 'none'");
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
  });

  test('removes X-Powered-By and sets referrer / cross-origin resource policy', async () => {
    const res = await request(app).get('/ping');

    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['cross-origin-resource-policy']).toBe('cross-origin');
  });

  test('does not send HSTS by default outside production', async () => {
    const res = await request(app).get('/ping');

    expect(process.env.NODE_ENV).toBe('test');
    expect(res.headers['strict-transport-security']).toBeUndefined();
  });

  test('sends HSTS when ENABLE_HSTS=true', async () => {
    process.env.ENABLE_HSTS = 'true';

    const res = await request(app).get('/ping');

    expect(res.headers['strict-transport-security']).toMatch(/max-age=15552000/);
    expect(res.headers['strict-transport-security']).toContain('includeSubDomains');
  });

  test('sends HSTS automatically when NODE_ENV=production', async () => {
    process.env.NODE_ENV = 'production';

    const res = await request(app).get('/ping');

    expect(res.headers['strict-transport-security']).toMatch(/max-age=15552000/);
  });
});

describe('CORS allowlist', () => {
  test.each([undefined, 'X-Pilot-CSRF'])('preflight permits the configured CSRF header (%s)', async (name) => {
    const header = name || 'X-CSRF-Token';
    const configuredApp = createTestApp({ ...TEST_CORS_ENV, CSRF_HEADER_NAME: name });
    const res = await request(configuredApp)
      .options('/actions')
      .set('Origin', ALLOWED_ORIGIN)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', header);

    expect(res.status).toBe(204);
    const allowed = res.headers['access-control-allow-headers'].toLowerCase().split(/,\s*/);
    expect(allowed).toContain(header.toLowerCase());
    if (name) expect(allowed).not.toContain('x-csrf-token');
  });

  test('reflects an allowed Origin and allows credentials', async () => {
    const res = await request(app).get('/ping').set('Origin', ALLOWED_ORIGIN);

    expect(res.status).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBe(ALLOWED_ORIGIN);
    expect(res.headers['access-control-allow-credentials']).toBe('true');
    expect(res.headers.vary).toContain('Origin');
  });

  test('accepts a second configured Origin', async () => {
    const res = await request(app).get('/ping').set('Origin', SECOND_ALLOWED_ORIGIN);

    expect(res.status).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBe(SECOND_ALLOWED_ORIGIN);
  });

  test('does not send ACAO for an origin outside the allowlist', async () => {
    const res = await request(app).get('/ping').set('Origin', 'https://evil.example');

    expect(res.status).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  test('allows requests without Origin (curl / server-to-server) and sends no ACAO', async () => {
    const res = await request(app).get('/ping');

    expect(res.status).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('origin guard', () => {
  test('allows a POST from an allowlisted Origin', async () => {
    const res = await request(app)
      .post('/actions')
      .set('Origin', ALLOWED_ORIGIN)
      .send({ action: 'dispatch' });

    expect(res.status).toBe(201);
    expect(res.body.body).toEqual({ action: 'dispatch' });
  });

  test('rejects a POST from an origin outside the allowlist with 403', async () => {
    const res = await request(app)
      .post('/actions')
      .set('Origin', 'https://evil.example')
      .send({ action: 'wipe' });

    expect(res.status).toBe(403);
    expect(res.body).toEqual({ message: 'Origin not allowed' });
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  test('allows a POST without Origin (documented CSRF limitation)', async () => {
    const res = await request(app).post('/actions').send({ action: 'server-job' });

    expect(res.status).toBe(201);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });

  test('does not block safe GET requests from an unlisted Origin', async () => {
    const res = await request(app).get('/ping').set('Origin', 'https://evil.example');

    expect(res.status).toBe(200);
  });
});

describe('CORS preflight', () => {
  test('answers an allowed preflight with 204 and the CORS headers', async () => {
    const res = await request(app)
      .options('/actions')
      .set('Origin', ALLOWED_ORIGIN)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type,authorization');

    expect(res.status).toBe(204);
    expect(res.headers['access-control-allow-origin']).toBe(ALLOWED_ORIGIN);
    expect(res.headers['access-control-allow-credentials']).toBe('true');
    expect(res.headers['access-control-allow-methods']).toContain('POST');
    expect(res.headers['access-control-allow-methods']).toContain('PATCH');
    expect(res.headers['access-control-allow-headers']).toMatch(/authorization/i);
    expect(res.headers['access-control-max-age']).toBe('600');
  });
});

describe('configuration helpers', () => {
  test('isAllowedOrigin uses the dev defaults when CORS_ORIGINS is unset', () => {
    expect(isAllowedOrigin('http://localhost:5173', {})).toBe(true);
    expect(isAllowedOrigin('http://127.0.0.1:5173', {})).toBe(true);
    expect(isAllowedOrigin('https://evil.example', {})).toBe(false);
    expect(isAllowedOrigin('http://localhost:5173.evil.example', {})).toBe(false);
    expect(isAllowedOrigin('null', {})).toBe(false);
    expect(isAllowedOrigin(undefined, {})).toBe(false);
  });

  test('isAllowedOrigin trims, lowercases and accepts a configured trailing slash', () => {
    const env = { CORS_ORIGINS: ' https://app.example/ , https://admin.example ' };

    expect(isAllowedOrigin('https://app.example', env)).toBe(true);
    expect(isAllowedOrigin('https://ADMIN.example', env)).toBe(true);
    expect(isAllowedOrigin('https://other.example', env)).toBe(false);
  });

  test('buildCorsOptions exposes credentials, standard methods, maxAge and 204', async () => {
    const options = buildCorsOptions({ CORS_ORIGINS: ALLOWED_ORIGIN });

    expect(options.credentials).toBe(true);
    expect(options.maxAge).toBe(600);
    expect(options.optionsSuccessStatus).toBe(204);
    expect(options.methods).toEqual(
      expect.arrayContaining(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'])
    );

    const decide = (origin) =>
      new Promise((resolve, reject) => {
        options.origin(origin, (err, allowed) => (err ? reject(err) : resolve(allowed)));
      });

    await expect(decide(ALLOWED_ORIGIN)).resolves.toBe(true);
    await expect(decide('https://evil.example')).resolves.toBe(false);
    await expect(decide(undefined)).resolves.toBe(true);
  });
});
