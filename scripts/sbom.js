#!/usr/bin/env node
'use strict';

// Genera un Software Bill of Materials CycloneDX 1.5 JSON dai lockfile npm
// (root + frontend) senza dipendenze esterne.
// Uso: node scripts/sbom.js [--root DIR] [--output FILE] [--quiet]
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.resolve(__dirname, '..');
const SPEC_VERSION = '1.5';
const TOOL_NAME = 'nature-sbom';
const TOOL_VERSION = '1.0.0';

const HASH_ALGORITHMS = {
  sha512: 'SHA-512',
  sha384: 'SHA-384',
  sha256: 'SHA-256',
  sha1: 'SHA-1',
};

function integrityToHashes(integrity) {
  if (typeof integrity !== 'string' || !integrity.trim()) return [];
  const hashes = [];
  for (const token of integrity.trim().split(/\s+/)) {
    const match = token.match(/^(sha512|sha384|sha256|sha1)-([A-Za-z0-9+/]+={0,2})$/);
    if (!match) continue;
    const algorithm = HASH_ALGORITHMS[match[1]];
    const hex = Buffer.from(match[2], 'base64').toString('hex');
    if (!hex) continue;
    hashes.push({ alg: algorithm, content: hex });
  }
  return hashes;
}

function packageNameFromPath(entryPath) {
  if (typeof entryPath !== 'string' || !entryPath) return null;
  const marker = 'node_modules/';
  const index = entryPath.lastIndexOf(marker);
  if (index === -1) return null;
  const name = entryPath.slice(index + marker.length).replace(/\/+$/, '');
  if (!name || name.startsWith('.')) return null;
  return name;
}

function purlFor(name, version) {
  const encodedName = String(name)
    .split('/')
    .map((part) => encodeURIComponent(part))
    .join('/');
  return `pkg:npm/${encodedName}@${encodeURIComponent(String(version))}`;
}

function extractLicense(entry) {
  if (typeof entry.license === 'string' && entry.license.trim()) return entry.license.trim();
  if (entry.license && typeof entry.license === 'object' && typeof entry.license.type === 'string') {
    return entry.license.type.trim() || null;
  }
  return null;
}

function collectComponentsFromLockfiles(lockfiles) {
  const byPurl = new Map();
  for (const source of lockfiles || []) {
    const label = source.label;
    const packages = source.lockfile && source.lockfile.packages;
    if (!label || !packages || typeof packages !== 'object') {
      throw new Error(`Lockfile non valido per lo scope ${label || '?'}`);
    }
    for (const [entryPath, entry] of Object.entries(packages)) {
      if (!entryPath || entryPath === '') continue; // package radice
      if (!entry || typeof entry !== 'object' || entry.link === true) continue;
      const name = (typeof entry.name === 'string' && entry.name.trim()) || packageNameFromPath(entryPath);
      const version = typeof entry.version === 'string' ? entry.version.trim() : '';
      if (!name || !version) continue;
      const purl = purlFor(name, version);
      const scope = entry.dev === true ? 'development' : 'runtime';
      let component = byPurl.get(purl);
      if (!component) {
        const license = extractLicense(entry);
        const resolved =
          typeof entry.resolved === 'string' && /^https?:\/\//i.test(entry.resolved)
            ? entry.resolved
            : null;
        component = {
          type: 'library',
          'bom-ref': purl,
          name,
          version,
          purl,
          hashes: integrityToHashes(entry.integrity),
          license,
          resolved,
          scopes: new Map(),
        };
        byPurl.set(purl, component);
      } else {
        // Preferisci hash/licenza/URL se la prima occorrenza non li aveva.
        if (component.hashes.length === 0) component.hashes = integrityToHashes(entry.integrity);
        if (!component.license) component.license = extractLicense(entry);
        if (!component.resolved && typeof entry.resolved === 'string' && /^https?:\/\//i.test(entry.resolved)) {
          component.resolved = entry.resolved;
        }
      }
      const previous = component.scopes.get(label);
      if (previous !== 'runtime') component.scopes.set(label, scope);
    }
  }
  return [...byPurl.values()].sort((left, right) => {
    if (left.name !== right.name) return left.name < right.name ? -1 : 1;
    if (left.version !== right.version) return left.version < right.version ? -1 : 1;
    return 0;
  });
}

function deterministicUuid(seed) {
  const hash = crypto.createHash('sha256').update(seed).digest();
  hash[6] = (hash[6] & 0x0f) | 0x50; // UUID versione 5 (nome-based)
  hash[8] = (hash[8] & 0x3f) | 0x80; // variante RFC 4122
  const hex = hash.subarray(0, 16).toString('hex');
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    hex.slice(12, 16),
    hex.slice(16, 20),
    hex.slice(20),
  ].join('-');
}

function toCycloneComponent(component) {
  const output = {
    type: component.type,
    'bom-ref': component['bom-ref'],
    name: component.name,
    version: component.version,
    purl: component.purl,
  };
  if (component.resolved) {
    output.externalReferences = [{ type: 'distribution', url: component.resolved }];
  }
  if (component.hashes.length > 0) output.hashes = component.hashes;
  if (component.license) {
    output.licenses = [{ license: { name: component.license } }];
  }
  const properties = [...component.scopes.entries()]
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([label, scope]) => ({ name: `nature:scope:${label}`, value: scope }));
  if (properties.length > 0) output.properties = properties;
  return output;
}

