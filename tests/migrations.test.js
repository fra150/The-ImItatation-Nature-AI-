'use strict';

// Test del runner migrazioni + schema iniziale su un SQLite :memory: DEDICATO.
// Non usa src/config/database.js né il database reale: ogni istanza è locale
// al file e viene chiusa alla fine.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { Sequelize, QueryTypes } = require('sequelize');
const { runMigrations, META_TABLE } = require('../scripts/migrate');

const INITIAL = '20261130000000-initial-schema.js';
const AUDIT_CHAIN = '20261218000000-audit-chain.js';
const TELEMETRY_INDEX = '20261218000001-telemetry-retention-index.js';
const ALL_MIGRATIONS = [INITIAL, AUDIT_CHAIN, TELEMETRY_INDEX];
const EXPECTED_TABLES = [
  'Areas',
  'Drones',
  'FireEvents',
  'ForestData',
  'Sensors',
  'WeatherData',
  'audit_logs',
  'drone_data',
  'missions',
  'refresh_tokens',
  'users',
];

describe('migrations (SQLite :memory: dedicato)', () => {
  let sequelize;

  const queryInterface = () => sequelize.getQueryInterface();

  beforeAll(async () => {
    sequelize = new Sequelize({
      dialect: 'sqlite',
      storage: ':memory:',
      logging: false,
    });
    // Necessario per verificare davvero le FK (Sequelize lo imposta già, ma
    // rendiamo il test esplicito).
    await sequelize.query('PRAGMA foreign_keys = ON');
  });

  afterAll(async () => {
    await sequelize.close();
  });

  test('status e down su database vuoto lasciano lo schema intatto', async () => {
    const db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false });
    try {
      const options = { sequelize: db, quiet: true };
      await expect(runMigrations({ ...options, direction: 'status' }))
        .resolves.toMatchObject({ applied: [], pending: ALL_MIGRATIONS });
      await expect(runMigrations({ ...options, direction: 'down' }))
        .resolves.toMatchObject({ reverted: [] });
      await expect(runMigrations({ ...options, direction: 'down', to: INITIAL }))
        .rejects.toThrow(/non applicata/);
      await expect(runMigrations({ ...options, direction: 'up', to: 'inesistente' }))
        .rejects.toThrow(/non trovata/);
      expect(await db.getQueryInterface().showAllTables()).toEqual([]);
    } finally {
      await db.close();
    }
  });

  test.each(['users', 'USERS', 'Areas'])(
    'up rifiuta una tabella preesistente %s senza acquisirne i dati',
    async table => {
      const db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false });
      try {
        const qi = db.getQueryInterface();
        await qi.createTable(table, { id: { type: Sequelize.INTEGER, primaryKey: true } });
        await qi.bulkInsert(table, [{ id: 45 }]);
        const options = { sequelize: db, quiet: true };
        await expect(runMigrations({ ...options, direction: 'up' })).rejects.toThrow(/preesistenti/);
        expect(await qi.showAllTables()).toEqual([table]);
        await expect(runMigrations({ ...options, direction: 'down' }))
          .resolves.toMatchObject({ reverted: [] });
        expect(await qi.select(null, table, { attributes: ['id'] })).toEqual([{ id: 45 }]);
      } finally {
        await db.close();
      }
    },
  );

  test('up rispetta tabelle estranee e controlla i conflitti anche con SequelizeMeta vuota', async () => {
    const db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false });
    try {
      const qi = db.getQueryInterface();
      const options = { sequelize: db, quiet: true };
      await qi.createTable('External', { id: { type: Sequelize.INTEGER } });
      await expect(runMigrations(options)).resolves.toMatchObject({ applied: ALL_MIGRATIONS });
      for (let index = 0; index < ALL_MIGRATIONS.length; index += 1) {
        await runMigrations({ ...options, direction: 'down' });
      }
      await qi.createTable('users', { id: { type: Sequelize.INTEGER } });
      await expect(runMigrations(options)).rejects.toThrow(/preesistenti/);
      expect(await qi.select(null, META_TABLE, { attributes: ['name'] })).toEqual([]);
      expect((await qi.showAllTables()).sort()).toEqual(['External', META_TABLE, 'users']);
    } finally {
      await db.close();
    }
  });

  test('up applica la migrazione iniziale e crea tutte le tabelle', async () => {
    const result = await runMigrations({ sequelize, direction: 'up', quiet: true });

    expect(result.applied).toEqual(ALL_MIGRATIONS);
    expect(result.reverted).toEqual([]);

    const tables = await queryInterface().showAllTables();
    expect(tables).toEqual(expect.arrayContaining([META_TABLE, ...EXPECTED_TABLES]));
  });

  test('lo schema rispecchia modelli: colonne, nullability, default, unique, FK, indici', async () => {
    const qi = queryInterface();

    const areas = await qi.describeTable('Areas');
    expect(areas).toMatchObject({
      id: { primaryKey: true },
      name: { allowNull: false, unique: true },
      location: { type: 'JSON', allowNull: false },
      description: { allowNull: true },
      riskLevel: { allowNull: false, defaultValue: 'low' },
      created_at: { allowNull: false },
      updated_at: { allowNull: false },
    });
    // Il modello Area usa timestamp custom: NON devono esistere createdAt/updatedAt.
    expect(areas.createdAt).toBeUndefined();
    expect(areas.updatedAt).toBeUndefined();

    const sensors = await qi.describeTable('Sensors');
    expect(sensors).toMatchObject({
      type: { allowNull: false },
      name: { allowNull: false },
      location: { type: 'JSON', allowNull: false },
      status: { allowNull: false, defaultValue: 'active' },
      AreaId: {
        allowNull: true,
        references: { model: 'Areas', key: 'id' },
      },
    });

    const drones = await qi.describeTable('Drones');
    expect(drones).toMatchObject({
      model: { allowNull: false },
      status: { defaultValue: 'available' },
      batteryLevel: { allowNull: false },
      payloadCapacity: { allowNull: false },
      action: { defaultValue: 'patrol' },
      identifier: { allowNull: true, unique: true },
      online: { allowNull: false, defaultValue: false },
      areaId: { allowNull: true, references: { model: 'Areas', key: 'id' } },
      fireEventId: {
        allowNull: true,
        references: { model: 'FireEvents', key: 'id' },
      },
    });
    expect(String(drones.batteryLevel.defaultValue)).toBe('100');
    expect(String(drones.payloadCapacity.defaultValue)).toBe('0');

    const fireEvents = await qi.describeTable('FireEvents');
    expect(fireEvents).toMatchObject({
      areaId: { allowNull: false, references: { model: 'Areas', key: 'id' } },
      location: { allowNull: false },
      severity: { allowNull: false },
      status: { defaultValue: 'detected' },
      detectedAt: { allowNull: false },
      detectedBySensorId: {
        allowNull: true,
        references: { model: 'Sensors', key: 'id' },
      },
    });
    expect(fireEvents.createdAt).toBeDefined();
    expect(fireEvents.updatedAt).toBeDefined();

    const weather = await qi.describeTable('WeatherData');
    expect(weather.areaId.references).toEqual({ model: 'Areas', key: 'id' });
    expect(weather.v_component_of_wind_10m).toBeDefined();

    const users = await qi.describeTable('users');
    expect(users).toMatchObject({
      username: { allowNull: false, unique: true },
      password: { allowNull: false },
      role: { defaultValue: 'viewer' },
    });

    const refreshTokens = await qi.describeTable('refresh_tokens');
    expect(refreshTokens.userId.references).toEqual({ model: 'users', key: 'id' });

    const missions = await qi.describeTable('missions');
    expect(missions.droneId.references).toEqual({ model: 'Drones', key: 'id' });
    expect(missions.fireEventId.references).toEqual({ model: 'FireEvents', key: 'id' });
    expect(missions.status.defaultValue).toBe('planned');
    expect(missions.waypoints).toMatchObject({ type: 'JSON', allowNull: false });

    const auditLogs = await qi.describeTable('audit_logs');
    expect(auditLogs.createdAt).toBeDefined();
    expect(auditLogs.updatedAt).toBeUndefined();
    expect(auditLogs.prevHash).toMatchObject({ allowNull: true });
    expect(auditLogs.entryHash).toMatchObject({ allowNull: true });

    const droneData = await qi.describeTable('drone_data');
    expect(droneData.createdAt).toBeUndefined();
    expect(droneData.updatedAt).toBeUndefined();
    expect(droneData.droneId).toMatchObject({ allowNull: false, type: 'VARCHAR(255)' });
    const droneDataIndexes = await sequelize.query('PRAGMA index_list("drone_data")', {
      type: QueryTypes.SELECT,
    });
    expect(droneDataIndexes).toEqual(
      expect.arrayContaining([expect.objectContaining({ name: 'drone_data_timestamp' })]),
    );

    const forest = await qi.describeTable('ForestData');
    expect(forest.treeCover2000).toMatchObject({ allowNull: false });
    expect(forest.loss).toMatchObject({ allowNull: false });
    expect(forest.createdAt).toBeDefined();

    // OnDelete/OnUpdate non sono esposti da describeTable su SQLite: li
    // verifichiamo nel DDL reale.
    const [sensorDdl] = await sequelize.query(
      "SELECT sql FROM sqlite_master WHERE type='table' AND name='Sensors'",
      { type: QueryTypes.SELECT },
    );
    expect(sensorDdl.sql).toMatch(
      /AreaId`?\s+INTEGER\s+REFERENCES\s+`?Areas`?\s*\(`?id`?\)\s+ON DELETE SET NULL ON UPDATE CASCADE/i,
    );

    const [fireEventDdl] = await sequelize.query(
      "SELECT sql FROM sqlite_master WHERE type='table' AND name='FireEvents'",
      { type: QueryTypes.SELECT },
    );
    expect(fireEventDdl.sql).toMatch(
      /areaId`?\s+INTEGER\s+NOT NULL\s+REFERENCES\s+`?Areas`?\s*\(`?id`?\)\s+ON DELETE CASCADE ON UPDATE CASCADE/i,
    );

    // Indice esplicito del modello FireEvent.
    const indexes = await sequelize.query('PRAGMA index_list("FireEvents")', {
      type: QueryTypes.SELECT,
    });
    expect(indexes).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'fire_events_location', unique: 0 }),
      ]),
    );

    // Le FK sono davvero enforced (non solo dichiarate).
    await expect(
      sequelize.query(
        "INSERT INTO Sensors (type, name, location, status, AreaId, createdAt, updatedAt) " +
          "VALUES ('thermal', 'orphan', '{}', 'active', 999, datetime('now'), datetime('now'))",
      ),
    ).rejects.toThrow(/FOREIGN KEY constraint failed/i);

    // Unique constraint reale su Areas.name.
    await sequelize.query(
      "INSERT INTO Areas (name, location, riskLevel, created_at, updated_at) " +
        "VALUES ('Etna', '{}', 'high', datetime('now'), datetime('now'))",
    );
    await expect(
      sequelize.query(
        "INSERT INTO Areas (name, location, riskLevel, created_at, updated_at) " +
          "VALUES ('Etna', '{}', 'low', datetime('now'), datetime('now'))",
      ),
    ).rejects.toThrow(/UNIQUE constraint failed|Validation error/i);
  });

  test('up è idempotente e status riporta applied/pending', async () => {
    const again = await runMigrations({ sequelize, direction: 'up', quiet: true });
    expect(again.applied).toEqual([]);

    const status = await runMigrations({ sequelize, direction: 'status', quiet: true });
    expect(status.migrations).toContain(INITIAL);
    expect(status.applied).toEqual(ALL_MIGRATIONS);
    expect(status.pending).toEqual([]);

    const rows = await queryInterface().select(null, META_TABLE, {
      attributes: ['name'],
    });
    expect(rows.map((row) => row.name)).toEqual(ALL_MIGRATIONS);
  });

  test('down annulla le migrazioni in ordine, droppa le tabelle e svuota SequelizeMeta', async () => {
    const reversed = [];
    for (let index = 0; index < ALL_MIGRATIONS.length; index += 1) {
      const result = await runMigrations({ sequelize, direction: 'down', quiet: true });
      reversed.push(...result.reverted);
    }
    expect(reversed).toEqual([...ALL_MIGRATIONS].reverse());

    const tables = await queryInterface().showAllTables();
    for (const table of EXPECTED_TABLES) {
      expect(tables).not.toContain(table);
    }
    expect(tables).toContain(META_TABLE);

    const rows = await queryInterface().select(null, META_TABLE, {
      attributes: ['name'],
    });
    expect(rows).toEqual([]);

    // Ultimo down: no-op pulito.
    const noop = await runMigrations({ sequelize, direction: 'down', quiet: true });
    expect(noop.reverted).toEqual([]);

    // Dopo il down le migrazioni tornano pending e possono essere riapplicate.
    const status = await runMigrations({ sequelize, direction: 'status', quiet: true });
    expect(status.pending).toEqual(ALL_MIGRATIONS);

    const reapply = await runMigrations({ sequelize, direction: 'up', quiet: true });
    expect(reapply.applied).toEqual(ALL_MIGRATIONS);
    const tablesAfter = await queryInterface().showAllTables();
    expect(tablesAfter).toEqual(expect.arrayContaining(EXPECTED_TABLES));
  });

  test('la migrazione audit-chain calcola gli hash delle righe esistenti', async () => {
    const db = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false });
    try {
      await runMigrations({ sequelize: db, direction: 'up', to: INITIAL, quiet: true });
      const qi = db.getQueryInterface();
      await qi.bulkInsert('audit_logs', [
        {
          actorId: 1, actorUsername: 'admin', actorRole: 'admin', action: 'first.action',
          entity: 'drone', entityId: '1', detail: JSON.stringify({ b: 2, a: 1 }), ip: '127.0.0.1',
          userAgent: 'jest', createdAt: new Date('2026-12-01T10:00:00.000Z'),
        },
        {
          actorId: null, actorUsername: null, actorRole: null, action: 'second.action',
          entity: null, entityId: null, detail: null, ip: null, userAgent: null,
          createdAt: new Date('2026-12-01T10:01:00.000Z'),
        },
      ]);

      const result = await runMigrations({ sequelize: db, direction: 'up', quiet: true });
      expect(result.applied).toEqual([AUDIT_CHAIN, TELEMETRY_INDEX]);

      const rows = await qi.select(null, 'audit_logs', {
        attributes: ['id', 'action', 'prevHash', 'entryHash'],
        order: [['id', 'ASC']],
      });
      expect(rows).toHaveLength(2);
      expect(rows[0].prevHash).toMatch(/^0{64}$/);
      expect(rows[0].entryHash).toMatch(/^[0-9a-f]{64}$/);
      expect(rows[1].prevHash).toBe(rows[0].entryHash);
      expect(rows[1].entryHash).toMatch(/^[0-9a-f]{64}$/);
      expect(rows[1].entryHash).not.toBe(rows[0].entryHash);

      const reverted = await runMigrations({ sequelize: db, direction: 'down', quiet: true });
      expect(reverted.reverted).toEqual([TELEMETRY_INDEX]);
      const revertedAudit = await runMigrations({ sequelize: db, direction: 'down', quiet: true });
      expect(revertedAudit.reverted).toEqual([AUDIT_CHAIN]);
      const columns = await qi.describeTable('audit_logs');
      expect(columns.prevHash).toBeUndefined();
      expect(columns.entryHash).toBeUndefined();
    } finally {
      await db.close();
    }
  });

  test('--to applica solo le migrazioni richieste, in ordine, e rollback su errore', async () => {
    // Directory temporanea con due migrazioni finte: la seconda deve poter
    // essere filtrata con --to e, se fallisce, non lasciare né tabella né riga
    // in SequelizeMeta (transazione per migrazione).
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'migrate-test-'));
    const first = path.join(dir, '20990101000000-first.js');
    const failing = path.join(dir, '20990102000000-failing.js');
    fs.writeFileSync(
      first,
      `'use strict';
module.exports = {
  up: (qi, Sequelize, { transaction }) =>
    qi.createTable('FirstTable', { id: { type: Sequelize.INTEGER, primaryKey: true } }, { transaction }),
  down: (qi, Sequelize, { transaction }) => qi.dropTable('FirstTable', { transaction }),
};
`,
    );
    fs.writeFileSync(
      failing,
      `'use strict';
module.exports = {
  up: async (qi, Sequelize, { transaction }) => {
    await qi.createTable('ShouldRollback', { id: { type: Sequelize.INTEGER, primaryKey: true } }, { transaction });
    throw new Error('boom');
  },
  down: (qi, Sequelize, { transaction }) => qi.dropTable('ShouldRollback', { transaction }),
};
`,
    );

    const isolated = new Sequelize({ dialect: 'sqlite', storage: ':memory:', logging: false });
    try {
      const upToFirst = await runMigrations({
        sequelize: isolated,
        direction: 'up',
        to: path.basename(first),
        migrationsDir: dir,
        quiet: true,
      });
      expect(upToFirst.applied).toEqual(['20990101000000-first.js']);
      await expect(runMigrations({
        sequelize: isolated, direction: 'down', to: '', migrationsDir: dir, quiet: true,
      })).rejects.toThrow(/--to richiede/);

      await expect(
        runMigrations({
          sequelize: isolated,
          direction: 'up',
          migrationsDir: dir,
          quiet: true,
        }),
      ).rejects.toThrow('boom');

      const tables = await isolated.getQueryInterface().showAllTables();
      expect(tables).toContain('FirstTable');
      expect(tables).not.toContain('ShouldRollback');

      const rows = await isolated
        .getQueryInterface()
        .select(null, META_TABLE, { attributes: ['name'] });
      expect(rows.map((row) => row.name)).toEqual(['20990101000000-first.js']);

      const status = await runMigrations({
        sequelize: isolated,
        direction: 'status',
        migrationsDir: dir,
        quiet: true,
      });
      expect(status.pending).toEqual(['20990102000000-failing.js']);
    } finally {
      await isolated.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
