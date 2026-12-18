#!/usr/bin/env node
'use strict';

// scripts/backup.js — backup verificabile per SQLite e PostgreSQL.
//
// Uso:
//   node scripts/backup.js [--out <dir>] [--retention-days <giorni>] [--dry-run]
//
// SQLite: valida header e integrità della sorgente, VACUUM INTO su un file
// temporaneo nella dir di output, verifica `PRAGMA integrity_check`, gzip,
// verifica del gzip decompresso (il backup è riapribile e contiene un DB SQLite
// valido), poi retention.
//
// PostgreSQL (DB_DIALECT=postgres o DATABASE_URL): pg_dump in formato custom,
// lettura integrale con pg_restore offline e rename finale. Solo pg_dump
// riceve la password nella env del processo figlio (PGPASSWORD).
//
// Exit code: 0 ok, 1 backup/verifica fallita, 2 argomenti/config non validi,
// 3 pg_dump o pg_restore non trovato.
//
// Progettato per girare anche a caldo: VACUUM INTO legge uno snapshot
// consistente e non modifica il database sorgente. Per PostgreSQL pg_dump
// lavora su una transazione consistente lato server.

require('dotenv').config();

const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const zlib = require('zlib');
const { promisify } = require('util');
const childProcess = require('child_process');
const { devNull } = require('os');
const sqlite3 = require('sqlite3');

const gzip = promisify(zlib.gzip);
const gunzip = promisify(zlib.gunzip);

const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_OUT_DIR = path.join(REPO_ROOT, 'backups');
const DEFAULT_RETENTION_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

// Solo i file prodotti da questo script sono candidati alla retention: un
// `notes.txt` o un dump copiato a mano nella stessa cartella non vengono
// mai cancellati.
const BACKUP_FILE_RE = /^backup-(?:sqlite-\d{8}-\d{6}-\d{3}\.sqlite\.gz|postgres-\d{8}-\d{6}-\d{3}\.dump)$/;

const EXIT_CODES = Object.freeze({
  OK: 0,
  FAILURE: 1,
  USAGE: 2,
  PG_DUMP_MISSING: 3,
  PG_RESTORE_MISSING: 3,
});

class BackupError extends Error {
  constructor(message, { exitCode = EXIT_CODES.FAILURE, code = 'BACKUP_FAILED', cause } = {}) {
    super(message);
    this.name = 'BackupError';
    this.exitCode = exitCode;
    this.code = code;
    if (cause) this.cause = cause;
  }
}

// ---------------------------------------------------------------------------
// Argomenti CLI
// ---------------------------------------------------------------------------

const HELP = `Uso: node scripts/backup.js [opzioni]

Opzioni:
  --out <dir>              Cartella di output (default: ./backups).
  --retention-days <n>     Elimina i backup più vecchi di n giorni dopo un
                           backup riuscito. 0 disabilita la retention
                           (default: ${DEFAULT_RETENTION_DAYS}).
  --dry-run                Mostra cosa verrebbe creato/eliminato senza scrivere.
  -h, --help               Mostra questo aiuto.

Dialect: DB_DIALECT=sqlite (default) oppure DB_DIALECT=postgres / DATABASE_URL.
Variabili SQLite: DB_STORAGE (default: ./database.sqlite).
Variabili PostgreSQL: DATABASE_URL oppure DB_HOST/DB_PORT/DB_NAME/DB_USER/DB_PASS.
PostgreSQL richiede pg_dump e pg_restore. Usare PG_DUMP_BIN e PG_RESTORE_BIN
per indicare percorsi personalizzati. La verifica non si collega al database.

Exit code: 0 ok, 1 errore, 2 argomenti/config, 3 pg_dump o pg_restore mancante.`;

function usageError(message) {
  return new BackupError(message, { exitCode: EXIT_CODES.USAGE, code: 'INVALID_ARGUMENTS' });
}

