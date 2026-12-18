'use strict';

// Smoke test post-deploy: server locali simulano frontend nginx + API Express.
const http = require('node:http');
const {
  normalizeBaseUrl,
  normalizeOptions,
  parseArgs,
  runSmokeTest,
  main,
  headerValue,
} = require('../scripts/smoke-test');

const API_SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'no-referrer',
  'cross-origin-resource-policy': 'cross-origin',
  'content-security-policy': "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

const SPA_SECURITY_HEADERS = {
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  'referrer-policy': 'strict-origin-when-cross-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=(), payment=()',
  'content-security-policy':
    "default-src 'self'; script-src 'self'; object-src 'none'; frame-ancestors 'none'",
};

function readBody(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

function parseCookies(header) {
  const result = {};
  for (const pair of String(header || '').split(';')) {
    const index = pair.indexOf('=');
    if (index > 0) result[pair.slice(0, index).trim()] = pair.slice(index + 1).trim();
  }
  return result;
}

async function listen(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    server,
    url: `http://127.0.0.1:${port}`,
    close: async () => {
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

async function startFixture(options = {}) {
  const config = {
    apiHealthLiveStatus: 200,
    apiHealthReadyStatus: 200,
    apiSecurity: true,
    metricsMode: 'open', // open | protected | html | server-error
    metricsToken: 'metrics-secret-token',
    spaSecurity: true,
    manifestValid: true,
    serviceWorkerBuildId: 'abc123def456',
    swAllowedHeader: true,
    authMode: 'ok', // ok | bad-login | no-httponly | no-csrf-guard | unrotate | no-csrf-token | no-revoke
    httpRedirectStatus: 308,
    username: 'smoke',
    password: 'smoke-password',
    ...options,
  };
  const state = { tokens: new Map(), mutationOrigins: [], refreshes: 0 };
  let sequence = 0;
  const nextToken = () => {
    sequence += 1;
    return { refresh: `refresh-${sequence}`, csrf: `csrf-${sequence}` };
  };

  const api = await listen(async (req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    const body = await readBody(req);
    const sendJson = (status, payload, extraHeaders = {}) => {
      const headers = {
        'content-type': 'application/json',
        ...(config.apiSecurity ? API_SECURITY_HEADERS : {}),
        ...extraHeaders,
      };
      res.writeHead(status, headers);
      res.end(JSON.stringify(payload));
    };

    if (pathname === '/health/live') {
      return sendJson(config.apiHealthLiveStatus, {
        status: config.apiHealthLiveStatus === 200 ? 'ok' : 'degraded',
      });
    }
    if (pathname === '/health/ready') {
      return sendJson(config.apiHealthReadyStatus, {
        status: config.apiHealthReadyStatus === 200 ? 'ok' : 'degraded',
      });
    }
    if (pathname === '/metrics') {
      if (config.metricsMode === 'html') {
        res.writeHead(200, { 'content-type': 'text/html' });
        return res.end('<html><body>spa fallback</body></html>');
      }
      if (config.metricsMode === 'server-error') return sendJson(500, { error: 'boom' });
      if (config.metricsMode === 'protected') {
        if (req.headers.authorization !== `Bearer ${config.metricsToken}`) {
          return sendJson(401, { error: 'Unauthorized' }, { 'www-authenticate': 'Bearer realm="metrics"' });
        }
      }
      res.writeHead(200, {
        'content-type': 'text/plain; version=0.0.4; charset=utf-8',
        'cache-control': 'no-store',
      });
      return res.end('# TYPE nature_build_info gauge\nnature_build_info 1\n');
    }
    if (pathname === '/auth/login' && req.method === 'POST') {
      state.mutationOrigins.push(req.headers.origin);
      let parsed = {};
      try {
        parsed = JSON.parse(body || '{}');
      } catch (_) {
        return sendJson(400, { error: 'bad json' });
      }
      if (config.authMode === 'bad-login' || parsed.username !== config.username || parsed.password !== config.password) {
        return sendJson(401, { error: 'Invalid credentials' });
      }
      const token = nextToken();
      state.tokens.set(token.refresh, { ...token, revoked: false });
      const refreshLine = `refresh_token=${token.refresh}; Path=/auth; SameSite=Lax${config.authMode === 'no-httponly' ? '' : '; HttpOnly'}`;
      const csrfLine = `csrf_token=${token.csrf}; Path=/; SameSite=Lax`;
      const payload = { token: 'access-1' };
      if (config.authMode !== 'no-csrf-token') payload.csrfToken = token.csrf;
      const cookies = config.authMode === 'no-csrf-token' ? [refreshLine] : [refreshLine, csrfLine];
      return sendJson(200, payload, { 'set-cookie': cookies });
    }
    if (pathname === '/auth/refresh' && req.method === 'POST') {
      state.mutationOrigins.push(req.headers.origin);
      const cookies = parseCookies(req.headers.cookie);
      const session = state.tokens.get(cookies.refresh_token);
      if (!session || session.revoked) return sendJson(401, { error: 'Invalid refresh token' });
      if (config.authMode !== 'no-csrf-guard' && req.headers['x-csrf-token'] !== session.csrf) {
        return sendJson(403, { error: 'Invalid CSRF token' });
      }
      state.refreshes += 1;
      let rotated;
      if (config.authMode === 'unrotate') {
        rotated = session;
      } else {
        state.tokens.delete(session.refresh);
        rotated = nextToken();
        state.tokens.set(rotated.refresh, { ...rotated, revoked: false });
      }
      const refreshLine = `refresh_token=${rotated.refresh}; Path=/auth; HttpOnly; SameSite=Lax`;
      const csrfLine = `csrf_token=${rotated.csrf}; Path=/; SameSite=Lax`;
      return sendJson(
        200,
        { token: 'access-2', csrfToken: rotated.csrf },
        { 'set-cookie': [refreshLine, csrfLine] },
      );
    }
    if (pathname === '/auth/logout' && req.method === 'POST') {
      state.mutationOrigins.push(req.headers.origin);
      const cookies = parseCookies(req.headers.cookie);
      const session = state.tokens.get(cookies.refresh_token);
      if (!session || session.revoked) return sendJson(401, { error: 'Invalid refresh token' });
      if (config.authMode !== 'no-csrf-guard' && req.headers['x-csrf-token'] !== session.csrf) {
        return sendJson(403, { error: 'Invalid CSRF token' });
      }
      if (config.authMode !== 'no-revoke') {
        session.revoked = true;
        state.tokens.delete(session.refresh);
      }
      return sendJson(200, { message: 'Logged out' });
    }
    return sendJson(404, { error: 'Route not found' });
  });

  const spa = await listen((req, res) => {
    const pathname = new URL(req.url, 'http://localhost').pathname;
    const securityHeaders = config.spaSecurity ? SPA_SECURITY_HEADERS : {};
    if (pathname === '/' || pathname === '/ops') {
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', ...securityHeaders });
      return res.end(
        '<!doctype html><html><head><link rel="manifest" href="/manifest.webmanifest"></head>' +
          '<body><div id="root"></div></body></html>',
      );
    }
    if (pathname === '/manifest.webmanifest') {
      const icons = config.manifestValid
        ? [
            { src: '/icons/icon-192.png', sizes: '192x192', type: 'image/png' },
            { src: '/icons/icon-512.png', sizes: '512x512', type: 'image/png' },
          ]
        : [];
      res.writeHead(200, { 'content-type': 'application/manifest+json', ...securityHeaders });
      return res.end(
        JSON.stringify({ name: 'Nature AI', start_url: '/', scope: '/', display: 'standalone', icons }),
      );
    }
    if (pathname === '/sw.js') {
      const headers = {
        'content-type': 'application/javascript',
        'cache-control': 'no-cache, no-store, must-revalidate',
        ...(config.swAllowedHeader ? { 'service-worker-allowed': '/' } : {}),
        ...securityHeaders,
      };
      res.writeHead(200, headers);
      return res.end(
        `const BUILD_ID = '${config.serviceWorkerBuildId}';\nconst PRECACHE = ['/index.html'];\nself.addEventListener('install', () => {});\n`,
      );
    }
    if (pathname === '/icons/icon-192.png') {
      const png = Buffer.concat([
        Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
        Buffer.alloc(120, 1),
      ]);
      res.writeHead(200, { 'content-type': 'image/png', ...securityHeaders });
      return res.end(png);
    }
    res.writeHead(404, { 'content-type': 'text/plain' });
    return res.end('not found');
  });

  const redirect = await listen((req, res) => {
    res.writeHead(config.httpRedirectStatus, {
      location: `https://127.0.0.1:18443${req.url}`,
    });
    res.end();
  });

  return {
    apiUrl: api.url,
    baseUrl: spa.url,
    httpUrl: redirect.url,
    state,
    config,
    close: async () => {
      await Promise.all([api.close(), spa.close(), redirect.close()]);
    },
  };
}

const baseOptions = (fixture, extra = {}) => ({
  baseUrl: fixture.baseUrl,
  apiUrl: fixture.apiUrl,
  allowHttp: true,
  timeoutMs: 2500,
  ...extra,
});

describe('smokeTest - URL e opzioni', () => {
  test('normalizeBaseUrl accetta solo origini valide e HTTPS salvo allowHttp', () => {
    expect(normalizeBaseUrl('https://staging.example.com/')).toBe('https://staging.example.com');
    expect(normalizeBaseUrl('http://127.0.0.1:3000', { allowHttp: true })).toBe('http://127.0.0.1:3000');
    expect(() => normalizeBaseUrl('http://staging.example.com')).toThrow(/HTTP non consentito/);
    expect(() => normalizeBaseUrl('https://staging.example.com/path')).toThrow(/senza path/);
    expect(() => normalizeBaseUrl('https://user:pass@staging.example.com')).toThrow(/credenziali/);
    expect(() => normalizeBaseUrl('ftp://staging.example.com')).toThrow(/protocollo/);
    expect(() => normalizeBaseUrl('non-url')).toThrow(/non valido/);
    expect(() => normalizeBaseUrl('')).toThrow(/obbligatorio/);
  });

  test('normalizeOptions valida credenziali, timeout e http-url', () => {
    const options = normalizeOptions({
      baseUrl: 'https://staging.example.com',
      username: 'u',
      password: 'p',
      metricsToken: 'token',
    });
    expect(options).toMatchObject({
      baseUrl: 'https://staging.example.com',
      apiUrl: 'https://staging.example.com',
      timeoutMs: 8000,
    });
    expect(() => normalizeOptions({
      baseUrl: 'https://staging.example.com',
      username: 'u',
    })).toThrow(/credenziali/);
    expect(() => normalizeOptions({ baseUrl: 'https://staging.example.com', timeoutMs: 10 }))
      .toThrow(/timeout-ms/);
    expect(() => normalizeOptions({
      baseUrl: 'https://staging.example.com',
      httpUrl: 'https://staging.example.com',
    })).toThrow(/http-url/);
  });

  test('parseArgs legge env e flag, rifiuta argomenti sconosciuti', () => {
    const options = parseArgs([], {
      SMOKE_BASE_URL: 'https://staging.example.com',
      SMOKE_API_URL: 'https://api.example.com',
      SMOKE_USERNAME: 'u',
      SMOKE_PASSWORD: 'p',
    });
    expect(options).toMatchObject({
      baseUrl: 'https://staging.example.com',
      apiUrl: 'https://api.example.com',
      username: 'u',
      password: 'p',
    });
    const flags = parseArgs([
      '--base-url', 'https://a.example.com',
      '--insecure',
      '--allow-http',
      '--json',
      '--timeout-ms=1500',
      '--metrics-token=tok',
    ], {});
    expect(flags).toMatchObject({
      baseUrl: 'https://a.example.com',
      insecure: true,
      allowHttp: true,
      json: true,
      timeoutMs: '1500',
      metricsToken: 'tok',
    });
    expect(() => parseArgs(['--boh'], {})).toThrow(/non riconosciuto/);
    expect(() => parseArgs([], {})).toThrow(/--base-url obbligatorio/);
    expect(() => parseArgs(['--ca-file', 'file-inesistente.pem'], {
      SMOKE_BASE_URL: 'https://staging.example.com',
    })).toThrow(/ca-file/);
  });

  test('headerValue normalizza array e valori assenti', () => {
    expect(headerValue({ 'x-frame-options': 'DENY' }, 'X-Frame-Options')).toBe('DENY');
    expect(headerValue({ 'set-cookie': ['a=1', 'b=2'] }, 'set-cookie')).toBe('a=1, b=2');
    expect(headerValue({}, 'missing')).toBe('');
    expect(headerValue(null, 'x')).toBe('');
  });
});

describe('smokeTest - esecuzione contro server simulati', () => {
  test('ambiente sano: tutti i check passano, incluso flusso auth completo', async () => {
    const fixture = await startFixture();
    try {
      const result = await runSmokeTest(baseOptions(fixture, {
        httpUrl: fixture.httpUrl,
        username: 'smoke',
        password: 'smoke-password',
      }));
      expect(result.ok).toBe(true);
      expect(result.summary).toEqual({ total: 12, passed: 12, failed: 0, skipped: 0 });
      const names = result.checks.map((check) => check.name);
      expect(names).toEqual(expect.arrayContaining([
        'api: GET /health/live',
        'api: GET /health/ready',
        'api: header di sicurezza',
        'spa: shell con manifest',
        'spa: fallback rotta /ops',
        'spa: header di sicurezza e CSP',
        'pwa: manifest.webmanifest',
        'pwa: service worker buildato',
        'pwa: icona 192',
        'metrics: endpoint /metrics',
        'http: redirect 308 verso HTTPS',
        'auth: login -> CSRF -> refresh -> logout -> revoca',
      ]));
      expect(result.checks.every((check) => check.ok && !check.skipped)).toBe(true);
      expect(fixture.state.mutationOrigins).toHaveLength(5);
      expect(fixture.state.mutationOrigins.every((origin) => origin === fixture.baseUrl)).toBe(true);
      expect(fixture.state.refreshes).toBe(1);
    } finally {
      await fixture.close();
    }
  });

  test('senza credenziali il check auth viene saltato ma lo smoke resta ok', async () => {
    const fixture = await startFixture();
    try {
      const result = await runSmokeTest(baseOptions(fixture));
      expect(result.ok).toBe(true);
      expect(result.summary.skipped).toBe(1);
      expect(result.summary.failed).toBe(0);
      const auth = result.checks.find((check) => check.name.startsWith('auth:'));
      expect(auth).toMatchObject({ ok: true, skipped: true });
      expect(auth.detail).toMatch(/credenziali non fornite/);
    } finally {
      await fixture.close();
    }
  });

  test('metrics protetto: passa senza token o con token corretto, fallisce col token sbagliato', async () => {
    const fixture = await startFixture({ metricsMode: 'protected', metricsToken: 'right-token-123' });
    try {
      const anonymous = await runSmokeTest(baseOptions(fixture));
      expect(anonymous.ok).toBe(true);
      expect(anonymous.checks.find((check) => check.name === 'metrics: endpoint /metrics').detail)
        .toMatch(/401/);

      const authenticated = await runSmokeTest(baseOptions(fixture, { metricsToken: 'right-token-123' }));
      expect(authenticated.ok).toBe(true);
      expect(authenticated.checks.find((check) => check.name === 'metrics: endpoint /metrics').detail)
        .toMatch(/autenticato/);

      const wrong = await runSmokeTest(baseOptions(fixture, { metricsToken: 'wrong-token' }));
      expect(wrong.ok).toBe(false);
      const metricsCheck = wrong.checks.find((check) => check.name === 'metrics: endpoint /metrics');
      expect(metricsCheck.ok).toBe(false);
      expect(metricsCheck.detail).toMatch(/atteso 200, ricevuto 401/);
    } finally {
      await fixture.close();
    }
  });

  test('rileva regressioni su health, header, manifest, service worker e metrics', async () => {
    const scenarios = [
      { options: { apiHealthReadyStatus: 503 }, failedName: 'api: GET /health/ready' },
      { options: { apiSecurity: false }, failedName: 'api: header di sicurezza' },
      { options: { spaSecurity: false }, failedName: 'spa: header di sicurezza e CSP' },
      { options: { manifestValid: false }, failedName: 'pwa: manifest.webmanifest' },
      { options: { serviceWorkerBuildId: 'dev' }, failedName: 'pwa: service worker buildato' },
      { options: { swAllowedHeader: false }, failedName: 'pwa: service worker buildato' },
      { options: { metricsMode: 'html' }, failedName: 'metrics: endpoint /metrics' },
      { options: { metricsMode: 'server-error' }, failedName: 'metrics: endpoint /metrics' },
      { options: { httpRedirectStatus: 200 }, failedName: 'http: redirect 308 verso HTTPS' },
    ];
    for (const scenario of scenarios) {
      const fixture = await startFixture(scenario.options);
      try {
        const result = await runSmokeTest(baseOptions(fixture, {
          ...(scenario.failedName.startsWith('http:') ? { httpUrl: fixture.httpUrl } : {}),
        }));
        expect(result.ok).toBe(false);
        const failed = result.checks.filter((check) => !check.ok);
        expect(failed.map((check) => check.name)).toContain(scenario.failedName);
      } finally {
        await fixture.close();
      }
    }
  });

  test('rileva regressioni nel flusso auth (CSRF, rotazione, HttpOnly, revoca)', async () => {
    const scenarios = [
      { authMode: 'bad-login', pattern: /login: atteso 200/ },
      { authMode: 'no-httponly', pattern: /HttpOnly/ },
      { authMode: 'no-csrf-token', pattern: /CSRF/ },
      { authMode: 'no-csrf-guard', pattern: /refresh senza CSRF: atteso 403/ },
      { authMode: 'unrotate', pattern: /refresh token non ruotato/ },
      { authMode: 'no-revoke', pattern: /refresh dopo logout: atteso 401/ },
    ];
    for (const scenario of scenarios) {
      const fixture = await startFixture({ authMode: scenario.authMode });
      try {
        const result = await runSmokeTest(baseOptions(fixture, {
          username: 'smoke',
          password: 'smoke-password',
        }));
        expect(result.ok).toBe(false);
        const auth = result.checks.find((check) => check.name.startsWith('auth:'));
        expect(auth.ok).toBe(false);
        expect(auth.detail).toMatch(scenario.pattern);
      } finally {
        await fixture.close();
      }
    }
  });
});

describe('smokeTest - CLI main()', () => {
  function capture() {
    const out = { stdout: '', stderr: '' };
    return {
      out,
      io: {
        env: {},
        stdout: (text) => {
          out.stdout += text;
        },
        stderr: (text) => {
          out.stderr += text;
        },
      },
    };
  }

  test('help e argomenti non validi', async () => {
    const help = capture();
    expect((await main(['--help'], help.io)).exitCode).toBe(0);
    expect(help.out.stdout).toMatch(/--base-url URL/);

    const missing = capture();
    expect((await main([], missing.io)).exitCode).toBe(2);
    expect(missing.out.stderr).toMatch(/--base-url obbligatorio/);

    const http = capture();
    expect((await main(['--base-url', 'http://staging.example.com'], http.io)).exitCode).toBe(2);
    expect(http.out.stderr).toMatch(/non consentito/);
  });

  test('output JSON e testo, exit code coerente con i check', async () => {
    const fixture = await startFixture();
    try {
      const json = capture();
      const jsonRun = await main([
        '--base-url', fixture.baseUrl,
        '--api-url', fixture.apiUrl,
        '--allow-http',
        '--username', 'smoke',
        '--password', 'smoke-password',
        '--json',
      ], json.io);
      expect(jsonRun.exitCode).toBe(0);
      const parsed = JSON.parse(json.out.stdout);
      expect(parsed.ok).toBe(true);
      expect(parsed.summary.failed).toBe(0);

      const text = capture();
      const textRun = await main([
        '--base-url', fixture.baseUrl,
        '--api-url', fixture.apiUrl,
        '--allow-http',
      ], text.io);
      expect(textRun.exitCode).toBe(0);
      expect(text.out.stdout).toMatch(/\[PASS\] api: GET \/health\/live/);
      expect(text.out.stdout).toMatch(/\[SKIP\] auth:/);
      expect(text.out.stdout).toMatch(/Riepilogo: \d+ pass, 0 fail, 1 skip/);
    } finally {
      await fixture.close();
    }

    const failing = await startFixture({ apiHealthLiveStatus: 503 });
    try {
      const run = capture();
      const result = await main([
        '--base-url', failing.baseUrl,
        '--api-url', failing.apiUrl,
        '--allow-http',
      ], run.io);
      expect(result.exitCode).toBe(1);
      expect(run.out.stdout).toMatch(/\[FAIL\] api: GET \/health\/live/);
      expect(run.out.stdout).toMatch(/1 fail|2 fail|3 fail/);
    } finally {
      await failing.close();
    }
  });
});
