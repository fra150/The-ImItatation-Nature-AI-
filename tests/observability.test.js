// Osservabilità "pilot-ready" senza servizi esterni:
// request id, access log strutturato, health check e redazione segreti.
//
// Usa una mini-app Express (NON src/app.js) per isolare i middleware dal
// bootstrap dell'applicazione e dal database reale.
'use strict';

process.env.NODE_ENV = 'test';
process.env.LOG_TO_FILES = 'false';
delete process.env.LOG_SILENT;

const express = require('express');
const request = require('supertest');
const { Writable } = require('stream');
const winston = require('winston');

const logger = require('../src/utils/logger');
const {
  requestId,
  accessLog,
  getRequestId,
  REQUEST_ID_PATTERN,
} = require('../src/middleware/requestContext');
const { liveness, healthSnapshot } = require('../src/services/healthService');

function makeApp(options = {}) {
  const app = express();

  app.use(requestId());
  if (options.withAccessLog !== false) {
    app.use(accessLog(options.accessLogOptions || {}));
  }

  app.get('/hello', (req, res) => {
    res.json({ id: req.id, hasLogger: Boolean(req.log) });
  });
  app.get('/user', (req, res) => {
    req.userId = 42;
    res.json({ ok: true });
  });
  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  app.get('/client-error', (_req, res) => res.status(400).json({ error: 'bad request' }));
  app.get('/boom', (_req, res) => res.status(500).json({ error: 'boom' }));

  if (typeof options.configure === 'function') options.configure(app);
  return app;
}

// Rende l'access log "spiabile": il child logger restituito da logger.child è
// il logger stesso, così i metodi info/warn/error del logger ricevono la
// chiamata e i test possono ispezionare i campi.
function spyLogger() {
  const childSpy = jest.spyOn(logger, 'child').mockImplementation(() => logger);
  const infoSpy = jest.spyOn(logger, 'info').mockImplementation(() => logger);
  const warnSpy = jest.spyOn(logger, 'warn').mockImplementation(() => logger);
  const errorSpy = jest.spyOn(logger, 'error').mockImplementation(() => logger);
  return { childSpy, infoSpy, warnSpy, errorSpy };
}

afterEach(() => {
  jest.restoreAllMocks();
});

describe('middleware requestContext', () => {
  test('genera un request id valido, lo espone nell header e crea req.log', async () => {
    const childSpy = jest.spyOn(logger, 'child');
    let captured;

    const app = express();
    app.use(requestId());
    app.use((req, _res, next) => {
      captured = req;
      next();
    });
    app.get('/id', (req, res) => res.json({ id: req.id }));

    const response = await request(app).get('/id').expect(200);
    const id = response.body.id;

    expect(id).toMatch(REQUEST_ID_PATTERN);
    expect(response.headers['x-request-id']).toBe(id);
    expect(captured.id).toBe(id);
    expect(captured.requestId).toBe(id);
    expect(getRequestId(captured)).toBe(id);
    expect(captured.log).toBeDefined();
    expect(typeof captured.log.info).toBe('function');
    expect(childSpy).toHaveBeenCalledWith({ requestId: id });
  });

  test('riusa un X-Request-Id in ingresso valido', async () => {
    const incoming = 'client-req-12345678';
    const response = await request(makeApp({ withAccessLog: false }))
      .get('/hello')
      .set('X-Request-Id', incoming)
      .expect(200);

    expect(response.body.id).toBe(incoming);
    expect(response.headers['x-request-id']).toBe(incoming);
  });

  test('sostituisce un X-Request-Id in ingresso non valido', async () => {
    const response = await request(makeApp({ withAccessLog: false }))
      .get('/hello')
      .set('X-Request-Id', 'bad id! with spaces')
      .expect(200);

    expect(response.body.id).not.toBe('bad id! with spaces');
    expect(response.body.id).toMatch(REQUEST_ID_PATTERN);
    expect(response.headers['x-request-id']).toBe(response.body.id);
  });

  test('non crasha se logger.child non esiste', async () => {
    const hadOwnChild = Object.prototype.hasOwnProperty.call(logger, 'child');
    const originalChild = logger.child;
    logger.child = undefined;

    try {
      const response = await request(makeApp({ withAccessLog: false })).get('/hello').expect(200);
      expect(response.body.id).toMatch(REQUEST_ID_PATTERN);
      expect(response.body.hasLogger).toBe(true);
    } finally {
      if (hadOwnChild) logger.child = originalChild;
      else delete logger.child;
    }
  });

  test('getRequestId restituisce null su richiesta senza id', () => {
    expect(getRequestId(null)).toBeNull();
    expect(getRequestId({})).toBeNull();
    expect(getRequestId({ id: 'abcdef1234' })).toBe('abcdef1234');
  });
});

