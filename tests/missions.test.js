const request = require('supertest');
const express = require('express');
const { sequelize } = require('../src/config/database');
const { Area, Drone, FireEvent } = require('../src/models');
const Mission = require('../src/models/mission');
const missionRoutes = require('../src/routes/missionRoutes');
const iotGateway = require('../src/services/iotGateway');

// Mini-app con lo stesso contratto di auth dell'app reale: il middleware finto
// popola req.userId/req.userRole, così i test coprono il controller senza JWT.
const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  req.userId = 1;
  req.userRole = 'operator';
  next();
});
app.use('/api/missions', missionRoutes);
app.use((err, _req, res, _next) => {
  res.status(500).json({ error: err.message });
});

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const validWaypoints = () => [{ latitude: 37.76, longitude: 15.0, altitude: 100 }];

describe('Missioni API (/api/missions)', () => {
  let area;
  let drone;
  let fireEvent;

  beforeAll(async () => {
    await sequelize.sync({ force: true });
    area = await Area.create({
      name: 'Etna Missioni',
      location: { latitude: 37.75, longitude: 15.0 },
      riskLevel: 'high',
    });
    drone = await Drone.create({
      model: 'Skydio X10',
      identifier: 'MISSION-01',
      status: 'available',
    });
    fireEvent = await FireEvent.create({
      areaId: area.id,
      location: 'Cresta nord Etna',
      latitude: 37.76,
      longitude: 15.0,
      startTime: new Date(),
      severity: 'high',
      status: 'detected',
    });
  });

  beforeEach(async () => {
    iotGateway._reset();
    await Mission.destroy({ where: {} });
  });

  afterEach(() => {
    iotGateway._reset();
  });

  afterAll(async () => {
    await sequelize.close();
  });

  test('POST crea una missione planned e, senza broker, dispatch resta non pubblicato', async () => {
    const res = await request(app)
      .post('/api/missions')
      .send({
        name: 'Ricognizione versante nord',
        droneId: drone.id,
        fireEventId: fireEvent.id,
        waypoints: validWaypoints(),
        notes: 'Quota 100 m',
        dispatch: true,
      });

    expect(res.status).toBe(201);
    expect(res.body.published).toBe(false);
    expect(res.body.mission).toMatchObject({
      name: 'Ricognizione versante nord',
      droneId: drone.id,
      fireEventId: fireEvent.id,
      status: 'planned',
      notes: 'Quota 100 m',
      createdBy: 1,
      startedAt: null,
      completedAt: null,
    });
    expect(res.body.mission.waypoints).toEqual([{ latitude: 37.76, longitude: 15.0, altitude: 100 }]);
  });

  test('POST senza name genera un nome di default e senza dispatch resta planned', async () => {
    const res = await request(app)
      .post('/api/missions')
      .send({ droneId: drone.id, waypoints: validWaypoints() });

    expect(res.status).toBe(201);
    expect(res.body.published).toBe(false);
    expect(res.body.mission.name).toBe('Missione MISSION-01');
    expect(res.body.mission.status).toBe('planned');
    expect(res.body.mission.fireEventId).toBeNull();
  });

  test('GET lista filtra per drone/incendio/stato, ordina per createdAt DESC e limita', async () => {
    const listDrone = await Drone.create({
      model: 'Survey',
      identifier: 'MISSION-LIST',
      status: 'available',
    });

    const first = await request(app).post('/api/missions').send({
      name: 'Prima',
      droneId: listDrone.id,
      fireEventId: fireEvent.id,
      waypoints: validWaypoints(),
    });
    expect(first.status).toBe(201);

    await sleep(10);
    const second = await request(app).post('/api/missions').send({
      name: 'Seconda',
      droneId: listDrone.id,
      fireEventId: fireEvent.id,
      waypoints: validWaypoints(),
    });
    expect(second.status).toBe(201);

    // Porta la seconda in active: serve per il filtro per status.
    const activated = await request(app)
      .patch(`/api/missions/${second.body.mission.id}`)
      .send({ status: 'active' });
    expect(activated.status).toBe(200);

    const all = await request(app).get(`/api/missions?droneId=${listDrone.id}`);
    expect(all.status).toBe(200);
    expect(all.body.count).toBe(2);
    expect(all.body.items).toHaveLength(2);
    expect(all.body.items[0].id).toBe(second.body.mission.id);
    expect(all.body.items[1].id).toBe(first.body.mission.id);
    expect(all.body.items[0].drone).toMatchObject({
      id: listDrone.id,
      identifier: 'MISSION-LIST',
      model: 'Survey',
    });
    expect(all.body.items[0].fireEvent).toMatchObject({
      id: fireEvent.id,
      location: 'Cresta nord Etna',
      status: 'detected',
    });

    const planned = await request(app).get(
      `/api/missions?droneId=${listDrone.id}&status=planned&fireEventId=${fireEvent.id}`,
    );
    expect(planned.status).toBe(200);
    expect(planned.body.count).toBe(1);
    expect(planned.body.items[0].id).toBe(first.body.mission.id);

    const page = await request(app).get(`/api/missions?droneId=${listDrone.id}&limit=1&offset=1`);
    expect(page.status).toBe(200);
    expect(page.body.count).toBe(2);
    expect(page.body.items).toHaveLength(1);
    expect(page.body.items[0].id).toBe(first.body.mission.id);
  });

  test('GET /:id restituisce missione, drone e incendio; 404 se assente', async () => {
    const created = await request(app).post('/api/missions').send({
      name: 'Dettaglio',
      droneId: drone.id,
      fireEventId: fireEvent.id,
      waypoints: validWaypoints(),
    });

    const res = await request(app).get(`/api/missions/${created.body.mission.id}`);
    expect(res.status).toBe(200);
    expect(res.body.mission.id).toBe(created.body.mission.id);
    expect(res.body.drone).toMatchObject({ id: drone.id, identifier: 'MISSION-01' });
    expect(res.body.fireEvent).toMatchObject({ id: fireEvent.id, location: 'Cresta nord Etna' });

    const missing = await request(app).get('/api/missions/999999');
    expect(missing.status).toBe(404);
    expect(missing.body.error).toBeDefined();
  });

  test('PATCH applica le transizioni valide e aggiorna gli timestamp', async () => {
    const created = await request(app)
      .post('/api/missions')
      .send({ droneId: drone.id, waypoints: validWaypoints() });
    const id = created.body.mission.id;

    const active = await request(app).patch(`/api/missions/${id}`).send({ status: 'active' });
    expect(active.status).toBe(200);
    expect(active.body.mission.status).toBe('active');
    expect(active.body.mission.startedAt).toBeTruthy();
    expect(active.body.mission.completedAt).toBeNull();

    const completed = await request(app)
      .patch(`/api/missions/${id}`)
      .send({ status: 'completed', notes: 'Rientro completato' });
    expect(completed.status).toBe(200);
    expect(completed.body.mission.status).toBe('completed');
    expect(completed.body.mission.notes).toBe('Rientro completato');
    expect(completed.body.mission.completedAt).toBeTruthy();
    expect(completed.body.mission.startedAt).toBeTruthy();
  });

  test('PATCH planned → aborted valorizza completedAt senza startedAt', async () => {
    const created = await request(app)
      .post('/api/missions')
      .send({ droneId: drone.id, waypoints: validWaypoints() });
    const res = await request(app)
      .patch(`/api/missions/${created.body.mission.id}`)
      .send({ status: 'aborted' });

    expect(res.status).toBe(200);
    expect(res.body.mission.status).toBe('aborted');
    expect(res.body.mission.startedAt).toBeNull();
    expect(res.body.mission.completedAt).toBeTruthy();
  });

  test('PATCH rifiuta transizioni e stati invalidi con 400', async () => {
    const created = await request(app)
      .post('/api/missions')
      .send({ droneId: drone.id, waypoints: validWaypoints() });
    const id = created.body.mission.id;

    const invalidTransition = await request(app)
      .patch(`/api/missions/${id}`)
      .send({ status: 'completed' });
    expect(invalidTransition.status).toBe(400);
    expect(invalidTransition.body.error).toBeDefined();

    const invalidStatus = await request(app).patch(`/api/missions/${id}`).send({ status: 'bogus' });
    expect(invalidStatus.status).toBe(400);
  });

  test('POST /:id/dispatch senza broker lascia la missione planned', async () => {
    const created = await request(app)
      .post('/api/missions')
      .send({ droneId: drone.id, waypoints: validWaypoints() });

    const res = await request(app).post(`/api/missions/${created.body.mission.id}/dispatch`);
    expect(res.status).toBe(200);
    expect(res.body.published).toBe(false);
    expect(res.body.mission.status).toBe('planned');
  });

  test('POST /:id/dispatch con broker pubblica i waypoint e attiva la missione', async () => {
    const created = await request(app)
      .post('/api/missions')
      .send({ droneId: drone.id, waypoints: validWaypoints() });

    const fakeClient = {
      connected: true,
      publish: jest.fn(),
      subscribe: jest.fn((_topics, callback) => callback && callback(null)),
      on: jest.fn(),
    };
    iotGateway.init(fakeClient);

    const res = await request(app).post(`/api/missions/${created.body.mission.id}/dispatch`);
    expect(res.status).toBe(200);
    expect(res.body.published).toBe(true);
    expect(res.body.mission.status).toBe('active');
    expect(res.body.mission.startedAt).toBeTruthy();

    expect(fakeClient.publish).toHaveBeenCalledTimes(1);
    const [topic, payload] = fakeClient.publish.mock.calls[0];
    expect(topic).toBe('drones/MISSION-01/commands');
    expect(JSON.parse(payload)).toMatchObject({ type: 'mission', waypoints: validWaypoints() });

    const missing = await request(app).post('/api/missions/999999/dispatch');
    expect(missing.status).toBe(404);
  });

  test('POST con dispatch:true e broker attiva subito la missione', async () => {
    const fakeClient = {
      connected: true,
      publish: jest.fn(),
      subscribe: jest.fn((_topics, callback) => callback && callback(null)),
      on: jest.fn(),
    };
    iotGateway.init(fakeClient);

    const res = await request(app)
      .post('/api/missions')
      .send({ droneId: drone.id, waypoints: validWaypoints(), dispatch: true });

    expect(res.status).toBe(201);
    expect(res.body.published).toBe(true);
    expect(res.body.mission.status).toBe('active');
    expect(res.body.mission.startedAt).toBeTruthy();
    expect(fakeClient.publish).toHaveBeenCalledTimes(1);
  });

  test('POST valida waypoints e drone', async () => {
    const emptyWaypoints = await request(app)
      .post('/api/missions')
      .send({ droneId: drone.id, waypoints: [] });
    expect(emptyWaypoints.status).toBe(400);
    expect(emptyWaypoints.body.error).toMatch(/waypoints/i);

    const missingDrone = await request(app)
      .post('/api/missions')
      .send({ waypoints: validWaypoints() });
    expect(missingDrone.status).toBe(400);

    const unknownDrone = await request(app)
      .post('/api/missions')
      .send({ droneId: 999999, waypoints: validWaypoints() });
    expect(unknownDrone.status).toBe(400);
    expect(unknownDrone.body.error).toBe('Drone not found');

    const badCoordinates = await request(app)
      .post('/api/missions')
      .send({
        droneId: drone.id,
        waypoints: [{ latitude: 'north', longitude: 15.0 }],
      });
    expect(badCoordinates.status).toBe(400);
    expect(badCoordinates.body.error).toMatch(/latitude/i);

    const badAltitude = await request(app)
      .post('/api/missions')
      .send({
        droneId: drone.id,
        waypoints: [{ latitude: 37.76, longitude: 15.0, altitude: 'high' }],
      });
    expect(badAltitude.status).toBe(400);
  });
  test.each(['active', 'completed', 'aborted', 'failed'])(
    'POST /dispatch blocca il reinvio di una missione %s',
    async (status) => {
      const completedAt = status === 'active' ? null : new Date();
      const mission = await Mission.create({
        droneId: drone.id, waypoints: validWaypoints(), status, completedAt,
      });
      const publish = jest.spyOn(iotGateway, 'sendMission').mockReturnValue(true);
      try {
        const response = await request(app).post('/api/missions/' + mission.id + '/dispatch');
        expect(response.status).toBe(400);
        expect(publish).not.toHaveBeenCalled();
        await mission.reload();
        expect(mission.status).toBe(status);
        expect(mission.completedAt).toEqual(completedAt);
      } finally {
        publish.mockRestore();
      }
    },
  );

  test('POST rifiuta riferimenti inesistenti, array e coordinate vuote prima di salvare', async () => {
    for (const fields of [
      { fireEventId: fireEvent.id + 1000 },
      { droneId: [drone.id] },
      { name: 'A'.repeat(256) },
      { waypoints: [{ latitude: '  ', longitude: 15 }] },
      { waypoints: [{ latitude: 0, longitude: [] }] },
      { waypoints: [{ latitude: '0x10', longitude: '15' }] },
    ]) {
      const res = await request(app)
        .post('/api/missions')
        .send({ droneId: drone.id, waypoints: validWaypoints(), ...fields });
      expect(res.status).toBe(400);
    }
    expect(await Mission.count()).toBe(0);
  });
  test('due invii simultanei della stessa missione pubblicano una sola volta', async () => {
    const mission = await Mission.create({ droneId: drone.id, waypoints: validWaypoints() });
    const publish = jest.spyOn(iotGateway, 'sendMission').mockReturnValue(true);
    try {
      const url = '/api/missions/' + mission.id + '/dispatch';
      const results = await Promise.all([request(app).post(url), request(app).post(url)]);
      expect(results.map(result => result.status).sort()).toEqual([200, 400]);
      expect(publish).toHaveBeenCalledTimes(1);
      await mission.reload();
      expect(mission.status).toBe('active');
    } finally {
      publish.mockRestore();
    }
  });
});
