// src/services/retentionService.js
//
// Retention dati senza servizi esterni:
//  - storico telemetria drone_data oltre TELEMETRY_RETENTION_DAYS giorni;
//  - refresh token scaduti.
// La cancellazione avviene a lotti per non tenere lock lunghi su SQLite/Postgres.
// Il job di background è opzionale (TELEMETRY_RETENTION_ENABLED=false lo spegne)
// e non tiene vivo il processo grazie a timer.unref().
'use strict';

const { Op } = require('sequelize');
const { DroneData, RefreshToken } = require('../models');
const logger = require('../utils/logger');
const metrics = require('./metricsService');

const DAY_MS = 24 * 60 * 60 * 1000;
const DEFAULT_RETENTION_DAYS = 30;
const DEFAULT_INTERVAL_MS = 6 * 60 * 60 * 1000;
const DEFAULT_BATCH_SIZE = 5000;
const DEFAULT_MAX_BATCHES = 100;

function parseInteger(value, fallback, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (value === undefined || value === null || value === '') return fallback;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return fallback;
  const rounded = Math.floor(parsed);
  if (rounded < min) return fallback;
  return Math.min(rounded, max);
}

function parseBoolean(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const normalized = String(value).trim().toLowerCase();
  if (['false', '0', 'off', 'no'].includes(normalized)) return false;
  if (['true', '1', 'on', 'yes'].includes(normalized)) return true;
  return fallback;
}

function getRetentionConfig(env = process.env) {
  const enabled = parseBoolean(env.TELEMETRY_RETENTION_ENABLED, true);
  return {
    enabled,
    days: parseInteger(env.TELEMETRY_RETENTION_DAYS, DEFAULT_RETENTION_DAYS, { min: 1, max: 3650 }),
    intervalMs: parseInteger(env.TELEMETRY_RETENTION_INTERVAL_MS, DEFAULT_INTERVAL_MS, { min: 1000, max: 7 * DAY_MS }),
    batchSize: parseInteger(env.TELEMETRY_RETENTION_BATCH_SIZE, DEFAULT_BATCH_SIZE, { min: 1, max: 50000 }),
    maxBatches: parseInteger(env.TELEMETRY_RETENTION_MAX_BATCHES, DEFAULT_MAX_BATCHES, { min: 1, max: 10000 }),
  };
}

function resolveCutoff({ before, days, now = new Date() } = {}) {
  if (before !== undefined && before !== null) {
    const parsed = before instanceof Date ? before : new Date(before);
    if (!Number.isFinite(parsed.getTime())) throw new Error('Invalid retention cutoff date');
    return parsed;
  }
  const safeDays = parseInteger(days, DEFAULT_RETENTION_DAYS, { min: 1, max: 3650 });
  const current = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(current.getTime())) throw new Error('Invalid current date');
  return new Date(current.getTime() - safeDays * DAY_MS);
}

async function purgeOldTelemetry({
  before,
  days,
  now,
  batchSize = DEFAULT_BATCH_SIZE,
  maxBatches = DEFAULT_MAX_BATCHES,
  dryRun = false,
  metrics: metricsClient = metrics,
} = {}) {
  const cutoff = resolveCutoff({ before, days, now });
  const size = parseInteger(batchSize, DEFAULT_BATCH_SIZE, { min: 1, max: 50000 });
  const batchesLimit = parseInteger(maxBatches, DEFAULT_MAX_BATCHES, { min: 1, max: 10000 });
  const where = { timestamp: { [Op.lt]: cutoff } };

  if (dryRun) {
    const wouldDelete = await DroneData.count({ where });
    return { cutoff: cutoff.toISOString(), deleted: 0, wouldDelete, batches: 0, dryRun: true };
  }

  let deleted = 0;
  let batches = 0;
  for (let batch = 0; batch < batchesLimit; batch += 1) {
    const rows = await DroneData.findAll({
      where,
      attributes: ['id'],
      order: [['id', 'ASC']],
      limit: size,
      raw: true,
    });
    if (rows.length === 0) break;
    const ids = rows.map((row) => row.id);
    const removed = await DroneData.destroy({ where: { id: { [Op.in]: ids } } });
    deleted += removed;
    batches += 1;
    if (rows.length < size) break;
  }

  if (metricsClient && typeof metricsClient.incrementCounter === 'function') {
    metricsClient.incrementCounter('nature_telemetry_retention_deleted_rows_total', {}, deleted);
    metricsClient.setGauge(
      'nature_telemetry_retention_last_success_timestamp_seconds',
      Math.floor(Date.now() / 1000),
    );
  }
  return { cutoff: cutoff.toISOString(), deleted, wouldDelete: deleted, batches, dryRun: false };
}