function parseRetentionDays(raw) {
  if (raw === undefined) return DEFAULT_RETENTION_DAYS;
  if (!/^\d+$/.test(String(raw))) {
    throw usageError(`--retention-days deve essere un intero >= 0 (ricevuto: "${raw}")`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw usageError(`--retention-days deve essere un intero >= 0 (ricevuto: "${raw}")`);
  }
  return value;
}

function parseArgs(argv = process.argv.slice(2)) {
  const options = {
    outDir: undefined,
    retentionDays: DEFAULT_RETENTION_DAYS,
    dryRun: false,
    help: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      options.help = true;
    } else if (arg === '--dry-run') {
      options.dryRun = true;
    } else if (arg === '--out' || arg.startsWith('--out=')) {
      const value = arg === '--out' ? argv[++i] : arg.slice('--out='.length);
      if (!value || value.startsWith('--')) throw usageError('--out richiede un percorso');
      options.outDir = value;
    } else if (arg === '--retention-days' || arg.startsWith('--retention-days=')) {
      const value = arg === '--retention-days' ? argv[++i] : arg.slice('--retention-days='.length);
      if (value === undefined) throw usageError('--retention-days richiede un valore');
      options.retentionDays = parseRetentionDays(value);
    } else {
      throw usageError(`Argomento non riconosciuto: "${arg}" (usa --help)`);
    }
  }

  return options;
}

// ---------------------------------------------------------------------------
// Configurazione
// ---------------------------------------------------------------------------

function normalizeOptions(raw = {}) {
  const outDir = path.resolve(process.cwd(), raw.outDir || raw.out || DEFAULT_OUT_DIR);
  const retentionDays = raw.retentionDays === undefined
    ? DEFAULT_RETENTION_DAYS
    : parseRetentionDays(raw.retentionDays);

  return {
    ...raw,
    outDir,
    retentionDays,
    dryRun: Boolean(raw.dryRun),
    now: raw.now instanceof Date ? raw.now : new Date(),
  };
}

function resolveDialect(options = {}) {
  if (options.dialect) {
    const value = String(options.dialect).toLowerCase();
    if (value === 'sqlite') return 'sqlite';
    if (value === 'postgres' || value === 'postgresql') return 'postgres';
    throw new BackupError(`Dialect "${options.dialect}" non supportato (sqlite|postgres).`, {
      exitCode: EXIT_CODES.USAGE,
      code: 'UNSUPPORTED_DIALECT',
    });
  }

  // Stessa precedenza di src/config/database.js: DB_DIALECT=sqlite vince
  // esplicitamente sul DATABASE_URL (un .env può contenere entrambi).
  const configured = String(process.env.DB_DIALECT || '').trim().toLowerCase();
  if (configured === 'sqlite') return 'sqlite';
  if (configured === 'postgres' || configured === 'postgresql') return 'postgres';
  if (!configured) return options.databaseUrl || process.env.DATABASE_URL?.trim() ? 'postgres' : 'sqlite';
  if (configured === 'mysql' || configured === 'mariadb') {
    throw new BackupError(
      `Dialect "${configured}" non supportato da questo script (sqlite|postgres). ` +
        'Per MySQL usare mysqldump e una procedura dedicata.',
      { exitCode: EXIT_CODES.USAGE, code: 'UNSUPPORTED_DIALECT' },
    );
  }
  throw new BackupError(
    `Dialect "${configured || '(vuoto)'}" non supportato da questo script (sqlite|postgres).`,
    { exitCode: EXIT_CODES.USAGE, code: 'UNSUPPORTED_DIALECT' },
  );
}

function sslModeFromEnv() {
  if (String(process.env.DB_SSL || '').trim().toLowerCase() !== 'true') return undefined;
  // Replica il default di src/config/database.js: verifica del certificato
  // attiva, disattivabile solo esplicitamente.
  return String(process.env.DB_SSL_REJECT_UNAUTHORIZED || 'true').trim().toLowerCase() === 'false'
    ? 'require'
    : 'verify-full';
}

function resolveSqlitePath(options = {}) {
  const configured = options.dbPath || process.env.DB_STORAGE || path.join(REPO_ROOT, 'database.sqlite');
  if (configured === ':memory:') {
    throw new BackupError('DB_STORAGE=:memory: non è un database su disco: impossibile fare backup.', {
      exitCode: EXIT_CODES.USAGE,
      code: 'SQLITE_MEMORY_DB',
    });
  }
  return path.resolve(process.cwd(), configured);
}

