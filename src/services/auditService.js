// src/services/auditService.js
//
// Scrittura e lettura del registro di audit. Regola d'oro di `record`:
// l'audit non deve MAI far fallire l'operazione che sta registrando. Qualunque
// problema (DB giù, req malformata, detail non serializzabile) viene inghiottito
// con un logger.warn e la richiesta principale prosegue.
//
// Integrità: ogni scrittura concatena la riga alla precedente con un hash
// SHA-256 (prevHash/entryHash, vedi utils/auditChain.js). Le scritture sono
// serializzate in-process e dentro una transazione; in caso di errore la
// transazione viene annullata e nessuna riga parziale resta nella catena.
const { Op } = require('sequelize');
const AuditLog = require('../models/auditLog');
const { writeTransaction } = require('../config/database');
const logger = require('../utils/logger');
const metrics = require('./metricsService');
const {
  GENESIS_HASH,
  normalizeAuditEntry,
  computeEntryHash,
} = require('../utils/auditChain');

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
  } catch {
    // req con getter/proxy che lanciano: l'audit resta best-effort.
    return { actorId: null, actorUsername: null, actorRole: null, ip: null, userAgent: null };
  }
}

// La catena è globale: due record concorrenti nello stesso processo non devono
// leggere lo stesso "ultimo hash" e creare un fork. Su più repliche il vincolo
// va affidato a un lock DB/serializzazione esplicita (vedi docs/SECURITY.md).
let chainQueue = Promise.resolve();
function enqueueChainWrite(task) {
  const result = chainQueue.then(task, task);
  chainQueue = result.then(() => undefined, () => undefined);
  return result;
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
    const normalized = normalizeAuditEntry({
      actorId: context.actorId,
      actorUsername: context.actorUsername,
      actorRole: context.actorRole,
      action: toNullableString(action),
      entity: toNullableString(entity),
      entityId,
      detail,
      ip: context.ip,
      userAgent: context.userAgent,
    });

    const created = await enqueueChainWrite(() =>
      writeTransaction(async (transaction) => {
        const last = await AuditLog.findOne({
          where: { entryHash: { [Op.ne]: null } },
          order: [['id', 'DESC']],
          attributes: ['id', 'entryHash'],
          transaction,
        });
        const prevHash = last?.entryHash || GENESIS_HASH;
        const entryHash = computeEntryHash(normalized, prevHash);
        const row = await AuditLog.create(
          { ...normalized, prevHash, entryHash },
          { transaction },
        );
        metrics.incrementCounter('nature_audit_writes_total', { result: 'ok' });
        return row;
      }),
    );
    return created;
  } catch (error) {
    metrics.incrementCounter('nature_audit_writes_total', { result: 'error' });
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

/**
 * Verifica l'intera catena di audit in ordine di id. Le righe legacy senza
 * hash sono ammesse solo prima dell'inizio della catena; qualsiasi altra
 * anomalia (hash mancante, prevHash errato, contenuto alterato) invalida il
 * registro e riporta la prima riga sospetta.
 *
 * @param {object} [options]
 * @param {number} [options.batchSize=500]
 * @returns {Promise<{valid:boolean, checked:number, legacyRows:number,
 *   headHash:string|null, brokenAtId:number|null, reason:string|null,
 *   algorithm:string, checkedAt:string}>}
 */
async function verifyChain({ batchSize = 500 } = {}) {
  const size = Number.isInteger(Number(batchSize)) && Number(batchSize) > 0
    ? Math.min(Number(batchSize), 2000)
    : 500;
  let lastId = 0;
  let expectedPrev = GENESIS_HASH;
  let hashedStarted = false;
  let checked = 0;
  let legacyRows = 0;
  let headHash = null;
  let brokenAtId = null;
  let reason = null;

  for (;;) {
    const rows = await AuditLog.findAll({
      where: lastId ? { id: { [Op.gt]: lastId } } : {},
      order: [['id', 'ASC']],
      limit: size,
      attributes: [
        'id', 'actorId', 'actorUsername', 'actorRole', 'action', 'entity',
        'entityId', 'detail', 'ip', 'userAgent', 'prevHash', 'entryHash',
      ],
    });
    if (rows.length === 0) break;

    for (const row of rows) {
      lastId = row.id;
      const prev = row.prevHash == null ? null : String(row.prevHash);
      const stored = row.entryHash == null ? null : String(row.entryHash);

      if (!stored && !prev) {
        if (hashedStarted) {
          brokenAtId = row.id;
          reason = 'missing_hash';
          break;
        }
        legacyRows += 1;
        continue;
      }

      if (!stored || !prev) {
        brokenAtId = row.id;
        reason = 'incomplete_hash';
        break;
      }
      if (prev !== expectedPrev) {
        brokenAtId = row.id;
        reason = 'previous_hash_mismatch';
        break;
      }

      const recomputed = computeEntryHash({
        actorId: row.actorId,
        actorUsername: row.actorUsername,
        actorRole: row.actorRole,
        action: row.action,
        entity: row.entity,
        entityId: row.entityId,
        detail: row.detail,
        ip: row.ip,
        userAgent: row.userAgent,
      }, prev);
      if (recomputed !== stored) {
        brokenAtId = row.id;
        reason = 'entry_hash_mismatch';
        break;
      }

      hashedStarted = true;
      checked += 1;
      expectedPrev = stored;
      headHash = stored;
    }

    if (brokenAtId != null || rows.length < size) break;
  }

  const valid = brokenAtId == null;
  const result = {
    valid,
    checked,
    legacyRows,
    headHash,
    brokenAtId,
    reason,
    algorithm: 'sha256',
    checkedAt: new Date().toISOString(),
  };

  metrics.setGauge('nature_audit_chain_valid', valid ? 1 : 0);
  metrics.setGauge('nature_audit_chain_entries', checked);
  if (!valid) metrics.incrementCounter('nature_audit_chain_failures_total', { reason: reason || 'unknown' });
  return result;
}

module.exports = {
  record,
  list,
  verifyChain,
};
