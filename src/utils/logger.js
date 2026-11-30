// src/utils/logger.js
//
// Logger centrale dell'applicazione (Winston).
//
// L'API pubblica storica è invariata:
//   const logger = require('../utils/logger');
//   const { logger, loggerMqtt } = require('../utils/logger');
//   logger.info('...'), logger.warn('...'), logger.error('...')
//
// Variabili d'ambiente:
//   LOG_LEVEL     livello minimo (default: info)
//   LOG_DIR       directory dei file di log (default: logs)
//   LOG_TO_FILES  true/false (default: true; MAI file con NODE_ENV=test)
//   LOG_SILENT    true/false (default: false; utile nei test)
//
// In produzione i log sono JSON (timestamp ISO); in development/test sono
// leggibili a riga singola. Le chiavi sensibili vengono redatte in modo
// ricorsivo, anche dentro il meta e i child logger.
'use strict';

const fs = require('fs');
const path = require('path');
const util = require('util');
const winston = require('winston');

// Symbol condivisi da Winston (evitiamo una dipendenza diretta da triple-beam).
const SPLAT = Symbol.for('splat');

const REDACTED = '[REDACTED]';
const IS_PRODUCTION = process.env.NODE_ENV === 'production';
const IS_TEST = process.env.NODE_ENV === 'test';

const ENV_DEFAULTS = Object.freeze({
  LOG_LEVEL: 'info',
  LOG_DIR: 'logs',
  LOG_TO_FILES: true,
  LOG_SILENT: false,
});

function envFlag(name, defaultValue) {
  const raw = process.env[name];
  if (raw === undefined || raw === null || String(raw).trim() === '') return defaultValue;
  return !['false', '0', 'no', 'off'].includes(String(raw).trim().toLowerCase());
}

function resolveLevel() {
  const raw = String(process.env.LOG_LEVEL || ENV_DEFAULTS.LOG_LEVEL).trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(winston.config.npm.levels, raw) ? raw : 'info';
}

const LOG_LEVEL = resolveLevel();
const LOG_SILENT = envFlag('LOG_SILENT', ENV_DEFAULTS.LOG_SILENT);
// In test non si scrivono MAI file: evita handle aperti, rumore e race tra suite.
const LOG_TO_FILES = envFlag('LOG_TO_FILES', ENV_DEFAULTS.LOG_TO_FILES) && !IS_TEST;
const LOG_DIR = path.resolve(
  process.cwd(),
  String(process.env.LOG_DIR || ENV_DEFAULTS.LOG_DIR).trim() || ENV_DEFAULTS.LOG_DIR,
);

// ---------------------------------------------------------------------------
// Redazione ricorsiva
// ---------------------------------------------------------------------------
// Il match è sul nome normalizzato della chiave (case-insensitive, senza
// separatori) e copre le varianti più comuni: access_token, refresh-token,
// x-api-key, set-cookie, clientSecret, userPassword, ...
const SENSITIVE_KEY_PATTERN = /(authorization|cookie|password|passwd|token|secret|secretkey|privatekey|apikey|pwd)$/;

function normalizeKey(key) {
  return String(key).toLowerCase().replace(/[^a-z0-9]/g, '');
}

function isSensitiveKey(key) {
  const normalized = normalizeKey(key);
  return normalized.length > 0 && SENSITIVE_KEY_PATTERN.test(normalized);
}

function serializeError(error, seen, depth) {
  const safe = {
    name: error.name || 'Error',
    message: error.message || String(error),
  };
  if (error.stack) safe.stack = error.stack;
  if (error.code !== undefined) safe.code = error.code;
  if (error.cause !== undefined) safe.cause = redactSensitive(error.cause, seen, depth + 1);

  for (const key of Object.keys(error)) {
    if (Object.prototype.hasOwnProperty.call(safe, key)) continue;
    safe[key] = isSensitiveKey(key) ? REDACTED : redactSensitive(error[key], seen, depth + 1);
  }
  return safe;
}

