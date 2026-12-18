// src/services/incidentService.js
//
// Query e mutazioni della console ops per gli incidenti (FireEvent). Il model
// Mission e il model AuditLog appartengono ad altri moduli della console: qui
// vengono usati solo se disponibili, senza creare dipendenze di avvio. In
// particolare Mission può non esistere ancora (require tollerante), mentre
// AuditLog viene letto dal registry Sequelize se qualcuno lo ha registrato.
const { Op } = require('sequelize');
const { sequelize } = require('../config/database');
const { Area, Sensor, Drone, FireEvent, WeatherData } = require('../models');
const fireWorkflow = require('./fireWorkflowService');
const logger = require('../utils/logger');

const { INCIDENT_STATUSES, INCIDENT_SEVERITIES, parseId } = fireWorkflow;
const DEFAULT_LIMIT = 100;
const MAX_LIMIT = 500;

// Errore applicativo con status HTTP: il controller lo traduce direttamente in
// risposta, lasciando a next(error) solo i guasti inattesi.
class IncidentError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.name = 'IncidentError';
    this.statusCode = statusCode;
  }
}

function toPlain(model) {
  if (model && typeof model.toJSON === 'function') return model.toJSON();
  return model ?? null;
}

function toDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function parseLimit(value) {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return DEFAULT_LIMIT;
  return Math.min(parsed, MAX_LIMIT);
}

