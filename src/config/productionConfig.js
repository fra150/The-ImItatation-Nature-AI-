// src/config/productionConfig.js
//
// Validazione fail-fast della configurazione in produzione.
// Non deve dipendere da logger o modelli: viene eseguita al require di
// src/config/environment.js, prima che l'applicazione si avvii.
'use strict';

const MIN_JWT_SECRET_LENGTH = 32;
const MIN_METRICS_TOKEN_LENGTH = 16;

const PLACEHOLDER_JWT_SECRETS = new Set([
  'change-me-to-a-long-random-string',
  'change-me-before-production',
  'test-secret',
  'e2e-secret',
  'dev-secret',
  'secret',
  'jwt-secret',
]);

const PLACEHOLDER_DB_PASSWORDS = new Set([
  'change-me-in-production',
  'change-me-before-production',
  'password',
  'postgres',
  'imitation',
  'secret',
]);

function isPlaceholderJwtSecret(value) {
  if (typeof value !== 'string') return true;
  const normalized = value.trim().toLowerCase();
  if (!normalized) return true;
  if (normalized.length < MIN_JWT_SECRET_LENGTH) return true;
  if (PLACEHOLDER_JWT_SECRETS.has(normalized)) return true;
  if (/change-?me/i.test(normalized)) return true;
  if (/^(test|dev|e2e|local|example)-secret/.test(normalized)) return true;
  return false;
}

function isPlaceholderDbPassword(value) {
  if (typeof value !== 'string') return true;
  const normalized = value.trim().toLowerCase();
  if (!normalized) return true;
  return PLACEHOLDER_DB_PASSWORDS.has(normalized) || /change-?me/i.test(normalized);
}

function resolveDialect(env = {}) {
  const explicit = String(env.DB_DIALECT || '').trim().toLowerCase();
  if (explicit) return explicit === 'postgresql' ? 'postgres' : explicit;
  const url = String(env.DATABASE_URL || '').trim();
  if (/^postgres(ql)?:\/\//i.test(url)) return 'postgres';
  if (/^mysql:\/\//i.test(url)) return 'mysql';
  return 'sqlite';
}

function validateProductionEnvironment(env = process.env, options = {}) {
  const source = env || {};
  const dialect = options.dialect || resolveDialect(source);
  const errors = [];
  const warnings = [];

  // --- JWT -----------------------------------------------------------------
  const jwtSecret = source.JWT_SECRET;
  if (typeof jwtSecret !== 'string' || !jwtSecret.trim()) {
    errors.push('JWT_SECRET: obbligatorio in produzione');
  } else if (jwtSecret.trim().length < MIN_JWT_SECRET_LENGTH) {
    errors.push(
      `JWT_SECRET: troppo corto in produzione (minimo ${MIN_JWT_SECRET_LENGTH} caratteri)`,
    );
  } else if (isPlaceholderJwtSecret(jwtSecret)) {
    errors.push('JWT_SECRET: segnaposto di sviluppo/test non consentito in produzione');
  }

  // --- Database ------------------------------------------------------------
  const databaseUrl = String(source.DATABASE_URL || '').trim();
  if (dialect === 'sqlite') {
    warnings.push(
      'DB_DIALECT=sqlite in produzione: usare PostgreSQL con migrazioni e backup verificati',
    );
  } else {
    if (databaseUrl) {
      if (/change-?me/i.test(databaseUrl)) {
        errors.push('DATABASE_URL: contiene una password segnaposto');
      }
      try {
        const parsed = new URL(databaseUrl);
        const password = decodeURIComponent(parsed.password || '');
        if (!password || isPlaceholderDbPassword(password)) {
          errors.push('DATABASE_URL: password mancante o segnaposto');
        }
      } catch (_) {
        errors.push('DATABASE_URL: URL di connessione non valido');
      }
    } else {
      const dbPass = source.DB_PASS;
      if (typeof dbPass !== 'string' || !dbPass.trim()) {
        errors.push('DB_PASS: obbligatorio in produzione (oppure DATABASE_URL)');
      } else if (isPlaceholderDbPassword(dbPass)) {
        errors.push('DB_PASS: password segnaposto non consentita in produzione');
      }
    }
    if (
      typeof source.POSTGRES_PASSWORD === 'string' &&
      source.POSTGRES_PASSWORD.trim() &&
      isPlaceholderDbPassword(source.POSTGRES_PASSWORD)
    ) {
      errors.push('POSTGRES_PASSWORD: password segnaposto non consentita in produzione');
    }
  }

  // --- Cookie di sessione --------------------------------------------------
  if (String(source.AUTH_COOKIE_SECURE || '').trim().toLowerCase() === 'false') {
    errors.push('AUTH_COOKIE_SECURE=false non consentito in produzione (refresh cookie solo HTTPS)');
  }

  // --- Metriche ------------------------------------------------------------
  const metricsToken = typeof source.METRICS_TOKEN === 'string' ? source.METRICS_TOKEN.trim() : '';
  if (metricsToken && metricsToken.length < MIN_METRICS_TOKEN_LENGTH) {
    errors.push(
      `METRICS_TOKEN: troppo corto (minimo ${MIN_METRICS_TOKEN_LENGTH} caratteri se impostato)`,
    );
  }

  // --- CORS ----------------------------------------------------------------
  const corsOrigins = String(source.CORS_ORIGINS || '').trim();
  if (corsOrigins) {
    const entries = corsOrigins.split(',').map((entry) => entry.trim().toLowerCase());
    if (entries.some((entry) => entry.startsWith('http://') || /localhost|127\.0\.0\.1/.test(entry))) {
      warnings.push(
        'CORS_ORIGINS: include origin HTTP o localhost; in produzione usare solo origin HTTPS pubblici',
      );
    }
  }

  return { errors, warnings, dialect };
}

function assertProductionEnvironment(env = process.env, options = {}) {
  const result = validateProductionEnvironment(env, options);
  if (result.errors.length > 0) {
    const error = new Error(
      `Configurazione di produzione non valida:\n- ${result.errors.join('\n- ')}`,
    );
    error.code = 'INVALID_PRODUCTION_CONFIG';
    error.details = result.errors;
    throw error;
  }
  return result;
}

module.exports = {
  MIN_JWT_SECRET_LENGTH,
  MIN_METRICS_TOKEN_LENGTH,
  isPlaceholderJwtSecret,
  isPlaceholderDbPassword,
  resolveDialect,
  validateProductionEnvironment,
  assertProductionEnvironment,
};
