// src/services/missionService.js
//
// Dominio delle missioni di volo. Il service non usa `include`: drone e
// incendio vengono caricati con query separate, così funziona anche prima che
// models/index.js registri le associazioni Mission↔Drone/FireEvent.
const iotGateway = require('./iotGateway');
const { fleetTransaction, parseId: parsePositiveInt } = require('./fireWorkflowService');
const Mission = require('../models/mission');
const Drone = require('../models/drone');
const FireEvent = require('../models/fireEvents');

const MISSION_STATUSES = ['planned', 'active', 'completed', 'aborted', 'failed'];

// Transizioni consentite: una missione conclusa/annullata/fallita è terminale.
const TRANSITIONS = {
  planned: ['active', 'aborted'],
  active: ['completed', 'aborted', 'failed'],
  completed: [],
  aborted: [],
  failed: [],
};

const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;

function badRequest(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

function parseOptionalPositiveInt(value, field) {
  if (value === null || value === undefined || value === '') return null;
  const parsed = parsePositiveInt(value);
  if (parsed === null) throw badRequest(`${field} must be a positive integer`);
  return parsed;
}

function toFiniteNumber(value) {
  if (typeof value === 'string') {
    if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())) return null;
  } else if (typeof value !== 'number') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

// Valida e normalizza i waypoint: lat/lng obbligatorie e finite, altitude
// opzionale ma anch'essa finita. Accetta anche numeri in stringa (form JSON).
function normalizeWaypoints(value) {
  if (!Array.isArray(value) || value.length === 0) {
    throw badRequest('waypoints must be a non-empty array');
  }
  return value.map((waypoint, index) => {
    if (!waypoint || typeof waypoint !== 'object' || Array.isArray(waypoint)) {
      throw badRequest(`waypoints[${index}] must be an object`);
    }
    const latitude = toFiniteNumber(waypoint.latitude);
    const longitude = toFiniteNumber(waypoint.longitude);
    if (latitude === null) throw badRequest(`waypoints[${index}].latitude must be a finite number`);
    if (longitude === null) throw badRequest(`waypoints[${index}].longitude must be a finite number`);
    if (latitude < -90 || latitude > 90) {
      throw badRequest(`waypoints[${index}].latitude must be between -90 and 90`);
    }
    if (longitude < -180 || longitude > 180) {
      throw badRequest(`waypoints[${index}].longitude must be between -180 and 180`);
    }

    const normalized = { latitude, longitude };
    if (waypoint.altitude !== undefined && waypoint.altitude !== null && waypoint.altitude !== '') {
      const altitude = toFiniteNumber(waypoint.altitude);
      if (altitude === null) throw badRequest(`waypoints[${index}].altitude must be a finite number`);
      normalized.altitude = altitude;
    }
    return normalized;
  });
}

function normalizeName(value, drone) {
  const fallback = `Missione ${drone.identifier || drone.id}`.slice(0, 255);
  if (value === null || value === undefined) return fallback;
  if (typeof value !== 'string') throw badRequest('name must be a string');
  if (value.trim().length > 255) throw badRequest('name must be at most 255 characters');
  return value.trim() || fallback;
}

function normalizeNotes(value) {
  if (value === null) return null;
  if (typeof value !== 'string') throw badRequest('notes must be a string');
  return value;
}

function parseLimit(value) {
  if (value === null || value === undefined || value === '') return DEFAULT_LIMIT;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw badRequest('limit must be a positive integer');
  }
  return Math.min(parsed, MAX_LIMIT);
}

function parseOffset(value) {
  if (value === null || value === undefined || value === '') return 0;
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) {
    throw badRequest('offset must be a non-negative integer');
  }
  return parsed;
}

function parseListFilters(filters = {}) {
  const where = {};
  if (filters.droneId !== undefined && filters.droneId !== '') {
    where.droneId = parseOptionalPositiveInt(filters.droneId, 'droneId');
  }
  if (filters.fireEventId !== undefined && filters.fireEventId !== '') {
    where.fireEventId = parseOptionalPositiveInt(filters.fireEventId, 'fireEventId');
  }
  if (filters.status !== undefined && filters.status !== '') {
    const status = String(filters.status);
    if (!MISSION_STATUSES.includes(status)) {
      throw badRequest(`status must be one of: ${MISSION_STATUSES.join(', ')}`);
    }
    where.status = status;
  }
  return { where, limit: parseLimit(filters.limit), offset: parseOffset(filters.offset) };
}

function minimalDrone(drone) {
  return {
    id: drone.id,
    identifier: drone.identifier,
    model: drone.model,
    status: drone.status,
    batteryLevel: drone.batteryLevel,
    online: drone.online,
  };
}

function minimalFireEvent(fireEvent) {
  return {
    id: fireEvent.id,
    location: fireEvent.location,
    status: fireEvent.status,
    severity: fireEvent.severity,
    latitude: fireEvent.latitude,
    longitude: fireEvent.longitude,
    startTime: fireEvent.startTime,
  };
}

