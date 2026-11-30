// src/middleware/requestContext.js
//
// Correlazione delle richieste HTTP:
//   - assegna un request id (riusa X-Request-Id solo se sicuro/valido);
//   - espone `req.id`, `req.requestId`, `req.log` (child logger con requestId);
//   - restituisce l'id al client nell'header `X-Request-Id`;
//   - `accessLog()` scrive una riga strutturata a fine risposta.
//
// Nessun servizio esterno: tutto si appoggia al logger Winston locale.
'use strict';

const crypto = require('crypto');
const logger = require('../utils/logger');

const REQUEST_ID_HEADER = 'X-Request-Id';
// Accetta UUID, id di correlazione di gateway/proxy e id custom, ma niente
// spazi, newline, slash o payload arbitrari che finirebbero nei log.
const REQUEST_ID_PATTERN = /^[A-Za-z0-9._-]{8,128}$/;
const MAX_PATH_LENGTH = 512;
const MAX_USER_AGENT_LENGTH = 512;
const MAX_IP_LENGTH = 64;

function readHeader(req, name) {
  if (!req) return undefined;
  if (typeof req.get === 'function') {
    try {
      const value = req.get(name);
      if (value !== undefined && value !== null) return value;
    } catch (_) {
      // fallback su req.headers
    }
  }
  if (req.headers) {
    const wanted = String(name).toLowerCase();
    if (req.headers[wanted] !== undefined) return req.headers[wanted];
    // I fake req dei test possono usare la forma canonica "X-Request-Id".
    for (const key of Object.keys(req.headers)) {
      if (key.toLowerCase() === wanted) return req.headers[key];
    }
  }
  return undefined;
}

function incomingRequestId(req) {
  let value = readHeader(req, 'x-request-id');
  if (Array.isArray(value)) value = value[0];
  if (typeof value !== 'string') return null;
  const candidate = value.trim();
  return REQUEST_ID_PATTERN.test(candidate) ? candidate : null;
}

function generateRequestId() {
  try {
    if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  } catch (_) {
    // Node senza randomUUID: usa il fallback crittografico.
  }
  return crypto.randomBytes(16).toString('hex');
}

function buildRequestLogger(requestIdValue) {
  try {
    if (logger && typeof logger.child === 'function') {
      const child = logger.child({ requestId: requestIdValue });
      if (child && typeof child.info === 'function') return child;
    }
  } catch (_) {
    // logger.child può non esistere/mockato: meglio il logger base che crash.
  }
  return logger;
}

function getRequestId(req) {
  if (!req) return null;
  return req.id || req.requestId || null;
}

function requestId() {
  return function requestIdMiddleware(req, res, next) {
    const id = incomingRequestId(req) || generateRequestId();

    req.id = id;
    req.requestId = id;
    req.log = buildRequestLogger(id);

    if (res && typeof res.setHeader === 'function') {
      try {
        res.setHeader(REQUEST_ID_HEADER, id);
      } catch (_) {
        // Header già inviati (middleware montato tardi): non è fatale.
      }
    }

    if (typeof next === 'function') next();
  };
}

// Il path nei log non deve contenere query string: può includere token,
// email, coordinate o altri dati sensibili. Meglio perdere il dettaglio query
// che finire in un file di log.
function sanitizedPath(req) {
  let raw = '';
  try {
    raw = (req && (req.originalUrl || req.url)) || '';
  } catch (_) {
    raw = '';
  }
  if (typeof raw !== 'string') raw = '';
  const pathOnly = raw.split('?')[0].split('#')[0] || '/';
  return pathOnly.slice(0, MAX_PATH_LENGTH);
}

function clientIp(req) {
  try {
    const value =
      (req && req.ip) ||
      (req && req.socket && req.socket.remoteAddress) ||
      (req && req.connection && req.connection.remoteAddress) ||
      null;
    return value ? String(value).slice(0, MAX_IP_LENGTH) : null;
  } catch (_) {
    return null;
  }
}

function clientUserAgent(req) {
  let value = readHeader(req, 'user-agent');
  if (Array.isArray(value)) value = value[0];
  return typeof value === 'string' ? value.slice(0, MAX_USER_AGENT_LENGTH) : null;
}

function resolveUserId(req) {
  if (!req) return null;
  if (req.userId !== undefined && req.userId !== null) return req.userId;
  if (req.user && typeof req.user === 'object') {
    if (req.user.id !== undefined && req.user.id !== null) return req.user.id;
    if (req.user.userId !== undefined && req.user.userId !== null) return req.user.userId;
  }
  return null;
}

function isHealthPath(path) {
  if (typeof path !== 'string') return false;
  return (
    path === '/health' ||
    path.startsWith('/health/') ||
    path === '/healthz' ||
    path === '/livez' ||
    path === '/readyz'
  );
}

// `options.skipHealth` (default true) evita di riempire i log con i probe
// Kubernetes/Brainverse ogni pochi secondi. `options.logger` permette di
// iniettare un logger nei test; normalmente si usa `req.log`.
function accessLog(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const skipHealth = opts.skipHealth !== false;
  const injectedLogger = opts.logger || null;

  return function accessLogMiddleware(req, res, next) {
    const hasHighResolutionClock = typeof process.hrtime.bigint === 'function';
    const startedAt = hasHighResolutionClock ? process.hrtime.bigint() : null;
    const startedAtMs = Date.now();
    let finished = false;

    const writeLog = () => {
      if (finished) return;
      finished = true;

      const path = sanitizedPath(req);
      if (skipHealth && isHealthPath(path)) return;

      const status = Number(res && res.statusCode) || 0;
      const elapsed = hasHighResolutionClock
        ? Number(process.hrtime.bigint() - startedAt) / 1e6
        : Date.now() - startedAtMs;
      const durationMs = Math.round(elapsed * 10) / 10;

      const meta = {
        requestId: getRequestId(req) || incomingRequestId(req),
        method: (req && req.method) || null,
        path,
        status,
        durationMs,
        ip: clientIp(req),
        userAgent: clientUserAgent(req),
        userId: resolveUserId(req),
      };

      const level = status >= 500 ? 'error' : status >= 400 ? 'warn' : 'info';
      const message = `${meta.method || '-'} ${meta.path} ${status} ${durationMs}ms`;
      const target = injectedLogger || (req && req.log) || logger;

      try {
        if (target && typeof target[level] === 'function') {
          target[level](message, meta);
        } else if (logger && typeof logger[level] === 'function') {
          logger[level](message, meta);
        }
      } catch (error) {
        // Un errore del logger non deve rompere la risposta già inviata.
        try {
          console.error(`[accessLog] failed to write log: ${error.message}`);
        } catch (_) {
          // no-op
        }
      }
    };

    if (res && typeof res.on === 'function') res.on('finish', writeLog);
    if (typeof next === 'function') next();
  };
}

module.exports = {
  requestId,
  accessLog,
  getRequestId,
  REQUEST_ID_HEADER,
  REQUEST_ID_PATTERN,
};
