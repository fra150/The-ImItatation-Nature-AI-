const request = require('supertest');
const jwt = require('jsonwebtoken');
const { sequelize } = require('../src/config/database');
const environment = require('../src/config/environment');
const { Area, Drone, DroneData, FireEvent } = require('../src/models');
// Il model Mission è di un altro modulo della console ops. Se non esiste
// ancora, i test specifici sulla missione attiva si auto-saltano; il controller
// in quel caso degrada correttamente a activeMission=null.
let Mission = null;
try {
  Mission = require('../src/models/mission');
} catch (_error) {
  Mission = null;
}
const app = require('../src/app');

// CRUD droni per la console ops: dettaglio (telemetria + missione + incendio),
// PATCH con RBAC e DELETE solo admin. Giriamo su SQLite in-memory; i token sono
// firmati direttamente con il secret di ambiente (l'auth middleware verifica
// solo firma + ruolo, non rilegge l'utente dal DB).
const tokenFor = (role, id) =>
  jwt.sign({ id, role }, environment.jwtSecret, { expiresIn: '1h' });

const bearer = (token) => ({ Authorization: `Bearer ${token}` });

const createDrone = (overrides = {}) =>
  Drone.create({
    model: 'Skydio X10',
    status: 'available',
    payloadCapacity: 40,
    ...overrides,
  });

const createFire = (areaId, overrides = {}) =>
  FireEvent.create({
    areaId,
    location: 'Cresta nord Etna',
    latitude: 37.75,
    longitude: 15,
    severity: 'high',
    status: 'in_progress',
    startTime: new Date(),
    ...overrides,
  });

