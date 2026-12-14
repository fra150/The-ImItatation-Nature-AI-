#!/usr/bin/env node
'use strict';

// node scripts/tls-drill.js — Node 20+, OpenSSL, npm ci in root e frontend.
// Solo loopback. Il certificato temporaneo è fidato esclusivamente dai client
// della prova. Nessuna modifica al trust store o ai database persistenti.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const { once } = require('node:events');
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');
const os = require('node:os');
const path = require('node:path');
const { io } = require(require.resolve('socket.io-client', {
  paths: [path.resolve(__dirname, '../frontend')],
}));

const host = '127.0.0.1';

function certificate() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nature-tls-'));
  const gitSsl = path.join(process.env.ProgramFiles || 'C:/Program Files', 'Git/usr/bin/openssl.exe');
  const openssl = process.env.OPENSSL_BIN || (fs.existsSync(gitSsl) ? gitSsl : 'openssl');
  try {
    execFileSync(openssl, [
      'req', '-x509', '-newkey', 'rsa:2048', '-sha256', '-nodes', '-days', '1',
      '-subj', '/CN=localhost', '-addext', 'subjectAltName=IP:127.0.0.1',
      '-keyout', 'key.pem', '-out', 'cert.pem',
    ], { cwd: dir, stdio: 'pipe', timeout: 15000, windowsHide: true });
    return { key: fs.readFileSync(path.join(dir, 'key.pem')), cert: fs.readFileSync(path.join(dir, 'cert.pem')) };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function createProxy(tls, backend) {
  function forward(req) {
    return http.request({
      host, port: backend.address().port, method: req.method, path: req.url,
      headers: { ...req.headers, 'x-forwarded-proto': 'https', 'x-forwarded-for': host },
    });
  }
  const proxy = https.createServer(tls, (req, res) => {
    const upstream = forward(req);
    upstream.on('response', reply => {
      res.writeHead(reply.statusCode, reply.headers);
      reply.pipe(res);
    });
    upstream.on('error', () => res.destroy());
    req.pipe(upstream);
  });
  proxy.on('upgrade', (req, client, head) => {
    const upstream = forward(req);
    upstream.on('error', () => client.destroy());
    upstream.on('response', reply => { reply.resume(); client.destroy(); });
    upstream.on('upgrade', (reply, server, rest) => {
      const headers = Object.entries(reply.headers).map(([k, v]) => k + ': ' + v);
      client.write(['HTTP/1.1 101 Switching Protocols', ...headers, '', ''].join('\r\n'));
      if (rest.length) client.write(rest);
      if (head.length) server.write(head);
      server.on('error', () => client.destroy());
      client.on('error', () => server.destroy());
      client.pipe(server).pipe(client);
    });
    upstream.end();
  });
  return proxy;
}

function readSession({ headers, body }) {
  const cookies = headers['set-cookie'] || [];
  function read(name, cookiePath, httpOnly) {
    const line = cookies.find(value => value.startsWith(name + '='));
    assert.ok(line, 'Cookie mancante: ' + name);
    const [pair, ...flags] = line.split('; ');
    assert.ok(flags.includes('Secure') && flags.includes('SameSite=Lax'));
    assert.ok(flags.includes('Path=' + cookiePath));
    assert.equal(flags.includes('HttpOnly'), httpOnly);
    assert.ok(pair.length > name.length + 1);
    return pair;
  }
  const refresh = read('refresh_token', '/auth', true);
  const csrf = read('csrf_token', '/', false);
  assert.ok(body.token && !('refreshToken' in body));
  assert.ok(csrf === 'csrf_token=' + body.csrfToken);
  assert.equal(headers['cache-control'], 'no-store');
  return { refresh, headers: { cookie: refresh + '; ' + csrf, 'x-csrf-token': body.csrfToken } };
}

async function main() {
  const tls = certificate();
  const backend = http.createServer();
  const proxy = createProxy(tls, backend);
  let db, realtime;
  try {
    await once(proxy.listen(0, host), 'listening');
    const origin = 'https://' + host + ':' + proxy.address().port;
    Object.assign(process.env, {
      NODE_ENV: 'production', JWT_SECRET: randomBytes(32).toString('hex'),
      DB_DIALECT: 'sqlite', DB_STORAGE: ':memory:', DATABASE_URL: '',
      MQTT_BROKER_URL: '', LOG_TO_FILES: 'false', LOG_SILENT: 'true',
      FORCE_HTTPS: 'true', HTTPS_REDIRECT_INCLUDE_HEALTH: 'false', TRUST_PROXY: '1',
      AUTH_COOKIE_NAME: 'refresh_token', AUTH_COOKIE_PATH: '/auth', AUTH_COOKIE_DOMAIN: '',
      AUTH_COOKIE_SECURE: 'true', AUTH_COOKIE_SAMESITE: 'lax', AUTH_REFRESH_IN_BODY: 'false',
      CSRF_COOKIE_NAME: 'csrf_token', CSRF_HEADER_NAME: 'X-CSRF-Token', CORS_ORIGINS: origin,
    });
    const app = require('../src/app');
    db = require('../src/config/database').sequelize;
    assert.equal(db.getDialect(), 'sqlite');
    assert.equal(db.options.storage, ':memory:');
    await require('./migrate').runMigrations({ sequelize: db, quiet: true });
    backend.on('request', app);
    realtime = require('../src/services/realtimeService').initRealtime(backend);
    await once(backend.listen(0, host), 'listening');

    async function check(route, status, payload, headers = {}, secure = true) {
      const target = secure ? proxy : backend;
      const req = (secure ? https : http).request({
        host, port: target.address().port, path: route, method: payload ? 'POST' : 'GET',
        agent: false, ca: tls.cert, rejectUnauthorized: true, signal: AbortSignal.timeout(8000),
        headers: { host: new URL(origin).host, origin, 'content-type': 'application/json', ...headers },
      });
      const response = once(req, 'response');
      req.end(payload ? JSON.stringify(payload) : undefined);
      const [res] = await response;
      if (secure) assert.ok(res.socket.authorized);
      let text = '';
      for await (const chunk of res) text += chunk;
      assert.equal(res.statusCode, status, route + ' HTTP ' + res.statusCode + ' anziché ' + status);
      return { headers: res.headers, body: status === 308 ? null : JSON.parse(text) };
    }

    const redirect = await check('/auth/csrf?probe=1', 308, null, {}, false);
    assert.equal(redirect.headers.location, origin + '/auth/csrf?probe=1');
    for (const route of ['/health', '/health/live', '/health/ready']) {
      for (const secure of [false, true]) {
        const result = await check(route, 200, null, {}, secure);
        assert.equal(result.body.status, 'ok');
        if (secure) assert.ok(result.headers['strict-transport-security']);
      }
    }
    console.log('OK TLS verificato, HSTS, redirect 308, probe HTTP e HTTPS');

    const credentials = { username: 'tls_drill', password: randomBytes(20).toString('hex') };
    await check('/auth/register', 201, credentials);
    const login = await check('/auth/login', 200, credentials);
    const first = readSession(login);
    await check('/auth/refresh', 403, {}, { cookie: first.headers.cookie });
    const refreshed = await check('/auth/refresh', 200, {}, first.headers);
    const second = readSession(refreshed);
    assert.ok(first.refresh !== second.refresh && login.body.csrfToken !== refreshed.body.csrfToken);
    console.log('OK login, Secure, HttpOnly, CSRF, rotazione refresh');

    await verifyReconnect(origin, tls.cert, refreshed.body.token);

    await check('/auth/logout', 403, {}, { cookie: second.headers.cookie });
    const logout = await check('/auth/logout', 200, {}, second.headers);
    for (const name of ['refresh_token', 'csrf_token']) {
      const cleared = logout.headers['set-cookie'].find(line => line.startsWith(name + '=;'));
      assert.ok(cleared && /Expires=Thu, 01 Jan 1970/.test(cleared));
    }
    await check('/auth/refresh', 401, {}, second.headers);
    console.log('OK logout, cancellazione cookie e revoca della sessione');
  } finally {
    realtime?.close();
    proxy.close();
    backend.close();
    await db?.close();
  }
}

async function verifyReconnect(origin, ca, token) {
  assert.ok(token);
  let socket;
  try {
    socket = io(origin, {
      autoConnect: false, transports: ['websocket'], auth: { token },
      ca, rejectUnauthorized: true, reconnectionDelay: 100, timeout: 3000,
    });
    const connected = () => once(socket, 'connect', { signal: AbortSignal.timeout(6000) });
    const initial = connected();
    socket.connect();
    await initial;
    const id = socket.id;
    const reconnected = connected();
    socket.io.engine.close();
    await reconnected;
    assert.ok(socket.id && socket.id !== id);
    console.log('OK Socket.IO su WSS, riconnessione automatica con JWT');
  } finally {
    socket?.disconnect();
  }
}

module.exports = { verifyReconnect };

if (require.main === module) {
  main().catch(error => {
    console.error('Prova TLS fallita:', error.message);
    process.exitCode = 1;
  });
}
