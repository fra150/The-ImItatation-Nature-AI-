#!/usr/bin/env node
'use strict';

// Smoke test post-deploy contro frontend/API reali (nessuna dipendenza esterna).
// Verifica: liveness/readiness, header di sicurezza, SPA + fallback, PWA
// (manifest, service worker buildato, icona), /metrics, redirect HTTP->HTTPS
// opzionale e flusso auth opzionale (login, CSRF, refresh, logout, revoca).
// Uso: node scripts/smoke-test.js --base-url https://staging.example.com
//        [--api-url https://api.example.com] [--http-url http://staging.example.com]
//        [--metrics-token TOKEN] [--username U --password P]
//        [--ca-file FILE] [--insecure] [--allow-http] [--timeout-ms 8000] [--json]
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');

const DEFAULT_TIMEOUT_MS = 8000;
const MAX_BODY_BYTES = 2 * 1024 * 1024;
const PN_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

function normalizeBaseUrl(value, { allowHttp = false, label = 'URL' } = {}) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${label}: obbligatorio`);
  }
  let parsed;
  try {
    parsed = new URL(value.trim());
  } catch (_) {
    throw new Error(`${label}: URL non valido`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${label}: protocollo non supportato (${parsed.protocol})`);
  }
  if (parsed.username || parsed.password) {
    throw new Error(`${label}: credenziali nell'URL non consentite`);
  }
  if (parsed.pathname !== '/' || parsed.search || parsed.hash) {
    throw new Error(`${label}: usare solo schema+host+porta (senza path/query)`);
  }
  if (parsed.protocol === 'http:' && !allowHttp) {
    throw new Error(`${label}: HTTP non consentito; usare HTTPS oppure --allow-http per ambienti locali`);
  }
  return parsed.origin;
}

function headerValue(headers, name) {
  const value = headers ? headers[String(name).toLowerCase()] : undefined;
  if (Array.isArray(value)) return value.join(', ');
  return value === undefined || value === null ? '' : String(value);
}

function parseJsonBody(body, label) {
  try {
    return JSON.parse(body);
  } catch (_) {
    throw new Error(`${label}: risposta JSON non valida`);
  }
}

function rawRequest(urlString, options = {}) {
  const {
    method = 'GET',
    headers = {},
    body,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    ca,
    insecure = false,
  } = options;
  const target = new URL(urlString);
  const transport = target.protocol === 'https:' ? https : http;
  const payload = body === undefined || body === null
    ? null
    : Buffer.isBuffer(body)
      ? body
      : Buffer.from(String(body), 'utf8');
  const requestHeaders = {
    accept: '*/*',
    connection: 'close',
    ...headers,
    ...(payload ? { 'content-length': String(payload.length) } : {}),
  };
  return new Promise((resolve, reject) => {
    const req = transport.request(
      target,
      {
        method,
        headers: requestHeaders,
        ca,
        rejectUnauthorized: !insecure,
        agent: false,
        signal: AbortSignal.timeout(timeoutMs),
      },
      (res) => {
        const chunks = [];
        let size = 0;
        res.on('data', (chunk) => {
          size += chunk.length;
          if (size <= MAX_BODY_BYTES) chunks.push(chunk);
        });
        res.on('error', reject);
        res.on('end', () => {
          const buffer = Buffer.concat(chunks);
          resolve({
            status: res.statusCode,
            headers: res.headers,
            buffer,
            body: buffer.toString('utf8'),
          });
        });
      },
    );
    req.on('error', (error) => {
      const isTimeout =
        error && (error.name === 'TimeoutError' || error.name === 'AbortError' || error.code === 'ABORT_ERR');
      reject(new Error(isTimeout ? `timeout dopo ${timeoutMs}ms` : `richiesta fallita: ${error.message}`));
    });
    if (payload) req.write(payload);
    req.end();
  });
}

