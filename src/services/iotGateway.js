// src/services/iotGateway.js
//
// Gateway IoT/droni su MQTT — il punto unico dove i dispositivi fisici parlano
// col "Bot Padre". Il broker è il bus: droni e sensori PUBBLICANO telemetria,
// il backend la SOTTOSCRIVE, aggiorna il DB ed emette gli eventi Socket.io
// (riusa il real-time già pronto); per i comandi il backend PUBBLICA sui topic
// dei droni.
//
// Scelte per "scrivere bene":
//  - Trasporto INIETTATO: init(client) riceve un client MQTT (o un fake nei
//    test) → tutta la logica è testabile SENZA un broker reale.
//  - Handler PURI (handle*): parsano e aggiornano il DB + emettono, senza
//    dipendere dal trasporto → unit-test diretti.
//  - Degradazione con grazia: senza client, i publish sono no-op che ritornano
//    false (come il resto del progetto).
const crypto = require('node:crypto');
const { normalizeReading } = require('./deviceReadings');
const logger = require('../utils/logger');
const realtime = require('./realtimeService');
const metrics = require('./metricsService');
const fireWorkflow = require('./fireWorkflowService');
const { Drone, DroneData, Sensor, FireEvent } = require('../models');

// Soglie di rilevamento incendio da telemetria sensore (override via env).
const FIRE_TEMP_THRESHOLD = Number(process.env.FIRE_TEMP_THRESHOLD || 60); // °C
const FIRE_SMOKE_THRESHOLD = Number(process.env.FIRE_SMOKE_THRESHOLD || 70); // %/ppm-normalizzato

// --- Salute della connessione (WiFi/radio) ----------------------------------
// Un drone è considerato OFFLINE se non manda telemetria/stato per più di
// questo timeout (watchdog lato backend: funziona indipendentemente dal
// broker/LWT, e non richiede che il drone "annunci" la propria disconnessione
// — utile perché un link radio spesso cade senza un ultimo messaggio pulito).
const DRONE_OFFLINE_TIMEOUT_MS = Number(process.env.DRONE_OFFLINE_TIMEOUT_MS || 30_000);
const OFFLINE_WATCHDOG_INTERVAL_MS = Number(process.env.OFFLINE_WATCHDOG_INTERVAL_MS || 10_000);
// Segnale debole: RSSI in dBm (più vicino a 0 = meglio) e/o qualità link 0–100%.
const WEAK_SIGNAL_RSSI_DBM = Number(process.env.WEAK_SIGNAL_RSSI_DBM || -80);
const WEAK_SIGNAL_LINK_QUALITY = Number(process.env.WEAK_SIGNAL_LINK_QUALITY || 30);

// --- Affidabilità comandi ---------------------------------------------------
// Ogni comando riceve un commandId stabile, viene tracciato finché il drone
// non manda ACK (drones/{id}/ack) o scade il timeout; i timeout ritentano la
// pubblicazione con lo stesso commandId (idempotenza lato dispositivo). Senza
// broker i comandi restano in un outbox in memoria limitato e vengono inviati
// alla prima sottoscrizione riuscita. Configurabile via env o opzioni.
function envInteger(name, fallback, min = 0) {
  const parsed = Number(process.env[name]);
  return Number.isInteger(parsed) && parsed >= min ? parsed : fallback;
}

const COMMAND_ACK_TIMEOUT_MS = envInteger('IOT_COMMAND_ACK_TIMEOUT_MS', 5000, 1);
const COMMAND_MAX_RETRIES = envInteger('IOT_COMMAND_MAX_RETRIES', 2, 0);
const COMMAND_DEDUPE_TTL_MS = envInteger('IOT_COMMAND_DEDUPE_TTL_MS', 10 * 60 * 1000, 1);
const COMMAND_OUTBOX_LIMIT = envInteger('IOT_COMMAND_OUTBOX_LIMIT', 100, 1);
const COMMAND_HISTORY_LIMIT = envInteger('IOT_COMMAND_HISTORY_LIMIT', 1000, 1);
const OUTBOX_ENABLED_DEFAULT = String(process.env.IOT_OUTBOX_ENABLED || 'true').toLowerCase() !== 'false';
const pendingCommands = new Map();
const commandHistory = new Map();
const commandOutbox = [];