function generateSbom({ project, lockfiles, now = new Date(), toolVersion = TOOL_VERSION } = {}) {
  if (!project || typeof project.name !== 'string' || typeof project.version !== 'string') {
    throw new Error('Metadati progetto mancanti (name/version)');
  }
  const current = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(current.getTime())) throw new Error('Timestamp SBOM non valido');

  const collected = collectComponentsFromLockfiles(lockfiles);
  const components = collected.map(toCycloneComponent);

  const projectProperties = [];
  for (const source of [...(lockfiles || [])].sort((a, b) =>
    a.label < b.label ? -1 : a.label > b.label ? 1 : 0,
  )) {
    if (source.packageJson && typeof source.packageJson.version === 'string') {
      projectProperties.push({
        name: `nature:${source.label}:version`,
        value: String(source.packageJson.version),
      });
    }
  }

  const rootComponent = {
    type: 'application',
    'bom-ref': `application:${project.name}`,
    name: project.name,
    version: project.version,
  };
  if (projectProperties.length > 0) rootComponent.properties = projectProperties;

  const seedPayload = JSON.stringify({
    project: { name: project.name, version: project.version },
    components,
  });
  const serialNumber = `urn:uuid:${deterministicUuid(seedPayload)}`;

  return {
    bomFormat: 'CycloneDX',
    specVersion: SPEC_VERSION,
    serialNumber,
    version: 1,
    metadata: {
      timestamp: current.toISOString(),
      tools: [
        {
          vendor: project.name,
          name: TOOL_NAME,
          version: toolVersion,
        },
      ],
      component: rootComponent,
    },
    components,
  };
}

function loadProjectLockfiles({ root = REPO_ROOT } = {}) {
  const readJson = (relativePath) => {
    const fullPath = path.join(root, relativePath);
    if (!fs.existsSync(fullPath)) throw new Error(`File mancante: ${relativePath}`);
    return JSON.parse(fs.readFileSync(fullPath, 'utf8'));
  };
  const packageJson = readJson('package.json');
  const frontendPackageJson = readJson('frontend/package.json');
  const rootLockfile = readJson('package-lock.json');
  const frontendLockfile = readJson('frontend/package-lock.json');
  return {
    project: { name: packageJson.name, version: packageJson.version },
    lockfiles: [
      { label: 'root', lockfile: rootLockfile, packageJson },
      { label: 'frontend', lockfile: frontendLockfile, packageJson: frontendPackageJson },
    ],
  };
}

function parseArgs(argv) {
  const options = { root: REPO_ROOT, output: path.resolve('sbom.cdx.json'), quiet: false, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--quiet' || arg === '-q') options.quiet = true;
    else if (arg === '--root' || arg.startsWith('--root=')) {
      const value = arg === '--root' ? argv[++index] : arg.slice('--root='.length);
      if (!value) throw new Error('--root richiede un valore');
      options.root = path.resolve(value);
    } else if (arg === '--output' || arg.startsWith('--output=')) {
      const value = arg === '--output' ? argv[++index] : arg.slice('--output='.length);
      if (!value) throw new Error('--output richiede un valore');
      options.output = path.resolve(value);
    } else {
      throw new Error(`Argomento non riconosciuto: ${arg}`);
    }
  }
  return options;
}

function usage() {
  return [
    'Uso: node scripts/sbom.js [--root DIR] [--output FILE] [--quiet]',
    '',
    '  --root DIR     radice del progetto con package-lock.json e frontend/package-lock.json',
    '  --output FILE  file CycloneDX JSON di destinazione (default: sbom.cdx.json)',
    '  --quiet, -q    nessun riepilogo su stdout',
    '  -h, --help     mostra questo aiuto',
  ].join('\n');
}

function main(argv = process.argv.slice(2), io = {}) {
  const writeOut = io.stdout || ((text) => process.stdout.write(text));
  const writeErr = io.stderr || ((text) => process.stderr.write(text));
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    writeErr(`${error.message}\n${usage()}\n`);
    return { exitCode: 2 };
  }
  if (options.help) {
    writeOut(`${usage()}\n`);
    return { exitCode: 0 };
  }
  try {
    const { project, lockfiles } = loadProjectLockfiles({ root: options.root });
    const sbom = generateSbom({ project, lockfiles });
    fs.mkdirSync(path.dirname(options.output), { recursive: true });
    fs.writeFileSync(options.output, `${JSON.stringify(sbom, null, 2)}\n`);
    if (!options.quiet) {
      writeOut(
        `SBOM CycloneDX ${sbom.specVersion}: ${sbom.components.length} componenti unici ` +
          `(${project.name}@${project.version}) -> ${options.output}\n`,
      );
    }
    return { exitCode: 0, sbom };
  } catch (error) {
    writeErr(`Errore SBOM: ${error.message}\n`);
    return { exitCode: 2 };
  }
}

if (require.main === module) {
  const { exitCode } = main();
  process.exitCode = exitCode;
}

module.exports = {
  SPEC_VERSION,
  TOOL_NAME,
  TOOL_VERSION,
  integrityToHashes,
  packageNameFromPath,
  purlFor,
  collectComponentsFromLockfiles,
  deterministicUuid,
  generateSbom,
  loadProjectLockfiles,
  parseArgs,
  usage,
  main,
};
