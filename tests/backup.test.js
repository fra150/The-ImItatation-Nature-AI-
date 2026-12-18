const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const childProcess = require('child_process');
const { spawnSync } = childProcess;
const { EventEmitter } = require('events');
const sqlite3 = require('sqlite3');

const { runBackup } = require('../scripts/backup');

const REPO_ROOT = path.resolve(__dirname, '..');
const DAY_MS = 24 * 60 * 60 * 1000;
const tempDirs = [];

function makeTempDir() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inai-backup-test-'));
  tempDirs.push(dir);
  return dir;
}

function openSqlite(filePath, mode = sqlite3.OPEN_READWRITE | sqlite3.OPEN_CREATE) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(filePath, mode, (error) => {
      if (error) reject(error);
      else resolve(db);
    });
  });
}

function sqliteRun(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function onRun(error) {
      if (error) reject(error);
      else resolve(this);
    });
  });
}

function sqliteAll(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (error, rows) => {
      if (error) reject(error);
      else resolve(rows);
    });
  });
}

function closeSqlite(db) {
  return new Promise((resolve, reject) => {
    db.close((error) => {
      if (error) reject(error);
      else resolve();
    });
  });
}

async function createSourceDb(dir) {
  const filePath = path.join(dir, 'source.sqlite');
  const db = await openSqlite(filePath);
  try {
    await sqliteRun(db, 'CREATE TABLE areas (id INTEGER PRIMARY KEY, name TEXT NOT NULL, risk TEXT)');
    await sqliteRun(db, 'CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT NOT NULL)');
    await sqliteRun(db, 'INSERT INTO areas (name, risk) VALUES (?, ?)', ['Parco Etna', 'high']);
    await sqliteRun(db, 'INSERT INTO areas (name, risk) VALUES (?, ?)', ['Gennargentu', 'medium']);
    await sqliteRun(db, 'INSERT INTO users (username) VALUES (?)', ['francesco']);
  } finally {
    await closeSqlite(db);
  }
  return filePath;
}

async function readRestoredDb(gzPath, dir) {
  const raw = zlib.gunzipSync(fs.readFileSync(gzPath));
  const restoredPath = path.join(dir, `restored-${Date.now()}-${Math.random().toString(16).slice(2)}.sqlite`);
  fs.writeFileSync(restoredPath, raw);
  const db = await openSqlite(restoredPath, sqlite3.OPEN_READONLY);
  return { db, restoredPath };
}

