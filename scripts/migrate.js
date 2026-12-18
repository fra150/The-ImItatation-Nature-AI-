#!/usr/bin/env node
'use strict';

// Runner di migrazioni minimale, senza dipendenze aggiuntive (solo Sequelize,
// già usato dall'app). Tiene traccia delle migrazioni applicate nella tabella
// `SequelizeMeta` e avvolge ogni migrazione in una transazione.
//
// Uso:
//   node scripts/migrate.js up                 # applica tutte le pending
//   node scripts/migrate.js up --to NOME       # applica fino a NOME incluso
//   node scripts/migrate.js down               # annulla l'ultima applicata
//   node scripts/migrate.js down --to NOME     # annulla fino a lasciare NOME
//   node scripts/migrate.js status             # stato applied/pending
//
// La factory `runMigrations({ sequelize, direction, to })` è esportata per i
// test (accetta un'istanza Sequelize dedicata e NON la chiude).

const fs = require('fs');
const path = require('path');
const { Sequelize } = require('sequelize');

const DEFAULT_MIGRATIONS_DIR = path.join(__dirname, '..', 'migrations');
const META_TABLE = 'SequelizeMeta';
const INITIAL_SCHEMA = '20261130000000-initial-schema.js';
// Le tabelle eliminate dal down iniziale sono fisse, indipendenti dai modelli
// correnti. Un CREATE TABLE IF NOT EXISTS da solo ne nasconderebbe i conflitti.
const INITIAL_TABLES = [
  'Areas', 'Sensors', 'Drones', 'FireEvents', 'WeatherData', 'users',
  'refresh_tokens', 'audit_logs', 'drone_data', 'missions', 'ForestData',
];

async function checkInitialSchema(sequelize) {
  const tables = await sequelize.getQueryInterface().showAllTables();
  const normalize = sequelize.getDialect() === 'postgres'
    ? name => name
    : name => name.toLowerCase();
  const reserved = new Set(INITIAL_TABLES.map(normalize));
  const conflicts = tables
    .map(table => typeof table === 'string' ? table : table.tableName)
    .filter(name => reserved.has(normalize(name)));
  if (conflicts.length) {
    throw new Error(
      'Migrazione iniziale interrotta per tabelle preesistenti senza migrazione registrata (' +
      conflicts.join(', ') + '). Verifica lo schema e lo storico delle migrazioni prima di procedere.',
    );
  }
}

class UsageError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UsageError';
    this.code = 'USAGE';
  }
}

function loadMigrations(migrationsDir = DEFAULT_MIGRATIONS_DIR) {
  if (!fs.existsSync(migrationsDir)) {
    throw new Error(`Directory migrazioni non trovata: ${migrationsDir}`);
  }

  return fs
    .readdirSync(migrationsDir)
    .filter((file) => file.endsWith('.js') && !file.startsWith('.'))
    .sort()
    .map((file) => {
      const mod = require(path.join(migrationsDir, file));
      if (!mod || typeof mod.up !== 'function' || typeof mod.down !== 'function') {
        throw new Error(
          `Migrazione non valida: ${file} (servono le funzioni up e down esportate)`,
        );
      }
      return { name: file, up: mod.up, down: mod.down };
    });
}

async function ensureMetaTable(sequelize) {
  const queryInterface = sequelize.getQueryInterface();
  if (await queryInterface.tableExists(META_TABLE)) return;

  await queryInterface.createTable(META_TABLE, {
    name: {
      type: Sequelize.STRING(255),
      allowNull: false,
      primaryKey: true,
    },
  });
}

async function getApplied(sequelize) {
  const rows = await sequelize.getQueryInterface().select(null, META_TABLE, {
    attributes: ['name'],
    order: [['name', 'ASC']],
  });
  return rows.map((row) => row.name);
}

function resolveMigration(migrations, target) {
  if (!target) return null;

  const direct = migrations.find(
    (migration) => migration.name === target || migration.name === `${target}.js`,
  );
  if (direct) return direct;

  // Comodità: accetta anche il solo timestamp iniziale se non è ambiguo.
  const byPrefix = migrations.filter((migration) => migration.name.startsWith(target));
  if (byPrefix.length === 1) return byPrefix[0];
  if (byPrefix.length > 1) {
    throw new UsageError(
      `--to "${target}" è ambiguo: ${byPrefix.map((m) => m.name).join(', ')}`,
    );
  }

  throw new UsageError(`Migrazione non trovata: ${target}`);
}

