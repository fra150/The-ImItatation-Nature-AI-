#!/usr/bin/env node
'use strict';

// Drill senza rete, job o database preesistenti. Avviare in un processo dedicato.
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomBytes } = require('node:crypto');
const { spawnSync } = require('node:child_process');
const { gunzipSync } = require('node:zlib');
const sqlite3 = require('sqlite3');
const { runJob, gpgBin } = require('./backup-offsite');

async function drill() {
  const cwd = process.cwd();
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), 'nature-drill-'));
  try {
    process.chdir(temp);
    const { runBackup } = require('./backup');
    const target = path.join(temp, 'destination');
    await fs.mkdir(target);
    const config = {
      GPG_BIN: gpgBin(process.env),
      OFFSITE_DIR: target, OFFSITE_ID: 'test',
      OFFSITE_KEY_FILE: path.join(temp, 'test-key'),
      OFFSITE_WEBHOOK_FILE: path.join(temp, 'test-endpoint'),
    };
    const key = randomBytes(32).toString('hex');
    await fs.writeFile(config.OFFSITE_KEY_FILE, key, { mode: 0o600 });
    await fs.writeFile(config.OFFSITE_WEBHOOK_FILE, 'https://test.invalid/');
    const events = [];
    const send = async (_url, req) => {
      events.push(JSON.parse(req.body).status);
      return { ok: true };
    };
    const dbPath = path.join(temp, 'test.sqlite');
    const db = new sqlite3.Database(dbPath);
    await new Promise((resolve, reject) => {
      db.exec("CREATE TABLE sample (n INTEGER); INSERT INTO sample VALUES (42)", err => err ? reject(err) : resolve());
    });
    await new Promise((resolve, reject) => db.close(err => err ? reject(err) : resolve()));
    const backup = opts => runBackup({ ...opts, dialect: 'sqlite', dbPath });
    await assert.rejects(runJob(config, backup, send), /target failed/);
    await fs.writeFile(path.join(target, '.nature-backup-target'), 'test');
    await assert.rejects(runJob({ ...config, OFFSITE_ID: 'wrong' }, backup, send), /target failed/);
    const marker = path.join(target, '.nature-backup-target');
    await assert.rejects(runJob(config, async opts => {
      const result = await backup(opts);
      await fs.writeFile(marker, 'replaced');
      return result;
    }, send), /upload failed/);
    assert.deepEqual(await fs.readdir(target), ['.nature-backup-target']);
    await fs.writeFile(marker, 'test');
    const name = await runJob(config, backup, send);
    assert.deepEqual((await fs.readdir(target)).sort(), ['.nature-backup-target', name]);
    assert.match(name, /\.sqlite\.gz\..+\.gpg$/);
    const decrypt = input => spawnSync(config.GPG_BIN, [
      '--homedir', '.', '--no-options', '--batch', '--no-autostart', '--no-symkey-cache',
      '--pinentry-mode', 'loopback', '--passphrase-fd', '0', '--decrypt', name,
    ], { cwd: target, input, windowsHide: true });
    const result = decrypt(key);
    assert.equal(result.status, 0);
    await fs.writeFile('restore.sqlite', gunzipSync(result.stdout));
    const restored = new sqlite3.Database('restore.sqlite', sqlite3.OPEN_READONLY);
    const row = await new Promise((resolve, reject) => {
      restored.get('SELECT n FROM sample', (err, data) => err ? reject(err) : resolve(data));
    });
    await new Promise(resolve => restored.close(resolve));
    assert.equal(row.n, 42);
    assert.notEqual(decrypt(randomBytes(32).toString('hex')).status, 0);
    await assert.rejects(runJob({ ...config, GPG_BIN: path.join(temp, 'missing-gpg') }, backup, send), /encrypt failed/);
    assert.deepEqual(events, ['failed', 'failed', 'failed', 'ok', 'failed']);
    await assert.rejects(
      runJob(config, backup, async () => ({ ok: false })),
      /heartbeat failed, alert unavailable/,
    );
    const files = await fs.readdir(target);
    assert.equal(files.filter(f => f.endsWith('.gpg')).length, 2);
    assert.equal(files.some(f => f.endsWith('.part')), false);
    console.log('OK: SQLite sintetico, cifratura, ripristino, chiave errata, target assente o sostituito, errore GPG, avvisi simulati.');
  } finally {
    process.chdir(cwd);
    await fs.rm(temp, { recursive: true, force: true });
  }
}

drill().catch(error => {
  console.error(error.message);
  process.exitCode = 1;
});
