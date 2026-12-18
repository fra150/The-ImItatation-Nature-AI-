'use strict';

// Test end-to-end degli script di release/rollback staging eseguiti con una
// vera bash (Git Bash su Windows, /bin/bash su Linux) e un finto docker.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');

function findBash() {
  if (process.platform !== 'win32') {
    return fs.existsSync('/bin/bash') ? '/bin/bash' : null;
  }
  const candidates = [
    process.env.GIT_BASH,
    'C:\\Program Files\\Git\\bin\\bash.exe',
    'C:\\Program Files\\Git\\usr\\bin\\bash.exe',
  ].filter(Boolean);
  return candidates.find((candidate) => fs.existsSync(candidate)) || null;
}

const BASH = findBash();
const bashTest = BASH ? test : test.skip;

function toBashPath(value) {
  if (process.platform !== 'win32') return value.replace(/\\/g, '/');
  const match = /^([A-Za-z]):[\\/](.*)$/.exec(value);
  if (!match) return value.replace(/\\/g, '/');
  return `/${match[1].toLowerCase()}/${match[2].replace(/\\/g, '/')}`;
}

const FAKE_DOCKER = [
  '#!/usr/bin/env bash',
  'printf "%s|%s|%s|%s|%s\\n" "$*" "${IMAGE_TAG:-}" "${BACKEND_IMAGE:-}" "${FRONTEND_IMAGE:-}" "${COMPOSE_PROFILES:-}" >> "$FAKE_DOCKER_LOG"',
  'if [ -n "${FAKE_FAIL_TAG:-}" ] && [ "${IMAGE_TAG:-}" = "$FAKE_FAIL_TAG" ]; then',
  '  case " $* " in',
  '    *" up -d "*) exit 1 ;;',
  '  esac',
  'fi',
  'exit 0',
  '',
].join('\n');

function cleanEnvironment() {
  const env = { ...process.env };
  for (const key of Object.keys(env)) {
    if (
      key.startsWith('STAGING_') ||
      ['DOCKER_BIN', 'COMPOSE_PROFILES', 'BACKEND_REPO', 'FRONTEND_REPO',
        'BACKEND_IMAGE', 'FRONTEND_IMAGE', 'IMAGE_TAG', 'FAKE_FAIL_TAG', 'FAKE_DOCKER_LOG']
        .includes(key)
    ) {
      delete env[key];
    }
  }
  return env;
}

function parseState(file) {
  const values = {};
  for (const line of fs.readFileSync(file, 'utf8').split(/\r?\n/)) {
    if (!line) continue;
    const index = line.indexOf('=');
    values[line.slice(0, index)] = line.slice(index + 1);
  }
  return values;
}