function commandTypeLabel(type) {
  const value = typeof type === 'string' ? type.trim().toLowerCase() : '';
  return /^[a-z0-9_-]{1,40}$/.test(value) ? value : 'other';
}

function cloneCommandState(record) {
  if (!record) return null;
  return {
    commandId: record.commandId,
    droneId: record.droneId,
    type: record.type,
    status: record.status,
    attempts: record.attempts,
    retries: record.retries,
    published: Boolean(record.published),
    createdAt: record.createdAt,
    publishedAt: record.publishedAt || null,
    ackedAt: record.ackedAt || null,
    result: record.result || null,
  };
}

function rememberCommand(record) {
  commandHistory.set(record.commandId, record);
  if (commandHistory.size > COMMAND_HISTORY_LIMIT) {
    const oldest = commandHistory.keys().next().value;
    if (oldest !== undefined) commandHistory.delete(oldest);
  }
}

function pruneCommandHistory(now = Date.now()) {
  for (const [commandId, record] of commandHistory) {
    if (now - record.createdAt > COMMAND_DEDUPE_TTL_MS) commandHistory.delete(commandId);
  }
}

function clearRecordTimer(record) {
  if (record && record.timer) {
    clearTimeout(record.timer);
    record.timer = null;
  }
}

function commandOptions(options = {}) {
  const opts = options && typeof options === 'object' ? options : {};
  const ackTimeoutMs = Number.isInteger(Number(opts.ackTimeoutMs)) && Number(opts.ackTimeoutMs) > 0
    ? Number(opts.ackTimeoutMs)
    : COMMAND_ACK_TIMEOUT_MS;
  const maxRetries = Number.isInteger(Number(opts.maxRetries)) && Number(opts.maxRetries) >= 0
    ? Number(opts.maxRetries)
    : COMMAND_MAX_RETRIES;
  const queueOffline = opts.queueOffline === undefined ? OUTBOX_ENABLED_DEFAULT : Boolean(opts.queueOffline);
  const commandId = typeof opts.commandId === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(opts.commandId)
    ? opts.commandId
    : null;
  return { ackTimeoutMs, maxRetries, queueOffline, commandId };
}

// ---------------------------------------------------------------------------
// Schema dei topic — centralizzato qui così c'è UNA sola fonte di verità.
//   drones/{id}/telemetry  (drone -> backend)  GPS, batteria, quota, velocità
//   drones/{id}/status     (drone -> backend)  online/azione/stato
//   drones/{id}/ack        (drone -> backend)  esito di un comando
//   drones/{id}/commands   (backend -> drone)  goto / mission / takeoff / land …
//   sensors/{id}/telemetry (sensore -> backend) letture ambientali
// ---------------------------------------------------------------------------
const topics = {
  droneTelemetry: (id = '+') => `drones/${id}/telemetry`,
  droneStatus: (id = '+') => `drones/${id}/status`,
  droneAck: (id = '+') => `drones/${id}/ack`,
  droneCommands: (id) => `drones/${id}/commands`,
  sensorTelemetry: (id = '+') => `sensors/${id}/telemetry`,
};

// Estrae { domain, id, kind } da un topic a 3 segmenti; null se non riconosciuto.
function parseTopic(topic) {
  const parts = String(topic).split('/');
  if (parts.length !== 3) return null;
  const [domain, id, kind] = parts;
  if (domain !== 'drones' && domain !== 'sensors') return null;
  if (!id || id.length > 255 || Array.from(id).some(c => c < " " || c === "+" || c === "#")) return null;
  if (domain === 'sensors' && (!/^[1-9]\d*$/.test(id) || Number(id) > 2147483647)) return null;
  return { domain, id, kind };
}

let activeClient = null;
let detachClient = null;
let subscribed = false;
const sensorReadings = new Map();
const MAX_SENSOR_READINGS = 2048;