describe('access log strutturato', () => {
  test('logga una risposta 2xx a livello info con tutti i campi attesi', async () => {
    const spies = spyLogger();

    await request(makeApp())
      .get('/hello?token=super-secret')
      .set('User-Agent', 'jest-agent')
      .expect(200);

    expect(spies.infoSpy).toHaveBeenCalledTimes(1);
    const [message, meta] = spies.infoSpy.mock.calls[0];

    expect(message).toContain('GET');
    expect(meta).toMatchObject({
      method: 'GET',
      path: '/hello',
      status: 200,
      userAgent: 'jest-agent',
      userId: null,
    });
    expect(meta.requestId).toMatch(REQUEST_ID_PATTERN);
    expect(typeof meta.durationMs).toBe('number');
    expect(meta.durationMs).toBeGreaterThanOrEqual(0);
    expect(typeof meta.ip).toBe('string');
    // La query string non deve finire nei log.
    expect(JSON.stringify(meta)).not.toContain('super-secret');
    expect(spies.warnSpy).not.toHaveBeenCalled();
    expect(spies.errorSpy).not.toHaveBeenCalled();
  });

  test('logga una risposta 4xx a livello warn', async () => {
    const spies = spyLogger();

    await request(makeApp()).get('/client-error').expect(400);

    expect(spies.warnSpy).toHaveBeenCalledTimes(1);
    expect(spies.warnSpy.mock.calls[0][1]).toMatchObject({ status: 400, path: '/client-error' });
    expect(spies.infoSpy).not.toHaveBeenCalled();
    expect(spies.errorSpy).not.toHaveBeenCalled();
  });

  test('logga una risposta 5xx a livello error', async () => {
    const spies = spyLogger();

    await request(makeApp()).get('/boom').expect(500);

    expect(spies.errorSpy).toHaveBeenCalledTimes(1);
    expect(spies.errorSpy.mock.calls[0][1]).toMatchObject({ status: 500, path: '/boom' });
    expect(spies.infoSpy).not.toHaveBeenCalled();
    expect(spies.warnSpy).not.toHaveBeenCalled();
  });

  test('skipHealth=true (default) non logga i probe /health', async () => {
    const spies = spyLogger();

    await request(makeApp()).get('/health').expect(200);

    expect(spies.infoSpy).not.toHaveBeenCalled();
    expect(spies.warnSpy).not.toHaveBeenCalled();
    expect(spies.errorSpy).not.toHaveBeenCalled();
  });

  test('skipHealth=false logga anche /health', async () => {
    const spies = spyLogger();

    await request(makeApp({ accessLogOptions: { skipHealth: false } }))
      .get('/health')
      .expect(200);

    expect(spies.infoSpy).toHaveBeenCalledTimes(1);
    expect(spies.infoSpy.mock.calls[0][1]).toMatchObject({ path: '/health', status: 200 });
  });

  test('include userId quando auth lo ha valorizzato', async () => {
    const spies = spyLogger();

    await request(makeApp()).get('/user').expect(200);

    expect(spies.infoSpy).toHaveBeenCalledTimes(1);
    expect(spies.infoSpy.mock.calls[0][1]).toMatchObject({ userId: 42, path: '/user' });
  });
});