function assertConsistent(applied, migrations) {
  const known = new Set(migrations.map((migration) => migration.name));
  const missing = applied.filter((name) => !known.has(name));
  if (missing.length > 0) {
    throw new Error(
      `Il database riporta migrazioni senza file corrispondente: ${missing.join(', ')}. ` +
        'Ripristina i file o correggi manualmente SequelizeMeta.',
    );
  }
}

async function runOne(sequelize, migration, direction) {
  const queryInterface = sequelize.getQueryInterface();
  const runner = direction === 'up' ? migration.up : migration.down;

  await sequelize.transaction(async (transaction) => {
    await runner(queryInterface, Sequelize, { transaction });

    if (direction === 'up') {
      await queryInterface.bulkInsert(
        META_TABLE,
        [{ name: migration.name }],
        { transaction },
      );
    } else {
      await queryInterface.bulkDelete(
        META_TABLE,
        { name: migration.name },
        { transaction },
      );
    }
  });
}

/**
 * Applica/annulla/riporta le migrazioni.
 *
 * @param {object} params
 * @param {import('sequelize').Sequelize} params.sequelize istanza già configurata
 * @param {'up'|'down'|'status'} [params.direction='up']
 * @param {string|null} [params.to=null] nome (con o senza .js) della migrazione target
 * @param {string} [params.migrationsDir] directory delle migrazioni
 * @param {Console} [params.logger=console] logger iniettabile
 * @param {boolean} [params.quiet=false] silenzia l'output
 * @returns {Promise<{direction: string, applied: string[], reverted: string[],
 *   pending: string[], migrations: string[]}>}
 */
async function runMigrations({
  sequelize,
  direction = 'up',
  to = null,
  migrationsDir = DEFAULT_MIGRATIONS_DIR,
  logger = console,
  quiet = false,
} = {}) {
  if (!sequelize || typeof sequelize.getQueryInterface !== 'function') {
    throw new TypeError('runMigrations: manca un\'istanza Sequelize valida');
  }
  if (!['up', 'down', 'status'].includes(direction)) {
    throw new UsageError(`Direzione non valida: ${direction} (usa up, down o status)`);
  }

  const log = (...args) => {
    if (!quiet) logger.log(...args);
  };

  if (to !== null && (typeof to !== 'string' || !to.trim())) {
    throw new UsageError('--to richiede un nome di migrazione');
  }
  if (direction === 'status' && to) {
    throw new UsageError('--to non è supportato con status');
  }
  const migrations = loadMigrations(migrationsDir);
  const target = resolveMigration(migrations, to);

  // Un controllo di stato o un rollback su DB vuoto non richiede DDL.
  const hasMeta = await sequelize.getQueryInterface().tableExists(META_TABLE);
  const applied = hasMeta ? await getApplied(sequelize) : [];
  assertConsistent(applied, migrations);
  const result = {
    direction,
    applied: [],
    reverted: [],
    pending: [],
    migrations: migrations.map((migration) => migration.name),
  };

  if (direction === 'status') {
    result.applied = applied;
    const appliedSet = new Set(applied);
    result.pending = migrations
      .filter((migration) => !appliedSet.has(migration.name))
      .map((migration) => migration.name);

    log(`Migrazioni (${migrations.length} totali, ${applied.length} applicate, ${result.pending.length} pending)\n`);
    for (const migration of migrations) {
      const marker = appliedSet.has(migration.name) ? '✔ applied' : '· pending';
      log(`  ${marker}  ${migration.name}`);
    }
    return result;
  }

  if (direction === 'up') {
    const targetIndex = target ? migrations.indexOf(target) : migrations.length - 1;
    const appliedSet = new Set(applied);
    if (migrations[0]?.name === INITIAL_SCHEMA && !appliedSet.has(INITIAL_SCHEMA)) {
      await checkInitialSchema(sequelize);
    }
    if (!hasMeta) await ensureMetaTable(sequelize);

    for (let i = 0; i <= targetIndex; i += 1) {
      const migration = migrations[i];
      if (appliedSet.has(migration.name)) continue;

      log(`↑ applying ${migration.name}`);
      await runOne(sequelize, migration, 'up');
      result.applied.push(migration.name);
      appliedSet.add(migration.name);
      log(`  done ${migration.name}`);
    }

    if (result.applied.length === 0) {
      log('Nessuna migrazione da applicare: database già aggiornato.');
    } else {
      log(`Applicate ${result.applied.length} migrazioni.`);
    }
    return result;
  }

  // direction === 'down'
  let targets;
  if (target) {
    if (!applied.includes(target.name)) {
      throw new UsageError(`Impossibile annullare fino a una migrazione non applicata: ${target.name}`);
    }
    const targetIndex = migrations.indexOf(target);
    const appliedSet = new Set(applied);
    targets = migrations
      .filter((migration, index) => index > targetIndex && appliedSet.has(migration.name))
      .reverse();
  } else {
    const lastAppliedName = applied[applied.length - 1];
    const lastApplied = lastAppliedName
      ? migrations.find((migration) => migration.name === lastAppliedName)
      : null;
    targets = lastApplied ? [lastApplied] : [];
  }

  for (const migration of targets) {
    log(`↓ reverting ${migration.name}`);
    await runOne(sequelize, migration, 'down');
    result.reverted.push(migration.name);
    log(`  done ${migration.name}`);
  }

  if (result.reverted.length === 0) {
    log('Nessuna migrazione da annullare.');
  } else {
    log(`Annullate ${result.reverted.length} migrazioni.`);
  }
  return result;
}

