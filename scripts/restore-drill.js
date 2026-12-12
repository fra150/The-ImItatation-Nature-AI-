'use strict';

// Isolated Compose project. Never restore over the source database.
const { execFileSync } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const path = require('node:path');
const token = () => randomBytes(32).toString('hex');
const project = 'nature-drill-' + token().slice(0, 12);
const env = {
  ...process.env, POSTGRES_DB: 'drill', POSTGRES_USER: 'drill',
  POSTGRES_PASSWORD: token(), JWT_SECRET: token(), COMPOSE_PROFILES: 'ui',
  DB_SSL: 'false', FORCE_HTTPS: 'false', TRUST_PROXY: 'false',
};
const override = `services:
  backend:
    ports: !reset []
    restart: "no"
  frontend:
    ports: !reset []
    restart: "no"
  mosquitto:
    ports: !reset []
`;
function compose(...args) {
  return execFileSync('docker', ['compose', '-p', project, '-f', 'docker-compose.yml',
    '-f', '-', ...args], {
    cwd: path.resolve(__dirname, '..'), env, input: override,
    encoding: 'utf8', stdio: ['pipe', 'pipe', 'inherit'],
  }).trim();
}
const pg = (...args) => compose('exec', '-T', 'postgres', ...args);
const sql = (db, query) => pg('psql', '-U', 'drill', '-d', db, '-AtX', '-v', 'ON_ERROR_STOP=1', '-c', query);
const check = `SELECT count(*), md5(string_agg(username, ',' ORDER BY id)) FROM users;
SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename;`;

console.log(project);
try {
  compose('up', '--build', '--wait', '--wait-timeout', '120', 'postgres', 'mosquitto', 'backend', 'frontend');
  compose('exec', '-T', 'backend', 'node', '-e',
    "fetch('http://127.0.0.1:3001/health/ready',{redirect:'error'}).then(r=>process.exit(r.ok?0:1))");
  sql('drill', `INSERT INTO users (username,password,"createdAt","updatedAt")
    SELECT 'sample-' || i, 'invalid', now(), now() FROM generate_series(1,1000) i`);
  const expected = sql('drill', check);
  if (!expected.startsWith('1000|')) throw Error('Unexpected source data');
  pg('pg_dump', '-U', 'drill', '-Fc', '-f', '/tmp/drill.dump', 'drill');
  const start = performance.now();
  pg('createdb', '-U', 'drill', 'recovered');
  pg('pg_restore', '-U', 'drill', '--exit-on-error', '-d', 'recovered', '/tmp/drill.dump');
  if (sql('recovered', check) !== expected) throw Error('Restore mismatch');
  console.log('Restore verified (create + restore + check):', Math.round(performance.now()-start), 'ms');
} catch (error) {
  console.error(compose('ps', '-a'));
  throw error;
} finally {
  compose('down', '--volumes', '--rmi', 'local');
}
