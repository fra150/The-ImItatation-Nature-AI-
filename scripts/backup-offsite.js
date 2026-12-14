#!/usr/bin/env node
'use strict';

// La destinazione è un filesystem remoto già montato. Non crearlo in caso
// di mount assente: controllare il marcatore anche prima della pubblicazione.
const fs = require('node:fs');
const fsp = fs.promises;
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const { createHash, randomUUID } = require('node:crypto');

function gpgBin(env) {
  if (env.GPG_BIN) return env.GPG_BIN;
  if (process.platform === 'win32') {
    const gitGpg = path.join(process.env.ProgramFiles || 'C:/Program Files', 'Git/usr/bin/gpg.exe');
    if (fs.existsSync(gitGpg)) return gitGpg;
  }
  return 'gpg';
}

async function digest(file) {
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function gpg(bin, cwd, key, args) {
  const result = spawnSync(bin, [
    '--no-options', '--homedir', '.', '--no-autostart', '--batch',
    '--no-symkey-cache', '--pinentry-mode', 'loopback', '--passphrase-fd', '0',
    ...args,
  ], { cwd, input: key, windowsHide: true, timeout: 1800000 });
  if (result.error || result.status !== 0) throw new Error('GPG');
}

async function notify(url, status, send) {
  const target = new URL(url);
  if (target.protocol !== 'https:') throw new Error('HTTPS');
  const response = await send(target, {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ job: 'nature-db', status }),
  });
  if (!response.ok) throw new Error('Webhook');
}

async function runJob(env, backup, send = fetch) {
  let phase = 'config';
  let webhook;
  try {
    webhook = (await fsp.readFile(env.OFFSITE_WEBHOOK_FILE, 'utf8')).trim();
    if (new URL(webhook).protocol !== 'https:') throw new Error('HTTPS');
    const target = env.OFFSITE_DIR;
    const targetId = env.OFFSITE_ID;
    if (!path.isAbsolute(target) || !targetId?.trim()) throw new Error('Target');
    const checkTarget = async () => {
      const marker = await fsp.readFile(path.join(target, '.nature-backup-target'), 'utf8');
      if (marker.trim() !== targetId) throw new Error('Marker');
    };
    // GPG legge la prima riga del file. Evitare che la chiave usata qui
    // differisca da quella letta con --passphrase-file al ripristino.
    const passphrase = (await fsp.readFile(env.OFFSITE_KEY_FILE, 'utf8')).replace(/\r?\n$/, '');
    if (!/^[!-~]{32,}$/.test(passphrase)) throw new Error('Key');
    const bin = gpgBin(env);
    phase = 'target';
    await checkTarget();
    const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'nature-backup-'));
    let pending;
    let name;
    try {
      phase = 'backup';
      const { file } = await backup({ outDir: dir, retentionDays: 0 });
      const base = path.basename(file);
      if (path.dirname(file) !== dir) throw new Error('Backup path');
      phase = 'encrypt';
      gpg(bin, dir, passphrase, [
        '--cipher-algo', 'AES256', '--s2k-count', '65011712', '--compress-algo', 'none',
        '--output', 'sealed.gpg', '--symmetric', base,
      ]);
      phase = 'upload';
      name = base + '.' + randomUUID() + '.gpg';
      // Il volume potrebbe essere cambiato mentre il dump era in corso.
      await checkTarget();
      const upload = path.join(target, '.' + name + '.part');
      await fsp.copyFile(path.join(dir, 'sealed.gpg'), upload, fs.constants.COPYFILE_EXCL);
      pending = upload;
      phase = 'verify';
      await fsp.copyFile(pending, path.join(dir, 'readback.gpg'));
      gpg(bin, dir, passphrase, ['--output', 'restored', '--decrypt', 'readback.gpg']);
      if (await digest(file) !== await digest(path.join(dir, 'restored'))) throw new Error('Mismatch');
      phase = 'publish';
      await checkTarget();
      await fsp.rename(pending, path.join(target, name));
      pending = null;
    } finally {
      if (pending) await fsp.unlink(pending).catch(() => {});
      await fsp.rm(dir, { recursive: true, force: true });
    }
    phase = 'heartbeat';
    await notify(webhook, 'ok', send);
    return name;
  } catch {
    // Non emettere URL, stderr, percorsi DB o credenziali.
    try {
      await notify(webhook, 'failed', send);
    } catch {
      throw new Error('Backup offsite: ' + phase + ' failed, alert unavailable');
    }
    throw new Error('Backup offsite: ' + phase + ' failed');
  }
}

if (require.main === module) {
  require('dotenv').config();
  runJob(process.env, opts => {
    // Impedisce di archiviare per errore il database SQLite predefinito.
    const dialect = process.env.DB_DIALECT?.trim().toLowerCase();
    if (!(dialect || process.env.DATABASE_URL?.trim()) ||
        (dialect === 'sqlite' && !process.env.DB_STORAGE?.trim())) throw new Error('DB');
    return require('./backup').runBackup(opts);
  })
    .then(name => console.log('Backup offsite verificato:', name))
    .catch(error => {
      console.error(error.message);
      process.exitCode = 1;
    });
}

module.exports = { runJob, gpgBin };
