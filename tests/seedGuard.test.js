const { spawnSync } = require('node:child_process');
const path = require('node:path');

test.each(['0', 'false', ''])('production blocks destructive seed with ALLOW_SEED=%j', value => {
  const result = spawnSync(process.execPath, [path.resolve(__dirname, '../scripts/seed.js')], {
    env: {
      ...process.env, NODE_ENV: 'production', ALLOW_SEED: value,
      DATABASE_URL: '', DB_DIALECT: 'sqlite', DB_STORAGE: ':memory:',
    },
    encoding: 'utf8', timeout: 10000,
  });
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('seed bloccato');
  expect(result.stdout).not.toContain('Seeding database');
});

// Simula il primo accesso al database. Il dialect viene scelto dalla vera
// configurazione ma nessun driver effettua connessioni o modifica tabelle.
function checkSeed(overrides) {
  return spawnSync(process.execPath, ['-e', [
    "const { sequelize } = require('./src/config/database');",
    "sequelize.query = sequelize.sync = () => { throw new Error('BLOCKED_TEST_SYNC'); };",
    "require('./scripts/seed');",
  ].join('\n')], {
    cwd: path.resolve(__dirname, '..'),
    env: {
      ...process.env, NODE_ENV: 'development', ALLOW_SEED: '',
      DATABASE_URL: '', DB_DIALECT: '', DB_STORAGE: ':memory:',
      ...overrides,
    },
    encoding: 'utf8', timeout: 20000,
  });
}

test.each([
  { DATABASE_URL: 'postgres://localhost/demo' },
  { DB_DIALECT: 'mysql', ALLOW_SEED: 'true' },
])('blocca il reset non SQLite anche in sviluppo %j', overrides => {
  const result = checkSeed(overrides);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain('seed bloccato');
  expect(result.stderr).not.toContain('BLOCKED_TEST_SYNC');
  expect(result.stdout).not.toContain('Seeding database');
});

test.each([
  [{ DATABASE_URL: 'postgres://localhost/demo', ALLOW_SEED: '1' }, 'postgres'],
  [{ DB_DIALECT: 'sqlite' }, 'sqlite'],
])('usa il dialect effettivo con autorizzazione o fixture SQLite %j', (overrides, dialect) => {
  const result = checkSeed(overrides);
  expect(result.stdout).toContain('Seeding database (dialect=' + dialect + ')');
  expect(result.stderr).toContain('BLOCKED_TEST_SYNC');
});
