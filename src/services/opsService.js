// Servizio di aggregazione per la console OPS.
// Costruisce la "summary" della dashboard a partire dai model esistenti,
// senza aggiungere tabelle o dipendenze. Il model Mission è opzionale: se non
// è ancora registrato (o il file non esiste) la sezione missions resta a zero
// e la summary continua a funzionare.
const { Op } = require('sequelize');
const { sequelize } = require('../config/database');
const { Area, Sensor, Drone, FireEvent } = require('../models');
const logger = require('../utils/logger');

const ACTIVE_INCIDENT_STATUSES = ['detected', 'in_progress'];
const STALE_MISSION_MS = 5 * 60 * 1000;
const LOW_BATTERY_THRESHOLD = 20;
const LOW_LINK_THRESHOLD = 30;
const SEVERITY_ORDER = { high: 0, medium: 1, low: 2 };

// Mission può arrivare da models/index.js (sequelize.models.Mission) oppure da
// un require diretto tollerante, utile finché models/index.js non la registra.
const resolveMissionModel = () => {
  if (sequelize.models && sequelize.models.Mission) return sequelize.models.Mission;

  try {
    const loaded = require('../models/mission');
    const candidate = loaded && loaded.Mission ? loaded.Mission : loaded;
    if (candidate && typeof candidate.count === 'function') return candidate;
  } catch (error) {
    // MODULE_NOT_FOUND è atteso finché il model Mission non esiste: nessun
    // rumore nei log. Un errore diverso (file presente ma rotto) va segnalato,
    // ma non deve far fallire la console operativa.
    if (error.code !== 'MODULE_NOT_FOUND') {
      logger.warn(`Model Mission non caricabile per la summary ops: ${error.message}`);
    }
  }

  return null;
};

// Risolto una volta al caricamento: se disponibile, il model viene registrato
// su sequelize prima dei sync() (anche nei test con SQLite :memory:).
let cachedMissionModel = resolveMissionModel();

const emptyMissions = () => ({ planned: 0, active: 0, completedToday: 0 });

const toIso = (value, fallback) => {
  if (!value) return fallback.toISOString();
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? fallback.toISOString() : date.toISOString();
};

const isBelow = (value, threshold) => {
  if (value === null || value === undefined) return false;
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric < threshold;
};

const formatPercent = (value) => {
  const numeric = Number(value);
  if (!Number.isFinite(numeric)) return String(value);
  return Number.isInteger(numeric) ? String(numeric) : numeric.toFixed(1);
};

const droneLabel = (drone) => drone.identifier || drone.model || `Drone #${drone.id}`;

const droneAlerts = (drones, now) => {
  const alerts = [];

  for (const drone of drones) {
    const at = toIso(drone.lastSeenAt, now);
    const label = droneLabel(drone);

    // Offline "vero": il drone è marcato offline e ha già inviato telemetria
    // almeno una volta. Un drone mai visto (lastSeenAt null) non genera il
    // doppio rumore offline + missione senza telemetria.
    if (!drone.online && drone.lastSeenAt) {
      alerts.push({
        id: `drone-${drone.id}-offline`,
        type: 'drone_offline',
        severity: 'high',
        title: 'Drone offline',
        detail: `${label} non invia telemetria`,
        at,
        droneId: drone.id,
      });
    }

    if (isBelow(drone.linkQuality, LOW_LINK_THRESHOLD)) {
      alerts.push({
        id: `drone-${drone.id}-link`,
        type: 'drone_link_quality',
        severity: 'medium',
        title: 'Link instabile',
        detail: `${label}: qualità del link al ${formatPercent(drone.linkQuality)}% (soglia ${LOW_LINK_THRESHOLD}%)`,
        at,
        droneId: drone.id,
      });
    }

    if (isBelow(drone.batteryLevel, LOW_BATTERY_THRESHOLD)) {
      alerts.push({
        id: `drone-${drone.id}-battery`,
        type: 'drone_low_battery',
        severity: 'medium',
        title: 'Batteria scarsa',
        detail: `${label}: batteria al ${formatPercent(drone.batteryLevel)}% (soglia ${LOW_BATTERY_THRESHOLD}%)`,
        at,
        droneId: drone.id,
      });
    }
  }

  return alerts;
};

const unassignedFireAlerts = (activeFires, drones, now) => {
  const assignedFireIds = new Set(
    drones
      .filter((drone) => drone.fireEventId !== null && drone.fireEventId !== undefined)
      .map((drone) => String(drone.fireEventId)),
  );

  return activeFires
    .filter((fire) => !assignedFireIds.has(String(fire.id)))
    .map((fire) => ({
      id: `fire-${fire.id}-unassigned`,
      type: 'fire_unassigned',
      severity: 'high',
      title: 'Incendio senza drone',
      detail: `${fire.location || `Incendio #${fire.id}`} non ha droni assegnati`,
      at: toIso(fire.detectedAt || fire.startTime, now),
    }));
};

