import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, devices } from '@playwright/test';

// La cartella frontend è ESM ("type": "module"): __dirname non esiste.
const configDir = path.dirname(fileURLToPath(import.meta.url));
const e2eDbPath = path.resolve(configDir, 'e2e', '.tmp', 'e2e.sqlite');

// In locale si può usare il Chrome di sistema con PW_CHANNEL=chrome; in CI il
// workflow installa Chromium e questa variabile resta vuota.
const channel = process.env.PW_CHANNEL || undefined;

export default defineConfig({
  testDir: './e2e',
  fullyParallel: true,
  forbidOnly: Boolean(process.env.CI),
  retries: process.env.CI ? 2 : 0,
  workers: process.env.CI ? 2 : undefined,
  timeout: 45_000,
  expect: { timeout: 10_000 },

  reporter: [
    ['list'],
    ['html', { open: 'never', outputFolder: 'playwright-report' }],
  ],
  outputDir: 'test-results',

  use: {
    baseURL: 'http://127.0.0.1:5173',
    channel,
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
    video: 'on-first-retry',
    locale: 'it-IT',
    timezoneId: 'Europe/Rome',
  },

  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],

  // Il backend usa un DB SQLite dedicato (frontend/e2e/.tmp/e2e.sqlite): il
  // seed forza le tabelle SOLO su quel file, mai sul database di sviluppo.
  // backend-server.js crea la directory temporanea ed esegue seed + server.
  webServer: [
    {
      command: 'node e2e/backend-server.js',
      cwd: '.',
      url: 'http://127.0.0.1:3001/health',
      timeout: 120_000,
      reuseExistingServer: !process.env.CI,
      env: {
        JWT_SECRET: 'e2e-secret',
        DB_DIALECT: 'sqlite',
        DB_STORAGE: e2eDbPath,
        NODE_ENV: 'development',
        PORT: '3001',
        MQTT_BROKER_URL: '',
      },
    },
    {
      command: 'npm run dev -- --host 127.0.0.1 --port 5173',
      cwd: '.',
      url: 'http://127.0.0.1:5173',
      timeout: 120_000,
      reuseExistingServer: !process.env.CI,
      env: {
        VITE_API_URL: 'http://127.0.0.1:3001',
      },
    },
  ],
});