describe('staging release/rollback scripts', () => {
  let tempDir;
  let fakeBinDir;
  let logFile;
  let stateDir;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nature-staging-'));
    fakeBinDir = path.join(tempDir, 'fake-bin');
    logFile = path.join(tempDir, 'docker.log');
    stateDir = path.join(tempDir, '.release');
    fs.mkdirSync(fakeBinDir, { recursive: true });
    fs.mkdirSync(path.join(tempDir, 'docker'), { recursive: true });
    fs.mkdirSync(path.join(tempDir, 'scripts'), { recursive: true });
    fs.writeFileSync(path.join(tempDir, 'docker-compose.yml'), 'services: {}\n');
    fs.writeFileSync(path.join(tempDir, 'docker', 'staging-host.yml'), 'services: {}\n');
    fs.writeFileSync(
      path.join(tempDir, '.env'),
      'POSTGRES_PASSWORD=test-password\nJWT_SECRET=test-secret-only\n',
    );
    fs.writeFileSync(path.join(fakeBinDir, 'docker'), FAKE_DOCKER);
    fs.copyFileSync(
      path.join(REPO_ROOT, 'scripts', 'staging-release.sh'),
      path.join(tempDir, 'scripts', 'staging-release.sh'),
    );
    fs.copyFileSync(
      path.join(REPO_ROOT, 'scripts', 'staging-rollback.sh'),
      path.join(tempDir, 'scripts', 'staging-rollback.sh'),
    );
    if (BASH) {
      const chmod = spawnSync(
        BASH,
        ['-c', 'chmod +x "$1"', 'chmod', toBashPath(path.join(fakeBinDir, 'docker'))],
        { encoding: 'utf8' },
      );
      if (chmod.status !== 0) {
        throw new Error(`chmod fake docker fallito: ${chmod.stderr}`);
      }
    }
  });

  afterEach(() => {
    if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  });

  function bashScript(scriptPath, args = [], extraEnv = {}) {
    const env = {
      ...cleanEnvironment(),
      FAKE_DOCKER_LOG: toBashPath(logFile),
      BACKEND_REPO: 'ghcr.io/acme/nature-backend',
      FRONTEND_REPO: 'ghcr.io/acme/nature-frontend',
      ...extraEnv,
    };
    for (const [key, value] of Object.entries(extraEnv)) {
      if (value === undefined) delete env[key];
    }
    return spawnSync(
      BASH,
      [
        '-c',
        'export PATH="$1:$PATH"; shift; exec bash "$@"',
        'staging-test',
        toBashPath(fakeBinDir),
        toBashPath(scriptPath),
        ...args,
      ],
      { cwd: REPO_ROOT, env, encoding: 'utf8', timeout: 20000 },
    );
  }

  function release(tag, extraEnv = {}) {
    return bashScript(path.join(tempDir, 'scripts', 'staging-release.sh'), [tag], extraEnv);
  }

  function rollback(extraEnv = {}) {
    return bashScript(path.join(tempDir, 'scripts', 'staging-rollback.sh'), [], extraEnv);
  }

  function logLines() {
    if (!fs.existsSync(logFile)) return [];
    return fs
      .readFileSync(logFile, 'utf8')
      .trim()
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => {
        const [args, tag, backend, frontend, profiles] = line.split('|');
        return { args, tag, backend, frontend, profiles };
      });
  }

  bashTest('bash -n e --help funzionano su entrambi gli script', () => {
    for (const name of ['staging-release.sh', 'staging-rollback.sh']) {
      const scriptPath = toBashPath(path.join(tempDir, 'scripts', name));
      const syntax = spawnSync(BASH, ['-n', scriptPath], { encoding: 'utf8' });
      expect(syntax.status).toBe(0);
      const help = bashScript(path.join(tempDir, 'scripts', name), ['--help']);
      expect(help.status).toBe(0);
      expect(help.stdout).toContain('Uso:');
    }
  });

  bashTest('argomenti non validi e configurazione mancante escono con codice 2', () => {
    expect(bashScript(path.join(tempDir, 'scripts', 'staging-release.sh'), []).status).toBe(2);
    expect(release('v1', { BACKEND_REPO: undefined }).status).toBe(2);
    expect(release('v1', { BACKEND_REPO: 'GHCR.IO/Bad' }).status).toBe(2);
    expect(release('v1', { FRONTEND_REPO: 'not a repo' }).status).toBe(2);
    expect(release('bad tag').status).toBe(2);
    expect(release('../escape').status).toBe(2);
    expect(release('.').status).toBe(2);
    expect(release('v1', { STAGING_WAIT_TIMEOUT: '0' }).status).toBe(2);
    expect(release('v1', { STAGING_WAIT_TIMEOUT: 'abc' }).status).toBe(2);
    const rollbackExtra = bashScript(path.join(tempDir, 'scripts', 'staging-rollback.sh'), ['extra']);
    expect(rollbackExtra.status).toBe(2);
  });

  bashTest('release fallisce senza eseguire docker se manca il file .env host', () => {
    fs.rmSync(path.join(tempDir, '.env'));
    const result = release('v1');
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/file richiesto non trovato/);
    expect(logLines()).toHaveLength(0);
    expect(fs.existsSync(path.join(stateDir, 'current.env'))).toBe(false);
  });

  bashTest('release v1: pull + up con profilo ui, stato corrente senza previous', () => {
    const result = release('v1');
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/Release v1 completata/);

    const current = path.join(stateDir, 'current.env');
    expect(parseState(current)).toEqual({
      BACKEND_IMAGE: 'ghcr.io/acme/nature-backend:v1',
      FRONTEND_IMAGE: 'ghcr.io/acme/nature-frontend:v1',
      IMAGE_TAG: 'v1',
    });
    expect(fs.existsSync(path.join(stateDir, 'previous.env'))).toBe(false);

    const lines = logLines();
    expect(lines).toHaveLength(2);
    for (const line of lines) {
      expect(line.tag).toBe('v1');
      expect(line.backend).toBe('ghcr.io/acme/nature-backend:v1');
      expect(line.frontend).toBe('ghcr.io/acme/nature-frontend:v1');
      expect(line.profiles).toBe('ui');
      expect(line.args).toContain('--project-directory');
      expect(line.args).toContain('--env-file');
      expect(line.args).toContain('-f');
    }
    expect(lines[0].args).toMatch(/^compose .* pull backend frontend$/);
    expect(lines[1].args).toMatch(/^compose .* up -d --no-build --wait --wait-timeout 180 backend frontend$/);
    expect(lines[1].args).toContain(toBashPath(path.join(tempDir, '.env')));
    expect(lines[1].args).toContain(toBashPath(path.join(tempDir, 'docker-compose.yml')));
    expect(lines[1].args).toContain(toBashPath(path.join(tempDir, 'docker', 'staging-host.yml')));
  });

  bashTest('release v2 conserva v1 in previous.env e aggiorna current.env', () => {
    expect(release('v1').status).toBe(0);
    const currentPath = path.join(stateDir, 'current.env');
    const previousPath = path.join(stateDir, 'previous.env');
    const v1Content = fs.readFileSync(currentPath, 'utf8');

    const result = release('v2');
    expect(result.status).toBe(0);
    expect(fs.readFileSync(previousPath, 'utf8')).toBe(v1Content);
    expect(parseState(currentPath)).toEqual({
      BACKEND_IMAGE: 'ghcr.io/acme/nature-backend:v2',
      FRONTEND_IMAGE: 'ghcr.io/acme/nature-frontend:v2',
      IMAGE_TAG: 'v2',
    });
    const lines = logLines();
    expect(lines).toHaveLength(4);
    expect(lines.slice(2).every((line) => line.tag === 'v2')).toBe(true);
  });

  bashTest('rollback ripristina v1, aggiorna current.env e consuma previous.env', () => {
    expect(release('v1').status).toBe(0);
    expect(release('v2').status).toBe(0);
    fs.writeFileSync(logFile, '');

    const result = rollback();
    expect(result.status).toBe(0);
    expect(result.stdout).toMatch(/Release precedente ripristinata: v1/);
    expect(fs.existsSync(path.join(stateDir, 'previous.env'))).toBe(false);
    expect(parseState(path.join(stateDir, 'current.env'))).toEqual({
      BACKEND_IMAGE: 'ghcr.io/acme/nature-backend:v1',
      FRONTEND_IMAGE: 'ghcr.io/acme/nature-frontend:v1',
      IMAGE_TAG: 'v1',
    });
    const lines = logLines();
    expect(lines).toHaveLength(2);
    expect(lines.every((line) => line.tag === 'v1')).toBe(true);
    expect(lines[1].args).toMatch(/up -d --no-build --wait --wait-timeout 180 backend frontend$/);
  });

  bashTest('se up fallisce in release v2 scatta il rollback automatico a v1', () => {
    expect(release('v1').status).toBe(0);
    fs.writeFileSync(logFile, '');

    const failed = release('v2', { FAKE_FAIL_TAG: 'v2' });
    expect(failed.status).toBe(1);
    expect(failed.stderr).toMatch(/release v2 fallita/);
    expect(failed.stdout + failed.stderr).toMatch(/Rollback automatico completato/);
    expect(parseState(path.join(stateDir, 'current.env'))).toEqual({
      BACKEND_IMAGE: 'ghcr.io/acme/nature-backend:v1',
      FRONTEND_IMAGE: 'ghcr.io/acme/nature-frontend:v1',
      IMAGE_TAG: 'v1',
    });
    expect(fs.existsSync(path.join(stateDir, 'previous.env'))).toBe(false);

    const lines = logLines();
    expect(lines).toHaveLength(4);
    expect(lines[0].tag).toBe('v2');
    expect(lines[1].tag).toBe('v2');
    expect(lines[1].args).toMatch(/up -d/);
    expect(lines[2].tag).toBe('v1');
    expect(lines[3].tag).toBe('v1');
    expect(lines[3].args).toMatch(/up -d/);
  });

  bashTest('se fallisce la prima release lo stato corrente viene rimosso', () => {
    const failed = release('v1', { FAKE_FAIL_TAG: 'v1' });
    expect(failed.status).toBe(1);
    expect(failed.stderr).toMatch(/Prima release fallita/);
    expect(fs.existsSync(path.join(stateDir, 'current.env'))).toBe(false);
    expect(fs.existsSync(path.join(stateDir, 'previous.env'))).toBe(false);
    expect(logLines()).toHaveLength(2);
  });

  bashTest('rollback senza previous.env esce con 1 e non tocca current.env', () => {
    expect(release('v1').status).toBe(0);
    const currentPath = path.join(stateDir, 'current.env');
    const before = fs.readFileSync(currentPath, 'utf8');
    fs.writeFileSync(logFile, '');

    const result = rollback();
    expect(result.status).toBe(1);
    expect(result.stderr).toMatch(/nessuna release precedente/);
    expect(fs.readFileSync(currentPath, 'utf8')).toBe(before);
    expect(logLines()).toHaveLength(0);
  });

  bashTest('previous.env non viene mai eseguito come shell: chiavi e righe estranee rifiutate', () => {
    expect(release('v1').status).toBe(0);
    expect(release('v2').status).toBe(0);
    const marker = path.join(tempDir, 'injected');
    const previousPath = path.join(stateDir, 'previous.env');
    fs.writeFileSync(
      previousPath,
      [
        `BACKEND_IMAGE=ghcr.io/acme/nature-backend:v1`,
        `FRONTEND_IMAGE=ghcr.io/acme/nature-frontend:v1`,
        `IMAGE_TAG=v1`,
        `EVIL=$(touch '${toBashPath(marker)}')`,
        '',
      ].join('\n'),
    );
    fs.writeFileSync(logFile, '');
    const rejected = rollback();
    expect(rejected.status).toBe(1);
    expect(rejected.stderr).toMatch(/chiave sconosciuta/);
    expect(fs.existsSync(marker)).toBe(false);
    expect(fs.existsSync(previousPath)).toBe(true);
    expect(logLines()).toHaveLength(0);

    fs.writeFileSync(
      previousPath,
      'BACKEND_IMAGE=ghcr.io/acme/nature-backend:v1\nFRONTEND_IMAGE=non-valida\nIMAGE_TAG=v1\n',
    );
    const invalidImage = rollback();
    expect(invalidImage.status).toBe(1);
    expect(invalidImage.stderr).toMatch(/FRONTEND_IMAGE non valida/);
    expect(logLines()).toHaveLength(0);
  });
});
