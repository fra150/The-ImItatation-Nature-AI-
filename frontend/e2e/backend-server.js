// Avvio deterministico del backend per i test E2E:
// 1. crea la directory del DB temporaneo (SQLite non crea le cartelle);
// 2. esegue scripts/seed.js con il DB E2E isolato;
// 3. avvia src/app.js nello stesso processo di ambiente.
//
// Playwright avvia questo script come webServer e lo termina a fine run.
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const frontendDir = path.resolve(here, '..');
const repoRoot = path.resolve(frontendDir, '..');
const tmpDir = path.join(here, '.tmp');

mkdirSync(tmpDir, { recursive: true });

const env = {
  ...process.env,
  JWT_SECRET: process.env.JWT_SECRET || 'e2e-secret',
  DB_DIALECT: process.env.DB_DIALECT || 'sqlite',
  DB_STORAGE: process.env.DB_STORAGE || path.join(tmpDir, 'e2e.sqlite'),
  NODE_ENV: process.env.NODE_ENV || 'development',
  PORT: process.env.PORT || '3001',
  // Esplicitamente vuoto: niente broker MQTT nei test.
  MQTT_BROKER_URL: process.env.MQTT_BROKER_URL || '',
};

function runNode(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      cwd: repoRoot,
      env,
      stdio: 'inherit',
    });
    child.on('error', reject);
    child.on('exit', (code, signal) => {
      if (code === 0) resolve();
      else reject(new Error(`${args.join(' ')} terminato (code=${code}, signal=${signal})`));
    });
  });
}

try {
  console.log(`[e2e] Seed database E2E: ${env.DB_STORAGE}`);
  await runNode([path.join(repoRoot, 'scripts', 'seed.js')]);
} catch (error) {
  console.error(`[e2e] Seed fallito: ${error.message}`);
  process.exit(1);
}

console.log('[e2e] Avvio backend su http://127.0.0.1:3001');
const server = spawn(process.execPath, [path.join(repoRoot, 'src', 'app.js')], {
  cwd: repoRoot,
  env,
  stdio: 'inherit',
});

server.on('error', (error) => {
  console.error(`[e2e] Backend non avviato: ${error.message}`);
  process.exit(1);
});
server.on('exit', (code, signal) => {
  // Se il server esce da solo, il webServer fallisce e Playwright lo segnala.
  process.exit(code ?? (signal ? 1 : 0));
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.kill(signal);
  });
}
