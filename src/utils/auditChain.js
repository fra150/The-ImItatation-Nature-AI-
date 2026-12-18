// src/utils/auditChain.js
//
// Hash chain deterministica per il registro di audit. Ogni riga è concatenata
// alla precedente tramite prevHash/entryHash: modificare, cancellare o inserire
// una riga rompe la verifica delle successive. È una difesa applicativa contro
// alterazioni accidentali o parziali del DB; per garanzie WORM/forti serve
// anche un ancoraggio esterno (export firmato, storage immutabile, SIEM).
'use strict';

const crypto = require('node:crypto');

const GENESIS_HASH = '0'.repeat(64);

function toNullableString(value) {
  if (value == null) return null;
  return String(value);
}

function toNullableInteger(value) {
  if (value == null || value === '') return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) ? parsed : null;
}

// Serializzazione JSON canonica: chiavi degli oggetti ordinate ricorsivamente,
// così il hash non dipende dall'ordine di inserimento o dal dialetto DB.
function canonicalize(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.map(canonicalize);
  if (typeof value === 'object') {
    const sorted = {};
    for (const key of Object.keys(value).sort()) {
      if (value[key] === undefined) continue;
      sorted[key] = canonicalize(value[key]);
    }
    return sorted;
  }
  return String(value);
}

// Le colonne JSON in SQLite/MySQL possono tornare come testo grezzo da
// queryInterface.select; il model Sequelize invece le restituisce già parsate.
// Normalizziamo entrambe le rappresentazioni nella stessa forma.
function normalizeDetail(detail) {
  if (detail == null) return null;
  if (typeof detail !== 'string') return canonicalize(detail);
  try {
    return canonicalize(JSON.parse(detail));
  } catch {
    return detail;
  }
}

function normalizeAuditEntry(entry = {}) {
  return {
    actorId: toNullableInteger(entry.actorId),
    actorUsername: toNullableString(entry.actorUsername),
    actorRole: toNullableString(entry.actorRole),
    action: toNullableString(entry.action),
    entity: toNullableString(entry.entity),
    entityId: entry.entityId == null ? null : String(entry.entityId),
    detail: normalizeDetail(entry.detail),
    ip: toNullableString(entry.ip),
    userAgent: toNullableString(entry.userAgent),
  };
}

function computeEntryHash(entry, prevHash) {
  const normalized = normalizeAuditEntry(entry);
  const payload = {
    prevHash: String(prevHash || GENESIS_HASH),
    ...normalized,
  };
  return crypto
    .createHash('sha256')
    .update(JSON.stringify(canonicalize(payload)))
    .digest('hex');
}

module.exports = {
  GENESIS_HASH,
  canonicalize,
  normalizeDetail,
  normalizeAuditEntry,
  computeEntryHash,
};