describe('Droni CRUD — console ops (SQLite in-memory)', () => {
  let adminToken;
  let operatorToken;
  let viewerToken;
  let area;

  beforeAll(async () => {
    await sequelize.sync({ force: true });
    adminToken = tokenFor('admin', 1);
    operatorToken = tokenFor('operator', 2);
    viewerToken = tokenFor('viewer', 3);
    area = await Area.create({
      name: 'Zona CRUD Droni',
      location: { latitude: 37.7, longitude: 15 },
      riskLevel: 'medium',
    });
  });

  afterAll(async () => {
    await sequelize.close();
  });

  // --- POST (correzione del model senza `name`) ---------------------------
  test('POST /drones: model obbligatorio, altrimenti 400', async () => {
    const res = await request(app)
      .post('/drones')
      .set(bearer(operatorToken))
      .send({ identifier: 'OPS-NO-MODEL' });

    expect(res.status).toBe(400);
    expect(res.body.error).toMatch(/model/i);
  });

  test('POST e PATCH rifiutano conflitti tra identifier e PK di un drone senza identifier', async () => {
    const first = await createDrone({ identifier: null });
    const second = await createDrone({ identifier: 'NO-CONFLICT' });
    const identifier = String(first.id);
    await request(app).post('/drones').set(bearer(operatorToken))
      .send({ model: 'Collision', identifier }).expect(409);
    await request(app).patch(`/drones/${second.id}`).set(bearer(operatorToken))
      .send({ identifier }).expect(409);
    expect((await second.reload()).identifier).toBe('NO-CONFLICT');
    expect(await Drone.count({ where: { identifier } })).toBe(0);

    await createDrone({ identifier: String(second.id) });
    await request(app).patch(`/drones/${second.id}`).set(bearer(operatorToken))
      .send({ identifier: null }).expect(409);
    expect((await second.reload()).identifier).toBe('NO-CONFLICT');
  });

  test.each([{ identifier: 'invalid/id' }, { identifier: '+' }, { areaId: 999999 }, { areaId: true }])(
    'POST e PATCH rifiutano dati di registro non validi %j', async data => {
      const drone = await createDrone();
      await request(app).post('/drones').set(bearer(operatorToken))
        .send({ model: 'Demo', ...data }).expect(400);
      await request(app).patch(`/drones/${drone.id}`).set(bearer(operatorToken))
        .send(data).expect(400);
    },
  );

  test('POST /drones: crea con i campi reali (identifier/status/areaId/payloadCapacity)', async () => {
    const res = await request(app)
      .post('/drones')
      .set(bearer(operatorToken))
      .send({
        model: 'Skydio X10',
        identifier: 'OPS-NEW-1',
        status: 'maintenance',
        areaId: area.id,
        payloadCapacity: 12.5,
      });

    expect(res.status).toBe(201);
    expect(res.body.id).toBeDefined();
    expect(res.body.model).toBe('Skydio X10');
    expect(res.body.identifier).toBe('OPS-NEW-1');
    expect(res.body.status).toBe('maintenance');
    expect(res.body.areaId).toBe(area.id);
    expect(res.body.payloadCapacity).toBeCloseTo(12.5);
    expect(res.body.batteryLevel).toBe(100); // default del model
    expect(res.body.name).toBeUndefined(); // il model non ha `name`

    const stored = await Drone.findByPk(res.body.id);
    expect(stored).not.toBeNull();
    expect(stored.identifier).toBe('OPS-NEW-1');
  });

  test('PUT stato convalida i singoli campi senza cancellare quelli omessi', async () => {
    const drone = await createDrone({ batteryLevel: 82, location: { latitude: 0, longitude: 0 } });
    const put = data => request(app).put(`/drones/${drone.id}/status`).set(bearer(operatorToken)).send(data);
    for (const data of [{}, { status: 'invalid' }, { batteryLevel: true }, { batteryLevel: 101 },
      { location: { latitude: 96, longitude: 1 } }, { location: { latitude: 1 } }]) {
      await put(data).expect(400);
    }
    await put({ status: 'maintenance' }).expect(200);
    expect((await drone.reload()).toJSON()).toMatchObject({
      status: 'maintenance', location: { latitude: 0, longitude: 0 }, batteryLevel: 82,
    });
    await put({ batteryLevel: 67.7 }).expect(200);
    expect((await drone.reload()).batteryLevel).toBe(68);
  });

  test('PUT stato accetta solo sensorData senza modificare il drone', async () => {
    const drone = await createDrone({ identifier: 'OPS-SENSOR-ONLY', batteryLevel: 82, status: 'available' });
    const res = await request(app)
      .put(`/drones/${drone.id}/status`)
      .set(bearer(operatorToken))
      .send({ sensorData: { temperature: 42 } });

    expect(res.status).toBe(200);
    expect(res.body.drone.id).toBe(drone.id);
    expect(res.body.drone.batteryLevel).toBe(82);
    const reloaded = await Drone.findByPk(drone.id);
    expect(reloaded.toJSON()).toMatchObject({ status: 'available', batteryLevel: 82 });
  });

  test('POST /drones: identifier duplicato -> 409', async () => {
    const res = await request(app)
      .post('/drones')
      .set(bearer(operatorToken))
      .send({ model: 'Altro drone', identifier: 'OPS-NEW-1' });

    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/identifier/i);
  });

  // --- GET dettaglio ------------------------------------------------------
  test('GET /drones/:id: drone + ultime 20 telemetrie (DESC) + incendio assegnato', async () => {
    const fire = await createFire(area.id);
    const drone = await createDrone({
      identifier: 'OPS-DETAIL-1',
      status: 'in_use',
      fireEventId: fire.id,
    });

    const rows = Array.from({ length: 25 }, (_, i) => ({
      droneId: drone.identifier,
      latitude: 37 + i * 0.01,
      longitude: 15,
      altitude: 100,
      speed: 10,
      batteryLevel: 100 - i,
      // i=24 è la lettura più recente, i=0 la più vecchia
      timestamp: new Date(Date.now() - (25 - i) * 1000),
    }));
    await DroneData.bulkCreate(rows);

    const res = await request(app).get(`/drones/${drone.id}`);

    expect(res.status).toBe(200);
    expect(res.body.drone.id).toBe(drone.id);
    expect(res.body.telemetry).toHaveLength(20);
    // ordine timestamp DESC + limite a 20: la più recente è 37.24, la 20ª 37.05
    expect(res.body.telemetry[0].latitude).toBeCloseTo(37.24);
    expect(res.body.telemetry[19].latitude).toBeCloseTo(37.05);
    expect(res.body.assignedFire.id).toBe(fire.id);
    expect(res.body.activeMission).toBeNull(); // nessuna missione attiva
  });

  test('GET /drones/:id: include activeMission quando il model Mission è disponibile', async () => {
    if (!Mission) return; // modulo missions non ancora presente
    const drone = await createDrone({ identifier: 'OPS-DETAIL-MISSION' });
    const mission = await Mission.create({
      name: 'Ricognizione versante nord',
      droneId: drone.id,
      waypoints: [{ latitude: 37.76, longitude: 15, altitude: 100 }],
      status: 'active',
    });

    const res = await request(app).get(`/drones/${drone.id}`);

    expect(res.status).toBe(200);
    expect(res.body.activeMission).not.toBeNull();
    expect(res.body.activeMission.id).toBe(mission.id);
    expect(res.body.activeMission.status).toBe('active');
  });

  test('GET /drones/:id: senza identifier la telemetria si cerca con la PK stringa', async () => {
    const drone = await createDrone({ identifier: null });
    await DroneData.create({
      droneId: String(drone.id),
      latitude: 1,
      longitude: 2,
      altitude: 3,
      speed: 4,
    });

    const res = await request(app).get(`/drones/${drone.id}`);

    expect(res.status).toBe(200);
    expect(res.body.telemetry).toHaveLength(1);
    expect(res.body.telemetry[0].droneId).toBe(String(drone.id));
    expect(res.body.assignedFire).toBeNull();
  });

  test('GET /drones/:id: drone inesistente -> 404', async () => {
    const res = await request(app).get('/drones/999999');
    expect(res.status).toBe(404);
  });

  // --- PATCH --------------------------------------------------------------
  test('PATCH /drones/:id: operator aggiorna i campi consentiti, batteryLevel resta invariato', async () => {
    const drone = await createDrone({ identifier: 'OPS-PATCH-1', batteryLevel: 78 });

    const res = await request(app)
      .patch(`/drones/${drone.id}`)
      .set(bearer(operatorToken))
      .send({
        model: 'Wingtra One',
        identifier: 'OPS-PATCH-1B',
        status: 'maintenance',
        areaId: area.id,
        payloadCapacity: 7.5,
        batteryLevel: 1, // deve essere ignorato: lo scrive solo la telemetria
      });

    expect(res.status).toBe(200);
    expect(res.body.drone.model).toBe('Wingtra One');
    expect(res.body.drone.identifier).toBe('OPS-PATCH-1B');
    expect(res.body.drone.status).toBe('maintenance');
    expect(res.body.drone.areaId).toBe(area.id);
    expect(res.body.drone.payloadCapacity).toBeCloseTo(7.5);
    expect(res.body.drone.batteryLevel).toBe(78);

    const reloaded = await Drone.findByPk(drone.id);
    expect(reloaded.batteryLevel).toBe(78);
  });

  test('PATCH /drones/:id: viewer autenticato -> 403 e nessuna modifica', async () => {
    const drone = await createDrone({ identifier: 'OPS-PATCH-VIEWER' });

    const res = await request(app)
      .patch(`/drones/${drone.id}`)
      .set(bearer(viewerToken))
      .send({ status: 'maintenance' });

    expect(res.status).toBe(403);
    const reloaded = await Drone.findByPk(drone.id);
    expect(reloaded.status).toBe('available');
  });

  test('PATCH /drones/:id: identifier duplicato -> 409', async () => {
    await createDrone({ identifier: 'OPS-PATCH-DUP-A' });
    const drone = await createDrone({ identifier: 'OPS-PATCH-DUP-B' });

    const res = await request(app)
      .patch(`/drones/${drone.id}`)
      .set(bearer(operatorToken))
      .send({ identifier: 'OPS-PATCH-DUP-A' });

    expect(res.status).toBe(409);
    const reloaded = await Drone.findByPk(drone.id);
    expect(reloaded.identifier).toBe('OPS-PATCH-DUP-B');
  });

  test('PATCH /drones/:id: status fuori enum e payloadCapacity negativo -> 400', async () => {
    const drone = await createDrone({ identifier: 'OPS-PATCH-INVALID' });

    const badStatus = await request(app)
      .patch(`/drones/${drone.id}`)
      .set(bearer(operatorToken))
      .send({ status: 'flying' });
    expect(badStatus.status).toBe(400);

    const badPayload = await request(app)
      .patch(`/drones/${drone.id}`)
      .set(bearer(operatorToken))
      .send({ payloadCapacity: -1 });
    expect(badPayload.status).toBe(400);
  });

  test('PATCH /drones/:id: drone inesistente -> 404', async () => {
    const res = await request(app)
      .patch('/drones/999999')
      .set(bearer(operatorToken))
      .send({ status: 'maintenance' });
    expect(res.status).toBe(404);
  });

  // --- DELETE -------------------------------------------------------------
  test('DELETE /drones/:id: operator -> 403, il drone resta', async () => {
    const drone = await createDrone({ identifier: 'OPS-DEL-OPERATOR' });

    const res = await request(app)
      .delete(`/drones/${drone.id}`)
      .set(bearer(operatorToken));

    expect(res.status).toBe(403);
    expect(await Drone.findByPk(drone.id)).not.toBeNull();
  });

  test('DELETE /drones/:id: admin -> 200 e il drone viene eliminato', async () => {
    const drone = await createDrone({ identifier: 'OPS-DEL-ADMIN' });

    const res = await request(app)
      .delete(`/drones/${drone.id}`)
      .set(bearer(adminToken));

    expect(res.status).toBe(200);
    expect(res.body.message).toMatch(/deleted/i);
    expect(await Drone.findByPk(drone.id)).toBeNull();
  });

  test('DELETE /drones/:id: drone assegnato a un FireEvent -> 409 (anche per admin)', async () => {
    const fire = await createFire(area.id);
    const drone = await createDrone({
      identifier: 'OPS-DEL-FIRE',
      status: 'in_use',
      fireEventId: fire.id,
    });

    const res = await request(app)
      .delete(`/drones/${drone.id}`)
      .set(bearer(adminToken));

    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/fire/i);
    expect(await Drone.findByPk(drone.id)).not.toBeNull();
  });

  test('DELETE /drones/:id: missione attiva -> 409', async () => {
    if (!Mission) return; // modulo missions non ancora presente
    const drone = await createDrone({ identifier: 'OPS-DEL-MISSION' });
    await Mission.create({
      name: 'Pattugliamento in corso',
      droneId: drone.id,
      waypoints: [{ latitude: 37.7, longitude: 15 }],
      status: 'active',
    });

    const res = await request(app)
      .delete(`/drones/${drone.id}`)
      .set(bearer(adminToken));

    expect(res.status).toBe(409);
    expect(res.body.error).toMatch(/mission/i);
    expect(await Drone.findByPk(drone.id)).not.toBeNull();
  });

  test('DELETE /drones/:id: senza token -> 401', async () => {
    const drone = await createDrone({ identifier: 'OPS-DEL-NO-TOKEN' });

    const res = await request(app).delete(`/drones/${drone.id}`);

    expect(res.status).toBe(401);
    expect(await Drone.findByPk(drone.id)).not.toBeNull();
  });
});
