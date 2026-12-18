// File: database config — dialect configurabile (SQLite default, MySQL/Postgres
// in produzione). Espone sempre `{ sequelize, connectToDatabase }`.
const { Sequelize, Transaction } = require('sequelize');
const path = require('path');
require('dotenv').config();

const isTest = process.env.NODE_ENV === 'test';
const explicitDialect = process.env.DB_DIALECT
  ? process.env.DB_DIALECT.trim().toLowerCase()
  : null;
const databaseUrl = process.env.DATABASE_URL ? process.env.DATABASE_URL.trim() : '';

// Sequelize usa 'postgres' come nome del dialect; accettiamo anche l'alias
// usato nelle URL (postgresql://...).
const normalizeDialect = (value) => (value === 'postgresql' ? 'postgres' : value);

// In test il default resta SQLite :memory:. Un DATABASE_URL presente in .env
// non deve mai far puntare la suite a un database reale: per usare Postgres
// nei test bisogna dichiararlo esplicitamente con DB_DIALECT=postgres.
let dialect;
let useUrl = false;

if (isTest && !explicitDialect) {
  // Default storico della suite: SQLite in-memory, ignora DATABASE_URL.
  dialect = 'sqlite';
} else if (databaseUrl && explicitDialect !== 'sqlite') {
  useUrl = true;
  if (explicitDialect) {
    dialect = normalizeDialect(explicitDialect);
  } else {
    const urlScheme = normalizeDialect(databaseUrl.split(':')[0].toLowerCase());
    dialect = urlScheme === 'mysql' || urlScheme === 'mariadb' ? urlScheme : 'postgres';
  }
} else {
  dialect = normalizeDialect(explicitDialect || 'sqlite');
}

const pool = {
  max: Math.max(1, parseInt(process.env.DB_POOL_MAX, 10) || 10),
  min: Math.max(0, parseInt(process.env.DB_POOL_MIN, 10) || 0),
  acquire: 30000,
  idle: 10000,
};

// DB_SSL=true abilita TLS verso il database. La verifica del certificato è
// attiva di default; DB_SSL_REJECT_UNAUTHORIZED=false serve solo per provider
// che usano CA non presenti nel trust store (meglio montare la CA corretta).
const sslEnabled = String(process.env.DB_SSL || '').toLowerCase() === 'true';
const dialectOptions = sslEnabled
  ? {
      ssl: {
        require: true,
        rejectUnauthorized:
          String(process.env.DB_SSL_REJECT_UNAUTHORIZED || 'true').toLowerCase() !== 'false',
      },
    }
  : undefined;

const timezone = process.env.DB_TIMEZONE || '+00:00';

let sequelize;

if (useUrl) {
  sequelize = new Sequelize(databaseUrl, {
    dialect,
    logging: false,
    pool,
    timezone,
    dialectOptions,
  });
} else if (dialect === 'sqlite') {
  // Comportamento storico invariato: file locale di default, :memory: nei
  // test, override esplicito con DB_STORAGE.
  const storage =
    process.env.DB_STORAGE ||
    (isTest
      ? ':memory:'
      : path.join(__dirname, '..', '..', 'database.sqlite'));
  sequelize = new Sequelize({ dialect: 'sqlite', storage, logging: false });
} else {
  const defaultPort = dialect === 'postgres' ? 5432 : 3306;
  sequelize = new Sequelize(process.env.DB_NAME, process.env.DB_USER, process.env.DB_PASS, {
    host: process.env.DB_HOST,
    port: parseInt(process.env.DB_PORT, 10) || defaultPort,
    dialect,
    logging: false,
    pool,
    timezone,
    dialectOptions,
  });
}

// Error handling (storico): logga ma non rilancia, così il server può partire
// anche con DB non raggiungibile e /health resta disponibile.
const connectToDatabase = async () => {
  try {
    await sequelize.authenticate();
    console.log('Successfully connected to the database.');
  } catch (error) {
    console.error('Error connecting to the database:', error);
  }
};

// Tutte le transazioni di scrittura condividono la stessa coda SQLite.
// :memory: usa una sola connessione. Su file, IMMEDIATE evita di tentare
// l'upgrade da lettura a scrittura dopo la lettura di uno stato superato.
let pendingWrite = Promise.resolve();
function writeTransaction(work) {
  if (sequelize.getDialect() !== 'sqlite') return sequelize.transaction(work);
  const result = pendingWrite.then(() =>
    sequelize.transaction({ type: Transaction.TYPES.IMMEDIATE }, work));
  pendingWrite = result.then(() => undefined, () => undefined);
  return result;
}

module.exports = { sequelize, connectToDatabase, writeTransaction };