// Gli eventi MQTT non attendono il completamento dell'handler precedente.
// Accoda lettura e scrittura per dispositivo anche quando l'operazione
// precedente fallisce. fleetTransaction serializza le transazioni SQLite.
const pending = new Map();
async function inOrder(key, operation) {
  const previous = pending.get(key) || Promise.resolve();
  const current = previous.then(operation, operation);
  pending.set(key, current);
  try {
    return await current;
  } finally {
    if (pending.get(key) === current) pending.delete(key);
  }
}

function getSensorReading(id) {
  return sensorReadings.get(String(id)) || null;
}

function getConnectionStatus() {
  const connected = activeClient?.connected === true;
  return { configured: Boolean(activeClient || process.env.MQTT_BROKER_URL), connected, subscribed: connected && subscribed };
}
let offlineWatchdogTimer = null;

// Per i droni privi di identifier la chiave dello storico coincide con la PK.
// La UNIQUE su identifier da sola non rileva una collisione con questo fallback.
function droneKey(drone) {
  return drone.identifier || String(drone.id);
}

async function hasDroneKeyConflict(drone, transaction) {
  const key = droneKey(drone);
  if (!/^[1-9]\d{0,9}$/.test(key) || Number(key) > 2147483647) return false;
  const options = { attributes: ['id', 'identifier'], transaction };
  const other = drone.identifier
    ? await Drone.findByPk(Number(key), options)
    : await Drone.findOne({ ...options, where: { identifier: key } });
  return Boolean(other && other.id !== drone.id && droneKey(other) === key);
}

// Trova un drone dal riferimento del topic: prima per identifier, poi per PK
// numerica (così funziona sia "SKYDIO-01" sia "7").
async function findDrone(ref, transaction, byPk = false) {
  const options = transaction ? { transaction, lock: transaction.LOCK.UPDATE } : {};
  let drone = byPk ? null : await Drone.findOne({ ...options, where: { identifier: String(ref) } });
  if (!drone && /^\d+$/.test(String(ref)) && Number(ref) <= 2147483647) {
    drone = await Drone.findByPk(Number(ref), options);
  }
  if (drone && await hasDroneKeyConflict(drone, transaction)) {
    if (byPk) throw Object.assign(new Error('Ambiguous device identifier'), { code: 'DRONE_KEY_CONFLICT' });
    return null;
  }
  return drone;
}

const num = (v) => (Number.isFinite(v) ? v : undefined);

// --- Handler telemetria drone -> aggiorna snapshot live + emette ------------
async function handleDroneTelemetry(ref, data = {}, { byPk = false } = {}) {
  data = normalizeReading('drones', data);
  if (!data) return null;
  return inOrder(`drone:${ref}`, () => saveDroneTelemetry(ref, data, byPk));
}

async function saveDroneTelemetry(ref, data, byPk) {
  const drone = await fireWorkflow.fleetTransaction(async transaction => {
    const current = await findDrone(ref, transaction, byPk);
    if (!current) return null;
    // data contiene solo le misure già ammesse da normalizeReading.
    const { latitude, longitude, ...measures } = data;
    if (latitude !== undefined) current.location = { latitude, longitude };
    current.set(measures);
    current.lastSeenAt = new Date();
    current.online = true;
    current.changed('online', true);
    await current.save({ transaction });

    // Snapshot e storico devono essere confermati insieme, prima del broadcast.
    const { altitude, speed, batteryLevel, signalStrength, linkQuality } = data;
    if (latitude !== undefined && altitude !== undefined && speed !== undefined) {
      await DroneData.create({
        droneId: droneKey(current), latitude, longitude, altitude, speed,
        batteryLevel, signalStrength, linkQuality,
      }, { transaction });
    }
    return current;
  });
  if (!drone) {
    logger.warn(`IoT: telemetry from unknown or ambiguous drone "${ref}" ignored`);
    return null;
  }

  if (typeof data.batteryLevel === 'number' && data.batteryLevel < 20) {
    logger.warn(`IoT: drone ${drone.identifier || drone.id} battery low (${data.batteryLevel}%)`);
  }
  const weakSignal =
    (typeof data.signalStrength === 'number' && data.signalStrength < WEAK_SIGNAL_RSSI_DBM) ||
    (typeof data.linkQuality === 'number' && data.linkQuality < WEAK_SIGNAL_LINK_QUALITY);
  if (weakSignal) {
    logger.warn(
      `IoT: drone ${drone.identifier || drone.id} weak signal (RSSI ${data.signalStrength ?? '?'}dBm, quality ${data.linkQuality ?? '?'}%)`,
    );
    realtime.emit('drone:weak-signal', {
      droneId: drone.id,
      identifier: drone.identifier,
      signalStrength: drone.signalStrength,
      linkQuality: drone.linkQuality,
    });
  }
  realtime.emitDroneUpdate(drone);
  return drone;
}