function parseOffset(value) {
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

/**
 * Model Mission: usa quello già registrato in Sequelize, altrimenti tenta un
 * require tollerante del file (che può non esistere finché un altro agente non
 * lo crea). Qualunque assenza viene trattata come "nessuna missione".
 */
function getMissionModel() {
  const registered = sequelize.models && sequelize.models.Mission;
  if (registered) return registered;

  try {
    const missionModule = require('../models/mission');
    if (missionModule && typeof missionModule.findAll === 'function') return missionModule;
    if (
      missionModule &&
      missionModule.Mission &&
      typeof missionModule.Mission.findAll === 'function'
    ) {
      return missionModule.Mission;
    }
  } catch (error) {
    // MODULE_NOT_FOUND è il caso atteso finché il model Mission non esiste.
    if (error.code !== 'MODULE_NOT_FOUND') {
      logger.warn(`Mission model unavailable: ${error.message}`);
    }
  }
  return null;
}

async function getMissionCounts(incidentIds) {
  const counts = new Map();
  if (!incidentIds.length) return counts;

  const Mission = getMissionModel();
  if (!Mission) return counts;

  try {
    const rows = await Mission.findAll({
      attributes: [
        'fireEventId',
        [sequelize.fn('COUNT', sequelize.col('id')), 'count'],
      ],
      where: { fireEventId: { [Op.in]: incidentIds } },
      group: ['fireEventId'],
      raw: true,
    });

    rows.forEach((row) => {
      const fireEventId = Number(row.fireEventId);
      const count = Number(row.count);
      if (Number.isInteger(fireEventId)) {
        counts.set(fireEventId, Number.isFinite(count) ? count : 0);
      }
    });
  } catch (error) {
    // Mission è opzionale: un suo problema non deve rompere la lista incidenti.
    logger.warn(`Mission count unavailable: ${error.message}`);
  }
  return counts;
}

async function getMissionsForIncident(incidentId) {
  const Mission = getMissionModel();
  if (!Mission) return [];

  try {
    const missions = await Mission.findAll({ where: { fireEventId: incidentId } });
    return missions.map(toPlain);
  } catch (error) {
    logger.warn(`Mission list unavailable: ${error.message}`);
    return [];
  }
}

/**
 * Log di audit relativi all'incendio. Il model è di proprietà di un altro
 * modulo: se non è registrato in Sequelize non viene importato qui.
 */
async function getAuditLogsForIncident(incidentId) {
  const AuditLog = sequelize.models && sequelize.models.AuditLog;
  if (!AuditLog) return [];

  try {
    return await AuditLog.findAll({
      where: {
        entity: { [Op.in]: ['FireEvent', 'Incident'] },
        // entityId è STRING nel model AuditLog, ma accettiamo anche il numero
        // per non dipendere dal cast del dialect.
        entityId: { [Op.in]: [String(incidentId), incidentId] },
      },
      order: [
        ['createdAt', 'ASC'],
        ['id', 'ASC'],
      ],
    });
  } catch (error) {
    logger.warn(`Audit timeline unavailable: ${error.message}`);
    return [];
  }
}

function auditTitle(action) {
  const titles = {
    'fire.detect': 'Incendio rilevato',
    'fire.update': 'Incendio aggiornato',
    'fire.briefing': 'Briefing generato',
  };
  return titles[action] || action || 'Evento di audit';
}

function auditDetail(detail) {
  if (!detail) return null;
  if (typeof detail === 'string') return detail;
  if (typeof detail === 'object') {
    if (typeof detail.description === 'string') return detail.description;
    if (typeof detail.message === 'string') return detail.message;
    if (typeof detail.detail === 'string') return detail.detail;
    try {
      return JSON.stringify(detail);
    } catch {
      return null;
    }
  }
  return String(detail);
}

function missionTitleForCompletion(mission) {
  if (mission.status === 'aborted') return 'Missione annullata';
  if (mission.status === 'failed') return 'Missione fallita';
  return 'Missione completata';
}

/**
 * Timeline unificata dell'incidente: fatti dell'incendio, missioni collegate e
 * (se il model esiste) righe di audit. Gli eventi senza data valida vengono
 * scartati; l'ordinamento è crescente per `at`, con l'id come spareggio.
 */
function buildTimeline({ incident, missions, auditLogs }) {
  const events = [];

  const push = (event) => {
    if (event.at) events.push(event);
  };

  push({
    id: `fire-${incident.id}-detected`,
    type: 'detected',
    at: toDate(incident.detectedAt),
    title: 'Incendio rilevato',
    detail: incident.location || null,
    actor: null,
  });

  push({
    id: `fire-${incident.id}-started`,
    type: 'started',
    at: toDate(incident.startTime),
    title: 'Incendio iniziato',
    detail: incident.location || null,
    actor: null,
  });

  push({
    id: `fire-${incident.id}-extinguished`,
    type: 'extinguished',
    at: toDate(incident.endTime),
    title: 'Incendio estinto',
    detail: incident.location || null,
    actor: null,
  });

  missions.forEach((mission) => {
    const label = mission.name || `Missione #${mission.id}`;
    const actor = mission.createdBy ?? null;

    push({
      id: `mission-${mission.id}-created`,
      type: 'mission_created',
      at: toDate(mission.createdAt),
      title: 'Missione creata',
      detail: label,
      actor,
    });

    push({
      id: `mission-${mission.id}-started`,
      type: 'mission_started',
      at: toDate(mission.startedAt),
      title: 'Missione avviata',
      detail: label,
      actor,
    });

    push({
      id: `mission-${mission.id}-completed`,
      type: 'mission_completed',
      at: toDate(mission.completedAt),
      title: missionTitleForCompletion(mission),
      detail: label,
      actor,
    });
  });

  auditLogs.forEach((log) => {
    const entry = toPlain(log);
    push({
      id: `audit-${entry.id}`,
      type: 'audit',
      at: toDate(entry.createdAt),
      title: auditTitle(entry.action),
      detail: auditDetail(entry.detail),
      actor: entry.actorUsername || entry.actorId || null,
    });
  });

  events.sort((a, b) => {
    const diff = a.at.getTime() - b.at.getTime();
    if (diff !== 0) return diff;
    return String(a.id).localeCompare(String(b.id));
  });

  return events;
}

/**
 * Elenco paginato degli incidenti, dal più recente. Ogni item è il FireEvent
 * piatto arricchito con nome area, droni assegnati e numero missioni.
 *
 * @param {{status?: string, severity?: string, limit?: string|number, offset?: string|number}} [filters]
 * @returns {Promise<{items: object[], count: number}>}
 */
async function listIncidents(filters = {}) {
  const { status, severity, limit, offset } = filters;
  const where = {};
  if (status) where.status = String(status).trim();
  if (severity) where.severity = String(severity).trim();

  const { rows, count } = await FireEvent.findAndCountAll({
    where,
    order: [
      ['detectedAt', 'DESC'],
      ['id', 'DESC'],
    ],
    limit: parseLimit(limit),
    offset: parseOffset(offset),
  });

  const incidentIds = rows.map((row) => row.id);
  const areaIds = [...new Set(
    rows
      .map((row) => Number(row.areaId))
      .filter((areaId) => Number.isInteger(areaId)),
  )];

  const [areas, drones, missionCounts] = await Promise.all([
    areaIds.length
      ? Area.findAll({ where: { id: { [Op.in]: areaIds } }, attributes: ['id', 'name'] })
      : [],
    incidentIds.length
      ? Drone.findAll({
        where: { fireEventId: { [Op.in]: incidentIds } },
        attributes: ['id', 'identifier', 'model', 'status', 'batteryLevel', 'online', 'fireEventId'],
        order: [['id', 'ASC']],
      })
      : [],
    getMissionCounts(incidentIds),
  ]);

  const areaNameById = new Map(areas.map((area) => [Number(area.id), area.name]));
  const dronesByIncident = new Map();
  drones.forEach((drone) => {
    const fireEventId = Number(drone.fireEventId);
    if (!dronesByIncident.has(fireEventId)) dronesByIncident.set(fireEventId, []);
    dronesByIncident.get(fireEventId).push({
      id: drone.id,
      identifier: drone.identifier,
      model: drone.model,
      status: drone.status,
      batteryLevel: drone.batteryLevel,
      online: drone.online,
    });
  });

  const items = rows.map((row) => {
    const item = toPlain(row);
    item.areaName = areaNameById.get(Number(row.areaId)) || null;
    item.assignedDrones = dronesByIncident.get(Number(row.id)) || [];
    item.missionCount = missionCounts.get(Number(row.id)) || 0;
    return item;
  });

  return { items, count: Number(count) || 0 };
}

/**
 * Dettaglio completo: incidente con area e sensore, droni, missioni, ultimo
 * meteo dell'area e timeline. Ritorna null se l'incidente non esiste.
 */
async function getIncidentDetail(id) {
  const incidentId = parseId(id);
  if (incidentId === null) return null;

  const incident = await FireEvent.findByPk(incidentId);
  if (!incident) return null;

  const [area, sensor, drones, missions, weather, auditLogs] = await Promise.all([
    incident.areaId ? Area.findByPk(incident.areaId) : null,
    incident.detectedBySensorId ? Sensor.findByPk(incident.detectedBySensorId) : null,
    Drone.findAll({
      where: { fireEventId: incident.id },
      order: [['id', 'ASC']],
    }),
    getMissionsForIncident(incident.id),
    incident.areaId
      ? WeatherData.findOne({
        where: { areaId: incident.areaId },
        order: [
          ['date', 'DESC'],
          ['id', 'DESC'],
        ],
      })
      : null,
    getAuditLogsForIncident(incident.id),
  ]);

  const incidentPlain = toPlain(incident);
  incidentPlain.area = area
    ? { id: area.id, name: area.name, riskLevel: area.riskLevel }
    : null;
  incidentPlain.detectedBySensor = sensor ? toPlain(sensor) : null;

  const assignedDrones = drones.map(toPlain);
  const timeline = buildTimeline({
    incident,
    missions,
    auditLogs: auditLogs.map(toPlain),
  });

  return {
    incident: incidentPlain,
    assignedDrones,
    missions,
    weather: weather ? toPlain(weather) : null,
    timeline,
  };
}

/**
 * Aggiorna stato/severità/descrizione. Le transizioni sui timestamp sono
 * implicite nello stato: estinto valorizza endTime, riaperto lo azzera.
 * Ritorna null se l'incidente non esiste.
 */
async function updateIncident(id, changes = {}) {
  const incidentId = parseId(id);
  if (incidentId === null) return null;

  const fields = {};
  const { status, severity, description, location, latitude, longitude } = changes;
  const hasLatitude = latitude !== undefined;
  const hasLongitude = longitude !== undefined;
  let explicitCoords;
  if (hasLatitude || hasLongitude) {
    if (!hasLatitude || !hasLongitude) {
      throw new IncidentError(400, 'Invalid latitude/longitude pair');
    }
    if (latitude === null && longitude === null) {
      // Coppia esplicita nulla: cancella le coordinate mantenendo l'etichetta.
      explicitCoords = null;
      fields.latitude = null;
      fields.longitude = null;
    } else {
      explicitCoords = fireWorkflow.parseCoords({ latitude, longitude });
      if (!explicitCoords) {
        throw new IncidentError(400, 'Invalid latitude/longitude pair');
      }
      fields.latitude = explicitCoords.latitude;
      fields.longitude = explicitCoords.longitude;
    }
  }

  if (location !== undefined) {
    if (typeof location !== 'string' || !location.trim() || location.trim().length > 255) {
      throw new IncidentError(400, 'Invalid location');
    }
    fields.location = location.trim();
    // Una location in forma "lat,lng" aggiorna anche le colonne numeriche,
    // come già accade per la creazione; la coppia esplicita ha priorità.
    if (explicitCoords === undefined) {
      const coords = fireWorkflow.parseCoords(fields.location);
      if (coords) {
        fields.latitude = coords.latitude;
        fields.longitude = coords.longitude;
      }
    }
  }

  if (status !== undefined) {
    if (!INCIDENT_STATUSES.includes(status)) {
      throw new IncidentError(400, `Invalid status. Allowed: ${INCIDENT_STATUSES.join(', ')}`);
    }
    fields.status = status;
  }

  if (severity !== undefined) {
    if (!INCIDENT_SEVERITIES.includes(severity)) {
      throw new IncidentError(400, `Invalid severity. Allowed: ${INCIDENT_SEVERITIES.join(', ')}`);
    }
    fields.severity = severity;
  }

  if (description !== undefined) {
    if (description !== null && typeof description !== 'string') {
      throw new IncidentError(400, 'Invalid description');
    }
    fields.description = description;
  }

  return fireWorkflow.updateFireRecord(incidentId, fields);
}

/**
 * Dispatch: con droneId esplicito usa quel drone (deve essere disponibile),
 * altrimenti sceglie il disponibile più vicino alle coordinate dell'incendio.
 * Risolve le coordinate persistite e, per gli incidenti storici, `location`.
 */
async function dispatchIncident(id, droneId) {
  const incidentId = parseId(id);
  if (incidentId === null) throw new IncidentError(404, 'Incident not found');

  const incident = await FireEvent.findByPk(incidentId);
  if (!incident) throw new IncidentError(404, 'Incident not found');
  if (incident.status === 'extinguished') {
    throw new IncidentError(409, 'Incident is already extinguished');
  }

  let drone;

  if (droneId !== undefined && droneId !== null && droneId !== '') {
    const requestedDroneId = parseId(droneId);
    if (!requestedDroneId) {
      throw new IncidentError(400, 'Invalid droneId');
    }

    drone = await Drone.findByPk(requestedDroneId);
    if (!drone) throw new IncidentError(404, 'Drone not found');
    if (drone.status !== 'available') {
      throw new IncidentError(409, 'Drone is not available');
    }
  } else {
    const coords =
      fireWorkflow.parseCoords({
        latitude: incident.latitude,
        longitude: incident.longitude,
      }) || fireWorkflow.parseCoords(incident.location);

    drone = await fireWorkflow.findNearestAvailableDrone(coords);
    if (!drone) throw new IncidentError(409, 'No available drone for dispatch');
  }

  const assignedDrone = await fireWorkflow.assignDroneToFireEvent(drone, incident);
  if (!assignedDrone) throw new IncidentError(409, 'Incident or drone no longer available');
  return { incident, assignedDrone, dispatched: true };
}

module.exports = {
  INCIDENT_STATUSES,
  INCIDENT_SEVERITIES,
  IncidentError,
  listIncidents,
  getIncidentDetail,
  updateIncident,
  dispatchIncident,
};
