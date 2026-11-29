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
});
