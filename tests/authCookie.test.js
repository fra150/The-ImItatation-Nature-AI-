const request = require('supertest');
const { sequelize } = require('../src/config/database');
const app = require('../src/app');

// Il refresh token deve vivere in un cookie HttpOnly (non leggibile da JS),
// con fallback al body solo per retrocompatibilità. Questi test coprono il
// contratto del cookie: emissione, rotazione, revoca e flag di sicurezza.
describe('Refresh token in cookie HttpOnly', () => {
  const USER = { username: 'cookie_user', password: 'Password123!' };

  beforeAll(async () => {
    await sequelize.sync({ force: true });
    await request(app).post('/auth/register').send(USER);
  });

  afterAll(async () => {
    await sequelize.close();
  });

  const login = () => request(app).post('/auth/login').send(USER);

  const refreshCookieFrom = (res) => {
    const raw = res.headers['set-cookie'] || [];
    return raw.find((c) => c.startsWith('refresh_token=')) || null;
  };

  const csrfCookieFrom = (res) => {
    const raw = res.headers['set-cookie'] || [];
    return raw.find((c) => c.startsWith('csrf_token=')) || null;
  };

  // Cookie di sessione + CSRF nello stesso header, come farebbe il browser.
  const sessionCookieHeader = (res) =>
    (res.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');

  // Mutazione cookie-authenticated: refresh cookie + X-CSRF-Token coerente.
  const authedPost = (path, loginRes) =>
    request(app)
      .post(path)
      .set('Cookie', sessionCookieHeader(loginRes))
      .set('X-CSRF-Token', loginRes.body.csrfToken)
      .send({});

  test('login imposta un cookie HttpOnly con Path=/auth e SameSite=Lax', async () => {
    const res = await login();
    expect(res.status).toBe(200);

    const cookie = refreshCookieFrom(res);
    expect(cookie).toBeTruthy();
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Path=\/auth/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    // In test (non production) il cookie non è Secure, altrimenti il browser
    // di test non lo invierebbe su http://localhost.
    expect(cookie).not.toMatch(/Secure/i);

    // Retrocompatibilità: il body continua a esporre il refresh token.
    expect(typeof res.body.refreshToken).toBe('string');
  });

  test('login emette anche il cookie CSRF leggibile da JS (non HttpOnly)', async () => {
    const res = await login();
    expect(typeof res.body.csrfToken).toBe('string');
    expect(res.body.csrfToken).toHaveLength(64);

    const cookie = csrfCookieFrom(res);
    expect(cookie).toBeTruthy();
    expect(cookie).not.toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/Path=\//i);
  });

  test('POST /auth/refresh funziona col cookie di sessione + CSRF (body vuoto)', async () => {
    const loginRes = await login();
    const res = await authedPost('/auth/refresh', loginRes);
    expect(res.status).toBe(200);
    expect(typeof res.body.token).toBe('string');
    expect(refreshCookieFrom(res)).toBeTruthy(); // nuovo cookie (rotazione)
    expect(typeof res.body.csrfToken).toBe('string'); // token ruotato
  });

  test('POST /auth/refresh col solo cookie ma senza X-CSRF-Token -> 403', async () => {
    const loginRes = await login();
    const res = await request(app)
      .post('/auth/refresh')
      .set('Cookie', sessionCookieHeader(loginRes))
      .send({});
    expect(res.status).toBe(403);
    expect(res.body.message).toBe('Invalid CSRF token');
  });

  test('POST /auth/refresh con X-CSRF-Token sbagliato -> 403', async () => {
    const loginRes = await login();
    const res = await request(app)
      .post('/auth/refresh')
      .set('Cookie', sessionCookieHeader(loginRes))
      .set('X-CSRF-Token', 'f'.repeat(64))
      .send({});
    expect(res.status).toBe(403);
  });

  test('rotazione: il vecchio cookie non è più riutilizzabile', async () => {
    const loginRes = await login();
    const first = await authedPost('/auth/refresh', loginRes);
    expect(first.status).toBe(200);

    // Riuso del vecchio token (stessi cookie e csrf del login).
    const reuse = await authedPost('/auth/refresh', loginRes);
    expect(reuse.status).toBe(401);
    // In caso di token non valido il cookie viene ripulito.
    expect(refreshCookieFrom(reuse)).toMatch(/refresh_token=;/);
  });

  test('riuso di un token ruotato revoca l\'intera famiglia di sessioni', async () => {
    const loginRes = await login();

    // Primo refresh: consuma il token e ne emette uno nuovo.
    const first = await authedPost('/auth/refresh', loginRes);
    expect(first.status).toBe(200);
    expect(refreshCookieFrom(first)).toBeTruthy();

    // Riuso del vecchio token: segnale di furto → 401.
    const reuse = await authedPost('/auth/refresh', loginRes);
    expect(reuse.status).toBe(401);

    // Anche il token "buono" appena emesso deve essere stato revocato.
    const after = await authedPost('/auth/refresh', first);
    expect(after.status).toBe(401);
  });

  test('il body resta supportato (client legacy senza cookie/CSRF)', async () => {
    const loginRes = await login();
    const res = await request(app)
      .post('/auth/refresh')
      .send({ refreshToken: loginRes.body.refreshToken });
    expect(res.status).toBe(200);
    expect(typeof res.body.refreshToken).toBe('string');
  });

  test('senza cookie e senza body → 400', async () => {
    const res = await request(app).post('/auth/refresh').send({});
    expect(res.status).toBe(400);
  });

  test('logout revoca il token del cookie e cancella refresh + csrf', async () => {
    const loginRes = await login();

    const logoutRes = await authedPost('/auth/logout', loginRes);
    expect(logoutRes.status).toBe(200);
    expect(refreshCookieFrom(logoutRes)).toMatch(/refresh_token=;/);
    expect(csrfCookieFrom(logoutRes)).toMatch(/csrf_token=;/);

    const after = await authedPost('/auth/refresh', loginRes);
    expect(after.status).toBe(401);
  });

  test('AUTH_REFRESH_IN_BODY=false: token solo nel cookie, non nel body', async () => {
    const previous = process.env.AUTH_REFRESH_IN_BODY;
    process.env.AUTH_REFRESH_IN_BODY = 'false';
    try {
      const res = await login();
      expect(res.status).toBe(200);
      expect(res.body.refreshToken).toBeUndefined();
      expect(refreshCookieFrom(res)).toBeTruthy();

      const refreshed = await authedPost('/auth/refresh', res);
      expect(refreshed.status).toBe(200);
      expect(refreshed.body.refreshToken).toBeUndefined();
    } finally {
      if (previous === undefined) delete process.env.AUTH_REFRESH_IN_BODY;
      else process.env.AUTH_REFRESH_IN_BODY = previous;
    }
  });
});