describe('healthService', () => {
  test('liveness risponde ok senza toccare il database', async () => {
    const snapshot = await liveness();

    expect(snapshot.status).toBe('ok');
    expect(snapshot.service).toBeTruthy();
    expect(snapshot.version).toMatch(/\d+\.\d+\.\d+/);
    expect(snapshot.timestamp).toMatch(/^\d{4}-/);
    expect(typeof snapshot.uptime).toBe('number');
  });

  test('healthSnapshot: DB ok e MQTT null (disabled) => status ok', async () => {
    const query = jest.fn().mockResolvedValue([[{ '1': 1 }]]);

    const snapshot = await healthSnapshot({
      sequelize: { query },
      mqttClient: null,
      startedAt: Date.now() - 5000,
    });

    expect(query).toHaveBeenCalledWith('SELECT 1');
    expect(snapshot.status).toBe('ok');
    expect(snapshot.checks.database.status).toBe('ok');
    expect(snapshot.checks.database.latencyMs).toBeGreaterThanOrEqual(0);
    expect(snapshot.checks.mqtt.status).toBe('disabled');
    expect(snapshot.database.status).toBe('ok'); // alias piatto
    expect(snapshot.mqtt.status).toBe('disabled');
    expect(snapshot.memory.rss).toBeGreaterThan(0);
    expect(snapshot.memory.heapUsed).toBeGreaterThan(0);
    expect(typeof snapshot.memory.rssMb).toBe('number');
    expect(snapshot.uptime).toBeGreaterThanOrEqual(4.9);
    expect(snapshot.version).toMatch(/\d+\.\d+\.\d+/);
  });

  test('healthSnapshot: DB in errore => degraded con error esposto', async () => {
    const query = jest.fn().mockRejectedValue(new Error('connection refused'));

    const snapshot = await healthSnapshot({
      sequelize: { query },
      mqttClient: { connected: true },
    });

    expect(snapshot.status).toBe('degraded');
    expect(snapshot.checks.database.status).toBe('error');
    expect(snapshot.checks.database.error).toBe('connection refused');
    expect(snapshot.checks.mqtt.status).toBe('connected');
  });

  test('healthSnapshot: MQTT disconnesso degrada ma non lancia', async () => {
    const snapshot = await healthSnapshot({
      sequelize: { query: jest.fn().mockResolvedValue([]) },
      mqttClient: { connected: false },
    });

    expect(snapshot.status).toBe('degraded');
    expect(snapshot.checks.database.status).toBe('ok');
    expect(snapshot.checks.mqtt.status).toBe('disconnected');
  });

  test('healthSnapshot: query appesa => timeout DB, status error/degraded', async () => {
    const never = new Promise(() => {});
    const snapshot = await healthSnapshot({
      sequelize: { query: () => never },
      mqttClient: null,
      timeoutMs: 25,
    });

    expect(snapshot.status).toBe('degraded');
    expect(snapshot.checks.database.status).toBe('error');
    expect(snapshot.checks.database.error).toMatch(/timed out/i);
  });
});

describe('logger', () => {
  test('mantiene l API storica e non crea file in NODE_ENV=test', () => {
    const { logger: namedLogger, loggerMqtt, loggerConfig } = require('../src/utils/logger');

    expect(namedLogger).toBe(logger);
    expect(logger.logger).toBe(logger);
    expect(typeof logger.info).toBe('function');
    expect(typeof logger.warn).toBe('function');
    expect(typeof logger.error).toBe('function');
    expect(typeof loggerMqtt.info).toBe('function');
    expect(loggerConfig.toFiles).toBe(false);
    expect(loggerConfig.isTest).toBe(true);

    const fileTransports = logger.transports.filter((transport) => {
      const name = transport && transport.constructor && transport.constructor.name;
      return (name && name.includes('DailyRotate')) || Boolean(transport && transport.dirname);
    });
    expect(fileTransports).toHaveLength(0);
  });

  test('redige ricorsivamente token/segreti nel meta (anche annidati)', async () => {
    const chunks = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        chunks.push(chunk.toString());
        callback();
      },
    });
    const transport = new winston.transports.Stream({
      stream,
      format: winston.format.json(),
    });

    const previousSilent = logger.silent;
    logger.silent = false;
    logger.add(transport);

    try {
      logger.info('login attempt', {
        user: {
          password: 'plain-password',
          token: 'plain-token',
          profile: { apiKey: 'plain-api-key', safe: 'ok' },
        },
        authorization: 'Bearer plain-authorization',
        cookie: 'sid=plain-cookie',
        refreshToken: 'plain-refresh',
        secret: 'plain-secret',
        nested: { safe: 'visible', tokenCount: 3 },
      });

      await new Promise((resolve) => setTimeout(resolve, 50));
    } finally {
      logger.remove(transport);
      logger.silent = previousSilent;
      stream.end();
    }

    const entry = chunks
      .join('')
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => JSON.parse(line))
      .find((line) => line.message === 'login attempt');

    expect(entry).toBeDefined();
    expect(entry.authorization).toBe('[REDACTED]');
    expect(entry.cookie).toBe('[REDACTED]');
    expect(entry.refreshToken).toBe('[REDACTED]');
    expect(entry.secret).toBe('[REDACTED]');
    expect(entry.user.password).toBe('[REDACTED]');
    expect(entry.user.token).toBe('[REDACTED]');
    expect(entry.user.profile.apiKey).toBe('[REDACTED]');
    expect(entry.user.profile.safe).toBe('ok');
    expect(entry.nested.safe).toBe('visible');
    expect(entry.nested.tokenCount).toBe(3);
  });
});