// --- Handler stato drone (online/azione/status) -----------------------------
async function handleDroneStatus(ref, data = {}) {
  if (!data || typeof data !== 'object') return null;
  if (data.status !== undefined && !Drone.rawAttributes.status.values.includes(data.status)) return null;
  if (data.action !== undefined && !Drone.rawAttributes.action.values.includes(data.action)) return null;
  if (data.online !== undefined && typeof data.online !== 'boolean') return null;
  if (!data.status && !data.action && data.online === undefined) return null;
  return inOrder(`drone:${ref}`, () => saveDroneStatus(ref, data));
}

async function saveDroneStatus(ref, data) {
  const drone = await fireWorkflow.fleetTransaction(async transaction => {
    const current = await findDrone(ref, transaction);
    if (!current) return null;
    if (data.status) current.status = data.status;
    if (data.action) current.action = data.action;
    if (typeof data.online === 'boolean') {
      current.online = data.online;
      current.changed('online', true);
    }
    current.lastSeenAt = new Date();
    return current.save({ transaction });
  });
  if (!drone) {
    logger.warn(`IoT: status from unknown or ambiguous drone "${ref}" ignored`);
    return null;
  }
  realtime.emitDroneUpdate(drone);
  return drone;
}

// --- Watchdog "drone offline" -----------------------------------------------
// Un link radio/WiFi spesso cade senza un ultimo messaggio pulito (niente
// last-will da sottoscrivere), quindi il modo affidabile di rilevare un drone
// scomparso è lato backend: se non manda nulla da troppo tempo, lo dichiariamo
// offline noi. Funzione pura (no side effect sul trasporto) → testabile
// chiamandola direttamente, senza aspettare l'interval reale.
async function checkOfflineDrones(timeoutMs = DRONE_OFFLINE_TIMEOUT_MS) {
  const cutoff = new Date(Date.now() - timeoutMs);
  const stale = await Drone.findAll({ where: { online: true } });
  const wentOffline = [];
  for (const drone of stale) {
    if (!drone.lastSeenAt || drone.lastSeenAt > cutoff) continue;
    // Aggiornamento condizionale: una telemetria più recente vince sulla scansione.
    const [changed] = await Drone.update({ online: false }, {
      where: { id: drone.id, online: true, lastSeenAt: drone.lastSeenAt },
    });
    if (!changed) continue;
    drone.online = false;
    logger.warn(`IoT: drone ${drone.identifier || drone.id} went offline (no telemetry for >${timeoutMs}ms)`);
    realtime.emitDroneUpdate(drone);
    realtime.emit('drone:offline', { droneId: drone.id, identifier: drone.identifier, lastSeenAt: drone.lastSeenAt });
    wentOffline.push(drone.id);
  }
  return wentOffline;
}

// --- Handler ack comando ----------------------------------------------------
function resolvePendingCommand(drone, ref, data) {
  const { command, commandId } = data;
  if (commandId) {
    const byId = pendingCommands.get(commandId);
    if (byId && commandMatchesDrone(byId, drone, ref)) return byId;
    return null;
  }
  let match = null;
  for (const record of pendingCommands.values()) {
    if (record.type === command && commandMatchesDrone(record, drone, ref)) match = record;
  }
  return match;
}