function redactSensitive(value, seen = new WeakMap(), depth = 0) {
  if (value === null || typeof value !== 'object') return value;
  if (value instanceof Date || Buffer.isBuffer(value)) return value;
  if (depth > 10) return '[MaxDepth]';
  if (seen.has(value)) return '[Circular]';

  try {
    if (value instanceof Error) {
      const safe = serializeError(value, seen, depth);
      seen.set(value, safe);
      return safe;
    }

    if (Array.isArray(value)) {
      const copy = [];
      seen.set(value, copy);
      for (let i = 0; i < value.length; i += 1) {
        copy[i] = redactSensitive(value[i], seen, depth + 1);
      }
      return copy;
    }

    const copy = {};
    seen.set(value, copy);
    for (const key of Object.keys(value)) {
      let child;
      try {
        child = value[key];
      } catch (_) {
        child = '[Unreadable]';
      }
      copy[key] = isSensitiveKey(key) ? REDACTED : redactSensitive(child, seen, depth + 1);
    }
    return copy;
  } catch (_) {
    // Un meta esotico non deve mai far fallire la scrittura di un log.
    return '[Unserializable]';
  }
}

// Formato Winston: redige sia le chiavi di primo livello, sia il meta annidato,
// sia gli argomenti extra (`logger.error('msg', err)` -> info[SPLAT]).
const redactFormat = winston.format((info) => {
  try {
    for (const key of Object.keys(info)) {
      if (isSensitiveKey(key)) {
        info[key] = REDACTED;
      } else {
        info[key] = redactSensitive(info[key]);
      }
    }

    const splat = info[SPLAT];
    if (Array.isArray(splat)) {
      const serializedErrors = [];
      info[SPLAT] = splat.map((item) => {
        if (item instanceof Error) {
          const safeError = redactSensitive(item);
          serializedErrors.push(safeError);
          return safeError;
        }
        return redactSensitive(item);
      });

      // JSON.stringify ignora le chiavi Symbol: esponiamo gli Error come campo
      // normale così stack e message non vanno persi.
      if (serializedErrors.length === 1 && info.error === undefined) {
        info.error = serializedErrors[0];
      } else if (serializedErrors.length > 1) {
        info.errors = serializedErrors;
      }
    }

    return info;
  } catch (_) {
    return info;
  }
});

// ---------------------------------------------------------------------------
// Formati
// ---------------------------------------------------------------------------
function buildBaseFormat() {
  return winston.format.combine(
    winston.format.errors({ stack: true }),
    winston.format.timestamp({
      format: IS_PRODUCTION ? undefined : 'YYYY-MM-DD HH:mm:ss.SSS',
    }),
    redactFormat(),
  );
}

function makeTextFormat() {
  return winston.format.printf((info) => {
    const message =
      typeof info.message === 'string'
        ? info.message
        : util.inspect(info.message, { depth: 4, breakLength: Infinity });

    const meta = {};
    for (const key of Object.keys(info)) {
      if (key === 'timestamp' || key === 'level' || key === 'message' || key === 'stack') continue;
      meta[key] = info[key];
    }

    const parts = [
      `${info.timestamp || new Date().toISOString()} ${String(info.level || '').toUpperCase()} ${message}`,
    ];
    if (info.stack) parts.push(String(info.stack));
    if (Object.keys(meta).length > 0) {
      parts.push(util.inspect(meta, { depth: 4, breakLength: Infinity, compact: true }));
    }
    return parts.join(' ');
  });
}

function makeOutputFormat() {
  return IS_PRODUCTION ? winston.format.json() : makeTextFormat();
}

function makeConsoleTransport() {
  return new winston.transports.Console({
    level: LOG_LEVEL,
    format: makeOutputFormat(),
    handleExceptions: false,
    handleRejections: false,
  });
}

// Un errore di un transport viene ri-emesso dal logger: senza un listener
// `error` Node lo trasformerebbe in un'eccezione non gestita. Qui logghiamo su
// console (mai sul logger stesso, per evitare ricorsione) e l'app continua.
function installTransportErrorHandler(instance, label) {
  let reported = false;
  instance.on('error', (error) => {
    if (reported) return;
    reported = true;
    try {
      const message = error && error.message ? error.message : String(error);
      console.error(`[logger:${label}] transport error: ${message}. Logging continues.`);
    } catch (_) {
      // anche il fallback non deve mai far crashare il processo
    }
  });
  return instance;
}

// ---------------------------------------------------------------------------
// Logger principale
// ---------------------------------------------------------------------------
const logger = winston.createLogger({
  level: LOG_LEVEL,
  silent: LOG_SILENT,
  format: buildBaseFormat(),
  transports: LOG_SILENT ? [] : [makeConsoleTransport()],
  exitOnError: false,
});
installTransportErrorHandler(logger, 'main');