async function purgeExpiredRefreshTokens({
  now = new Date(),
  batchSize = DEFAULT_BATCH_SIZE,
  maxBatches = DEFAULT_MAX_BATCHES,
  dryRun = false,
  metrics: metricsClient = metrics,
} = {}) {
  const current = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(current.getTime())) throw new Error('Invalid current date');
  const size = parseInteger(batchSize, DEFAULT_BATCH_SIZE, { min: 1, max: 50000 });
  const batchesLimit = parseInteger(maxBatches, DEFAULT_MAX_BATCHES, { min: 1, max: 10000 });
  const where = { expiresAt: { [Op.lt]: current } };

  if (dryRun) {
    const wouldDelete = await RefreshToken.count({ where });
    return { deleted: 0, wouldDelete, batches: 0, dryRun: true };
  }

  let deleted = 0;
  let batches = 0;
  for (let batch = 0; batch < batchesLimit; batch += 1) {
    const rows = await RefreshToken.findAll({
      where,
      attributes: ['id'],
      order: [['id', 'ASC']],
      limit: size,
      raw: true,
    });
    if (rows.length === 0) break;
    const ids = rows.map((row) => row.id);
    const removed = await RefreshToken.destroy({ where: { id: { [Op.in]: ids } } });
    deleted += removed;
    batches += 1;
    if (rows.length < size) break;
  }

  if (metricsClient && typeof metricsClient.incrementCounter === 'function') {
    metricsClient.incrementCounter('nature_refresh_tokens_pruned_total', {}, deleted);
  }
  return { deleted, wouldDelete: deleted, batches, dryRun: false };
}

async function runRetentionCycle({ env = process.env, now = new Date(), dryRun = false, metrics: metricsClient = metrics } = {}) {
  const config = getRetentionConfig(env);
  if (!config.enabled) {
    return { skipped: true, reason: 'disabled' };
  }
  try {
    const telemetry = await purgeOldTelemetry({
      days: config.days,
      now,
      batchSize: config.batchSize,
      maxBatches: config.maxBatches,
      dryRun,
      metrics: metricsClient,
    });
    const refreshTokens = await purgeExpiredRefreshTokens({
      now,
      batchSize: config.batchSize,
      maxBatches: config.maxBatches,
      dryRun,
      metrics: metricsClient,
    });
    if (metricsClient && typeof metricsClient.incrementCounter === 'function') {
      metricsClient.incrementCounter('nature_retention_runs_total', { result: 'ok' });
    }
    return { skipped: false, dryRun, telemetry, refreshTokens };
  } catch (error) {
    if (metricsClient && typeof metricsClient.incrementCounter === 'function') {
      metricsClient.incrementCounter('nature_retention_runs_total', { result: 'error' });
    }
    throw error;
  }
}

let retentionTimer = null;

function startRetentionJob({ env = process.env, intervalMs, metrics: metricsClient = metrics } = {}) {
  const config = getRetentionConfig(env);
  if (!config.enabled) {
    logger.info('Telemetry retention job disabled');
    return null;
  }
  if (retentionTimer) return retentionTimer;
  const every = parseInteger(intervalMs, config.intervalMs, { min: 1000, max: 7 * DAY_MS });

  const tick = () => {
    runRetentionCycle({ env, metrics: metricsClient })
      .then((result) => {
        if (!result.skipped) {
          logger.info('Retention job completed', {
            telemetryDeleted: result.telemetry.deleted,
            refreshTokensDeleted: result.refreshTokens.deleted,
          });
        }
      })
      .catch((error) => logger.error(`Retention job failed: ${error.message}`));
  };

  retentionTimer = setInterval(tick, every);
  if (typeof retentionTimer.unref === 'function') retentionTimer.unref();
  logger.info(`Telemetry retention job scheduled every ${every}ms (days=${config.days})`);
  return retentionTimer;
}

function stopRetentionJob() {
  if (retentionTimer) {
    clearInterval(retentionTimer);
    retentionTimer = null;
  }
}

module.exports = {
  DEFAULT_RETENTION_DAYS,
  DEFAULT_INTERVAL_MS,
  DEFAULT_BATCH_SIZE,
  getRetentionConfig,
  resolveCutoff,
  purgeOldTelemetry,
  purgeExpiredRefreshTokens,
  runRetentionCycle,
  startRetentionJob,
  stopRetentionJob,
};