function commandMatchesDrone(record, drone, ref) {
  const candidates = new Set([
    String(record.droneId),
    String(ref),
    drone ? String(drone.id) : '',
    drone ? String(droneKey(drone)) : '',
  ]);
  return candidates.has(String(record.droneId)) && (
    String(record.droneId) === String(ref) ||
    (drone && (String(record.droneId) === String(drone.id) || String(record.droneId) === String(droneKey(drone))))
  );
}

async function handleDroneAck(ref, data = {}) {
  const { command, result, ts, commandId } = data || {};
  const valid = value => typeof value === 'string' && value.trim() && value.length <= 255;
  if (!valid(command) || !valid(result) || (ts !== undefined && !Number.isFinite(ts))) return false;
  if (commandId !== undefined && (typeof commandId !== 'string' || !/^[A-Za-z0-9._:-]{1,128}$/.test(commandId))) return false;
  const drone = await findDrone(ref);
  if (!drone) return false;

  const pendingRecord = resolvePendingCommand(drone, ref, { command, commandId });
  if (pendingRecord) {
    clearRecordTimer(pendingRecord);
    pendingCommands.delete(pendingRecord.commandId);
    pendingRecord.status = 'acked';
    pendingRecord.ackedAt = Date.now();
    pendingRecord.result = result;
    const type = commandTypeLabel(pendingRecord.type);
    metrics.incrementCounter('nature_iot_commands_total', { type, result: 'acked' });
    metrics.incrementCounter('nature_iot_command_acks_total', { type });
    if (realtime && typeof realtime.emit === 'function') {
      // Evento dedicato solo quando l'ACK chiude un comando tracciato: gli ACK
      // non correlati mantengono l'evento storico drone:ack invariato.
      realtime.emit('drone:command-ack', {
        commandId: pendingRecord.commandId,
        droneId: pendingRecord.droneId,
        command,
        result,
        ts,
      });
    }
  }

  const event = { command, result, ts, droneId: ref };
  if (commandId) event.commandId = commandId;
  realtime.emit('drone:ack', event);
  return true;
}

// --- Handler telemetria sensore -> eventuale rilevamento incendio -----------
// Questo è il ponte IoT→incendio→drone: una lettura sopra soglia crea un
// FireEvent e fa partire il dispatch del drone, riusando fireWorkflowService.
async function handleSensorTelemetry(ref, data = {}, { monitorOnly = false } = {}) {
  data = normalizeReading('sensors', data);
  if (!data) return null;
  return inOrder(`sensor:${ref}`, () => recordSensorReading(ref, data, monitorOnly));
}

async function recordSensorReading(ref, data, monitorOnly) {
  const sensor = await Sensor.findByPk(ref);
  if (!sensor) {
    logger.warn(`IoT: telemetry from unknown sensor "${ref}" ignored`);
    return null;
  }
  const id = String(sensor.id);
  const receivedAt = new Date().toISOString();
  sensorReadings.delete(id);
  sensorReadings.set(id, Object.freeze({ data: Object.freeze({ ...data }), receivedAt }));
  if (sensorReadings.size > MAX_SENSOR_READINGS) sensorReadings.delete(sensorReadings.keys().next().value);
  realtime.emit('sensor:reading', { ...data, sensorId: sensor.id, type: sensor.type, receivedAt });
  if (monitorOnly || sensor.status !== 'active') return { sensor, fire: null };

  const hot = sensor.type === 'thermal' && num(data.temperature) > FIRE_TEMP_THRESHOLD;
  const smoky = num(data.smokeLevel) > FIRE_SMOKE_THRESHOLD;
  if (!hot && !smoky) return { sensor, fire: null };

  const loc = fireWorkflow.parseCoords(sensor.location);
  if (sensor.AreaId == null || !loc) {
    logger.warn(`IoT: missing area or invalid location for sensor ${sensor.id}`);
    return { sensor, fire: null };
  }
  // Anche dopo una riconnessione, le successive misure sopra soglia dello
  // stesso sensore aggiornano il monitor ma non duplicano un incendio aperto.
  const open = await FireEvent.findOne({
    attributes: ['id'],
    where: { areaId: sensor.AreaId, detectedBySensorId: sensor.id, status: fireWorkflow.ACTIVE_FIRE_STATUSES },
  });
  if (open) return { sensor, fire: null };
  logger.warn(`IoT: possible fire from sensor ${sensor.id} (${sensor.type})`);
  const result = await fireWorkflow.detectAndDispatch({
    areaId: sensor.AreaId,
    latitude: loc.latitude,
    longitude: loc.longitude,
    severity: hot && smoky ? 'high' : 'medium',
    detectedBySensorId: sensor.id,
    description: `Rilevato da sensore ${sensor.name || sensor.id}`,
  });
  return { sensor, fire: result };
}