if (!LOG_SILENT && LOG_TO_FILES) {
  try {
    // `recursive` copre anche LOG_DIR annidate; se fallisce (permessi/path
    // invalido) restiamo sul solo transport console già attivo.
    fs.mkdirSync(LOG_DIR, { recursive: true });

    // Richiesto solo quando i file sono davvero abilitati.
    const DailyRotateFile = require('winston-daily-rotate-file');
    const fileOptions = {
      dirname: LOG_DIR,
      datePattern: 'YYYY-MM-DD',
      maxFiles: '30d',
      zippedArchive: true,
      format: makeOutputFormat(),
    };

    logger.add(
      new DailyRotateFile({
        ...fileOptions,
        filename: 'combined-%DATE%.log',
        level: LOG_LEVEL,
      }),
    );
    logger.add(
      new DailyRotateFile({
        ...fileOptions,
        filename: 'error-%DATE%.log',
        level: 'error',
      }),
    );
  } catch (error) {
    try {
      console.error(`[logger] file logging disabled: ${error.message}`);
    } catch (_) {
      // no-op: il logger console resta disponibile
    }
  }
}

// ---------------------------------------------------------------------------
// Logger MQTT (API storica: solo console, stessa redazione/formattazione)
// ---------------------------------------------------------------------------
const loggerMqtt = winston.createLogger({
  level: LOG_LEVEL,
  silent: LOG_SILENT,
  format: buildBaseFormat(),
  transports: LOG_SILENT ? [] : [makeConsoleTransport()],
  exitOnError: false,
});
installTransportErrorHandler(loggerMqtt, 'mqtt');

// ---------------------------------------------------------------------------
// Gestione errori di processo
// ---------------------------------------------------------------------------
// - unhandledRejection: SOLO log, in ogni ambiente. In test non deve terminare
//   Jest; in produzione la scelta (restart, alert, drain) spetta al process
//   manager / health probe.
// - uncaughtException: log sempre; exit(1) SOLO in produzione. In dev/test
//   lasciamo che il runner/lo sviluppatore vedano l'errore senza uccidere il
//   processo a metà suite.
// Il flag su global evita di registrare handler duplicati quando Jest isola i
// moduli ma condivide il processo tra file di test.
const PROCESS_HANDLERS_FLAG = Symbol.for('the-imitation-nature-ai.logger.processHandlers');

if (!global[PROCESS_HANDLERS_FLAG]) {
  global[PROCESS_HANDLERS_FLAG] = true;

  process.on('uncaughtException', (error) => {
    const err = error instanceof Error ? error : new Error(String(error));
    try {
      logger.error(`Uncaught Exception: ${err.message}`, { stack: err.stack });
    } catch (_) {
      try {
        console.error(`[logger] Uncaught Exception: ${err.message}`);
      } catch (__) {
        // no-op
      }
    }

    if (IS_PRODUCTION) {
      // Solo qui usciamo: il process manager (PM2/K8s/systemd) riavvia.
      process.exit(1);
    }
  });

  process.on('unhandledRejection', (reason) => {
    const err = reason instanceof Error ? reason : new Error(String(reason));
    try {
      logger.error(`Unhandled Rejection: ${err.message}`, { stack: err.stack });
    } catch (_) {
      try {
        console.error(`[logger] Unhandled Rejection: ${err.message}`);
      } catch (__) {
        // no-op
      }
    }
    // Nessun process.exit(): vedi commento sopra.
  });
}

// ---------------------------------------------------------------------------
// Export compatibile
// ---------------------------------------------------------------------------
module.exports = logger;
module.exports.logger = logger;
module.exports.loggerMqtt = loggerMqtt;

// Helper esportati per test e per chi vuole redigere payload arbitrari prima
// di loggarli (non fanno parte dell'API storica, ma non la alterano).
module.exports.redactSensitive = redactSensitive;
module.exports.isSensitiveKey = isSensitiveKey;
module.exports.REDACTED = REDACTED;
module.exports.loggerConfig = Object.freeze({
  level: LOG_LEVEL,
  dir: LOG_DIR,
  toFiles: LOG_TO_FILES,
  silent: LOG_SILENT,
  isProduction: IS_PRODUCTION,
  isTest: IS_TEST,
});
