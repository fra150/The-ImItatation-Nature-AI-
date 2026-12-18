// src/services/healthService.js
//
// Health check senza dipendenze esterne (niente Sentry/OTel): pensato per
// `/health/live` e `/health/ready`.
//
// Contratto:
//   liveness()  -> sempre `{ status: 'ok', ... }` se il processo è vivo.
//   healthSnapshot({ sequelize, mqttClient, mqttStatus, startedAt })
//               -> snapshot con DB (`SELECT 1`, timeout ~2s), MQTT, memoria,
//                  uptime e versione. Non lancia MAI: un check rotto diventa
//                  `status: 'error'` / `degraded`, non un 500 non gestito.
'use strict';

let pkg = {};
try {
  // La versione esposta dagli endpoint deve restare allineata a package.json.
  pkg = require('../../package.json');
} catch (_) {
  pkg = {};
}

const DEFAULT_DB_TIMEOUT_MS = 2000;
const SERVICE_NAME = pkg.name || 'the-imitatation-nature-ai';
const VERSION = pkg.version || 'unknown';

function nowIso() {
  return new Date().toISOString();
}

function round(value, decimals = 2) {
  const factor = 10 ** decimals;
  return Math.round(Number(value) * factor) / factor;
}

function bytesToMb(bytes) {
  return round(Number(bytes) / (1024 * 1024), 2);
}

function errorMessage(error) {
  if (!error) return 'unknown error';
  if (typeof error === 'string') return error;
  return error.message || String(error);
}

function startTimer() {
  if (typeof process.hrtime.bigint === 'function') return process.hrtime.bigint();
  return process.hrtime();
}

function elapsedMs(startedAt) {
  if (typeof startedAt === 'bigint') {
    return round(Number(process.hrtime.bigint() - startedAt) / 1e6, 2);
  }
  const [seconds, nanoseconds] = process.hrtime(startedAt);
  return round(seconds * 1000 + nanoseconds / 1e6, 2);
}

function normalizeTimeout(value) {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_DB_TIMEOUT_MS;
}

function withTimeout(promise, timeoutMs, message) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) return promise;

  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(message)), timeoutMs);
    // Non tenere vivo il processo solo per il timer del probe.
    if (timer && typeof timer.unref === 'function') timer.unref();
  });

  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function normalizeStartedAt(value) {
  if (value === undefined || value === null || value === '') return null;
  let millis;
  if (value instanceof Date) {
    millis = value.getTime();
  } else if (typeof value === 'number') {
    millis = value;
  } else {
    millis = Date.parse(String(value));
  }
  return Number.isFinite(millis) ? new Date(millis) : null;
}

function currentUptimeSeconds(startedAt) {
  if (startedAt) {
    return Math.max(0, round((Date.now() - startedAt.getTime()) / 1000, 3));
  }
  return round(process.uptime(), 3);
}

function memorySnapshot() {
  try {
    const usage = process.memoryUsage();
    return {
      rss: usage.rss,
      heapTotal: usage.heapTotal,
      heapUsed: usage.heapUsed,
      external: usage.external,
      rssMb: bytesToMb(usage.rss),
      heapTotalMb: bytesToMb(usage.heapTotal),
      heapUsedMb: bytesToMb(usage.heapUsed),
    };
  } catch (error) {
    return {
      rss: 0,
      heapTotal: 0,
      heapUsed: 0,
      external: 0,
      rssMb: 0,
      heapTotalMb: 0,
      heapUsedMb: 0,
      error: errorMessage(error),
    };
  }
}

// `sequelize` è iniettato: i test possono passare un fake, l'app passa
// l'istanza reale. Unico requisito: un metodo `query(sql)`.
async function checkDatabase(sequelize, timeoutMs = DEFAULT_DB_TIMEOUT_MS) {
  const startedAt = startTimer();

  if (!sequelize || typeof sequelize.query !== 'function') {
    return {
      status: 'error',
      latencyMs: elapsedMs(startedAt),
      error: 'database client not configured',
    };
  }

  try {
    const queryPromise = Promise.resolve().then(() => sequelize.query('SELECT 1'));
    await withTimeout(
      queryPromise,
      timeoutMs,
      `database check timed out after ${timeoutMs}ms`,
    );
    return { status: 'ok', latencyMs: elapsedMs(startedAt) };
  } catch (error) {
    return {
      status: 'error',
      latencyMs: elapsedMs(startedAt),
      error: errorMessage(error),
    };
  }
}

// null/undefined = feature non configurata, NON un guasto: l'app deve restare
// `ok` in demo/dev senza broker MQTT.
function checkMqtt(mqttClient, mqttStatus) {
  try {
    // Socket connesso e sottoscrizioni confermate sono due fasi distinte.
    // Il gateway conosce anche i tentativi falliti prima di creare il client.
    if (mqttStatus?.configured) {
      if (!mqttStatus.connected) return { status: 'disconnected' };
      return { status: 'connected', subscribed: mqttStatus.subscribed === true };
    }
    if (mqttClient == null) return { status: 'disabled' };
    return { status: mqttClient.connected === true ? 'connected' : 'disconnected' };
  } catch (_) {
    return { status: 'disconnected' };
  }
}

async function liveness() {
  try {
    return {
      status: 'ok',
      service: SERVICE_NAME,
      version: VERSION,
      timestamp: nowIso(),
      uptime: round(process.uptime(), 3),
      pid: process.pid,
    };
  } catch (error) {
    // Liveness non deve mai fallire: se manca perfino process.uptime(),
    // rispondiamo comunque "vivo".
    return {
      status: 'ok',
      service: SERVICE_NAME,
      version: VERSION,
      timestamp: nowIso(),
      uptime: 0,
      pid: null,
      error: errorMessage(error),
    };
  }
}

async function healthSnapshot(options) {
  try {
    const opts = options && typeof options === 'object' ? options : {};
    const dbTimeoutMs = normalizeTimeout(opts.timeoutMs);
    const started = normalizeStartedAt(opts.startedAt);

    const database = await checkDatabase(opts.sequelize, dbTimeoutMs);
    const mqtt = checkMqtt(opts.mqttClient, opts.mqttStatus);

    // Il DB è obbligatorio; MQTT assente è una degradazione voluta
    // (feature opzionale). Un client presente ma disconnesso degrada.
    const mqttReady = mqtt.status !== 'disconnected' && mqtt.subscribed !== false;
    const status = database.status === 'ok' && mqttReady ? 'ok' : 'degraded';

    return {
      status,
      service: SERVICE_NAME,
      version: VERSION,
      timestamp: nowIso(),
      uptime: currentUptimeSeconds(started),
      startedAt: started ? started.toISOString() : null,
      memory: memorySnapshot(),
      // Forma canonica per i probe/orchestratori.
      checks: { database, mqtt },
      // Alias piatti comodi per console operative e test; stessa informazione.
      database,
      mqtt,
    };
  } catch (error) {
    const message = errorMessage(error);
    const database = { status: 'error', latencyMs: 0, error: message };
    const mqtt = { status: 'disabled' };
    return {
      status: 'degraded',
      service: SERVICE_NAME,
      version: VERSION,
      timestamp: nowIso(),
      uptime: 0,
      startedAt: null,
      memory: memorySnapshot(),
      checks: { database, mqtt },
      database,
      mqtt,
    };
  }
}

module.exports = {
  liveness,
  healthSnapshot,
  checkDatabase,
  checkMqtt,
  DEFAULT_DB_TIMEOUT_MS,
  SERVICE_NAME,
  VERSION,
};
