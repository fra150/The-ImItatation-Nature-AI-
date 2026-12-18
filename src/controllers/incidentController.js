// src/controllers/incidentController.js
//
// HTTP layer della console ops per gli incidenti. Validazione enum delegata al
// service (che risponde con IncidentError) e realtime emesso qui, dopo che la
// mutazione è stata persistita. Nessuna chiamata di audit: la registrazione è
// responsabilità dell'orchestratore.
const incidentService = require('../services/incidentService');
const realtime = require('../services/realtimeService');
const auditService = require('../services/auditService');
const logger = require('../utils/logger');

function sendError(res, next, error) {
  if (error && Number.isInteger(error.statusCode)) {
    return res.status(error.statusCode).json({ error: error.message });
  }
  logger.error(`Incident API error: ${error.message}`);
  return next(error);
}

const listIncidents = async (req, res, next) => {
  try {
    const { status, severity, limit, offset } = req.query;
    const { items, count } = await incidentService.listIncidents({
      status,
      severity,
      limit,
      offset,
    });
    return res.json({ items, count });
  } catch (error) {
    return sendError(res, next, error);
  }
};

const getIncident = async (req, res, next) => {
  try {
    const detail = await incidentService.getIncidentDetail(req.params.id);
    if (!detail) return res.status(404).json({ error: 'Incident not found' });
    return res.json(detail);
  } catch (error) {
    return sendError(res, next, error);
  }
};

const updateIncident = async (req, res, next) => {
  try {
    const body = req.body || {};
    const incident = await incidentService.updateIncident(req.params.id, {
      status: body.status,
      severity: body.severity,
      description: body.description,
      location: body.location,
      latitude: body.latitude,
      longitude: body.longitude,
    });
    if (!incident) return res.status(404).json({ error: 'Incident not found' });

    if (incident.status === 'extinguished') {
      realtime.emitFireResolved(incident);
    } else {
      realtime.emitFireEvent(incident);
    }

    await auditService.record({
      req,
      action: 'fire.update',
      entity: 'FireEvent',
      entityId: incident.id,
      detail: { status: incident.status, severity: incident.severity },
    });

    return res.json({ incident });
  } catch (error) {
    return sendError(res, next, error);
  }
};

const dispatchIncident = async (req, res, next) => {
  try {
    const body = req.body || {};
    const result = await incidentService.dispatchIncident(req.params.id, body.droneId);

    realtime.emitFireDispatch({
      fireEvent: result.incident,
      assignedDrone: result.assignedDrone,
    });

    await auditService.record({
      req,
      action: 'fire.update',
      entity: 'FireEvent',
      entityId: result.incident.id,
      detail: {
        dispatched: true,
        droneId: result.assignedDrone ? result.assignedDrone.id : null,
      },
    });

    return res.json(result);
  } catch (error) {
    return sendError(res, next, error);
  }
};

module.exports = {
  listIncidents,
  getIncident,
  updateIncident,
  dispatchIncident,
};
