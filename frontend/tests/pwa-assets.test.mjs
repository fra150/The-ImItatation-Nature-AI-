// Guardie anti-regressione sugli asset PWA e sulla configurazione nginx/Docker.
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relativePath) => fs.readFile(path.join(root, relativePath), 'utf8');

function pngDimensions(buffer) {
  const signature = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let index = 0; index < signature.length; index += 1) {
    assert.equal(buffer[index], signature[index], 'PNG signature non valida');
  }
  return { width: buffer.readUInt32BE(16), height: buffer.readUInt32BE(20) };
}

test('manifest.webmanifest valido, same-origin, con icone 192/512 e maskable', async () => {
  const manifest = JSON.parse(await read('public/manifest.webmanifest'));
  assert.equal(manifest.start_url, '/');
  assert.equal(manifest.scope, '/');
  assert.equal(manifest.display, 'standalone');
  assert.equal(manifest.lang, 'it');
  assert.match(manifest.name, /Nature AI/);
  assert.match(manifest.theme_color, /^#[0-9a-f]{6}$/i);

  const purposes = new Set(manifest.icons.map((icon) => icon.purpose));
  assert.ok(purposes.has('any'));
  assert.ok(purposes.has('maskable'));

  const expectedSizes = new Map([
    ['/icons/icon-192.png', [192, 192]],
    ['/icons/icon-512.png', [512, 512]],
    ['/icons/icon-maskable-512.png', [512, 512]],
  ]);
  for (const [src, size] of expectedSizes) {
    const icon = manifest.icons.find((entry) => entry.src === src);
    assert.ok(icon, `icona mancante nel manifest: ${src}`);
    assert.equal(icon.type, 'image/png');
    assert.ok(icon.src.startsWith('/'));
    const buffer = await fs.readFile(path.join(root, 'public', src));
    assert.deepEqual(
      [pngDimensions(buffer).width, pngDimensions(buffer).height],
      size,
      `dimensioni errate per ${src}`,
    );
  }
  const apple = await fs.readFile(path.join(root, 'public/icons/apple-touch-icon.png'));
  assert.deepEqual([pngDimensions(apple).width, pngDimensions(apple).height], [180, 180]);
});

test('index.html dichiara manifest, theme-color e icone senza script inline', async () => {
  const html = await read('index.html');
  assert.match(html, /<link[^>]+rel="manifest"[^>]+href="\/manifest\.webmanifest"/);
  assert.match(html, /<meta[^>]+name="theme-color"[^>]+content="#112f29"/);
  assert.match(html, /<link[^>]+rel="icon"[^>]+href="\/icons\/icon-192\.png"/);
  assert.match(html, /<link[^>]+rel="apple-touch-icon"[^>]+href="\/icons\/apple-touch-icon\.png"/);
  assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/i);
});

test('main.jsx registra il service worker solo dopo il load e fuori da React', async () => {
  const source = await read('src/main.jsx');
  assert.match(source, /registerServiceWorker/);
  assert.match(source, /addEventListener\('load'/);
});

test('Dockerfile frontend copia public/ e gli header di sicurezza nginx', async () => {
  const dockerfile = await read('Dockerfile');
  assert.match(dockerfile, /COPY public \.\/public/);
  assert.match(dockerfile, /COPY nginx-security-headers\.conf \/etc\/nginx\/snippets\/security-headers\.conf/);
  assert.match(dockerfile, /npm run build/);
});

test('nginx.conf serve sw.js e manifest con MIME/cache corretti e applica CSP/header', async () => {
  const nginx = await read('nginx.conf');
  assert.match(nginx, /location = \/sw\.js/);
  assert.match(nginx, /location = \/manifest\.webmanifest/);
  assert.match(nginx, /application\/manifest\+json/);
  assert.match(nginx, /Service-Worker-Allowed "\/"/);
  assert.match(nginx, /location = \/index\.html/);
  assert.match(nginx, /Cache-Control "no-cache"/);
  assert.match(nginx, /include \/etc\/nginx\/snippets\/security-headers\.conf;/);
  assert.match(nginx, /gzip_types[^;]*application\/manifest\+json/);

  const headers = await read('nginx-security-headers.conf');
  assert.match(headers, /Content-Security-Policy "default-src 'self';/);
  assert.match(headers, /script-src 'self'/);
  assert.match(headers, /object-src 'none'/);
  assert.match(headers, /frame-ancestors 'none'/);
  assert.match(headers, /Strict-Transport-Security/);
  assert.match(headers, /X-Content-Type-Options "nosniff"/);
  assert.match(headers, /X-Frame-Options "DENY"/);
});

test('build PWA verificata da script dedicato e plugin Vite', async () => {
  const pkg = JSON.parse(await read('package.json'));
  assert.match(pkg.scripts.build, /verify-pwa-build\.mjs/);
  assert.match(pkg.scripts['verify:pwa'], /verify-pwa-build\.mjs/);
  const viteConfig = await read('vite.config.js');
  assert.match(viteConfig, /serviceWorkerPlugin/);
  assert.match(viteConfig, /const BUILD_ID = 'dev';/);
  assert.match(viteConfig, /const PRECACHE = \[\];/);
  const verifier = await read('scripts/verify-pwa-build.mjs');
  assert.match(verifier, /PRECACHE/);
  assert.match(verifier, /BUILD_ID/);
});
