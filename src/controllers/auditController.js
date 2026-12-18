// src/controllers/auditController.js
//
// Sola lettura: le righe di audit si creano esclusivamente via
// auditService.record() dai controller operativi. L'accesso è riservato
// all'admin dal mount in app.js; qui non c'è logica di autorizzazione.
const auditService = require('../services/auditService');

const getAuditLogs = async (req, res, next) => {
  try {
    const { limit, offset, action, entity, actorId } = req.query;
    const { items, count } = await auditService.list({ limit, offset, action, entity, actorId });
    return res.json({ items, count });
  } catch (error) {
    return next(error);
  }
};

// Verifica di integrità dell'intera catena hash (admin-only via mount).
const verifyAuditLogs = async (_req, res, next) => {
  try {
    const result = await auditService.verifyChain();
    return res.status(200).json(result);
  } catch (error) {
    return next(error);
  }
};

module.exports = {
  getAuditLogs,
  verifyAuditLogs,
};