function usage() {
  return [
    'Uso: node scripts/migrate.js <up|down|status> [--to NOME]',
    '',
    'Comandi:',
    '  up                 Applica tutte le migrazioni pending in ordine.',
    '  up --to NOME       Applica le migrazioni fino a NOME incluso.',
    '  down               Annulla l\'ultima migrazione applicata.',
    '  down --to NOME     Annulla le migrazioni successive a NOME (NOME resta applicata).',
    '  status             Mostra migrazioni applicate e pending.',
    '',
    'Opzioni:',
    '  --to NOME          Nome file (es. 20261130000000-initial-schema.js) o',
    '                     prefisso timestamp non ambiguo.',
    '  -h, --help         Mostra questo aiuto.',
  ].join('\n');
}

function parseArgs(argv) {
  let direction = null;
  let to = null;
  let help = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--help' || arg === '-h') {
      help = true;
    } else if (arg === '--to') {
      to = argv[i + 1];
      if (!to) throw new UsageError('--to richiede un nome di migrazione');
      i += 1;
    } else if (arg.startsWith('--to=')) {
      to = arg.slice('--to='.length);
      if (!to) throw new UsageError('--to richiede un nome di migrazione');
    } else if (!arg.startsWith('-') && !direction) {
      direction = arg;
    } else {
      throw new UsageError(`Argomento non riconosciuto: ${arg}`);
    }
  }

  if (help) return { help: true };
  if (!direction) throw new UsageError('Specifica un comando: up, down o status');
  if (!['up', 'down', 'status'].includes(direction)) {
    throw new UsageError(`Comando non valido: ${direction} (usa up, down o status)`);
  }
  if (direction === 'status' && to) {
    throw new UsageError('--to non è supportato con status');
  }

  return { help: false, direction, to };
}

async function main(argv = process.argv.slice(2)) {
  const parsed = parseArgs(argv);
  if (parsed.help) {
    console.log(usage());
    return { help: true };
  }

  // Lazy require: importare la factory nei test non deve istanziare il DB
  // configurato dall'app.
  const { sequelize } = require('../src/config/database');
  try {
    return await runMigrations({
      sequelize,
      direction: parsed.direction,
      to: parsed.to,
    });
  } finally {
    await sequelize.close();
  }
}

if (require.main === module) {
  main()
    .then(() => {
      process.exitCode = 0;
    })
    .catch((error) => {
      if (error instanceof UsageError || error.code === 'USAGE') {
        console.error(`Errore: ${error.message}\n`);
        console.error(usage());
        process.exitCode = 2;
      } else {
        console.error(`Errore durante le migrazioni: ${error.message}`);
        if (process.env.DEBUG) console.error(error.stack);
        process.exitCode = 1;
      }
    });
}

module.exports = {
  runMigrations,
  loadMigrations,
  ensureMetaTable,
  resolveMigration,
  parseArgs,
  usage,
  main,
  META_TABLE,
};