// --- Routing dei messaggi in ingresso --------------------------------------
async function onMessage(topic, message, packet) {
  // Gli snapshot retained arrivano anche dopo una lunga disconnessione.
  if (packet?.retain || !message || message.length > 16384) return;
  const meta = parseTopic(topic);
  if (!meta) return;
  let data;
  try {
    data = JSON.parse(message.toString());
  } catch {
    logger.warn('IoT: invalid JSON');
    return;
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) return;
  if (meta.domain === 'drones') {
    if (meta.kind === 'telemetry') return handleDroneTelemetry(meta.id, data);
    if (meta.kind === 'status') return handleDroneStatus(meta.id, data);
    if (meta.kind === 'ack') return handleDroneAck(meta.id, data);
  } else if (meta.domain === 'sensors' && meta.kind === 'telemetry') {
    return handleSensorTelemetry(meta.id, data);
  }
}

// --- Comandi backend -> drone ----------------------------------------------
// `ref` può essere un'istanza Drone, un identifier o una PK.
function droneRefId(ref) {
  if (ref && typeof ref === 'object') return ref.identifier || ref.id;
  return ref;
}

function canPublish(client) {
  return Boolean(client && client.connected && !client.disconnecting && !client.disconnected);
}

function queueForOutbox(record, reason) {
  if (record.timer) clearRecordTimer(record);
  pendingCommands.delete(record.commandId);
  if (record.status === 'acked' || record.status === 'timeout') return false;
  record.status = 'queued';
  if (commandOutbox.length >= COMMAND_OUTBOX_LIMIT) {
    const dropped = commandOutbox.shift();
    if (dropped) {
      dropped.status = 'dropped';
      metrics.incrementCounter('nature_iot_commands_total', {
        type: commandTypeLabel(dropped.type),
        result: 'dropped',
      });
    }
  }
  commandOutbox.push(record);
  metrics.incrementCounter('nature_iot_commands_total', {
    type: commandTypeLabel(record.type),
    result: 'queued',
  });
  logger.warn(
    `IoT: command "${record.type}" for drone ${record.droneId} queued (${reason}; outbox=${commandOutbox.length})`,
  );
  return true;
}

function publishRecord(record, client, { isRetry = false } = {}) {
  if (!canPublish(client)) {
    queueForOutbox(record, 'broker unavailable');
    return false;
  }
  record.client = client;
  try {
    client.publish(record.topic, record.payload, { qos: 1 }, (error) => {
      if (error) {
        metrics.incrementCounter('nature_iot_command_publish_errors_total', {
          type: commandTypeLabel(record.type),
        });
        logger.warn(`IoT: MQTT publish failed for command ${record.commandId}`);
      }
    });
  } catch {
    metrics.incrementCounter('nature_iot_command_publish_errors_total', {
      type: commandTypeLabel(record.type),
    });
    if (isRetry) {
      queueForOutbox(record, 'publish rejected');
      return false;
    }
    queueForOutbox(record, 'publish rejected');
    return false;
  }

  record.attempts += 1;
  record.published = true;
  record.status = 'pending';
  record.publishedAt = Date.now();
  pendingCommands.set(record.commandId, record);
  metrics.incrementCounter('nature_iot_commands_total', {
    type: commandTypeLabel(record.type),
    result: isRetry ? 'retried' : 'published',
  });
  if (isRetry) {
    metrics.incrementCounter('nature_iot_command_retries_total', {
      type: commandTypeLabel(record.type),
    });
  }
  logger.info(`IoT: command "${record.type}" -> ${record.topic}${isRetry ? ' (retry)' : ''}`);
  scheduleCommandTimeout(record);
  return true;
}

