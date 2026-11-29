// src/services/auditService.js
//
// Scrittura e lettura del registro di audit. Regola d'oro di `record`:
// l'audit non deve MAI far fallire l'operazione che sta registrando. Qualunque
// problema (DB giù, req malformata, detail non serializzabile) viene inghiottito
// con un logger.warn e la richiesta principale prosegue.
const AuditLog = require('../models/auditLog');
const logger = require('../utils/logger');

function firstHeaderValue(value) {
  if (Array.isArray(value)) return value[0] || null;
  if (typeof value === 'string') {
    const first = value.split(',')[0].trim();
    return first || null;
  }
  return value == null ? null : String(value);
}

function toNullableString(value) {
  if (value == null) return null;
  return String(value);
}

function toNullableInteger(value) {
  if (value == null || value === '') return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : null;
}

function extractContext(req) {
  if (!req || typeof req !== 'object') {
    return { actorId: null, actorUsername: null, actorRole: null, ip: null, userAgent: null };
  }

  try {
    const headers = req.headers && typeof req.headers === 'object' ? req.headers : {};
    const forwardedFor = firstHeaderValue(headers['x-forwarded-for']);

    return {
      actorId: toNullableInteger(req.userId),
      actorUsername: toNullableString(
        (req.user && (req.user.username || req.user.name)) ||
          req.userUsername ||
          req.username ||
          (req.body && req.body.username),
      ),
      actorRole: toNullableString(req.userRole || (req.user && req.user.role)),
      ip:
        toNullableString(req.ip) ||
        forwardedFor ||
        toNullableString(req.socket && req.socket.remoteAddress) ||
        toNullableString(req.connection && req.connection.remoteAddress),
      userAgent: firstHeaderValue(headers['user-agent']),
    };
  } catch (error) {
    // req con getter/proxy che lanciano: l'audit resta best-effort.
    return { actorId: null, actorUsername: null, actorRole: null, ip: null, userAgent: null };
  }
}

/**
 * Registra un'azione. Non lancia mai: in caso di errore restituisce null e
 * logga un warning.
 *
 * @param {object} [entry]
 * @param {object} [entry.req] richiesta Express (può mancare)
 * @param {string} entry.action es. 'drone.update'
 * @param {string} [entry.entity] es. 'drone'
 * @param {string|number} [entry.entityId]
 * @param {object} [entry.detail] payload JSON con i dettagli
 * @returns {Promise<object|null>} riga creata oppure null
 */
async function record({ req, action, entity, entityId, detail } = {}) {
  try {
    if (!action) {
      logger.warn('Audit log skipped: missing action');
      return null;
    }

    const context = extractContext(req);

    return await AuditLog.create({
      actorId: context.actorId,
      actorUsername: context.actorUsername,
      actorRole: context.actorRole,
      action: toNullableString(action),
      entity: toNullableString(entity),
      entityId: entityId == null ? null : String(entityId),
      detail: detail == null ? null : detail,
      ip: context.ip,
      userAgent: context.userAgent,
    });
  } catch (error) {
    logger.warn(`Audit log write failed (${action || 'unknown action'}): ${error.message}`);
    return null;
  }
}

/**
 * Elenco paginato, dal più recente. `count` è il totale che soddisfa i filtri,
 * non la dimensione della pagina.
 *
 * @param {object} [options]
 * @param {number|string} [options.limit=100]
 * @param {number|string} [options.offset=0]
 * @param {string} [options.action]
 * @param {string} [options.entity]
 * @param {number|string} [options.actorId]
 * @returns {Promise<{items: object[], count: number}>}
 */
async function list({ limit = 100, offset = 0, action, entity, actorId } = {}) {
  const parsedLimit = Number.parseInt(limit, 10);
  const parsedOffset = Number.parseInt(offset, 10);
  const pageLimit = Number.isFinite(parsedLimit) && parsedLimit > 0 ? parsedLimit : 100;
  const pageOffset = Number.isFinite(parsedOffset) && parsedOffset > 0 ? parsedOffset : 0;

  const where = {};
  if (action) where.action = action;
  if (entity) where.entity = entity;
  if (actorId !== undefined && actorId !== null && actorId !== '') where.actorId = actorId;

  const { rows, count } = await AuditLog.findAndCountAll({
    where,
    // id come spareggio: due righe nello stesso millisecondo restano ordinate
    // in modo deterministico (la più recente per prima).
    order: [
      ['createdAt', 'DESC'],
      ['id', 'DESC'],
    ],
    limit: pageLimit,
    offset: pageOffset,
  });

  return { items: rows, count };
}

module.exports = {
  record,
  list,
};
