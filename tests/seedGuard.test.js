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
