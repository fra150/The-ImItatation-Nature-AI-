'use strict';

// Generatore SBOM CycloneDX 1.5 dai lockfile npm.
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const {
  SPEC_VERSION,
  integrityToHashes,
  packageNameFromPath,
  purlFor,
  collectComponentsFromLockfiles,
  generateSbom,
  loadProjectLockfiles,
  parseArgs,
  main,
} = require('../scripts/sbom');

const repoRoot = path.resolve(__dirname, '..');
const UUID_PATTERN = /^urn:uuid:[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

function sampleLockfile(packages) {
  return { name: 'sample', lockfileVersion: 3, packages: { '': { name: 'sample', version: '1.0.0' }, ...packages } };
}

describe('sbom - helper', () => {
  test('integrity SRI convertita in hash esadecimali CycloneDX', () => {
    const digest = crypto.createHash('sha512').update('hello').digest();
    const integrity = `sha512-${digest.toString('base64')} sha1-${crypto.createHash('sha1').update('hello').digest('base64')}`;
    expect(integrityToHashes(integrity)).toEqual([
      { alg: 'SHA-512', content: digest.toString('hex') },
      { alg: 'SHA-1', content: crypto.createHash('sha1').update('hello').digest('hex') },
    ]);
    expect(integrityToHashes('')).toEqual([]);
    expect(integrityToHashes('md5-abc')).toEqual([]);
    expect(integrityToHashes(null)).toEqual([]);
  });

  test('purl npm per pacchetti normali e scoped', () => {
    expect(purlFor('express', '4.21.2')).toBe('pkg:npm/express@4.21.2');
    expect(purlFor('@scope/pkg', '1.2.3-beta.1')).toBe('pkg:npm/%40scope/pkg@1.2.3-beta.1');
  });

  test('nome pacchetto derivato dal path del lockfile, anche annidato', () => {
    expect(packageNameFromPath('node_modules/express')).toBe('express');
    expect(packageNameFromPath('node_modules/@scope/pkg')).toBe('@scope/pkg');
    expect(packageNameFromPath('node_modules/a/node_modules/@scope/b')).toBe('@scope/b');
    expect(packageNameFromPath('packages/local')).toBeNull();
    expect(packageNameFromPath('')).toBeNull();
  });
});

describe('sbom - generazione', () => {
  const lockfiles = [
    {
      label: 'root',
      packageJson: { name: 'sample', version: '1.0.0' },
      lockfile: sampleLockfile({
        'node_modules/express': {
          version: '4.21.2',
          resolved: 'https://registry.npmjs.org/express/-/express-4.21.2.tgz',
          integrity: `sha512-${Buffer.from('express').toString('base64')}`,
          license: 'MIT',
        },
        'node_modules/jest': {
          version: '30.4.2',
          integrity: `sha512-${Buffer.from('jest').toString('base64')}`,
          dev: true,
        },
        'node_modules/shared': {
          version: '1.0.0',
          integrity: `sha512-${Buffer.from('shared-root').toString('base64')}`,
        },
        'node_modules/linked': { link: true, resolved: 'packages/linked' },
        'node_modules/no-version': { dev: true },
      }),
    },
    {
      label: 'frontend',
      packageJson: { name: 'sample-ui', version: '0.1.0' },
      lockfile: sampleLockfile({
        'node_modules/react': {
          version: '18.3.1',
          resolved: 'https://registry.npmjs.org/react/-/react-18.3.1.tgz',
          integrity: `sha512-${Buffer.from('react').toString('base64')}`,
        },
        'node_modules/shared': {
          version: '1.0.0',
          dev: true,
        },
        'node_modules/vite': {
          version: '6.4.6',
          dev: true,
        },
      }),
    },
  ];

  test('unisce e deduplica i lockfile con scope runtime/development per lockfile', () => {
    const components = collectComponentsFromLockfiles(lockfiles);
    expect(components.map((component) => `${component.name}@${component.version}`)).toEqual([
      'express@4.21.2',
      'jest@30.4.2',
      'react@18.3.1',
      'shared@1.0.0',
      'vite@6.4.6',
    ]);
    const shared = components.find((component) => component.name === 'shared');
    expect(shared.scopes.get('root')).toBe('runtime');
    expect(shared.scopes.get('frontend')).toBe('development');
    const react = components.find((component) => component.name === 'react');
    expect(react.scopes.get('frontend')).toBe('runtime');
    expect(react.resolved).toBe('https://registry.npmjs.org/react/-/react-18.3.1.tgz');
  });

  test('genera CycloneDX 1.5 valido con serial deterministico', () => {
    const first = generateSbom({
      project: { name: 'sample', version: '1.0.0' },
      lockfiles,
      now: new Date('2026-12-18T10:00:00.000Z'),
    });
    const second = generateSbom({
      project: { name: 'sample', version: '1.0.0' },
      lockfiles,
      now: new Date('2026-12-19T10:00:00.000Z'),
    });
    expect(first.bomFormat).toBe('CycloneDX');
    expect(first.specVersion).toBe(SPEC_VERSION);
    expect(first.specVersion).toBe('1.5');
    expect(first.serialNumber).toMatch(UUID_PATTERN);
    expect(second.serialNumber).toBe(first.serialNumber);
    expect(second.metadata.timestamp).not.toBe(first.metadata.timestamp);
    expect(first.metadata.component).toMatchObject({
      type: 'application',
      name: 'sample',
      version: '1.0.0',
    });
    expect(first.metadata.component.properties).toEqual([
      { name: 'nature:frontend:version', value: '0.1.0' },
      { name: 'nature:root:version', value: '1.0.0' },
    ]);
    expect(first.components).toHaveLength(5);
    const refs = first.components.map((component) => component['bom-ref']);
    expect(new Set(refs).size).toBe(refs.length);
    const express = first.components.find((component) => component.name === 'express');
    expect(express).toMatchObject({
      type: 'library',
      purl: 'pkg:npm/express@4.21.2',
      licenses: [{ license: { name: 'MIT' } }],
      externalReferences: [
        { type: 'distribution', url: 'https://registry.npmjs.org/express/-/express-4.21.2.tgz' },
      ],
      properties: [{ name: 'nature:scope:root', value: 'runtime' }],
    });
    expect(express.hashes[0]).toEqual({
      alg: 'SHA-512',
      content: Buffer.from('express').toString('hex'),
    });
    const shared = first.components.find((component) => component.name === 'shared');
    expect(shared.properties).toEqual([
      { name: 'nature:scope:frontend', value: 'development' },
      { name: 'nature:scope:root', value: 'runtime' },
    ]);

    const changed = generateSbom({
      project: { name: 'sample', version: '1.0.0' },
      lockfiles: [lockfiles[0]],
      now: new Date('2026-12-18T10:00:00.000Z'),
    });
    expect(changed.serialNumber).not.toBe(first.serialNumber);
  });

  test('input non validi falliscono con errore chiaro', () => {
    expect(() => generateSbom({ project: null, lockfiles })).toThrow(/progetto/);
    expect(() => generateSbom({ project: { name: 'x', version: '1' }, lockfiles, now: 'bad' }))
      .toThrow(/Timestamp/);
    expect(() => collectComponentsFromLockfiles([{ label: 'root', lockfile: {} }]))
      .toThrow(/Lockfile non valido/);
  });
});

describe('sbom - lockfile reali del repository e CLI', () => {
  test('genera SBOM dai lockfile reali con componenti attesi', () => {
    const { project, lockfiles } = loadProjectLockfiles({ root: repoRoot });
    const sbom = generateSbom({ project, lockfiles, now: new Date('2026-12-18T00:00:00.000Z') });
    expect(sbom.serialNumber).toMatch(UUID_PATTERN);
    expect(sbom.components.length).toBeGreaterThan(400);
    const names = new Set(sbom.components.map((component) => component.name));
    for (const expected of ['express', 'sequelize', 'react', 'vite', 'uuid', '@playwright/test']) {
      expect(names.has(expected)).toBe(true);
    }
    const purls = sbom.components.map((component) => component.purl);
    expect(new Set(purls).size).toBe(purls.length);
    expect(sbom.components.some((component) => component.name === '')).toBe(false);
  });

  test('CLI scrive il file SBOM e gestisce help/argomenti invalidi', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nature-sbom-'));
    try {
      const output = path.join(dir, 'nested', 'sbom.cdx.json');
      const result = spawnSync(
        process.execPath,
        [path.join(repoRoot, 'scripts', 'sbom.js'), '--root', repoRoot, '--output', output],
        { cwd: repoRoot, encoding: 'utf8', timeout: 20000 },
      );
      expect(result.status).toBe(0);
      expect(result.stdout).toMatch(/SBOM CycloneDX 1\.5/);
      const parsed = JSON.parse(fs.readFileSync(output, 'utf8'));
      expect(parsed.bomFormat).toBe('CycloneDX');
      expect(parsed.components.length).toBeGreaterThan(400);

      const help = spawnSync(process.execPath, [path.join(repoRoot, 'scripts', 'sbom.js'), '--help'], {
        cwd: repoRoot,
        encoding: 'utf8',
        timeout: 20000,
      });
      expect(help.status).toBe(0);
      expect(help.stdout).toMatch(/--output FILE/);

      expect(() => parseArgs(['--boh'])).toThrow(/non riconosciuto/);
      const missing = spawnSync(
        process.execPath,
        [path.join(repoRoot, 'scripts', 'sbom.js'), '--root', path.join(dir, 'missing')],
        { cwd: repoRoot, encoding: 'utf8', timeout: 20000 },
      );
      expect(missing.status).toBe(2);
      expect(missing.stderr).toMatch(/File mancante/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('main() con output stdout iniettato non scrive su disco se non richiesto', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nature-sbom-'));
    try {
      const output = path.join(dir, 'sbom.json');
      let text = '';
      const code = main(['--root', repoRoot, '--output', output, '--quiet'], {
        stdout: (chunk) => {
          text += chunk;
        },
        stderr: () => {},
      }).exitCode;
      expect(code).toBe(0);
      expect(text).toBe('');
      expect(fs.existsSync(output)).toBe(true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