function createCookieJar() {
  const cookies = new Map();
  return {
    update(headers) {
      const raw = headers ? headers['set-cookie'] : undefined;
      const list = Array.isArray(raw) ? raw : raw ? [raw] : [];
      for (const line of list) {
        const pair = String(line).split(';')[0];
        const index = pair.indexOf('=');
        if (index <= 0) continue;
        cookies.set(pair.slice(0, index).trim(), pair.slice(index + 1).trim());
      }
      return list;
    },
    header() {
      return [...cookies.entries()].map(([name, value]) => `${name}=${value}`).join('; ');
    },
    get(name) {
      return cookies.get(name);
    },
    entries() {
      return [...cookies.entries()];
    },
  };
}

function cookieName(line) {
  const pair = String(line).split(';')[0];
  const index = pair.indexOf('=');
  return index > 0 ? pair.slice(0, index).trim() : '';
}

function cookieValue(value) {
  const pair = String(value).split(';')[0] || '';
  const index = pair.indexOf('=');
  return index >= 0 ? pair.slice(index + 1).trim() : '';
}

function findHttpOnlyCookie(lines) {
  return lines.find((line) => /;\s*httponly(?:;|$)/i.test(line)) || null;
}

function assertApiSecurityHeaders(headers, { requireHsts }) {
  assert.equal(headerValue(headers, 'x-content-type-options'), 'nosniff', 'X-Content-Type-Options mancante');
  assert.equal(headerValue(headers, 'x-frame-options'), 'DENY', 'X-Frame-Options mancante');
  assert.equal(headerValue(headers, 'referrer-policy'), 'no-referrer', 'Referrer-Policy mancante');
  assert.equal(
    headerValue(headers, 'cross-origin-resource-policy'),
    'cross-origin',
    'Cross-Origin-Resource-Policy mancante',
  );
  const csp = headerValue(headers, 'content-security-policy');
  assert.match(csp, /default-src 'none'/, 'CSP API senza default-src none');
  if (requireHsts) {
    assert.match(
      headerValue(headers, 'strict-transport-security'),
      /max-age=\d+/i,
      'HSTS mancante sulla risposta API',
    );
  }
}

function assertSpaSecurityHeaders(headers, { requireHsts }) {
  assert.equal(headerValue(headers, 'x-content-type-options'), 'nosniff', 'X-Content-Type-Options mancante');
  assert.equal(headerValue(headers, 'x-frame-options'), 'DENY', 'X-Frame-Options mancante');
  assert.match(
    headerValue(headers, 'referrer-policy'),
    /^(strict-origin-when-cross-origin|no-referrer)$/i,
    'Referrer-Policy mancante',
  );
  assert.ok(headerValue(headers, 'permissions-policy'), 'Permissions-Policy mancante');
  const csp = headerValue(headers, 'content-security-policy');
  assert.match(csp, /default-src 'self'/, 'CSP SPA senza default-src self');
  assert.match(csp, /script-src 'self'/, 'CSP SPA senza script-src self');
  assert.match(csp, /object-src 'none'/, 'CSP SPA senza object-src none');
  assert.match(csp, /frame-ancestors 'none'/, 'CSP SPA senza frame-ancestors none');
  if (requireHsts) {
    assert.match(
      headerValue(headers, 'strict-transport-security'),
      /max-age=\d+/i,
      'HSTS mancante sulla risposta SPA',
    );
  }
}

