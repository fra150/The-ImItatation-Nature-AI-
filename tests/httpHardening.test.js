const request = require('supertest');
const app = require('../src/app');

// Test di INTEGRAZIONE sull'app reale (non una mini-app): verificano che i
// middleware di sicurezza, il request id e i probe siano davvero montati
// nell'ordine giusto. I test dei singoli middleware stanno in
// tests/security.test.js e tests/observability.test.js.
describe('HTTP hardening (app reale)', () => {
  test('GET / espone gli header di sicurezza e non X-Powered-By', async () => {
    const res = await request(app).get('/');
    expect(res.status).toBe(200);
    expect(res.headers['x-powered-by']).toBeUndefined();
    expect(res.headers['content-security-policy']).toContain("default-src 'none'");
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  test('ogni risposta porta un X-Request-Id (generato o propagato)', async () => {
    const generated = await request(app).get('/health');
    expect(generated.headers['x-request-id']).toMatch(/^[A-Za-z0-9._-]{8,128}$/);

    const propagated = await request(app)
      .get('/health')
      .set('X-Request-Id', 'req-test-12345678');
    expect(propagated.headers['x-request-id']).toBe('req-test-12345678');

    const invalid = await request(app)
      .get('/health')
      .set('X-Request-Id', 'bad id with spaces');
    expect(invalid.headers['x-request-id']).not.toBe('bad id with spaces');
    expect(invalid.headers['x-request-id']).toMatch(/^[A-Za-z0-9._-]{8,128}$/);
  });

  test('GET /health/live -> 200 senza dipendenze esterne', async () => {
    const res = await request(app).get('/health/live');
    expect(res.status).toBe(200);
    expect(res.body.status).toBe('ok');
    expect(typeof res.body.uptime).toBe('number');
  });

  test('GET /health/ready -> snapshot con check DB', async () => {
    const res = await request(app).get('/health/ready');
    expect([200, 503]).toContain(res.status);
    expect(res.body.checks).toBeDefined();
    expect(res.body.checks.database).toBeDefined();
    expect(['ok', 'error']).toContain(res.body.checks.database.status);
  });

  test('POST con Origin non consentita -> 403 (origin guard)', async () => {
    const res = await request(app)
      .post('/auth/login')
      .set('Origin', 'https://evil.example')
      .send({ username: 'x', password: 'y' });
    expect(res.status).toBe(403);
    expect(res.body.message).toBe('Origin not allowed');
  });

  test('POST senza Origin (curl/server) non è bloccato dall\'origin guard', async () => {
    const res = await request(app).post('/auth/login').send({});
    // Arriva alla validazione (400), NON al 403 dell'origin guard.
    expect(res.status).toBe(400);
  });

  test('GET con Origin consentita riceve Access-Control-Allow-Origin', async () => {
    const res = await request(app)
      .get('/health')
      .set('Origin', 'http://localhost:5173');
    expect(res.status).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBe('http://localhost:5173');
  });
});
