'use strict';

// Retention telemetria e refresh token: cutoff, dry-run, cancellazione a lotti,
// configurazione via env, job periodico unref-abile.
const { sequelize } = require('../src/config/database');
const { User, DroneData, RefreshToken } = require('../src/models');
const retention = require('../src/services/retentionService');
const metrics = require('../src/services/metricsService');
const { parseArgs, usage } = require('../scripts/retention');

const DAY_MS = 24 * 60 * 60 * 1000;

async function createTelemetry(droneId, timestamp) {
  return DroneData.create({
    droneId,
    latitude: 37.5,
    longitude: 15.0,
    altitude: 100,
    speed: 10,
    timestamp,
  });
}

describe('retentionService — configurazione', () => {
  test('default e parsing env con limiti', () => {
    expect(retention.getRetentionConfig({})).toEqual({
      enabled: true,
      days: 30,
      intervalMs: 6 * 60 * 60 * 1000,
      batchSize: 5000,
      maxBatches: 100,
    });

    expect(retention.getRetentionConfig({
      TELEMETRY_RETENTION_ENABLED: 'false',
      TELEMETRY_RETENTION_DAYS: '7',
      TELEMETRY_RETENTION_INTERVAL_MS: '60000',
      TELEMETRY_RETENTION_BATCH_SIZE: '250',
      TELEMETRY_RETENTION_MAX_BATCHES: '4',
    })).toEqual({
      enabled: false,
      days: 7,
      intervalMs: 60000,
      batchSize: 250,
      maxBatches: 4,
    });

    // Valori fuori range o non numerici ricadono sui default/clamp.
    const clamped = retention.getRetentionConfig({
      TELEMETRY_RETENTION_ENABLED: 'yes',
      TELEMETRY_RETENTION_DAYS: '99999',
      TELEMETRY_RETENTION_INTERVAL_MS: '10',
      TELEMETRY_RETENTION_BATCH_SIZE: '0',
      TELEMETRY_RETENTION_MAX_BATCHES: 'abc',
    });
    expect(clamped.enabled).toBe(true);
    expect(clamped.days).toBe(3650);
    expect(clamped.intervalMs).toBe(6 * 60 * 60 * 1000);
    expect(clamped.batchSize).toBe(5000);
    expect(clamped.maxBatches).toBe(100);
  });

  test('resolveCutoff accetta days, before e rifiuta date invalide', () => {
    const now = new Date('2026-12-18T12:00:00.000Z');
    expect(retention.resolveCutoff({ days: 10, now }).toISOString()).toBe('2026-12-08T12:00:00.000Z');
    expect(retention.resolveCutoff({ before: '2026-01-01T00:00:00.000Z' }).toISOString())
      .toBe('2026-01-01T00:00:00.000Z');
    expect(() => retention.resolveCutoff({ before: 'not-a-date' })).toThrow(/Invalid retention cutoff/);
    expect(() => retention.resolveCutoff({ now: 'not-a-date' })).toThrow(/Invalid current date/);
  });
});