// Carica una sola volta i droni/incendi referenziati dalla pagina di risultati.
async function attachRelated(missions) {
  const droneIds = [...new Set(missions.map((mission) => mission.droneId).filter(Number.isInteger))];
  const fireEventIds = [
    ...new Set(missions.map((mission) => mission.fireEventId).filter(Number.isInteger)),
  ];

  const [drones, fireEvents] = await Promise.all([
    droneIds.length ? Drone.findAll({ where: { id: droneIds } }) : [],
    fireEventIds.length ? FireEvent.findAll({ where: { id: fireEventIds } }) : [],
  ]);
  const dronesById = new Map(drones.map((drone) => [drone.id, drone]));
  const fireEventsById = new Map(fireEvents.map((fireEvent) => [fireEvent.id, fireEvent]));

  return missions.map((mission) => {
    const drone = dronesById.get(mission.droneId);
    const fireEvent = fireEventsById.get(mission.fireEventId);
    return {
      ...mission.toJSON(),
      drone: drone ? minimalDrone(drone) : null,
      fireEvent: fireEvent ? minimalFireEvent(fireEvent) : null,
    };
  });
}

async function listMissions(filters = {}) {
  const { where, limit, offset } = parseListFilters(filters);
  const { rows, count } = await Mission.findAndCountAll({
    where,
    order: [
      ['createdAt', 'DESC'],
      ['id', 'DESC'],
    ],
    limit,
    offset,
  });
  return { items: await attachRelated(rows), count };
}

async function getMission(id) {
  const missionId = parsePositiveInt(id);
  if (!missionId) return null;
  const mission = await Mission.findByPk(missionId);
  if (!mission) return null;

  const [drone, fireEvent] = await Promise.all([
    mission.droneId ? Drone.findByPk(mission.droneId) : null,
    mission.fireEventId ? FireEvent.findByPk(mission.fireEventId) : null,
  ]);
  return {
    mission: mission.toJSON(),
    drone: drone ? drone.toJSON() : null,
    fireEvent: fireEvent ? fireEvent.toJSON() : null,
  };
}

async function createMission(payload = {}) {
  const droneId = parsePositiveInt(payload.droneId);
  if (!droneId) throw badRequest('droneId is required');

  const drone = await Drone.findByPk(droneId);
  if (!drone) throw badRequest('Drone not found');

  const fireEventId = parseOptionalPositiveInt(payload.fireEventId, 'fireEventId');
  if (fireEventId !== null && !(await FireEvent.findByPk(fireEventId, { attributes: ['id'] }))) {
    throw badRequest('Fire event not found');
  }

  const waypoints = normalizeWaypoints(payload.waypoints);
  const mission = await fleetTransaction(transaction => Mission.create({
    name: normalizeName(payload.name, drone),
    droneId,
    fireEventId,
    waypoints,
    status: 'planned',
    notes: payload.notes === undefined ? null : normalizeNotes(payload.notes),
    createdBy: parsePositiveInt(payload.createdBy),
    startedAt: null,
    completedAt: null,
  }, { transaction }));

  if (payload.dispatch === true) return dispatchMission(mission.id);
  return { mission: mission.toJSON(), published: false };
}

// PATCH e invio leggono lo stato sotto lo stesso lock. Due richieste
// simultanee non possono entrambe pubblicare una missione pianificata.
async function withLockedMission(id, work) {
  const missionId = parsePositiveInt(id);
  if (!missionId) return null;
  return fleetTransaction(async (transaction) => {
    const mission = await Mission.findByPk(missionId, { transaction, lock: transaction.LOCK.UPDATE });
    return mission ? work(mission, transaction) : null;
  });
}

async function updateMission(id, payload = {}) {
  return withLockedMission(id, async (mission, transaction) => {
    if (payload.status !== undefined) {
      if (typeof payload.status !== 'string' || !MISSION_STATUSES.includes(payload.status)) {
        throw badRequest(`status must be one of: ${MISSION_STATUSES.join(', ')}`);
      }
      const allowed = TRANSITIONS[mission.status] || [];
      if (!allowed.includes(payload.status)) {
        throw badRequest(`Invalid status transition: ${mission.status} -> ${payload.status}`);
      }

      mission.status = payload.status;
      if (payload.status === 'active') {
        mission.startedAt = mission.startedAt || new Date();
        mission.completedAt = null;
      } else {
        mission.completedAt = new Date();
      }
    }

    if (payload.notes !== undefined) {
      mission.notes = normalizeNotes(payload.notes);
    }

    await mission.save({ transaction });
    return { mission: mission.toJSON() };
  });
}

async function dispatchMission(id) {
  return withLockedMission(id, async (mission, transaction) => {
    if (mission.status !== 'planned') {
      throw badRequest('Only planned missions can be dispatched');
    }

    const drone = await Drone.findByPk(mission.droneId, { transaction });
    if (!drone) throw badRequest('Drone not found');

    const waypoints = normalizeWaypoints(mission.waypoints);
    const published = Boolean(iotGateway.sendMission(drone, waypoints));

    if (published) {
      mission.status = 'active';
      mission.startedAt = new Date();
      await mission.save({ transaction });
    }

    return { mission: mission.toJSON(), published };
  });
}

module.exports = {
  MISSION_STATUSES,
  TRANSITIONS,
  normalizeWaypoints,
  listMissions,
  getMission,
  createMission,
  updateMission,
  dispatchMission,
};
