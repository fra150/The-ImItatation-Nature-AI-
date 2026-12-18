'use strict';

// Aggiunge la catena di integrità al registro di audit e calcola gli hash
// delle righe già esistenti in ordine di id. Le nuove righe vengono concatenate
// da src/services/auditService.js. Le colonne restano nullable per compatibilità
// con righe legacy in DB dove la migrazione non è ancora stata eseguita.
const { GENESIS_HASH, computeEntryHash } = require('../src/utils/auditChain');

async function up(queryInterface, Sequelize, options = {}) {
  const { transaction } = options;
  const opts = { transaction };

  await queryInterface.addColumn(
    'audit_logs',
    'prevHash',
    { type: Sequelize.STRING(64), allowNull: true },
    opts,
  );
  await queryInterface.addColumn(
    'audit_logs',
    'entryHash',
    { type: Sequelize.STRING(64), allowNull: true },
    opts,
  );

  const rows = await queryInterface.select(null, 'audit_logs', {
    attributes: [
      'id', 'actorId', 'actorUsername', 'actorRole', 'action', 'entity',
      'entityId', 'detail', 'ip', 'userAgent',
    ],
    order: [['id', 'ASC']],
    transaction,
  });

  let prevHash = GENESIS_HASH;
  for (const row of rows) {
    const entryHash = computeEntryHash({
      actorId: row.actorId,
      actorUsername: row.actorUsername,
      actorRole: row.actorRole,
      action: row.action,
      entity: row.entity,
      entityId: row.entityId,
      detail: row.detail,
      ip: row.ip,
      userAgent: row.userAgent,
    }, prevHash);
    await queryInterface.bulkUpdate(
      'audit_logs',
      { prevHash, entryHash },
      { id: row.id },
      opts,
    );
    prevHash = entryHash;
  }
}

async function down(queryInterface, Sequelize, options = {}) {
  const { transaction } = options;
  const opts = { transaction };
  await queryInterface.removeColumn('audit_logs', 'entryHash', opts);
  await queryInterface.removeColumn('audit_logs', 'prevHash', opts);
}

module.exports = { up, down };