function normalizeOptions(raw = {}) {
  const allowHttp = raw.allowHttp === true;
  const baseUrl = normalizeBaseUrl(raw.baseUrl, { allowHttp, label: '--base-url' });
  const apiUrl = raw.apiUrl
    ? normalizeBaseUrl(raw.apiUrl, { allowHttp, label: '--api-url' })
    : baseUrl;
  let httpUrl = null;
  if (raw.httpUrl) {
    const parsed = (() => {
      try {
        return new URL(String(raw.httpUrl).trim());
      } catch (_) {
        throw new Error('--http-url: URL non valido');
      }
    })();
    if (parsed.protocol !== 'http:') {
      throw new Error('--http-url: deve essere un URL http:// (verifica redirect verso HTTPS)');
    }
    httpUrl = parsed.toString();
  }
  const timeoutMs = Number(raw.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  if (!Number.isFinite(timeoutMs) || timeoutMs < 100 || timeoutMs > 60000) {
    throw new Error('--timeout-ms deve essere tra 100 e 60000');
  }
  const username = typeof raw.username === 'string' ? raw.username : '';
  const password = typeof raw.password === 'string' ? raw.password : '';
  if ((username && !password) || (!username && password)) {
    throw new Error('credenziali auth incomplete: fornire sia username sia password');
  }
  return {
    baseUrl,
    apiUrl,
    httpUrl,
    metricsToken: typeof raw.metricsToken === 'string' ? raw.metricsToken.trim() : '',
    username,
    password,
    timeoutMs: Math.floor(timeoutMs),
    insecure: raw.insecure === true,
    allowHttp,
    ca: raw.ca || null,
  };
}

async function runSmokeTest(rawOptions = {}) {
  const options = normalizeOptions(rawOptions);
  const checks = [];
  const apiHttps = options.apiUrl.startsWith('https://');
  const baseHttps = options.baseUrl.startsWith('https://');
  const requireCookieSecure = apiHttps;

  const get = (url, extra = {}) =>
    rawRequest(url, {
      timeoutMs: options.timeoutMs,
      ca: options.ca,
      insecure: options.insecure,
      ...extra,
    });

  async function check(name, fn, { skip = false, skipDetail = '' } = {}) {
    if (skip) {
      checks.push({ name, ok: true, skipped: true, detail: skipDetail });
      return;
    }
    try {
      const detail = await fn();
      checks.push({ name, ok: true, detail: typeof detail === 'string' ? detail : '' });
    } catch (error) {
      checks.push({ name, ok: false, detail: error.message || String(error) });
    }
  }

  let liveResponse = null;
  await check('api: GET /health/live', async () => {
    liveResponse = await get(`${options.apiUrl}/health/live`);
    assert.equal(liveResponse.status, 200, `atteso 200, ricevuto ${liveResponse.status}`);
    const json = parseJsonBody(liveResponse.body, '/health/live');
    assert.equal(json.status, 'ok', `status=${json.status}`);
    return `200 status=${json.status}`;
  });

  await check('api: GET /health/ready', async () => {
    const res = await get(`${options.apiUrl}/health/ready`);
    assert.equal(res.status, 200, `atteso 200, ricevuto ${res.status}`);
    const json = parseJsonBody(res.body, '/health/ready');
    assert.equal(json.status, 'ok', `status=${json.status}`);
    return '200 pronto';
  });

  await check('api: header di sicurezza', async () => {
    let res = liveResponse;
    if (!res || res.status !== 200) res = await get(`${options.apiUrl}/health/live`);
    assert.equal(res.status, 200, 'health/live non disponibile per verifica header');
    assertApiSecurityHeaders(res.headers, { requireHsts: apiHttps });
    return apiHttps ? 'CSP, frame, nosniff, HSTS' : 'CSP, frame, nosniff';
  });

  let spaResponse = null;
  await check('spa: shell con manifest', async () => {
    spaResponse = await get(`${options.baseUrl}/`);
    assert.equal(spaResponse.status, 200, `atteso 200, ricevuto ${spaResponse.status}`);
    assert.match(headerValue(spaResponse.headers, 'content-type'), /text\/html/i, 'content-type non HTML');
    assert.match(spaResponse.body, /id="root"/, 'index.html senza #root');
    assert.match(spaResponse.body, /rel="manifest"/, 'index.html senza link manifest');
    return '200 index.html';
  });

  await check('spa: fallback rotta /ops', async () => {
    const res = await get(`${options.baseUrl}/ops`);
    assert.equal(res.status, 200, `atteso 200, ricevuto ${res.status}`);
    assert.match(headerValue(res.headers, 'content-type'), /text\/html/i, 'content-type non HTML');
    assert.match(res.body, /id="root"/, 'fallback SPA senza #root');
    return '200 fallback /ops';
  });

  await check('spa: header di sicurezza e CSP', async () => {
    let res = spaResponse;
    if (!res || res.status !== 200) res = await get(`${options.baseUrl}/`);
    assert.equal(res.status, 200, 'shell SPA non disponibile per verifica header');
    assertSpaSecurityHeaders(res.headers, { requireHsts: baseHttps });
    return baseHttps ? 'CSP, frame, nosniff, HSTS' : 'CSP, frame, nosniff';
  });

  await check('pwa: manifest.webmanifest', async () => {
    const res = await get(`${options.baseUrl}/manifest.webmanifest`);
    assert.equal(res.status, 200, `atteso 200, ricevuto ${res.status}`);
    assert.match(
      headerValue(res.headers, 'content-type'),
      /application\/manifest\+json|application\/json/i,
      'content-type manifest non valido',
    );
    const manifest = parseJsonBody(res.body, 'manifest.webmanifest');
    assert.equal(manifest.start_url, '/', 'start_url inatteso');
    assert.equal(manifest.scope, '/', 'scope inatteso');
    assert.equal(manifest.display, 'standalone', 'display inatteso');
    const icons = Array.isArray(manifest.icons) ? manifest.icons : [];
    const sources = icons.map((icon) => icon && icon.src);
    assert.ok(sources.includes('/icons/icon-192.png'), 'icona 192 mancante');
    assert.ok(sources.includes('/icons/icon-512.png'), 'icona 512 mancante');
    return `${icons.length} icone`;
  });

  await check('pwa: service worker buildato', async () => {
    const res = await get(`${options.baseUrl}/sw.js`);
    assert.equal(res.status, 200, `atteso 200, ricevuto ${res.status}`);
    assert.match(
      headerValue(res.headers, 'content-type'),
      /javascript|ecmascript/i,
      'content-type sw.js non valido',
    );
    assert.match(res.body, /const BUILD_ID = '[0-9a-f]{12}';/, 'BUILD_ID build non trovato (build dev?)');
    assert.match(res.body, /const PRECACHE = \[/, 'PRECACHE non trovata in sw.js');
    assert.equal(headerValue(res.headers, 'service-worker-allowed'), '/', 'Service-Worker-Allowed mancante');
    assert.match(
      headerValue(res.headers, 'cache-control'),
      /no-cache|no-store/i,
      'Cache-Control di sw.js non impedisce la cache lunga',
    );
    return 'sw.js buildato e non cacheabile';
  });

  await check('pwa: icona 192', async () => {
    const res = await get(`${options.baseUrl}/icons/icon-192.png`);
    assert.equal(res.status, 200, `atteso 200, ricevuto ${res.status}`);
    assert.match(headerValue(res.headers, 'content-type'), /^image\/png/i, 'content-type non PNG');
    assert.ok(res.buffer.length > 100, 'icona vuota o troppo piccola');
    assert.ok(
      PN_SIGNATURE.every((byte, index) => res.buffer[index] === byte),
      'firma PNG non valida',
    );
    return `${res.buffer.length} byte`;
  });

  await check('metrics: endpoint /metrics', async () => {
    const headers = options.metricsToken ? { authorization: `Bearer ${options.metricsToken}` } : {};
    const res = await get(`${options.apiUrl}/metrics`, { headers });
    if (res.status === 401 && !options.metricsToken) {
      return 'protetto (401 senza token)';
    }
    assert.equal(res.status, 200, `atteso 200, ricevuto ${res.status}`);
    assert.match(headerValue(res.headers, 'content-type'), /text\/plain/i, 'content-type metrics non valido');
    assert.equal(headerValue(res.headers, 'cache-control'), 'no-store', 'metrics deve avere Cache-Control no-store');
    assert.match(res.body, /nature_http_requests_total|nature_build_info/, 'metriche nature_ assenti');
    return options.metricsToken ? '200 autenticato' : '200';
  });

  if (options.httpUrl) {
    await check('http: redirect 308 verso HTTPS', async () => {
      const res = await get(options.httpUrl);
      assert.equal(res.status, 308, `atteso 308, ricevuto ${res.status}`);
      const location = headerValue(res.headers, 'location');
      assert.match(location, /^https:\/\//i, `Location non HTTPS: ${location || '(assente)'}`);
      return `308 -> ${location}`;
    });
  }

  const hasCredentials = Boolean(options.username && options.password);
  await check(
    'auth: login -> CSRF -> refresh -> logout -> revoca',
    async () => {
      const origin = options.baseUrl;
      const jar = createCookieJar();
      const login = await get(`${options.apiUrl}/auth/login`, {
        method: 'POST',
        headers: { origin, 'content-type': 'application/json' },
        body: JSON.stringify({ username: options.username, password: options.password }),
      });
      assert.equal(login.status, 200, `login: atteso 200, ricevuto ${login.status}`);
      const loginJson = parseJsonBody(login.body, '/auth/login');
      assert.ok(typeof loginJson.token === 'string' && loginJson.token.length > 0, 'login senza access token');
      const loginCookies = jar.update(login.headers);
      const refreshLine = findHttpOnlyCookie(loginCookies);
      assert.ok(refreshLine, 'login senza cookie HttpOnly di refresh');
      const firstRefreshValue = cookieValue(refreshLine);
      assert.ok(firstRefreshValue, 'cookie di refresh vuoto');
      assert.match(refreshLine, /;\s*httponly(?:;|$)/i, 'cookie di refresh senza HttpOnly');
      assert.match(refreshLine, /;\s*samesite=(lax|strict|none)/i, 'cookie di refresh senza SameSite');
      if (requireCookieSecure) {
        assert.match(refreshLine, /;\s*secure(?:;|$)/i, 'cookie di refresh senza Secure');
      }
      let csrfToken = typeof loginJson.csrfToken === 'string' ? loginJson.csrfToken : '';
      if (!csrfToken) {
        const csrfLine = loginCookies.find((line) => /csrf/i.test(cookieName(line)));
        if (csrfLine) csrfToken = cookieValue(csrfLine);
      }
      assert.ok(csrfToken, 'login senza token CSRF');

      const cookieHeader = jar.header();
      const missingCsrf = await get(`${options.apiUrl}/auth/refresh`, {
        method: 'POST',
        headers: { origin, cookie: cookieHeader, 'content-type': 'application/json' },
        body: '{}',
      });
      assert.equal(missingCsrf.status, 403, `refresh senza CSRF: atteso 403, ricevuto ${missingCsrf.status}`);

      const refreshed = await get(`${options.apiUrl}/auth/refresh`, {
        method: 'POST',
        headers: {
          origin,
          cookie: cookieHeader,
          'content-type': 'application/json',
          'x-csrf-token': csrfToken,
        },
        body: '{}',
      });
      assert.equal(refreshed.status, 200, `refresh con CSRF: atteso 200, ricevuto ${refreshed.status}`);
      const refreshedJson = parseJsonBody(refreshed.body, '/auth/refresh');
      const rotatedCookies = jar.update(refreshed.headers);
      const rotatedLine = findHttpOnlyCookie(rotatedCookies);
      assert.ok(rotatedLine, 'refresh senza nuovo cookie di refresh');
      const rotatedName = cookieName(rotatedLine);
      const rotatedValue = cookieValue(rotatedLine);
      assert.notEqual(rotatedValue, firstRefreshValue, 'refresh token non ruotato');
      if (requireCookieSecure) {
        assert.match(rotatedLine, /;\s*secure(?:;|$)/i, 'cookie ruotato senza Secure');
      }
      let rotatedCsrf = typeof refreshedJson.csrfToken === 'string' ? refreshedJson.csrfToken : '';
      if (!rotatedCsrf) {
        const csrfLine = rotatedCookies.find((line) => /csrf/i.test(cookieName(line)));
        if (csrfLine) rotatedCsrf = cookieValue(csrfLine);
      }
      assert.ok(rotatedCsrf, 'refresh senza nuovo token CSRF');
      assert.notEqual(rotatedCsrf, csrfToken, 'token CSRF non ruotato');

      const rotatedCookieHeader = jar.header();
      const logout = await get(`${options.apiUrl}/auth/logout`, {
        method: 'POST',
        headers: {
          origin,
          cookie: rotatedCookieHeader,
          'content-type': 'application/json',
          'x-csrf-token': rotatedCsrf,
        },
        body: '{}',
      });
      assert.equal(logout.status, 200, `logout: atteso 200, ricevuto ${logout.status}`);

      // Dopo il logout il refresh token ruotato deve essere revocato.
      const afterLogout = await get(`${options.apiUrl}/auth/refresh`, {
        method: 'POST',
        headers: {
          origin,
          cookie: `${rotatedName}=${rotatedValue}`,
          'content-type': 'application/json',
          'x-csrf-token': rotatedCsrf,
        },
        body: '{}',
      });
      assert.equal(
        afterLogout.status,
        401,
        `refresh dopo logout: atteso 401, ricevuto ${afterLogout.status}`,
      );
      return 'sessione ruotata e revocata';
    },
    {
      skip: !hasCredentials,
      skipDetail: 'credenziali non fornite (--username/--password o SMOKE_USERNAME/SMOKE_PASSWORD)',
    },
  );

  const summary = {
    total: checks.length,
    passed: checks.filter((item) => item.ok && !item.skipped).length,
    failed: checks.filter((item) => !item.ok).length,
    skipped: checks.filter((item) => item.skipped).length,
  };
  return {
    ok: summary.failed === 0,
    baseUrl: options.baseUrl,
    apiUrl: options.apiUrl,
    checks,
    summary,
  };
}

function parseArgs(argv, env = process.env) {
  const options = {
    baseUrl: env.SMOKE_BASE_URL || null,
    apiUrl: env.SMOKE_API_URL || null,
    httpUrl: env.SMOKE_HTTP_URL || null,
    metricsToken: env.SMOKE_METRICS_TOKEN || '',
    username: env.SMOKE_USERNAME || '',
    password: env.SMOKE_PASSWORD || '',
    caFile: env.SMOKE_CA_FILE || null,
    insecure: false,
    allowHttp: false,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    json: false,
    help: false,
  };
  const withValue = (arg, flag, index) => {
    if (arg === flag) {
      const value = argv[index + 1];
      if (value === undefined) throw new Error(`${flag} richiede un valore`);
      return { value, nextIndex: index + 1 };
    }
    if (arg.startsWith(`${flag}=`)) {
      return { value: arg.slice(flag.length + 1), nextIndex: index };
    }
    return null;
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--insecure') options.insecure = true;
    else if (arg === '--allow-http') options.allowHttp = true;
    else {
      const flags = [
        ['--base-url', 'baseUrl'],
        ['--api-url', 'apiUrl'],
        ['--http-url', 'httpUrl'],
        ['--metrics-token', 'metricsToken'],
        ['--username', 'username'],
        ['--password', 'password'],
        ['--ca-file', 'caFile'],
        ['--timeout-ms', 'timeoutMs'],
      ];
      let matched = false;
      for (const [flag, key] of flags) {
        const parsed = withValue(arg, flag, index);
        if (parsed) {
          options[key] = parsed.value;
          index = parsed.nextIndex;
          matched = true;
          break;
        }
      }
      if (!matched) throw new Error(`Argomento non riconosciuto: ${arg}`);
    }
  }
  if (options.help) return options;
  if (!options.baseUrl) throw new Error('--base-url obbligatorio (oppure SMOKE_BASE_URL)');
  if (options.caFile && !fs.existsSync(options.caFile)) {
    throw new Error(`--ca-file: file non trovato (${options.caFile})`);
  }
  return options;
}

function usage() {
  return [
    'Uso: node scripts/smoke-test.js --base-url URL [opzioni]',
    '',
    '  --base-url URL        origine pubblica del frontend (HTTPS)',
    '  --api-url URL         origine API (default: --base-url)',
    '  --http-url URL        URL HTTP da verificare per redirect 308 -> HTTPS',
    '  --metrics-token TOKEN Bearer token per /metrics (se protetto)',
    '  --username U / --password P  credenziali per lo smoke del flusso auth',
    '  --ca-file FILE        CA personalizzata per TLS',
    '  --insecure            non verifica il certificato TLS (solo collaudo locale)',
    '  --allow-http          consente URL http:// (solo loopback/collaudo)',
    '  --timeout-ms N        timeout per richiesta (default: 8000)',
    '  --json                output JSON',
    '  -h, --help            mostra questo aiuto',
    '',
    'Env equivalenti: SMOKE_BASE_URL, SMOKE_API_URL, SMOKE_HTTP_URL,',
    'SMOKE_METRICS_TOKEN, SMOKE_USERNAME, SMOKE_PASSWORD, SMOKE_CA_FILE.',
  ].join('\n');
}

async function main(argv = process.argv.slice(2), io = {}) {
  const writeOut = io.stdout || ((text) => process.stdout.write(text));
  const writeErr = io.stderr || ((text) => process.stderr.write(text));
  let options;
  try {
    options = parseArgs(argv, io.env || process.env);
  } catch (error) {
    writeErr(`${error.message}\n${usage()}\n`);
    return { exitCode: 2 };
  }
  if (options.help) {
    writeOut(`${usage()}\n`);
    return { exitCode: 0 };
  }
  let ca = null;
  try {
    if (options.caFile) ca = fs.readFileSync(options.caFile);
    const result = await runSmokeTest({
      baseUrl: options.baseUrl,
      apiUrl: options.apiUrl,
      httpUrl: options.httpUrl,
      metricsToken: options.metricsToken,
      username: options.username,
      password: options.password,
      timeoutMs: options.timeoutMs,
      insecure: options.insecure,
      allowHttp: options.allowHttp,
      ca,
    });
    if (options.json) {
      writeOut(`${JSON.stringify(result, null, 2)}\n`);
    } else {
      if (options.insecure) writeErr('ATTENZIONE: verifica TLS disabilitata (--insecure).\n');
      writeOut(`Smoke test: ${result.baseUrl} (API ${result.apiUrl})\n`);
      for (const item of result.checks) {
        const label = item.skipped ? 'SKIP' : item.ok ? 'PASS' : 'FAIL';
        const detail = item.detail ? ` — ${item.detail}` : '';
        writeOut(`[${label}] ${item.name}${detail}\n`);
      }
      writeOut(
        `Riepilogo: ${result.summary.passed} pass, ${result.summary.failed} fail, ` +
          `${result.summary.skipped} skip (${result.summary.total} check)\n`,
      );
    }
    return { exitCode: result.ok ? 0 : 1, result };
  } catch (error) {
    writeErr(`Errore smoke test: ${error.message}\n`);
    return { exitCode: 2 };
  }
}

if (require.main === module) {
  main()
    .then(({ exitCode }) => {
      process.exitCode = exitCode;
    })
    .catch((error) => {
      console.error(`Errore smoke test: ${error.message}`);
      process.exitCode = 2;
    });
}

module.exports = {
  DEFAULT_TIMEOUT_MS,
  normalizeBaseUrl,
  headerValue,
  rawRequest,
  normalizeOptions,
  runSmokeTest,
  parseArgs,
  usage,
  main,
};
