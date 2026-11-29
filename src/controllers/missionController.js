// src/controllers/missionController.js
//
// Controller HTTP sottile: valida/normalizza nel service, qui traduce gli
// errori di validazione (status 400) nel formato { error } e delega tutto il
// resto al middleware di errore centrale.
const missionService = require('../services/missionService');
const auditService = require('../services/auditService');

function handleError(error, res, next) {
  if (error.status >= 400 && error.status < 500) {
    return res.status(error.status).json({ error: error.message });
  }
  return next(error);
}

const listMissions = async (req, res, next) => {
  try {
    const result = await missionService.listMissions(req.query);
    res.json(result);
  } catch (error) {
    handleError(error, res, next);
  }
};

const createMission = async (req, res, next) => {
  try {
    const result = await missionService.createMission({
      ...req.body,
      createdBy: req.userId ?? null,
    });
    await auditService.record({
      req,
      action: 'mission.create',
      entity: 'mission',
      entityId: result.mission.id,
      detail: {
        droneId: result.mission.droneId,
        fireEventId: result.mission.fireEventId,
        status: result.mission.status,
        waypoints: result.mission.waypoints.length,
        published: result.published,
      },
    });
    res.status(201).json(result);
  } catch (error) {
    handleError(error, res, next);
  }
};

const getMission = async (req, res, next) => {
  try {
    const result = await missionService.getMission(req.params.id);
    if (!result) return res.status(404).json({ error: 'Mission not found' });
    res.json(result);
  } catch (error) {
    handleError(error, res, next);
  }
};

const updateMission = async (req, res, next) => {
  try {
    const result = await missionService.updateMission(req.params.id, req.body);
    if (!result) return res.status(404).json({ error: 'Mission not found' });
    await auditService.record({
      req,
      action: 'mission.update',
      entity: 'mission',
      entityId: result.mission.id,
      detail: { status: result.mission.status },
    });
    res.json(result);
  } catch (error) {
    handleError(error, res, next);
  }
};

const dispatchMission = async (req, res, next) => {
  try {
    const result = await missionService.dispatchMission(req.params.id);
    if (!result) return res.status(404).json({ error: 'Mission not found' });
    await auditService.record({
      req,
      action: 'mission.dispatch',
      entity: 'mission',
      entityId: result.mission.id,
      detail: { status: result.mission.status, published: result.published },
    });
    res.json(result);
  } catch (error) {
    handleError(error, res, next);
  }
};

module.exports = {
  listMissions,
  createMission,
  getMission,
  updateMission,
  dispatchMission,
};