function scheduleCommandTimeout(record) {
  clearRecordTimer(record);
  record.timer = setTimeout(() => {
    record.timer = null;
    onCommandTimeout(record);
  }, record.ackTimeoutMs);
  if (typeof record.timer.unref === 'function') record.timer.unref();
}

function onCommandTimeout(record) {
  if (pendingCommands.get(record.commandId) !== record || record.status !== 'pending') return;
  if (record.retries < record.maxRetries) {
    record.retries += 1;
    if (canPublish(record.client || activeClient)) {
      publishRecord(record, record.client || activeClient, { isRetry: true });
    } else {
      queueForOutbox(record, 'timeout without broker');
    }
    return;
  }
  clearRecordTimer(record);
  pendingCommands.delete(record.commandId);
  record.status = 'timeout';
  record.ackedAt = null;
  metrics.incrementCounter('nature_iot_commands_total', {
    type: commandTypeLabel(record.type),
    result: 'timeout',
  });
  logger.warn(`IoT: command "${record.type}" ${record.commandId} timed out after ${record.retries} retries`);
  if (realtime && typeof realtime.emit === 'function') {
    realtime.emit('drone:command-timeout', {
      commandId: record.commandId,
      droneId: record.droneId,
      type: record.type,
      retries: record.retries,
    });
  }
}

function flushOutbox(client) {
  if (!canPublish(client) || commandOutbox.length === 0) return 0;
  let published = 0;
  while (commandOutbox.length > 0) {
    const record = commandOutbox.shift();
    if (record.status !== 'queued') continue;
    if (publishRecord(record, client)) published += 1;
    else break;
  }
  return published;
}

function sendCommand(ref, command = {}, client = activeClient, options = {}) {
  const id = droneRefId(ref);
  const opts = commandOptions(options);
  pruneCommandHistory();
  const commandId = opts.commandId || (typeof command.commandId === 'string' &&
    /^[A-Za-z0-9._:-]{1,128}$/.test(command.commandId) ? command.commandId : null) ||
    crypto.randomUUID();
  const type = typeof command.type === 'string' && command.type.trim() ? command.type.trim() : 'unknown';

  const existing = commandHistory.get(commandId);
  if (existing) {
    metrics.incrementCounter('nature_iot_command_deduped_total', { type: commandTypeLabel(type) });
    return existing.status === 'pending' || existing.status === 'acked' ? true : Boolean(existing.published);
  }

  const payload = JSON.stringify({ ...command, type, commandId, ts: Date.now() });
  const record = {
    commandId,
    droneId: id,
    type,
    topic: topics.droneCommands(id),
    payload,
    status: 'created',
    attempts: 0,
    retries: 0,
    published: false,
    createdAt: Date.now(),
    publishedAt: null,
    ackedAt: null,
    result: null,
    ackTimeoutMs: opts.ackTimeoutMs,
    maxRetries: opts.maxRetries,
    client: null,
    timer: null,
  };

  if (!canPublish(client)) {
    if (opts.queueOffline) {
      rememberCommand(record);
      queueForOutbox(record, 'no broker');
    } else {
      record.status = 'failed';
      rememberCommand(record);
      metrics.incrementCounter('nature_iot_commands_total', {
        type: commandTypeLabel(type),
        result: 'failed',
      });
      logger.warn(`IoT: no broker — command "${type}" for drone ${id} not published`);
    }
    return false;
  }

  rememberCommand(record);
  const ok = publishRecord(record, client);
  return ok;
}

function sendMission(ref, waypoints, client = activeClient, options = {}) {
  if (!Array.isArray(waypoints) || waypoints.length === 0) {
    throw new Error('mission requires a non-empty waypoints array');
  }
  return sendCommand(ref, { type: 'mission', waypoints }, client, options);
}

function getCommandStatus(commandId) {
  return cloneCommandState(commandHistory.get(String(commandId)));
}

function getPendingCommands() {
  return [...pendingCommands.values()].map(cloneCommandState);
}

function getOutboxCommands() {
  return commandOutbox.map(cloneCommandState);
}