describe('retentionService — cancellazione DB (SQLite in-memory)', () => {
  const sandboxMetrics = {
    incrementCounter: jest.fn(),
    setGauge: jest.fn(),
  };

  beforeAll(async () => {
    await sequelize.sync({ force: true });
  });

  beforeEach(async () => {
    await DroneData.destroy({ where: {} });
    await RefreshToken.destroy({ where: {} });
    await User.destroy({ where: {} });
    sandboxMetrics.incrementCounter.mockClear();
    sandboxMetrics.setGauge.mockClear();
    metrics.resetMetrics();
  });

  afterAll(async () => {
    await sequelize.close();
  });

  test('purgeOldTelemetry conta in dry-run senza cancellare', async () => {
    const now = new Date('2026-12-18T12:00:00.000Z');
    await createTelemetry('D1', new Date(now.getTime() - 45 * DAY_MS));
    await createTelemetry('D1', new Date(now.getTime() - 31 * DAY_MS));
    await createTelemetry('D1', new Date(now.getTime() - 5 * DAY_MS));

    const result = await retention.purgeOldTelemetry({
      days: 30,
      now,
      dryRun: true,
      metrics: sandboxMetrics,
    });

    expect(result).toMatchObject({
      deleted: 0,
      wouldDelete: 2,
      batches: 0,
      dryRun: true,
      cutoff: '2026-11-18T12:00:00.000Z',
    });
    expect(await DroneData.count()).toBe(3);
    expect(sandboxMetrics.incrementCounter).not.toHaveBeenCalled();
  });

  test('purgeOldTelemetry elimina a lotti solo le righe oltre il cutoff', async () => {
    const now = new Date('2026-12-18T12:00:00.000Z');
    const oldDates = [40, 39, 38].map((days) => new Date(now.getTime() - days * DAY_MS));
    for (const date of oldDates) await createTelemetry('D-OLD', date);
    await createTelemetry('D-NEW', new Date(now.getTime() - 29 * DAY_MS));

    const result = await retention.purgeOldTelemetry({
      days: 30,
      now,
      batchSize: 2,
      maxBatches: 10,
      metrics: sandboxMetrics,
    });

    expect(result).toMatchObject({ deleted: 3, wouldDelete: 3, dryRun: false });
    expect(result.batches).toBe(2);
    expect(await DroneData.count({ where: { droneId: 'D-OLD' } })).toBe(0);
    expect(await DroneData.count({ where: { droneId: 'D-NEW' } })).toBe(1);
    expect(sandboxMetrics.incrementCounter).toHaveBeenCalledWith(
      'nature_telemetry_retention_deleted_rows_total',
      {},
      3,
    );
    expect(sandboxMetrics.setGauge).toHaveBeenCalledWith(
      'nature_telemetry_retention_last_success_timestamp_seconds',
      expect.any(Number),
    );
  });

  test('maxBatches limita il lavoro per ciclo', async () => {
    const now = new Date('2026-12-18T12:00:00.000Z');
    for (let i = 0; i < 5; i += 1) {
      await createTelemetry(`D-${i}`, new Date(now.getTime() - (60 + i) * DAY_MS));
    }

    const result = await retention.purgeOldTelemetry({
      days: 30,
      now,
      batchSize: 2,
      maxBatches: 1,
      metrics: sandboxMetrics,
    });

    expect(result.deleted).toBe(2);
    expect(result.batches).toBe(1);
    expect(await DroneData.count()).toBe(3);
  });

  test('purgeExpiredRefreshTokens rimuove solo i token scaduti', async () => {
    const now = new Date('2026-12-18T12:00:00.000Z');
    const user = await User.create({ username: 'retention-user', password: 'hash', role: 'viewer' });
    const base = { userId: user.id };
    await RefreshToken.create({
      ...base,
      tokenHash: 'a'.repeat(64),
      expiresAt: new Date(now.getTime() - 1000),
    });
    await RefreshToken.create({
      ...base,
      tokenHash: 'b'.repeat(64),
      expiresAt: new Date(now.getTime() - DAY_MS),
      revokedAt: new Date(now.getTime() - 2 * DAY_MS),
    });
    await RefreshToken.create({
      ...base,
      tokenHash: 'c'.repeat(64),
      expiresAt: new Date(now.getTime() + DAY_MS),
      revokedAt: new Date(now.getTime() - DAY_MS),
    });

    const preview = await retention.purgeExpiredRefreshTokens({
      now,
      dryRun: true,
      metrics: sandboxMetrics,
    });
    expect(preview).toMatchObject({ deleted: 0, wouldDelete: 2, batches: 0, dryRun: true });
    expect(await RefreshToken.count()).toBe(3);

    const result = await retention.purgeExpiredRefreshTokens({
      now,
      batchSize: 1,
      maxBatches: 10,
      metrics: sandboxMetrics,
    });
    expect(result).toMatchObject({ deleted: 2, wouldDelete: 2, dryRun: false });
    expect(result.batches).toBe(2);
    const remaining = await RefreshToken.findAll();
    expect(remaining).toHaveLength(1);
    expect(remaining[0].tokenHash).toBe('c'.repeat(64));
    expect(sandboxMetrics.incrementCounter).toHaveBeenCalledWith(
      'nature_refresh_tokens_pruned_total',
      {},
      2,
    );
  });

  test('runRetentionCycle rispetta enabled=false e propaga errori con metrica', async () => {
    const disabled = await retention.runRetentionCycle({
      env: { TELEMETRY_RETENTION_ENABLED: 'false' },
      metrics: sandboxMetrics,
    });
    expect(disabled).toEqual({ skipped: true, reason: 'disabled' });

    const now = new Date('2026-12-18T12:00:00.000Z');
    await createTelemetry('D-OK', new Date(now.getTime() - 40 * DAY_MS));
    const ok = await retention.runRetentionCycle({
      env: { TELEMETRY_RETENTION_DAYS: '30', TELEMETRY_RETENTION_BATCH_SIZE: '10' },
      now,
      metrics: sandboxMetrics,
    });
    expect(ok.skipped).toBe(false);
    expect(ok.telemetry.deleted).toBe(1);
    expect(ok.refreshTokens.deleted).toBe(0);
    expect(sandboxMetrics.incrementCounter).toHaveBeenCalledWith(
      'nature_retention_runs_total',
      { result: 'ok' },
    );

    const spy = jest.spyOn(DroneData, 'count').mockRejectedValueOnce(new Error('DB down'));
    try {
      await expect(retention.runRetentionCycle({
        env: { TELEMETRY_RETENTION_DAYS: '30' },
        dryRun: true,
        metrics: sandboxMetrics,
      })).rejects.toThrow('DB down');
    } finally {
      spy.mockRestore();
    }
    expect(sandboxMetrics.incrementCounter).toHaveBeenCalledWith(
      'nature_retention_runs_total',
      { result: 'error' },
    );
  });

  test('startRetentionJob pianifica un solo interval unref-abile e stop lo cancella', () => {
    const setIntervalSpy = jest.spyOn(global, 'setInterval');
    try {
      const handle = retention.startRetentionJob({
        env: { TELEMETRY_RETENTION_INTERVAL_MS: '60000' },
        metrics: sandboxMetrics,
      });
      expect(handle).not.toBeNull();
      expect(setIntervalSpy).toHaveBeenCalledTimes(1);
      expect(typeof handle.unref).toBe('function');
      // Chiamate successive non duplicano il timer.
      expect(retention.startRetentionJob({ env: { TELEMETRY_RETENTION_INTERVAL_MS: '60000' } })).toBe(handle);
      retention.stopRetentionJob();
      expect(retention.startRetentionJob({ env: { TELEMETRY_RETENTION_ENABLED: 'false' } })).toBeNull();
    } finally {
      retention.stopRetentionJob();
      setIntervalSpy.mockRestore();
    }
  });
});

describe('scripts/retention.js — argomenti CLI', () => {
  test('parseArgs accetta dry-run, days (separato o =) e help', () => {
    expect(parseArgs([])).toEqual({ dryRun: false, days: undefined, help: false });
    expect(parseArgs(['--dry-run', '--days', '7'])).toEqual({ dryRun: true, days: 7, help: false });
    expect(parseArgs(['--days=90'])).toEqual({ dryRun: false, days: 90, help: false });
    expect(parseArgs(['--help']).help).toBe(true);
    expect(usage()).toContain('--days N');
  });

  test.each([
    [['--days', '0'], /--days/],
    [['--days=abc'], /--days/],
    [['--days'], /--days/],
    [['--unknown'], /non riconosciuto/],
  ])('parseArgs rifiuta %j', (argv, pattern) => {
    expect(() => parseArgs(argv)).toThrow(pattern);
  });
});