function decode(value) {
  if (!value) return '';
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function resolvePostgresTarget(options = {}) {
  const rawUrl = options.databaseUrl || process.env.DATABASE_URL;

  if (rawUrl) {
    let url;
    try {
      url = new URL(rawUrl);
    } catch {
      throw new BackupError('DATABASE_URL non valida (formato atteso: postgres://user:pass@host:port/db).', {
        exitCode: EXIT_CODES.USAGE,
        code: 'INVALID_DATABASE_URL',
      });
    }
    if (url.protocol !== 'postgres:' && url.protocol !== 'postgresql:') {
      throw new BackupError('DATABASE_URL deve usare lo schema postgres:// o postgresql://.', {
        exitCode: EXIT_CODES.USAGE,
        code: 'INVALID_DATABASE_URL',
      });
    }
    const database = decode(url.pathname.replace(/^\//, ''));
    if (!database) {
      throw new BackupError('DATABASE_URL non contiene il nome del database.', {
        exitCode: EXIT_CODES.USAGE,
        code: 'INVALID_DATABASE_URL',
      });
    }
    return {
      host: url.hostname.replace(/^\[|\]$/g, '') || undefined,
      port: url.port || undefined,
      user: decode(url.username) || undefined,
      password: decode(url.password) || undefined,
      database,
      sslmode: url.searchParams.get('sslmode') || process.env.PGSSLMODE || sslModeFromEnv(),
    };
  }

  const database = process.env.DB_NAME;
  if (!database) {
    throw new BackupError(
      'Configurazione PostgreSQL incompleta: impostare DATABASE_URL oppure DB_NAME (con DB_HOST/DB_USER/DB_PASS).',
      { exitCode: EXIT_CODES.USAGE, code: 'MISSING_PG_CONFIG' },
    );
  }

  return {
    host: process.env.DB_HOST || 'localhost',
    port: process.env.DB_PORT || '5432',
    user: process.env.DB_USER || undefined,
    password: process.env.DB_PASS || undefined,
    database,
    sslmode: process.env.PGSSLMODE || sslModeFromEnv(),
  };
}

function displayPgTarget(target) {
  const host = target.host || 'localhost';
  const port = target.port ? `:${target.port}` : '';
  return `${target.database}@${host}${port}${target.user ? ` (utente ${target.user})` : ''}`;
}

// Nasconde credenziali che potrebbero comparire in un messaggio di errore di
// libpq o in un URL stampato per sbaglio.
function sanitize(text, target = {}) {
  let value = String(text || '');
  if (target.password) {
    // La password può comparire decodificata o ancora URL-encoded.
    const secrets = new Set([target.password, encodeURIComponent(target.password)]);
    for (const secret of secrets) {
      if (secret) value = value.split(secret).join('***');
    }
  }
  if (target.host) {
    value = value.replace(
      /(postgres(?:ql)?:\/\/)[^\s/@]+(?::[^\s/@]*)?@/gi,
      '$1***:***@',
    );
  }
  return value;
}

// ---------------------------------------------------------------------------
// Utilità file
// ---------------------------------------------------------------------------

function pad(value, length = 2) {
  return String(value).padStart(length, '0');
}

function formatTimestamp(date = new Date()) {
  return (
    `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-` +
    `${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}-` +
    `${pad(date.getMilliseconds(), 3)}`
  );
}

function buildArtifactPaths(outDir, dialect, now) {
  const base = `backup-${dialect}-${formatTimestamp(now)}`;
  if (dialect === 'sqlite') {
    return {
      base,
      tmpPath: path.join(outDir, `${base}.sqlite.tmp`),
      finalPath: path.join(outDir, `${base}.sqlite.gz`),
    };
  }
  return {
    base,
    tmpPath: path.join(outDir, `${base}.dump.tmp`),
    finalPath: path.join(outDir, `${base}.dump`),
  };
}

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace('.', ',')} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`;
}

async function safeUnlink(filePath) {
  try {
    await fsp.unlink(filePath);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

async function assertFileDoesNotExist(filePath, label) {
  try {
    await fsp.access(filePath);
  } catch (error) {
    if (error.code === 'ENOENT') return;
    throw error;
  }
  throw new BackupError(`${label} esiste già: ${filePath}. Riprovare tra un secondo.`, {
    code: 'OUTPUT_ALREADY_EXISTS',
  });
}

// ---------------------------------------------------------------------------
// SQLite
// ---------------------------------------------------------------------------

function openSqlite(filePath, mode) {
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

async function assertSqliteIntegrity(filePath) {
  let db;
  try {
    db = await openSqlite(filePath, sqlite3.OPEN_READONLY);
    const rows = await sqliteAll(db, 'PRAGMA integrity_check');
    const messages = rows.map((row) => Object.values(row)[0]);
    if (messages.length !== 1 || String(messages[0]).toLowerCase() !== 'ok') {
      throw new BackupError(
        `Verifica SQLite fallita per ${filePath}: ${messages.slice(0, 5).join('; ') || 'risposta vuota'}`,
        { code: 'SQLITE_INTEGRITY_FAILED' },
      );
    }
    // Una seconda lettura del catalogo dimostra che il file è realmente
    // apribile dal processo di backup (non solo un header valido).
    await sqliteAll(db, 'SELECT name FROM sqlite_master LIMIT 1');
    return true;
  } catch (error) {
    if (error instanceof BackupError) throw error;
    throw new BackupError(`Impossibile verificare il backup SQLite (${filePath}): ${error.message}`, {
      code: 'SQLITE_INTEGRITY_FAILED',
      cause: error,
    });
  } finally {
    if (db) await closeSqlite(db).catch(() => {});
  }
}

// Un file SQLite troncato ma non vuoto può essere ancora aperto da SQLite.
// Senza questo controllo `VACUUM INTO` produrrebbe un backup valido ma vuoto
// (o parziale) e la retention potrebbe cancellare le copie sane.
const SQLITE_HEADER_SIZE = 100;
const SQLITE_MAGIC = 'SQLite format 3\u0000';

async function assertSqliteHeader(filePath, fileSize) {
  if (fileSize < SQLITE_HEADER_SIZE) {
    throw new BackupError(`Database SQLite troncato (${fileSize} byte): ${filePath}`, {
      code: 'SQLITE_DB_INVALID',
    });
  }
  const header = Buffer.alloc(SQLITE_HEADER_SIZE);
  const handle = await fsp.open(filePath, 'r');
  let bytesRead;
  try {
    ({ bytesRead } = await handle.read(header, 0, header.length, 0));
  } finally {
    await handle.close();
  }
  if (bytesRead < SQLITE_HEADER_SIZE || header.subarray(0, 16).toString('latin1') !== SQLITE_MAGIC) {
    throw new BackupError(`Database SQLite non valido (header assente o corrotto): ${filePath}`, {
      code: 'SQLITE_DB_INVALID',
    });
  }
  const rawPageSize = header.readUInt16BE(16);
  const pageSize = rawPageSize === 1 ? 65536 : rawPageSize;
  if (pageSize < 512 || pageSize > 65536 || (pageSize & (pageSize - 1)) !== 0) {
    throw new BackupError(`Database SQLite non valido (page size ${rawPageSize}): ${filePath}`, {
      code: 'SQLITE_DB_INVALID',
    });
  }
  if (fileSize % pageSize !== 0) {
    throw new BackupError(
      `Database SQLite troncato o non allineato a ${pageSize} byte (${fileSize} byte): ${filePath}`,
      { code: 'SQLITE_DB_INVALID' },
    );
  }
  // L'in-header database size è valido solo se version-valid-for coincide con
  // il change counter (offset 24 e 92). In modalità WAL il file principale può
  // restare indietro rispetto al WAL, ma la sua dimensione resta coerente con
  // l'header fino al checkpoint.
  const changeCounter = header.readUInt32BE(24);
  const headerPages = header.readUInt32BE(28);
  const versionValidFor = header.readUInt32BE(92);
  const filePages = fileSize / pageSize;
  if (changeCounter === versionValidFor && headerPages !== 0 && headerPages !== filePages) {
    throw new BackupError(
      `Database SQLite troncato: header ${headerPages} pagine, file ${filePages} pagine: ${filePath}`,
      { code: 'SQLITE_DB_INVALID' },
    );
  }
}

async function vacuumInto(sourcePath, targetPath) {
  let db;
  try {
    db = await openSqlite(sourcePath, sqlite3.OPEN_READONLY);
    if (typeof db.configure === 'function') db.configure('busyTimeout', 10000);
    await sqliteRun(db, 'VACUUM INTO ?', [targetPath]);
  } catch (error) {
    throw new BackupError(`VACUUM INTO fallito: ${error.message}`, {
      code: 'SQLITE_VACUUM_FAILED',
      cause: error,
    });
  } finally {
    if (db) await closeSqlite(db).catch(() => {});
  }
}

async function verifyGzippedSqlite(gzPath, outDir) {
  const compressed = await fsp.readFile(gzPath);
  if (compressed.length < 18 || compressed[0] !== 0x1f || compressed[1] !== 0x8b) {
    throw new BackupError(`Il file prodotto non è un gzip valido: ${gzPath}`, {
      code: 'GZIP_INVALID',
    });
  }

  let raw;
  try {
    raw = await gunzip(compressed);
  } catch (error) {
    throw new BackupError(`Gzip corrotto (${gzPath}): ${error.message}`, {
      code: 'GZIP_INVALID',
      cause: error,
    });
  }

  if (raw.subarray(0, 16).toString('latin1') !== 'SQLite format 3\u0000') {
    throw new BackupError(`Il contenuto decompresso non è un database SQLite: ${gzPath}`, {
      code: 'SQLITE_INTEGRITY_FAILED',
    });
  }

  // Riapriamo il contenuto decompresso: verifica end-to-end del file che
  // verrà usato in un restore, non solo del temporaneo pre-gzip.
  const verifyPath = path.join(outDir, `.verify-${process.pid}-${Date.now()}.sqlite`);
  try {
    await fsp.writeFile(verifyPath, raw, { mode: 0o600 });
    await assertSqliteIntegrity(verifyPath);
  } finally {
    await safeUnlink(verifyPath).catch(() => {});
  }
}

async function backupSqlite(options, artifact) {
  const sourcePath = resolveSqlitePath(options);
  let sourceSize;

  try {
    const stat = await fsp.stat(sourcePath);
    // SQLite interpreta un file troncato a zero byte come un database nuovo.
    // VACUUM INTO lo renderebbe valido e la retention eliminerebbe le copie sane.
    if (stat.isFile() && stat.size === 0) {
      throw new BackupError('Database SQLite vuoto o troncato: ' + sourcePath, {
        code: 'SQLITE_DB_EMPTY',
      });
    }
    if (!stat.isFile()) {
      throw new BackupError(`DB_STORAGE non è un file: ${sourcePath}`);
    }
    sourceSize = stat.size;
  } catch (error) {
    if (error instanceof BackupError) throw error;
    if (error.code === 'ENOENT') {
      throw new BackupError(`Database SQLite non trovato: ${sourcePath}`, {
        code: 'SQLITE_DB_MISSING',
        cause: error,
      });
    }
    throw new BackupError(`Impossibile leggere il database SQLite ${sourcePath}: ${error.message}`, {
      code: 'SQLITE_DB_UNREADABLE',
      cause: error,
    });
  }

  await assertSqliteHeader(sourcePath, sourceSize);
  await assertFileDoesNotExist(artifact.tmpPath, 'File temporaneo di backup');
  await assertFileDoesNotExist(artifact.finalPath, 'Backup di output');

  const staged = artifact.tmpPath + '.gz';
  try {
    // Verifica la sorgente prima di VACUUM INTO: un DB corrotto può produrre
    // un backup vuoto che supera comunque integrity_check sul risultato.
    await assertSqliteIntegrity(sourcePath);
    await vacuumInto(sourcePath, artifact.tmpPath);
    // Verifica del file SQLite appena creato, PRIMA di comprimerlo.
    await assertSqliteIntegrity(artifact.tmpPath);

    const raw = await fsp.readFile(artifact.tmpPath);
    const compressed = await gzip(raw);
    await fsp.writeFile(staged, compressed, { flag: 'wx', mode: 0o600 });

    // E verifica del gzip prodotto (decompressione + riapertura SQLite).
    await verifyGzippedSqlite(staged, path.dirname(staged));
    await fsp.rename(staged, artifact.finalPath);

    const finalStat = await fsp.stat(artifact.finalPath);
    return {
      source: sourcePath,
      sourceDisplay: sourcePath,
      file: artifact.finalPath,
      size: finalStat.size,
      verification: 'PRAGMA integrity_check ok (anche dopo gunzip)',
    };
  } catch (error) {
    // Non lasciare file parziali/ambigui: un backup che non passa la verifica
    // non deve sembrare valido né essere preso dalla retention come buono.
    await safeUnlink(staged).catch(() => {});
    if (error instanceof BackupError) throw error;
    throw new BackupError(`Backup SQLite fallito: ${error.message}`, {
      code: 'SQLITE_BACKUP_FAILED',
      cause: error,
    });
  } finally {
    await safeUnlink(artifact.tmpPath).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// PostgreSQL
// ---------------------------------------------------------------------------

function pgRestoreBin(dumpBin) {
  // Mantiene la versione del client se PG_DUMP_BIN indica una directory,
  // anche su Windows (es. C:\Program Files\PostgreSQL\16\bin\pg_dump.exe).
  const restore = /\.exe$/i.test(dumpBin) ? 'pg_restore.exe' : 'pg_restore';
  return path.basename(dumpBin) === dumpBin ? restore : path.resolve(path.dirname(dumpBin), restore);
}

function offlineEnv() {
  // Nessuna credenziale, variabile PG* o segreto applicativo al verificatore.
  const allowed = /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|TMPDIR|TEMP|TMP|LANG|LC_ALL|LC_MESSAGES|LD_LIBRARY_PATH|DYLD_LIBRARY_PATH)$/i;
  return Object.fromEntries(Object.entries(process.env).filter(([name]) => allowed.test(name)));
}

function locatePgTool(tool, bin) {
  const result = childProcess.spawnSync(bin, ['--version'], { encoding: 'utf8', windowsHide: true, env: offlineEnv() });
  const prefix = tool.toUpperCase();
  if (result.error && result.error.code === 'ENOENT') {
    throw new BackupError(
      `${tool} non trovato (comando: "${bin}"). Installare postgresql-client oppure impostare ${prefix}_BIN.`,
      { exitCode: EXIT_CODES[prefix + '_MISSING'], code: prefix + '_MISSING', cause: result.error },
    );
  }
  if (result.error) {
    throw new BackupError(`Impossibile eseguire ${tool} ("${bin}"): ${result.error.message}`, {
      code: prefix + '_UNAVAILABLE',
      cause: result.error,
    });
  }
  if (result.status !== 0) {
    throw new BackupError(
      `${tool} non eseguibile ("${bin}"): ${sanitize(result.stderr || result.stdout).trim() || `exit ${result.status}`}`,
      { code: prefix + '_UNAVAILABLE' },
    );
  }
  return (result.stdout || '').trim() || tool;
}

function runPgTool(tool, bin, args, env, target) {
  const prefix = tool.toUpperCase();
  return new Promise((resolve, reject) => {
    const child = childProcess.spawn(bin, args, {
      env,
      windowsHide: true,
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';

    child.stderr.on('data', (chunk) => {
      if (stderr.length < 16000) stderr += chunk.toString();
    });

    child.on('error', (error) => {
      if (error.code === 'ENOENT') {
        reject(new BackupError(
          `${tool} non trovato (comando: "${bin}"). Installare postgresql-client oppure impostare ${prefix}_BIN.`,
          { exitCode: EXIT_CODES[prefix + '_MISSING'], code: prefix + '_MISSING', cause: error },
        ));
        return;
      }
      reject(new BackupError(`Impossibile avviare ${tool}: ${sanitize(error.message, target)}`, {
        code: prefix + '_UNAVAILABLE',
        cause: error,
      }));
    });

    child.on('close', (code) => {
      if (code === 0) {
        resolve({ stderr: sanitize(stderr, target) });
        return;
      }
      const detail = sanitize(stderr, target).trim().split(/\r?\n/).slice(-8).join(' | ');
      reject(new BackupError(
        `${tool} terminato con codice ${code}${detail ? `: ${detail}` : ''}`,
        { code: prefix + '_FAILED' },
      ));
    });
  });
}

function buildPgArgs(tmpPath, target) {
  const args = [
    '--format=custom',
    '--no-owner',
    '--no-acl',
    '--no-password',
    '--file',
    tmpPath,
  ];
  if (target.host) args.push('--host', target.host);
  if (target.port) args.push('--port', String(target.port));
  if (target.user) args.push('--username', target.user);
  args.push('--dbname', target.database);
  return args;
}

async function backupPostgres(options, artifact, clients) {
  const target = resolvePostgresTarget(options);
  await assertFileDoesNotExist(artifact.tmpPath, 'File temporaneo di backup');
  await assertFileDoesNotExist(artifact.finalPath, 'Backup di output');

  const env = { ...process.env, PGAPPNAME: 'imitation-nature-backup' };
  if (target.password) env.PGPASSWORD = target.password;
  if (target.sslmode) env.PGSSLMODE = target.sslmode;

  const args = buildPgArgs(artifact.tmpPath, target);
  let renamed = false;

  try {
    await runPgTool('pg_dump', clients.dump, args, env, target);

    const tmpStat = await fsp.stat(artifact.tmpPath);
    if (tmpStat.size === 0) {
      throw new BackupError('pg_dump ha prodotto un file vuoto.', { code: 'PG_DUMP_EMPTY' });
    }
    const header = Buffer.alloc(5);
    const handle = await fsp.open(artifact.tmpPath, 'r');
    try {
      await handle.read(header, 0, 5, 0);
    } finally {
      await handle.close();
    }
    if (header.toString('latin1') !== 'PGDMP') {
      throw new BackupError('Il file prodotto da pg_dump non è in formato custom (header PGDMP assente).', {
        code: 'PG_DUMP_INVALID_FORMAT',
      });
    }

    // --list leggerebbe solo il catalogo. Senza --dbname pg_restore genera
    // SQL nel dispositivo nullo, leggendo anche i blocchi dati compressi.
    await runPgTool('pg_restore', clients.restore, [
      '--format=custom', '--exit-on-error', '--no-password', '--file', devNull, artifact.tmpPath,
    ], offlineEnv(), target);
    await fsp.rename(artifact.tmpPath, artifact.finalPath);
    renamed = true;
    await fsp.chmod(artifact.finalPath, 0o600).catch(() => {});

    const finalStat = await fsp.stat(artifact.finalPath);
    return {
      source: displayPgTarget(target),
      sourceDisplay: displayPgTarget(target),
      file: artifact.finalPath,
      size: finalStat.size,
      verification: `Archivio custom letto integralmente — ${clients.dumpVersion}, ${clients.restoreVersion}`,
    };
  } catch (error) {
    await safeUnlink(artifact.tmpPath).catch(() => {});
    if (renamed) await safeUnlink(artifact.finalPath).catch(() => {});
    if (error instanceof BackupError) throw error;
    throw new BackupError(`Backup PostgreSQL fallito: ${sanitize(error.message, target)}`, {
      code: 'PG_BACKUP_FAILED',
      cause: error,
    });
  }
}

// ---------------------------------------------------------------------------
// Retention
// ---------------------------------------------------------------------------

async function listBackupFiles(outDir) {
  let entries;
  try {
    entries = await fsp.readdir(outDir, { withFileTypes: true });
  } catch (error) {
    if (error.code === 'ENOENT') return [];
    throw new BackupError(`Impossibile leggere la cartella backup ${outDir}: ${error.message}`, {
      code: 'RETENTION_READ_FAILED',
      cause: error,
    });
  }

  const files = [];
  for (const entry of entries) {
    if (!entry.isFile() || !BACKUP_FILE_RE.test(entry.name)) continue;
    const fullPath = path.join(outDir, entry.name);
    const stat = await fsp.stat(fullPath);
    files.push({ path: fullPath, name: entry.name, mtimeMs: stat.mtimeMs, size: stat.size });
  }
  return files.sort((a, b) => a.mtimeMs - b.mtimeMs);
}

async function planRetention(outDir, retentionDays, now = new Date(), dialect, protectedPath) {
  if (!retentionDays) return []; // 0 = retention disabilitata
  const cutoff = now.getTime() - retentionDays * DAY_MS;
  const files = await listBackupFiles(outDir);
  return files.filter((file) => file.mtimeMs < cutoff && file.path !== protectedPath
    && (!dialect || file.name.startsWith('backup-' + dialect + '-')));
}

async function applyRetention(outDir, retentionDays, now = new Date(), dialect, protectedPath) {
  const expired = await planRetention(outDir, retentionDays, now, dialect, protectedPath);
  const removed = [];
  for (const file of expired) {
    await fsp.unlink(file.path);
    removed.push(file.name);
  }
  return removed;
}

// ---------------------------------------------------------------------------
// Orchestrazione
// ---------------------------------------------------------------------------

async function runBackup(rawOptions = {}) {
  const options = normalizeOptions(rawOptions);
  const dialect = resolveDialect(options);
  const artifact = buildArtifactPaths(options.outDir, dialect, options.now);

  if (options.dryRun) {
    const wouldRemove = (await planRetention(options.outDir, options.retentionDays, options.now, dialect, artifact.finalPath))
      .map((file) => file.name);
    return {
      ok: true,
      dryRun: true,
      dialect,
      source: dialect === 'sqlite'
        ? resolveSqlitePath(options)
        : displayPgTarget(resolvePostgresTarget(options)),
      file: artifact.finalPath,
      size: null,
      retentionDays: options.retentionDays,
      removed: [],
      wouldRemove,
      verification: 'n/a (dry-run: nessun file creato)',
    };
  }

  // Verifica entrambi i client prima di creare cartelle o file. Se mancano, il
  // comando deve fallire subito con exit code dedicato e senza effetti.
  let clients;
  if (dialect === 'postgres') {
    const dump = options.pgDumpBin || process.env.PG_DUMP_BIN || 'pg_dump';
    const restore = options.pgRestoreBin || process.env.PG_RESTORE_BIN || pgRestoreBin(dump);
    clients = {
      dump, restore,
      dumpVersion: locatePgTool('pg_dump', dump),
      restoreVersion: locatePgTool('pg_restore', restore),
    };
  }

  try {
    await fsp.mkdir(options.outDir, { recursive: true });
  } catch (error) {
    throw new BackupError(`Impossibile creare la cartella backup ${options.outDir}: ${error.message}`, {
      code: 'OUTPUT_DIR_FAILED',
      cause: error,
    });
  }

  // Un solo processo per timestamp, con file intermedi isolati.
  const staging = path.join(options.outDir, '.' + artifact.base + '.work');
  await fsp.mkdir(staging, { mode: 0o700 });
  artifact.tmpPath = path.join(staging, path.basename(artifact.tmpPath));
  let result;
  try {
    result = dialect === 'sqlite'
      ? await backupSqlite(options, artifact)
      : await backupPostgres(options, artifact, clients);
  } finally {
    await fsp.rmdir(staging).catch(() => {});
  }

  // Retention SOLO dopo un backup riuscito e verificato. Se la pulizia fallisce
  // (permessi, file bloccato) il backup resta valido: lo segnaliamo a parte,
  // senza cancellare il file appena creato.
  let removed = [];
  let retentionError = null;
  try {
    removed = await applyRetention(options.outDir, options.retentionDays, options.now, dialect, artifact.finalPath);
  } catch (error) {
    retentionError = error.message;
  }

  return {
    ok: true,
    dryRun: false,
    dialect,
    source: result.source,
    sourceDisplay: result.sourceDisplay,
    file: result.file,
    size: result.size,
    retentionDays: options.retentionDays,
    removed,
    wouldRemove: [],
    retentionError,
    verification: result.verification,
  };
}

function printSummary(summary) {
  if (summary.dryRun) {
    console.log('🧪 DRY-RUN: nessun file creato, nessuna cancellazione.');
    console.log(`   Dialect: ${summary.dialect}`);
    console.log(`   Sorgente: ${summary.source}`);
    console.log(`   File che verrebbe creato: ${summary.file}`);
    if (summary.retentionDays === 0) {
      console.log('   Retention: disabilitata (--retention-days 0)');
    } else {
      console.log(
        `   File da rimuovere (più vecchi di ${summary.retentionDays} giorni): ` +
          `${summary.wouldRemove.length}`,
      );
      for (const name of summary.wouldRemove) console.log(`     - ${name}`);
    }
    return;
  }

  console.log(`✅ Backup ${summary.dialect} completato e verificato`);
  console.log(`   Sorgente: ${summary.source}`);
  console.log(`   File: ${summary.file}`);
  console.log(`   Dimensione: ${summary.size} byte (${formatBytes(summary.size)})`);
  console.log(`   Verifica: ${summary.verification}`);
  if (summary.retentionDays === 0) {
    console.log('   Retention: disabilitata (--retention-days 0)');
  } else {
    const count = summary.removed.length;
    console.log(
      `   Retention (${summary.retentionDays} giorni): ${count} file ${count === 1 ? 'rimosso' : 'rimossi'}`,
    );
    for (const name of summary.removed) console.log(`     - ${name}`);
  }
  if (summary.retentionError) {
    console.error(`⚠️  Retention non completata: ${summary.retentionError}`);
    console.error('   Il backup creato resta valido; controllare permessi/spazio e ripulire a mano.');
  }
}

async function main(argv = process.argv.slice(2)) {
  try {
    const options = parseArgs(argv);
    if (options.help) {
      console.log(HELP);
      return EXIT_CODES.OK;
    }
    const summary = await runBackup(options);
    printSummary(summary);
    // Un backup riuscito con retention fallita è un allarme operativo: il file
    // c'è, ma il comando esce non-zero per non farlo passare inosservato.
    return summary.retentionError ? EXIT_CODES.FAILURE : EXIT_CODES.OK;
  } catch (error) {
    const exitCode = error.exitCode || EXIT_CODES.FAILURE;
    console.error(`❌ Backup fallito: ${error.message}`);
    if (exitCode === EXIT_CODES.USAGE) {
      console.error('   Usa --help per la sintassi.');
    }
    return exitCode;
  }
}

if (require.main === module) {
  main()
    .then((code) => {
      process.exitCode = code;
    })
    .catch((error) => {
      console.error(`❌ Backup fallito: ${error.message}`);
      process.exitCode = EXIT_CODES.FAILURE;
    });
}

module.exports = {
  runBackup,
  main,
  parseArgs,
  normalizeOptions,
  resolveDialect,
  resolveSqlitePath,
  resolvePostgresTarget,
  formatTimestamp,
  buildArtifactPaths,
  listBackupFiles,
  planRetention,
  applyRetention,
  assertSqliteIntegrity,
  BackupError,
  EXIT_CODES,
  BACKUP_FILE_RE,
  DEFAULT_OUT_DIR,
  DEFAULT_RETENTION_DAYS,
};
