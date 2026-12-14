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
  COMPOSE_DISABLE_ENV_FILE: '1', DRILL_BACKEND_DB: 'drill',
  DB_SSL: 'false', FORCE_HTTPS: 'false', TRUST_PROXY: 'false',
};
const override = `networks:
  backend:
    internal: true
services:
  backend:
    environment:
      DB_NAME: "\${DRILL_BACKEND_DB}"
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

// Run inside the recreated container, without exposing any host ports.
// Poll readiness directly so Compose's healthcheck interval does not inflate timings.
function verifyApi(marker) {
  compose('exec', '-T', 'backend', 'node', '--input-type=module', '-e', `
    import { setTimeout as sleep } from 'node:timers/promises';
    const get = path => fetch('http://127.0.0.1:3001' + path, {
      redirect: 'error', signal: AbortSignal.timeout(3000),
    });
    const deadline = Date.now() + 120000;
    while (true) {
      const probe = await get('/health/ready').catch(() => null);
      if (probe?.ok && (await probe.json()).checks.database.status === 'ok') break;
      if (Date.now() >= deadline) throw Error('Readiness timeout');
      await sleep(250);
    }
    const result = await get('/api/areas/areas');
    if (!result.ok) throw Error('Area API returned HTTP ' + result.status);
    const areas = await result.json();
    if (areas.length !== 1 || areas[0].name !== process.argv[1]) {
      throw Error('Unexpected database marker from area API');
    }
  `, marker);
}

function switchBackend(db, marker) {
  const started = performance.now();
  env.DRILL_BACKEND_DB = db;
  compose('up', '-d', '--no-deps', '--no-build', '--force-recreate', 'backend');
  verifyApi(marker);
  console.log(db + ' verified (recreate + readiness + API read):', Math.round(performance.now() - started), 'ms');
}

// Use a disposable local destination and a simulated monitor. Only the
// decrypted copy of the published archive is passed to pg_restore.
async function encryptedRoundTrip() {
  const fs = require('node:fs/promises');
  const { runJob, gpgBin } = require('./backup-offsite');
  const dir = await fs.mkdtemp(path.join(require('node:os').tmpdir(), 'nature-pg-'));
  try {
    const key = token();
    const config = {
      GPG_BIN: gpgBin(env), OFFSITE_DIR: dir, OFFSITE_ID: project,
      OFFSITE_KEY_FILE: path.join(dir, 'key'), OFFSITE_WEBHOOK_FILE: path.join(dir, 'monitor'),
    };
    await fs.writeFile(config.OFFSITE_KEY_FILE, key, { mode: 0o600 });
    await fs.writeFile(config.OFFSITE_WEBHOOK_FILE, 'https://test.invalid/');
    await fs.writeFile(path.join(dir, '.nature-backup-target'), project);
    const archive = await runJob(config, ({ outDir }) => {
      const file = path.join(outDir, 'pg.dump');
      compose('cp', 'postgres:/tmp/drill.dump', file);
      return { file };
    }, async () => ({ ok: true }));
    const start = performance.now();
    execFileSync(config.GPG_BIN, [
      '--no-options', '--homedir', '.', '--no-autostart', '--batch', '--no-symkey-cache',
      '--pinentry-mode', 'loopback', '--passphrase-fd', '0',
      '--output', 'recovered.dump', '--decrypt', archive,
    ], { cwd: dir, input: key, windowsHide: true, timeout: 60000, stdio: 'pipe' });
    compose('cp', path.join(dir, 'recovered.dump'), 'postgres:/tmp/recovered.dump');
    console.log('Archive decrypted and copied to PostgreSQL:', Math.round(performance.now() - start), 'ms');
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

async function main() {
  const encrypted = process.argv.includes('--encrypted');
  console.log(project);
  try {
    compose('up', '--build', '--wait', '--wait-timeout', '120', 'postgres', 'mosquitto', 'backend', 'frontend');
    sql('drill', `INSERT INTO "Areas" (name, location, "riskLevel", created_at, updated_at)
      VALUES ('snapshot', '{"latitude":42,"longitude":13}', 'low', now(), now())`);
    verifyApi('snapshot');
    sql('drill', `INSERT INTO users (username,password,"createdAt","updatedAt")
      SELECT 'sample-' || i, 'invalid', now(), now() FROM generate_series(1,1000) i`);
    const expected = sql('drill', check);
    if (!expected.startsWith('1000|')) throw Error('Unexpected source data');
    pg('pg_dump', '-U', 'drill', '-Fc', '-f', '/tmp/drill.dump', 'drill');
    if (encrypted) await encryptedRoundTrip();
    // Only the source receives this post-backup change. A successful read of the
    // wrong database must fail the drill in both directions.
    sql('drill', `UPDATE "Areas" SET name='source-only', updated_at=now() WHERE name='snapshot'`);
    verifyApi('source-only');
    const start = performance.now();
    pg('createdb', '-U', 'drill', 'recovered');
    pg('pg_restore', '-U', 'drill', '--exit-on-error', '-d', 'recovered', encrypted ? '/tmp/recovered.dump' : '/tmp/drill.dump');
    if (sql('recovered', check) !== expected) throw Error('Restore mismatch');
    console.log('Restore verified (create + restore + check):', Math.round(performance.now() - start), 'ms');
    try {
      switchBackend('recovered', 'snapshot');
      console.log('Recovery through API (including restore):', Math.round(performance.now() - start), 'ms');
    } finally {
      console.log('Rolling back to the original isolated database');
      switchBackend('drill', 'source-only');
    }
    if (sql('drill', check) !== expected) throw Error('Source changed during rollback');
  } catch (error) {
    console.error(compose('ps', '-a'));
    throw error;
  } finally {
    compose('down', '--volumes', '--rmi', 'local');
  }
}

main().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
