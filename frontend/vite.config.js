import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

const configDir = path.dirname(fileURLToPath(import.meta.url));

function listFiles(dir, base = '') {
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const relative = base ? `${base}/${entry.name}` : entry.name;
    if (entry.isDirectory()) files.push(...listFiles(path.join(dir, entry.name), relative));
    else files.push(relative);
  }
  return files;
}

// Genera dist/sw.js a fine build con BUILD_ID basato sul contenuto degli asset
// e la lista esatta di precache: ogni deploy cambia byte del service worker e
// attiva la pulizia della cache precedente.
function serviceWorkerPlugin() {
  let outDir = path.resolve(configDir, 'dist');
  return {
    name: 'nature-service-worker',
    apply: 'build',
    configResolved(config) {
      outDir = path.resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const files = listFiles(outDir)
        .filter((file) => file !== 'sw.js' && !file.endsWith('.map'))
        .sort();
      const required = [
        'index.html',
        'manifest.webmanifest',
        'icons/icon-192.png',
        'icons/icon-512.png',
        'icons/icon-maskable-512.png',
      ];
      const missing = required.filter((file) => !files.includes(file));
      if (missing.length > 0) {
        throw new Error(`Build PWA incompleta: file mancanti in dist (${missing.join(', ')})`);
      }

      const hash = crypto.createHash('sha256');
      for (const file of files) {
        hash.update(file).update('\0');
        hash.update(fs.readFileSync(path.join(outDir, file))).update('\0');
      }
      const buildId = hash.digest('hex').slice(0, 12);

      const templatePath = path.join(configDir, 'src', 'pwa', 'sw.js');
      const template = fs.readFileSync(templatePath, 'utf8');
      const buildMarker = "const BUILD_ID = 'dev';";
      const precacheMarker = 'const PRECACHE = [];';
      if (!template.includes(buildMarker) || !template.includes(precacheMarker)) {
        throw new Error('Template service worker senza marker BUILD_ID/PRECACHE attesi');
      }

      const precache = files.map((file) => `/${file}`);
      const output = template
        .replace(buildMarker, () => `const BUILD_ID = '${buildId}';`)
        .replace(precacheMarker, () => `const PRECACHE = ${JSON.stringify(precache)};`);
      fs.writeFileSync(path.join(outDir, 'sw.js'), output, 'utf8');
    },
  };
}

// Dev server della SaaS. Il backend gira separato (default http://localhost:3001)
// e ha CORS abilitato, quindi il client lo chiama direttamente (vedi src/api.js).
export default defineConfig({
  plugins: [react(), serviceWorkerPlugin()],
  // Leaflet cambia meno spesso del codice dell'app e può restare in cache.
  build: {
    rollupOptions: {
      output: { manualChunks: { leaflet: ['leaflet'] } },
    },
  },
  // host: true -> ascolta su 0.0.0.0 (IPv4 + tutte le interfacce), così
  // http://localhost:5173 e http://127.0.0.1:5173 funzionano entrambi su Windows.
  server: { port: 5173, host: true },
});
