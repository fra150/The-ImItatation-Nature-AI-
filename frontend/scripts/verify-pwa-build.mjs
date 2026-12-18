// Verifica post-build degli artefatti PWA in dist/. Eseguita da `npm run build`
// e richiamabile con `npm run verify:pwa`.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.resolve(scriptDir, '..', 'dist');

function read(relativePath) {
  const fullPath = path.join(distDir, relativePath);
  assert.ok(fs.existsSync(fullPath), `File PWA mancante: dist/${relativePath}`);
  return fs.readFileSync(fullPath, 'utf8');
}

const indexHtml = read('index.html');
assert.match(indexHtml, /<link[^>]+rel="manifest"[^>]+href="\/manifest\.webmanifest"/);
assert.doesNotMatch(indexHtml, /\/src\/main\.jsx/);
assert.doesNotMatch(indexHtml, /<script(?![^>]*\bsrc=)[^>]*>/i, 'Script inline inatteso in index.html');

const manifest = JSON.parse(read('manifest.webmanifest'));
assert.equal(manifest.start_url, '/');
assert.equal(manifest.scope, '/');
assert.equal(manifest.display, 'standalone');
assert.ok(Array.isArray(manifest.icons) && manifest.icons.length >= 2);
for (const icon of manifest.icons) {
  assert.ok(icon.src.startsWith('/'), `Icona non same-origin: ${icon.src}`);
  assert.ok(!icon.src.includes('/src/'), `Icona non buildata: ${icon.src}`);
  assert.ok(fs.existsSync(path.join(distDir, icon.src)), `Icona mancante in dist: ${icon.src}`);
  assert.match(icon.type, /^image\/png$/);
}

const sw = read('sw.js');
assert.doesNotMatch(sw, /const BUILD_ID = 'dev';/, 'BUILD_ID non iniettato');
assert.doesNotMatch(sw, /const PRECACHE = \[\];/, 'PRECACHE non iniettata');
const buildIdMatch = sw.match(/const BUILD_ID = '([0-9a-f]{12})';/);
assert.ok(buildIdMatch, 'BUILD_ID build non valido');
const buildId = buildIdMatch[1];
const precacheMatch = sw.match(/const PRECACHE = (\[[^;]*\]);/);
assert.ok(precacheMatch, 'Lista PRECACHE non trovata in sw.js');
const precache = JSON.parse(precacheMatch[1]);
for (const required of [
  '/index.html',
  '/manifest.webmanifest',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
]) {
  assert.ok(precache.includes(required), `Precache senza ${required}`);
}
for (const entry of precache) {
  assert.ok(entry.startsWith('/') && !entry.includes('/src/'), `Precache non valida: ${entry}`);
  assert.ok(fs.existsSync(path.join(distDir, entry.slice(1))), `File precache mancante: ${entry}`);
}
for (const excluded of ['/api', '/auth', '/sensors', '/drones', '/gemini', '/health', '/socket.io']) {
  assert.ok(sw.includes(`'${excluded}'`), `Esclusione API mancante in sw.js: ${excluded}`);
}
// Sintassi service worker valida (script classico, niente import).
new vm.Script(sw, { filename: 'sw.js' });

console.log(
  `PWA build verificata: build ${buildId}, ${precache.length} file in precache, ${manifest.icons.length} icone.`,
);