afterAll(() => {
  for (const dir of tempDirs) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('scripts/backup.js — SQLite', () => {
  test('crea un .sqlite.gz riapribile e verificato, senza modificare la sorgente', async () => {
    const dir = makeTempDir();
    const source = await createSourceDb(dir);
    const sourceBefore = fs.readFileSync(source);
    const outDir = path.join(dir, 'backups');

    const summary = await runBackup({
      dialect: 'sqlite',
      dbPath: source,
      outDir,
      retentionDays: 7,
    });

    expect(summary.ok).toBe(true);
    expect(summary.dryRun).toBe(false);
    expect(summary.dialect).toBe('sqlite');
    expect(summary.file).toMatch(/backup-sqlite-\d{8}-\d{6}-\d{3}\.sqlite\.gz$/);
    expect(fs.existsSync(summary.file)).toBe(true);
    expect(summary.size).toBeGreaterThan(0);
    expect(summary.size).toBe(fs.statSync(summary.file).size);
    expect(summary.verification).toMatch(/integrity_check ok/);

    // Nella cartella deve restare solo il backup finale: nessun tmp/verify.
    expect(fs.readdirSync(outDir)).toEqual([path.basename(summary.file)]);

    const { db, restoredPath } = await readRestoredDb(summary.file, dir);
    try {
      const integrity = await sqliteAll(db, 'PRAGMA integrity_check');
      expect(integrity).toEqual([{ integrity_check: 'ok' }]);
      const areas = await sqliteAll(db, 'SELECT name, risk FROM areas ORDER BY id');
      expect(areas).toEqual([
        { name: 'Parco Etna', risk: 'high' },
        { name: 'Gennargentu', risk: 'medium' },
      ]);
      const users = await sqliteAll(db, 'SELECT username FROM users');
      expect(users).toEqual([{ username: 'francesco' }]);
    } finally {
      await closeSqlite(db);
      fs.rmSync(restoredPath, { force: true });
    }

    // VACUUM INTO su connessione read-only non deve toccare il DB di sviluppo.
    expect(fs.readFileSync(source).equals(sourceBefore)).toBe(true);
  });

  test('applica la retention solo ai backup più vecchi e non tocca file estranei', async () => {
    const dir = makeTempDir();
    const source = await createSourceDb(dir);
    const outDir = path.join(dir, 'backups');
    fs.mkdirSync(outDir, { recursive: true });

    const oldBackup = path.join(outDir, 'backup-sqlite-20200101-000000-000.sqlite.gz');
    const recentBackup = path.join(outDir, 'backup-sqlite-20260101-000000-000.sqlite.gz');
    const unrelated = path.join(outDir, 'note-operative.txt');
    fs.writeFileSync(oldBackup, 'old-dummy');
    fs.writeFileSync(recentBackup, 'recent-dummy');
    fs.writeFileSync(unrelated, 'non e un backup');
    const tenDaysAgo = new Date(Date.now() - 10 * DAY_MS);
    fs.utimesSync(oldBackup, tenDaysAgo, tenDaysAgo);
    fs.utimesSync(unrelated, tenDaysAgo, tenDaysAgo);

    const summary = await runBackup({
      dialect: 'sqlite',
      dbPath: source,
      outDir,
      retentionDays: 7,
    });

    expect(summary.removed).toEqual([path.basename(oldBackup)]);
    expect(fs.existsSync(oldBackup)).toBe(false);
    expect(fs.existsSync(recentBackup)).toBe(true);
    expect(fs.existsSync(unrelated)).toBe(true);
    expect(fs.existsSync(summary.file)).toBe(true);
  });

  test('dry-run non crea file né cartelle e non elimina nulla', async () => {
    const dir = makeTempDir();
    const source = await createSourceDb(dir);
    const outDir = path.join(dir, 'backups');
    fs.mkdirSync(outDir, { recursive: true });

    const oldBackup = path.join(outDir, 'backup-sqlite-20200101-000000-000.sqlite.gz');
    fs.writeFileSync(oldBackup, 'old-dummy');
    const tenDaysAgo = new Date(Date.now() - 10 * DAY_MS);
    fs.utimesSync(oldBackup, tenDaysAgo, tenDaysAgo);
    const before = fs.readdirSync(outDir).sort();

    const summary = await runBackup({
      dialect: 'sqlite',
      dbPath: source,
      outDir,
      retentionDays: 1,
      dryRun: true,
    });

    expect(summary.dryRun).toBe(true);
    expect(summary.removed).toEqual([]);
    expect(summary.wouldRemove).toEqual([path.basename(oldBackup)]);
    expect(fs.existsSync(summary.file)).toBe(false);
    expect(fs.readdirSync(outDir).sort()).toEqual(before);
    expect(fs.existsSync(oldBackup)).toBe(true);

    // Anche con una cartella inesistente il dry-run non deve crearla.
    const missingOutDir = path.join(dir, 'non-esiste');
    const missingSummary = await runBackup({
      dialect: 'sqlite',
      dbPath: source,
      outDir: missingOutDir,
      retentionDays: 7,
      dryRun: true,
    });
    expect(missingSummary.wouldRemove).toEqual([]);
    expect(fs.existsSync(missingOutDir)).toBe(false);
  });

  test('se il backup fallisce non applica la retention', async () => {
    const dir = makeTempDir();
    const outDir = path.join(dir, 'backups');
    fs.mkdirSync(outDir, { recursive: true });

    const oldBackup = path.join(outDir, 'backup-sqlite-20200101-000000-000.sqlite.gz');
    fs.writeFileSync(oldBackup, 'old-dummy');
    const tenDaysAgo = new Date(Date.now() - 10 * DAY_MS);
    fs.utimesSync(oldBackup, tenDaysAgo, tenDaysAgo);

    await expect(
      runBackup({
        dialect: 'sqlite',
        dbPath: path.join(dir, 'database-inesistente.sqlite'),
        outDir,
        retentionDays: 1,
      }),
    ).rejects.toMatchObject({ code: 'SQLITE_DB_MISSING', exitCode: 1 });

    expect(fs.existsSync(oldBackup)).toBe(true);
    expect(fs.readdirSync(outDir)).toEqual([path.basename(oldBackup)]);
  });

  test('pg_dump mancante -> exit code dedicato, nessuna cartella creata e nessuna password nel messaggio', async () => {
    const dir = makeTempDir();
    const outDir = path.join(dir, 'pg-backups');
    const password = 'sup3r-segreto';

    let error;
    try {
      await runBackup({
        dialect: 'postgres',
        databaseUrl: `postgresql://backup_user:${password}@127.0.0.1:5432/pilot_db`,
        pgDumpBin: 'inai-pg_dump-inesistente-per-test',
        outDir,
        retentionDays: 7,
      });
    } catch (caught) {
      error = caught;
    }

    expect(error).toBeDefined();
    expect(error.code).toBe('PG_DUMP_MISSING');
    expect(error.exitCode).toBe(3);
    expect(error.message).toMatch(/pg_dump/);
    expect(error.message).not.toContain(password);
    expect(fs.existsSync(outDir)).toBe(false);
  });

  test('CLI: node scripts/backup.js crea il backup ed esce con 0', async () => {
    const dir = makeTempDir();
    const source = await createSourceDb(dir);
    const outDir = path.join(dir, 'cli-backups');
    const env = { ...process.env, DB_DIALECT: 'sqlite', DB_STORAGE: source };
    delete env.DATABASE_URL;

    const result = spawnSync(
      process.execPath,
      [path.join(REPO_ROOT, 'scripts', 'backup.js'), '--out', outDir, '--retention-days', '7'],
      { cwd: REPO_ROOT, env, encoding: 'utf8', timeout: 60000 },
    );

    expect(result.status).toBe(0);
    expect(result.stderr).toBe('');
    expect(result.stdout).toMatch(/Backup sqlite completato/);
    expect(result.stdout).toMatch(/Dimensione: \d+ byte/);

    const files = fs.readdirSync(outDir).filter((name) => /^backup-sqlite-.*\.sqlite\.gz$/.test(name));
    expect(files).toHaveLength(1);
  });
});

describe('backup PostgreSQL con client simulati', () => {
  const dumpBin = path.join(os.tmpdir(), 'PostgreSQL 16', 'pg_dump.exe');
  const restoreBin = path.join(os.tmpdir(), 'PostgreSQL 16', 'pg_restore.exe');
  const databaseUrl = 'postgresql://backup:secret@db.invalid/pilot';
  const previous = 'backup-postgres-20200101-000000-000.dump';

  function simulate({ restoreStatus = 0, bytes = 'PGDMPmock' } = {}) {
    jest.replaceProperty(process, 'env', {
      ...process.env, PG_DUMP_BIN: dumpBin, PG_RESTORE_BIN: '', DATABASE_URL: databaseUrl,
      DB_PASS: 'secret', PGPASSWORD: 'password', PGHOST: 'unused', JWT_SECRET: 'private',
    });
    const version = jest.spyOn(childProcess, 'spawnSync').mockImplementation(bin => ({
      status: 0, stdout: path.basename(bin) + ' 16', stderr: '',
    }));
    const run = jest.spyOn(childProcess, 'spawn').mockImplementation((bin, args) => {
      const child = Object.assign(new EventEmitter(), { stderr: new EventEmitter() });
      if (bin === dumpBin) fs.writeFileSync(args[args.indexOf('--file') + 1], bytes);
      setImmediate(() => child.emit('close', bin === dumpBin ? 0 : restoreStatus));
      return child;
    });
    const outDir = makeTempDir();
    const old = path.join(outDir, previous);
    fs.writeFileSync(old, 'previous');
    fs.utimesSync(old, new Date(0), new Date(0));
    return { version, run, opts: { dialect: 'postgres', outDir, retentionDays: 1 } };
  }

  afterEach(() => jest.restoreAllMocks());

  test('un archivio troncato con header PGDMP non viene pubblicato né attiva la retention', async () => {
    const { run, opts } = simulate({ restoreStatus: 1, bytes: 'PGDMP' });
    await expect(runBackup(opts)).rejects.toMatchObject({ code: 'PG_RESTORE_FAILED', exitCode: 1 });
    expect(run).toHaveBeenCalledTimes(2);
    expect(fs.readdirSync(opts.outDir)).toEqual([previous]);
  });

  test('pg_restore legge tutti i dati offline prima della pubblicazione, senza ereditare credenziali', async () => {
    const { run, opts, version } = simulate();
    const result = await runBackup(opts);
    expect(result.removed).toEqual([previous]);
    expect(fs.readFileSync(result.file, 'utf8')).toBe('PGDMPmock');
    expect(run).toHaveBeenCalledTimes(2);
    const [[, dumpArgs, dumpOptions], [bin, args, restoreOptions]] = run.mock.calls;
    expect(dumpOptions.env.PGPASSWORD).toBe('secret');
    expect(bin).toBe(restoreBin);
    const temp = dumpArgs[dumpArgs.indexOf('--file') + 1];
    expect(args).toEqual(['--format=custom', '--exit-on-error', '--no-password', '--file', os.devNull, temp]);
    for (const options of [restoreOptions, version.mock.calls[1][2]]) {
      expect(Object.keys(options.env).filter(key => /^(PG|DB_|DATABASE_URL|JWT_SECRET)/i.test(key))).toEqual([]);
    }
  });

  test('PG_RESTORE_BIN è prioritario e un client mancante blocca anche pg_dump', async () => {
    const { version, run, opts } = simulate();
    process.env.PG_RESTORE_BIN = 'custom-restore';
    version.mockReturnValueOnce({ status: 0, stdout: 'pg_dump' }).mockReturnValueOnce({ error: { code: 'ENOENT' } });
    await expect(runBackup(opts)).rejects.toMatchObject({ code: 'PG_RESTORE_MISSING', exitCode: 3 });
    expect(version.mock.calls[1][0]).toBe('custom-restore');
    expect(run).not.toHaveBeenCalled();
    expect(fs.readdirSync(opts.outDir)).toEqual([previous]);
  });
});

test('retention isolata per formato e protezione del nuovo backup anche con orologio avanti', async () => {
  const outDir = makeTempDir();
  const dbPath = await createSourceDb(outDir);
  const names = ['backup-postgres-20200101-000000-000.dump', 'backup-sqlite-20200101-000000-000.dump'];
  for (const name of names) fs.writeFileSync(path.join(outDir, name), 'keep');
  const opts = { dialect: 'sqlite', dbPath, outDir, now: new Date(Date.now() + 10 * DAY_MS) };
  expect((await runBackup({ ...opts, dryRun: true })).wouldRemove).toEqual([]);
  const result = await runBackup(opts);
  expect(result.removed).toEqual([]);
  expect(fs.existsSync(result.file)).toBe(true);
  for (const name of names) expect(fs.readFileSync(path.join(outDir, name), 'utf8')).toBe('keep');
});

test('due backup con timestamp identico pubblicano un solo file integro', async () => {
  const dir = makeTempDir();
  const opts = { dialect: 'sqlite', dbPath: await createSourceDb(dir), outDir: path.join(dir, 'out'), now: new Date() };
  const results = await Promise.allSettled([runBackup(opts), runBackup(opts)]);
  const success = results.filter(r => r.status === 'fulfilled');
  expect(success).toHaveLength(1);
  expect(fs.readdirSync(opts.outDir)).toEqual([path.basename(success[0].value.file)]);
  const { db } = await readRestoredDb(success[0].value.file, dir);
  try {
    expect(await sqliteAll(db, 'PRAGMA integrity_check')).toEqual([{ integrity_check: 'ok' }]);
  } finally {
    await closeSqlite(db);
  }
});

test('senza configurazione usa SQLite e gestisce gli indirizzi IPv6 PostgreSQL', () => {
  const { resolveDialect, resolvePostgresTarget } = require('../scripts/backup');
  const original = process.env;
  try {
    process.env = {};
    expect(resolveDialect()).toBe('sqlite');
    const opts = { databaseUrl: 'postgres://[::1]:5432/example' };
    expect(resolveDialect(opts)).toBe('postgres');
    expect(resolvePostgresTarget(opts).host).toBe('::1');
  } finally {
    process.env = original;
  }
});

test('una sorgente SQLite troncata non sostituisce gli archivi esistenti', async () => {
  const dir = makeTempDir();
  const outDir = path.join(dir, 'out');
  const dbPath = await createSourceDb(dir);
  const opts = { dialect: 'sqlite', dbPath, outDir, retentionDays: 1 };
  const last = await runBackup(opts);
  const old = new Date(Date.now() - 3 * DAY_MS);
  fs.utimesSync(last.file, old, old);
  fs.truncateSync(dbPath);
  await expect(runBackup(opts)).rejects.toMatchObject({ code: 'SQLITE_DB_EMPTY' });
  expect(fs.readdirSync(outDir)).toEqual([path.basename(last.file)]);
});

test('una sorgente SQLite troncata a metà pagina non produce un backup vuoto valido', async () => {
  const dir = makeTempDir();
  const outDir = path.join(dir, 'out');
  const dbPath = path.join(dir, 'truncated.sqlite');
  const db = await openSqlite(dbPath);
  try {
    await sqliteRun(db, 'PRAGMA page_size = 4096');
    await sqliteRun(db, 'CREATE TABLE items (id INTEGER PRIMARY KEY, name TEXT NOT NULL)');
    for (const name of ['a', 'b', 'c', 'd', 'e']) {
      await sqliteRun(db, 'INSERT INTO items (name) VALUES (?)', [name]);
    }
  } finally {
    await closeSqlite(db);
  }
  expect(fs.statSync(dbPath).size).toBe(8192);

  const opts = { dialect: 'sqlite', dbPath, outDir, retentionDays: 1 };
  const last = await runBackup(opts);
  const old = new Date(Date.now() - 3 * DAY_MS);
  fs.utimesSync(last.file, old, old);
  fs.truncateSync(dbPath, 4097);

  await expect(runBackup(opts)).rejects.toMatchObject({
    code: 'SQLITE_DB_INVALID',
    exitCode: 1,
  });
  expect(fs.readdirSync(outDir)).toEqual([path.basename(last.file)]);
});

test('una sorgente SQLite con pagina corrotta fallisce integrity_check prima del backup', async () => {
  const dir = makeTempDir();
  const outDir = path.join(dir, 'out');
  const dbPath = await createSourceDb(dir);
  const opts = { dialect: 'sqlite', dbPath, outDir, retentionDays: 1 };
  const last = await runBackup(opts);
  const old = new Date(Date.now() - 3 * DAY_MS);
  fs.utimesSync(last.file, old, old);

  // Le pagine 1 e 2 contengono schema e dati: azzerare l'header della pagina 2
  // lascia intatti magic, page size e conteggio pagine, ma corrompe il btree.
  const handle = fs.openSync(dbPath, 'r+');
  try {
    fs.writeSync(handle, Buffer.from([0xff]), 0, 1, 4096);
  } finally {
    fs.closeSync(handle);
  }

  await expect(runBackup(opts)).rejects.toMatchObject({
    code: 'SQLITE_INTEGRITY_FAILED',
    exitCode: 1,
  });
  expect(fs.readdirSync(outDir)).toEqual([path.basename(last.file)]);
});

test('la chiave del backup remoto non viene alterata silenziosamente', async () => {
  const { runJob } = require('../scripts/backup-offsite');
  const dir = makeTempDir();
  const env = {
    OFFSITE_DIR: dir, OFFSITE_ID: 'test',
    OFFSITE_KEY_FILE: path.join(dir, 'key'),
    OFFSITE_WEBHOOK_FILE: path.join(dir, 'monitor'),
  };
  fs.writeFileSync(env.OFFSITE_KEY_FILE, ' ' + 'x'.repeat(32) + '\n');
  fs.writeFileSync(env.OFFSITE_WEBHOOK_FILE, 'https://test.invalid/');
  fs.writeFileSync(path.join(dir, '.nature-backup-target'), 'test');
  const backup = jest.fn();
  const notify = jest.fn(async () => ({ ok: true }));
  await expect(runJob(env, backup, notify)).rejects.toThrow('config failed');
  expect(backup).not.toHaveBeenCalled();
  expect(notify).toHaveBeenCalledTimes(1);
  expect(JSON.parse(notify.mock.calls[0][1].body).status).toBe('failed');
});