// Avvia il polling periodico che rileva i droni andati offline. `.unref()`
// evita che il timer tenga vivo il processo Node (o Jest) da solo.
function startOfflineWatchdog(intervalMs = OFFLINE_WATCHDOG_INTERVAL_MS) {
  stopOfflineWatchdog();
  offlineWatchdogTimer = setInterval(() => {
    checkOfflineDrones().catch((e) => logger.error(`IoT offline watchdog error: ${e.message}`));
  }, intervalMs);
  if (typeof offlineWatchdogTimer.unref === 'function') offlineWatchdogTimer.unref();
  return offlineWatchdogTimer;
}

function stopOfflineWatchdog() {
  if (offlineWatchdogTimer) {
    clearInterval(offlineWatchdogTimer);
    offlineWatchdogTimer = null;
  }
}

// --- Inizializzazione (chiamata da app.js con un client mqtt connesso) ------
// Il watchdog offline parte SEMPRE (è basato sul DB, non sul client MQTT);
// la sottoscrizione ai topic parte solo se c'è un client (altrimenti degraded).
function init(client) {
  if (client && client === activeClient) return;
  stop();
  activeClient = client || null;
  startOfflineWatchdog();
  if (!activeClient) return;

  // MQTT.js è configurato con resubscribe=false. Ogni sessione deve ottenere
  // un nuovo SUBACK. Una risposta tardiva non può riattivare una sessione chiusa.
  const subs = [topics.droneTelemetry(), topics.droneStatus(), topics.droneAck(), topics.sensorTelemetry()];
  let generation = 0;
  function offline() {
    generation++;
    subscribed = false;
  }
  function subscribe() {
    offline();
    const current = generation;
    try {
      client.subscribe([...subs], (error, granted) => {
        if (generation !== current || client !== activeClient) return;
        subscribed = !error && Array.isArray(granted) &&
          subs.every(topic => granted.some(item => item?.topic === topic && [0, 1, 2].includes(item.qos)));
        if (!subscribed) logger.warn('IoT: failed to subscribe to all topics');
        else flushOutbox(client);
      });
    } catch {
      logger.warn('IoT: MQTT subscribe rejected');
    }
  }
  const listeners = {
    connect: subscribe, close: offline, offline, end: offline,
    error: () => logger.warn('IoT: MQTT connection error'),
    message: (topic, message, packet) => {
      onMessage(topic, message, packet).catch(() => logger.error('IoT: message processing failed'));
    },
  };
  for (const [name, handler] of Object.entries(listeners)) client.on(name, handler);
  detachClient = () => {
    offline();
    for (const [name, handler] of Object.entries(listeners)) client.removeListener?.(name, handler);
  };
  if (client.connected) subscribe();
}

function stop() {
  detachClient?.();
  detachClient = null;
  activeClient = null;
  stopOfflineWatchdog();
  for (const record of pendingCommands.values()) clearRecordTimer(record);
  pendingCommands.clear();
}

function getClient() {
  return activeClient;
}

// Solo per i test: azzera lo stato del modulo (client + watchdog + comandi).
function _reset() {
  stop();
  sensorReadings.clear();
  commandOutbox.length = 0;
  commandHistory.clear();
}

module.exports = {
  topics,
  droneKey,
  hasDroneKeyConflict,
  parseTopic,
  init,
  getClient,
  stop,
  getConnectionStatus,
  getSensorReading,
  onMessage,
  handleDroneTelemetry,
  handleDroneStatus,
  handleDroneAck,
  handleSensorTelemetry,
  checkOfflineDrones,
  sendCommand,
  sendMission,
  getCommandStatus,
  getPendingCommands,
  getOutboxCommands,
  FIRE_TEMP_THRESHOLD,
  FIRE_SMOKE_THRESHOLD,
  DRONE_OFFLINE_TIMEOUT_MS,
  WEAK_SIGNAL_RSSI_DBM,
  WEAK_SIGNAL_LINK_QUALITY,
  COMMAND_ACK_TIMEOUT_MS,
  COMMAND_MAX_RETRIES,
  _reset,
};
