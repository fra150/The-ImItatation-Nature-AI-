'use strict';

// Validazione fail-fast della configurazione di produzione.
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const {
  MIN_JWT_SECRET_LENGTH,
  MIN_METRICS_TOKEN_LENGTH,
  isPlaceholderJwtSecret,
  isPlaceholderDbPassword,
  resolveDialect,
  validateProductionEnvironment,
  assertProductionEnvironment,
} = require('../src/config/productionConfig');

const repoRoot = path.resolve(__dirname, '..');
const strongSecret = 'a3f1c9e2b7d84f60a1c2e3d4f5a6b7c8d9e0f1a2b3c4d5e6f7a8b9c0d1e2f3a4';

function baseProductionEnv(overrides = {}) {
  return {
    NODE_ENV: 'production',
    JWT_SECRET: strongSecret,
    DB_DIALECT: 'postgres',
    DB_HOST: 'db.internal',
    DB_NAME: 'nature',
    DB_USER: 'nature',
    DB_PASS: 'r4nd0m-db-password-with-entropy',
    AUTH_COOKIE_SECURE: 'true',
    CORS_ORIGINS: 'https://app.example.com',
    ...overrides,
  };
}

describe('productionConfig - validazione pura', () => {
  test('configurazione production valida non produce errori né warning', () => {
    const result = validateProductionEnvironment(baseProductionEnv());
    expect(result).toEqual({ errors: [], warnings: [], dialect: 'postgres' });
    expect(() => assertProductionEnvironment(baseProductionEnv())).not.toThrow();
  });

  test('JWT_SECRET mancante, corto o segnaposto viene rifiutato', () => {
    const missing = validateProductionEnvironment(baseProductionEnv({ JWT_SECRET: '' }));
    expect(missing.errors.join('\n')).toMatch(/JWT_SECRET/);

    const short = validateProductionEnvironment(
      baseProductionEnv({ JWT_SECRET: 'x'.repeat(MIN_JWT_SECRET_LENGTH - 1) }),
    );
    expect(short.errors.join('\n')).toMatch(/troppo corto/);

    for (const placeholder of [
      'change-me-to-a-long-random-string-0123456789',
      'change-me-before-production-0123456789',
      'test-secret',
      'dev-secret-012345678901234567890123456789',
    ]) {
      expect(isPlaceholderJwtSecret(placeholder)).toBe(true);
      const result = validateProductionEnvironment(baseProductionEnv({ JWT_SECRET: placeholder }));
      expect(result.errors.join('\n')).toMatch(/JWT_SECRET/);
    }
    expect(isPlaceholderJwtSecret(strongSecret)).toBe(false);
  });

  test('password database segnaposto o mancante viene rifiutata', () => {
    expect(isPlaceholderDbPassword('change-me-in-production')).toBe(true);
    expect(isPlaceholderDbPassword('password')).toBe(true);
    expect(isPlaceholderDbPassword('')).toBe(true);
    expect(isPlaceholderDbPassword('r4nd0m-db-password')).toBe(false);

    const placeholder = validateProductionEnvironment(
      baseProductionEnv({ DB_PASS: 'change-me-in-production' }),
    );
    expect(placeholder.errors.join('\n')).toMatch(/DB_PASS/);

    const missing = validateProductionEnvironment(baseProductionEnv({ DB_PASS: '' }));
    expect(missing.errors.join('\n')).toMatch(/DB_PASS/);

    const postgresPassword = validateProductionEnvironment(
      baseProductionEnv({ POSTGRES_PASSWORD: 'change-me-in-production' }),
    );
    expect(postgresPassword.errors.join('\n')).toMatch(/POSTGRES_PASSWORD/);
  });

  test('DATABASE_URL: password segnaposto, mancante o URL malformato falliscono', () => {
    const valid = validateProductionEnvironment(
      baseProductionEnv({
        DB_PASS: '',
        DATABASE_URL: 'postgres://nature:r4nd0m-db-password@db.internal:5432/nature',
      }),
    );
    expect(valid.errors).toEqual([]);

    const placeholder = validateProductionEnvironment(
      baseProductionEnv({
        DB_PASS: '',
        DATABASE_URL: 'postgres://nature:change-me-in-production@db.internal:5432/nature',
      }),
    );
    expect(placeholder.errors.join('\n')).toMatch(/DATABASE_URL/);

    const noPassword = validateProductionEnvironment(
      baseProductionEnv({
        DB_PASS: '',
        DATABASE_URL: 'postgres://nature@db.internal:5432/nature',
      }),
    );
    expect(noPassword.errors.join('\n')).toMatch(/DATABASE_URL/);

    const malformed = validateProductionEnvironment(
      baseProductionEnv({ DB_PASS: '', DATABASE_URL: 'not a url' }),
    );
    expect(malformed.errors.join('\n')).toMatch(/DATABASE_URL/);
  });

  test('dialect risolto da DB_DIALECT o DATABASE_URL', () => {
    expect(resolveDialect({})).toBe('sqlite');
    expect(resolveDialect({ DB_DIALECT: ' PostgreSQL ' })).toBe('postgres');
    expect(resolveDialect({ DATABASE_URL: 'postgresql://u:p@h/db' })).toBe('postgres');
    expect(resolveDialect({ DATABASE_URL: 'mysql://u:p@h/db' })).toBe('mysql');
    expect(resolveDialect({ DB_DIALECT: 'sqlite', DATABASE_URL: 'postgres://u:p@h/db' })).toBe('sqlite');
  });

  test('SQLite in produzione produce un warning ma non blocca', () => {
    const result = validateProductionEnvironment(baseProductionEnv({
      DB_DIALECT: 'sqlite',
      DB_PASS: '',
    }));
    expect(result.errors).toEqual([]);
    expect(result.warnings.join('\n')).toMatch(/sqlite/i);
  });

  test('AUTH_COOKIE_SECURE=false e METRICS_TOKEN corto falliscono', () => {
    const cookie = validateProductionEnvironment(
      baseProductionEnv({ AUTH_COOKIE_SECURE: 'false' }),
    );
    expect(cookie.errors.join('\n')).toMatch(/AUTH_COOKIE_SECURE/);

    const metrics = validateProductionEnvironment(
      baseProductionEnv({ METRICS_TOKEN: 'x'.repeat(MIN_METRICS_TOKEN_LENGTH - 1) }),
    );
    expect(metrics.errors.join('\n')).toMatch(/METRICS_TOKEN/);
  });

  test('CORS_ORIGINS con HTTP/localhost produce un warning', () => {
    const result = validateProductionEnvironment(baseProductionEnv({
      CORS_ORIGINS: 'http://localhost:5173,https://app.example.com',
    }));
    expect(result.errors).toEqual([]);
    expect(result.warnings.join('\n')).toMatch(/CORS_ORIGINS/);
  });

  test('assertProductionEnvironment lancia un errore con tutti i dettagli', () => {
    let thrown;
    try {
      assertProductionEnvironment(baseProductionEnv({
        JWT_SECRET: 'test-secret',
        DB_PASS: 'change-me-in-production',
        AUTH_COOKIE_SECURE: 'false',
      }));
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    expect(thrown.code).toBe('INVALID_PRODUCTION_CONFIG');
    expect(thrown.details.length).toBeGreaterThanOrEqual(3);
    expect(thrown.message).toMatch(/JWT_SECRET/);
    expect(thrown.message).toMatch(/DB_PASS/);
  });
});

describe('productionConfig - fail-fast al boot (processo separato)', () => {
  function bootEnvironment(env) {
    return spawnSync(process.execPath, ['-e', "require('./src/config/environment')"], {
      cwd: repoRoot,
      encoding: 'utf8',
      env: {
        ...process.env,
        NODE_ENV: 'production',
        DB_DIALECT: 'sqlite',
        DB_PASS: '',
        DATABASE_URL: '',
        POSTGRES_PASSWORD: '',
        METRICS_TOKEN: '',
        CORS_ORIGINS: '',
        AUTH_COOKIE_SECURE: 'true',
        JWT_SECRET: strongSecret,
        ...env,
      },
      timeout: 20000,
    });
  }

  test('NODE_ENV=production con JWT segnaposto termina con errore', () => {
    const result = bootEnvironment({ JWT_SECRET: 'change-me-before-production' });
    expect(result.status).not.toBe(0);
    expect(result.stderr).toMatch(/Configurazione di produzione non valida/);
    expect(result.stderr).toMatch(/JWT_SECRET/);
  });

  test('NODE_ENV=production con segreto robusto si carica', () => {
    const result = bootEnvironment({});
    expect(result.status).toBe(0);
    expect(result.stdout).toBe('');
  });
});
