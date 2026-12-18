// Audit log: model, service best-effort, lista filtrabile e router puro
// montato dietro un middleware finto (auth+admin la mette l'orchestratore).
process.env.NODE_ENV = 'test';
process.env.DB_DIALECT = 'sqlite';
process.env.DB_STORAGE = ':memory:';

const request = require('supertest');
const express = require('express');
const { sequelize } = require('../src/config/database');
const AuditLog = require('../src/models/auditLog');
const auditService = require('../src/services/auditService');
const auditRoutes = require('../src/routes/auditRoutes');
const { GENESIS_HASH, computeEntryHash } = require('../src/utils/auditChain');

// Mini-app che riproduce il mount reale: router "puro" + auth finta + RBAC
// già risolto a monte.
const buildApp = () => {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    req.userId = 1;
    req.userRole = 'admin';
    next();
  });
  app.use('/api/audit', auditRoutes);
  app.use((err, _req, res, _next) => res.status(500).json({ error: err.message }));
  return app;
};

describe('Audit log (SQLite in-memory)', () => {
  const app = buildApp();

  beforeAll(async () => {
    await sequelize.sync({ force: true });
  });

  beforeEach(async () => {
    await AuditLog.destroy({ where: {} });
  });

  afterAll(async () => {
    await sequelize.close();
  });

  test('il model usa tableName audit_logs e solo createdAt (niente updatedAt)', () => {
    expect(AuditLog.tableName).toBe('audit_logs');
    expect(AuditLog.rawAttributes.createdAt).toBeDefined();
    expect(AuditLog.rawAttributes.updatedAt).toBeUndefined();
  });

  test('record estrae attore, ip, user-agent e serializza entityId/detail', async () => {
    const created = await auditService.record({
      req: {
        userId: 7,
        userRole: 'operator',
        ip: '10.1.2.3',
        headers: { 'user-agent': 'jest-agent/1.0' },
        user: { username: 'marco' },
      },
      action: 'drone.update',
      entity: 'drone',
      entityId: 42,
      detail: { status: 'maintenance' },
    });

    expect(created).not.toBeNull();
    expect(created.actorId).toBe(7);
    expect(created.actorUsername).toBe('marco');
    expect(created.actorRole).toBe('operator');
    expect(created.action).toBe('drone.update');
    expect(created.entity).toBe('drone');
    expect(created.entityId).toBe('42');
    expect(created.detail).toEqual({ status: 'maintenance' });
    expect(created.ip).toBe('10.1.2.3');
    expect(created.userAgent).toBe('jest-agent/1.0');
    expect(created.createdAt).toBeInstanceOf(Date);
  });

  test('record funziona senza req: attore null', async () => {
    const created = await auditService.record({
      action: 'system.cleanup',
      entity: 'system',
      detail: { source: 'cron' },
    });

    expect(created).not.toBeNull();
    expect(created.actorId).toBeNull();
    expect(created.actorUsername).toBeNull();
    expect(created.actorRole).toBeNull();
    expect(created.ip).toBeNull();
    expect(created.userAgent).toBeNull();
  });

  test('record non lancia con req malformata', async () => {
    const throwingReq = {};
    Object.defineProperty(throwingReq, 'headers', {
      get() {
        throw new Error('headers esplosi');
      },
    });

    await expect(auditService.record({ req: null, action: 'test.null-req' })).resolves.toBeTruthy();
    await expect(
      auditService.record({
        req: { userId: 'non-un-numero', userRole: 123, headers: null, socket: null },
        action: 'test.bad-req',
      }),
    ).resolves.toBeTruthy();
    await expect(auditService.record({ req: throwingReq, action: 'test.throwing-req' })).resolves.toBeTruthy();

    const badActor = await AuditLog.findOne({ where: { action: 'test.bad-req' } });
    expect(badActor.actorId).toBeNull();
  });

  test('record non propaga un errore del DB (best-effort)', async () => {
    const spy = jest.spyOn(AuditLog, 'create').mockRejectedValueOnce(new Error('DB down'));
    await expect(auditService.record({ action: 'test.db-down' })).resolves.toBeNull();
    spy.mockRestore();
  });

  test('list filtra per action/entity/actorId e ritorna il count filtrato', async () => {
    await auditService.record({
      req: { userId: 1, userRole: 'admin' },
      action: 'drone.update',
      entity: 'drone',
      entityId: 1,
    });
    await auditService.record({
      req: { userId: 1, userRole: 'admin' },
      action: 'drone.update',
      entity: 'drone',
      entityId: 2,
    });
    await auditService.record({
      req: { userId: 2, userRole: 'operator' },
      action: 'fire.detect',
      entity: 'fire',
      entityId: 9,
    });

    const byAction = await auditService.list({ action: 'drone.update' });
    expect(byAction.count).toBe(2);
    expect(byAction.items).toHaveLength(2);
    expect(byAction.items.every((item) => item.action === 'drone.update')).toBe(true);

    const byEntity = await auditService.list({ entity: 'fire' });
    expect(byEntity.count).toBe(1);
    expect(byEntity.items[0].entityId).toBe('9');

    const byActor = await auditService.list({ actorId: 2 });
    expect(byActor.count).toBe(1);
    expect(byActor.items[0].action).toBe('fire.detect');
  });

  test('list ordina per createdAt DESC e pagina con count totale', async () => {
    for (let i = 0; i < 5; i += 1) {
      await auditService.record({
        req: { userId: 1, userRole: 'admin' },
        action: `test.page.${i}`,
        entity: 'test',
        entityId: i,
      });
    }

    const firstPage = await auditService.list({ limit: 2, offset: 0 });
    const secondPage = await auditService.list({ limit: 2, offset: 2 });

    expect(firstPage.count).toBe(5); // totale, non dimensione pagina
    expect(secondPage.count).toBe(5);
    expect(firstPage.items).toHaveLength(2);
    expect(secondPage.items).toHaveLength(2);
    expect(firstPage.items[0].action).toBe('test.page.4');
    expect(firstPage.items[1].action).toBe('test.page.3');
    expect(secondPage.items[0].action).toBe('test.page.2');
    expect(secondPage.items[1].action).toBe('test.page.1');
    expect(firstPage.items[0].id).toBeGreaterThan(firstPage.items[1].id);
  });

  test('GET /api/audit restituisce { items, count } tramite il router', async () => {
    await auditService.record({
      req: { userId: 1, userRole: 'admin' },
      action: 'drone.create',
      entity: 'drone',
      entityId: 3,
    });
    await auditService.record({
      req: { userId: 1, userRole: 'admin' },
      action: 'mission.create',
      entity: 'mission',
      entityId: 5,
    });

    const res = await request(app).get('/api/audit?limit=1&offset=0');

    expect(res.status).toBe(200);
    expect(res.body).toEqual(
      expect.objectContaining({
        count: 2,
        items: expect.any(Array),
      }),
    );
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0].action).toBe('mission.create'); // più recente
  });

  test('GET /api/audit applica i filtri della query string', async () => {
    await auditService.record({
      req: { userId: 1, userRole: 'admin' },
      action: 'drone.delete',
      entity: 'drone',
    });
    await auditService.record({
      req: { userId: 1, userRole: 'admin' },
      action: 'user.create',
      entity: 'user',
    });

    const res = await request(app).get('/api/audit?action=drone.delete&entity=drone&actorId=1');

    expect(res.status).toBe(200);
    expect(res.body.count).toBe(1);
    expect(res.body.items).toHaveLength(1);
    expect(res.body.items[0].action).toBe('drone.delete');
  });

  test('record concatena prevHash/entryHash e verifyChain conferma la catena', async () => {
    const first = await auditService.record({
      req: { userId: 1, userRole: 'admin' },
      action: 'chain.first',
      entity: 'test',
      entityId: 1,
      detail: { b: 2, a: 1 },
    });
    const second = await auditService.record({
      req: { userId: 1, userRole: 'admin' },
      action: 'chain.second',
      entity: 'test',
      entityId: 2,
    });

    expect(first.prevHash).toBe(GENESIS_HASH);
    expect(first.entryHash).toMatch(/^[0-9a-f]{64}$/);
    expect(second.prevHash).toBe(first.entryHash);
    expect(second.entryHash).toMatch(/^[0-9a-f]{64}$/);
    expect(second.entryHash).not.toBe(first.entryHash);
    expect(computeEntryHash({
      actorId: first.actorId,
      actorUsername: first.actorUsername,
      actorRole: first.actorRole,
      action: first.action,
      entity: first.entity,
      entityId: first.entityId,
      detail: first.detail,
      ip: first.ip,
      userAgent: first.userAgent,
    }, GENESIS_HASH)).toBe(first.entryHash);

    const result = await auditService.verifyChain();
    expect(result).toMatchObject({
      valid: true,
      checked: 2,
      legacyRows: 0,
      headHash: second.entryHash,
      brokenAtId: null,
      reason: null,
      algorithm: 'sha256',
    });
    expect(result.checkedAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  test('record concorrenti restano serializzati in un\'unica catena senza fork', async () => {
    await Promise.all(Array.from({ length: 6 }, (_, index) => auditService.record({
      req: { userId: 1, userRole: 'admin' },
      action: `chain.concurrent.${index}`,
      entity: 'test',
      entityId: index,
    })));

    const result = await auditService.verifyChain({ batchSize: 2 });
    expect(result.valid).toBe(true);
    expect(result.checked).toBe(6);
  });

  test('verifyChain rileva alterazioni, cancellazioni intermedie e hash incompleti', async () => {
    await auditService.record({ action: 'tamper.1' });
    const middle = await auditService.record({ action: 'tamper.2', detail: { ok: true } });
    const last = await auditService.record({ action: 'tamper.3' });

    await AuditLog.update({ detail: { ok: false } }, { where: { id: middle.id } });
    const tampered = await auditService.verifyChain();
    expect(tampered).toMatchObject({
      valid: false,
      brokenAtId: middle.id,
      reason: 'entry_hash_mismatch',
    });
    // Le righe prima dell'alterazione restano conteggiate come valide.
    expect(tampered.checked).toBe(1);
    expect(last.id).toBeGreaterThan(middle.id);

    await AuditLog.destroy({ where: { id: middle.id } });
    const afterDelete = await auditService.verifyChain();
    expect(afterDelete).toMatchObject({
      valid: false,
      brokenAtId: last.id,
      reason: 'previous_hash_mismatch',
    });

    await AuditLog.destroy({ where: { id: last.id } });
    await AuditLog.update({ entryHash: null }, { where: { id: last.id } }).catch(() => {});
    const partial = await AuditLog.create({ action: 'tamper.partial', prevHash: GENESIS_HASH });
    const incomplete = await auditService.verifyChain();
    expect(incomplete).toMatchObject({
      valid: false,
      brokenAtId: partial.id,
      reason: 'incomplete_hash',
    });
  });

  test('verifyChain ammette righe legacy solo prima della catena', async () => {
    const legacy = await AuditLog.create({
      action: 'legacy.before',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    });
    const hashed = await auditService.record({ action: 'chain.after-legacy' });

    const valid = await auditService.verifyChain();
    expect(valid).toMatchObject({
      valid: true,
      checked: 1,
      legacyRows: 1,
      headHash: hashed.entryHash,
      brokenAtId: null,
    });

    const lateLegacy = await AuditLog.create({ action: 'legacy.after' });
    const invalid = await auditService.verifyChain();
    expect(invalid).toMatchObject({
      valid: false,
      brokenAtId: lateLegacy.id,
      reason: 'missing_hash',
    });
    expect(legacy.id).toBeLessThan(hashed.id);
  });

  test('GET /api/audit/verify espone l\'esito della verifica (admin-only via mount)', async () => {
    await auditService.record({ action: 'verify.endpoint' });

    const ok = await request(app).get('/api/audit/verify');
    expect(ok.status).toBe(200);
    expect(ok.body).toMatchObject({ valid: true, checked: 1, algorithm: 'sha256' });

    await AuditLog.update({ action: 'verify.tampered' }, { where: { action: 'verify.endpoint' } });
    const ko = await request(app).get('/api/audit/verify');
    expect(ko.status).toBe(200);
    expect(ko.body).toMatchObject({ valid: false, reason: 'entry_hash_mismatch' });
  });
});