const staleMissionAlerts = (activeMissions, drones, now) => {
  const droneById = new Map(drones.map((drone) => [String(drone.id), drone]));
  const alerts = [];

  for (const mission of activeMissions) {
    if (mission.droneId === null || mission.droneId === undefined) continue;

    const drone = droneById.get(String(mission.droneId));
    if (!drone) continue;

    // La finestra parte dall'avvio se la telemetria manca o precede la missione.
    const startedAt = mission.startedAt || mission.createdAt;
    const lastSeenMs = Math.max(
      startedAt ? new Date(startedAt).getTime() : 0,
      drone.lastSeenAt ? new Date(drone.lastSeenAt).getTime() : 0,
    );
    if (!Number.isFinite(lastSeenMs) || now.getTime() - lastSeenMs <= STALE_MISSION_MS) continue;

    alerts.push({
      id: `mission-${mission.id}-stale`,
      type: 'mission_stale',
      severity: 'medium',
      title: 'Missione senza telemetria',
      detail: `La missione "${mission.name || `#${mission.id}`}" non riceve telemetria dal drone ${droneLabel(drone)} da oltre 5 minuti`,
      at: new Date(lastSeenMs).toISOString(),
      droneId: drone.id,
    });
  }

  return alerts;
};

const loadMissions = async (missionModel, startOfDay, now) => {
  if (!missionModel) return { stats: emptyMissions(), activeMissions: [] };

  try {
    const [planned, active, completedToday, activeMissions] = await Promise.all([
      missionModel.count({ where: { status: 'planned' } }),
      missionModel.count({ where: { status: 'active' } }),
      missionModel.count({
        where: { status: 'completed', completedAt: { [Op.gte]: startOfDay, [Op.lte]: now } },
      }),
      missionModel.findAll({
        where: { status: 'active' },
        attributes: ['id', 'name', 'droneId', 'startedAt', 'createdAt'],
      }),
    ]);

    return { stats: { planned, active, completedToday }, activeMissions };
  } catch (error) {
    // Model presente ma tabella non sincronizzata (o schema diverso): la
    // summary resta utile, le missioni degradano a zero.
    logger.warn(`Statistiche missioni non disponibili nella summary ops: ${error.message}`);
    return { stats: emptyMissions(), activeMissions: [] };
  }
};

const getSummary = async () => {
  const now = new Date();
  const startOfDay = new Date(now);
  startOfDay.setHours(0, 0, 0, 0);

  const missionModel = (sequelize.models && sequelize.models.Mission) || cachedMissionModel;

  const [
    areasTotal,
    sensorsTotal,
    sensorsActive,
    sensorsError,
    drones,
    activeFires,
    extinguishedToday,
    missionsSnapshot,
  ] = await Promise.all([
    Area.count(),
    Sensor.count(),
    Sensor.count({ where: { status: 'active' } }),
    Sensor.count({ where: { status: 'error' } }),
    Drone.findAll({
      attributes: [
        'id',
        'identifier',
        'model',
        'status',
        'batteryLevel',
        'online',
        'lastSeenAt',
        'linkQuality',
        'fireEventId',
      ],
    }),
    FireEvent.findAll({
      where: { status: { [Op.in]: ACTIVE_INCIDENT_STATUSES } },
      attributes: ['id', 'location', 'status', 'detectedAt', 'startTime'],
    }),
    FireEvent.count({
      where: { status: 'extinguished', endTime: { [Op.gte]: startOfDay, [Op.lte]: now } },
    }),
    loadMissions(missionModel, startOfDay, now),
  ]);

  const droneCounts = {
    total: drones.length,
    available: 0,
    in_use: 0,
    maintenance: 0,
    online: 0,
    offline: 0,
    lowBattery: 0,
  };

  for (const drone of drones) {
    if (drone.status === 'available') droneCounts.available += 1;
    else if (drone.status === 'in_use') droneCounts.in_use += 1;
    else if (drone.status === 'maintenance') droneCounts.maintenance += 1;

    if (drone.online) droneCounts.online += 1;
    if (isBelow(drone.batteryLevel, LOW_BATTERY_THRESHOLD)) droneCounts.lowBattery += 1;
  }
  droneCounts.offline = droneCounts.total - droneCounts.online;

  const detected = activeFires.filter((fire) => fire.status === 'detected').length;
  const inProgress = activeFires.filter((fire) => fire.status === 'in_progress').length;

  const alerts = [
    ...droneAlerts(drones, now),
    ...unassignedFireAlerts(activeFires, drones, now),
    ...staleMissionAlerts(missionsSnapshot.activeMissions, drones, now),
  ].sort(
    (a, b) =>
      SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] ||
      new Date(b.at).getTime() - new Date(a.at).getTime() ||
      a.id.localeCompare(b.id),
  );

  return {
    generatedAt: now.toISOString(),
    areas: { total: areasTotal },
    sensors: { total: sensorsTotal, active: sensorsActive, error: sensorsError },
    drones: droneCounts,
    incidents: {
      active: activeFires.length,
      detected,
      in_progress: inProgress,
      extinguishedToday,
    },
    missions: missionsSnapshot.stats,
    alerts,
  };
};

module.exports = { getSummary };
