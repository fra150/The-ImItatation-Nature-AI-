const request = require('supertest');
const { sequelize } = require('../src/config/database');
const { Area, Drone, FireEvent } = require('../src/models');
const app = require('../src/app');
const fireWorkflow = require('../src/services/fireWorkflowService');

test.each(['37 strada, 12 zona', '37,', '0x10,12', '91,12', { lat: 0, lng: -181 }])(
  'parseCoords rifiuta input ambiguo o fuori intervallo: %p',
  value => expect(fireWorkflow.parseCoords(value)).toBeNull(),
);

test('parseCoords ammette estremi e coordinate piccole salvate in notazione scientifica', () => {
  expect(fireWorkflow.parseCoords(' -90, 180 ')).toEqual({ latitude: -90, longitude: 180 });
  expect(fireWorkflow.parseCoords('0,1e-7')).toEqual({ latitude: 0, longitude: 1e-7 });
});

// Pipeline REALE rilevamento -> FireEvent -> dispatch drone più vicino, su
// SQLite in-memory (NODE_ENV=test). Verifica che gli enum corretti
// (Drone='available'/'in_use', FireEvent='detected'/'in_progress') e il calcolo
// della distanza funzionino davvero — non il vecchio no-op con status:'active'.
describe('fire workflow service (detect -> create -> dispatch)', () => {
  let area;

  beforeAll(async () => {
    await sequelize.sync({ force: true });
    area = await Area.create({
      name: 'Zona Test',
      location: { latitude: 37.0, longitude: 15.0 },
      riskLevel: 'high',
    });
  });

  afterAll(async () => {
    await sequelize.close();
  });

  // Stato pulito per ogni test: droni e incendi ricreati, area condivisa.
  beforeEach(async () => {
    await Drone.destroy({ where: {} });
    await FireEvent.destroy({ where: {} });
  });

  test('detectAndDispatch crea l\'incendio e assegna il drone disponibile più vicino', async () => {
    const near = await Drone.create({
      model: 'DJI-Near',
      status: 'available',
      location: { latitude: 37.05, longitude: 15.05 },
    });
    await Drone.create({
      model: 'DJI-Far',
      status: 'available',
      location: { latitude: 45.0, longitude: 9.0 },
    });

    const result = await fireWorkflow.detectAndDispatch({
      areaId: area.id,
      latitude: 37.06,
      longitude: 15.04,
      severity: 'high',
    });

    expect(result.dispatched).toBe(true);
    expect(result.assignedDrone.id).toBe(near.id);
    expect(result.fireEvent.status).toBe('in_progress');
    // Coordinate del focolaio persistite (per la mappa e l'assegnazione batch).
    expect(result.fireEvent.latitude).toBeCloseTo(37.06);
    expect(result.fireEvent.longitude).toBeCloseTo(15.04);

    const reloaded = await Drone.findByPk(near.id);
    expect(reloaded.status).toBe('in_use');
    expect(reloaded.action).toBe('extinguish');
    expect(reloaded.fireEventId).toBe(result.fireEvent.id);
  });

  test('senza droni disponibili l\'incendio è comunque registrato (dispatched:false)', async () => {
    await Drone.create({
      model: 'DJI-Down',
      status: 'maintenance',
      location: { latitude: 37.05, longitude: 15.05 },
    });

    const result = await fireWorkflow.detectAndDispatch({
      areaId: area.id,
      latitude: 37.06,
      longitude: 15.04,
    });

    expect(result.dispatched).toBe(false);
    expect(result.assignedDrone).toBeNull();
    expect(result.fireEvent.id).toBeDefined();
    expect(result.fireEvent.status).toBe('detected');
    expect(await FireEvent.count()).toBe(1);
  });

  test('createFireEvent richiede areaId', async () => {
    await expect(fireWorkflow.createFireEvent({ latitude: 1, longitude: 2 })).rejects.toThrow(
      /areaId/,
    );
  });

  test('coordinate fuori intervallo vengono rifiutate prima del salvataggio', async () => {
    await expect(fireWorkflow.createFireEvent({
      areaId: area.id, latitude: 91, longitude: 12,
    })).rejects.toThrow(/latitude/);
    expect(await FireEvent.count()).toBe(0);
  });

  test('assignDronesToActiveFires assegna i droni agli incendi aperti con coordinate', async () => {
    const fire = await fireWorkflow.createFireEvent({
      areaId: area.id,
      latitude: 37.06,
      longitude: 15.04,
      severity: 'medium',
    });
    await Drone.create({
      model: 'DJI-Batch',
      status: 'available',
      location: { latitude: 37.05, longitude: 15.05 },
    });

    const res = await fireWorkflow.assignDronesToActiveFires();

    expect(res.assigned).toBe(1);
    expect(res.assignments[0].fireEventId).toBe(fire.id);

    const reloaded = await FireEvent.findByPk(fire.id);
    expect(reloaded.status).toBe('in_progress');
  });

  test('resolveFireOnAgentRelease chiude il ciclo completo: detect -> dispatch -> resolve', async () => {
    const drone = await Drone.create({
      model: 'DJI-Resolve',
      status: 'available',
      location: { latitude: 37.05, longitude: 15.05 },
    });

    const { fireEvent } = await fireWorkflow.detectAndDispatch({
      areaId: area.id,
      latitude: 37.06,
      longitude: 15.04,
      severity: 'high',
    });

    const assignedDrone = await Drone.findByPk(drone.id);
    expect(assignedDrone.status).toBe('in_use');
    expect(assignedDrone.fireEventId).toBe(fireEvent.id);

    const resolved = await fireWorkflow.resolveFireOnAgentRelease(assignedDrone);

    expect(resolved.id).toBe(fireEvent.id);
    expect(resolved.status).toBe('extinguished');
    expect(resolved.endTime).toBeTruthy();

    const freedDrone = await Drone.findByPk(drone.id);
    expect(freedDrone.status).toBe('available');
    expect(freedDrone.action).toBe('patrol');
    expect(freedDrone.fireEventId).toBeNull();
  });

  test('resolveFireOnAgentRelease su un drone senza incendio assegnato ritorna null', async () => {
    const drone = await Drone.create({ model: 'DJI-Idle', status: 'available' });
    const result = await fireWorkflow.resolveFireOnAgentRelease(drone);
    expect(result).toBeNull();
  });

  test('resolveFireOnAgentRelease su un incendio già estinto libera il drone orfano (idempotente)', async () => {
    const endTime = new Date('2026-01-02T10:00:00.000Z');
    const fire = await FireEvent.create({
      areaId: area.id,
      location: 'Test',
      severity: 'low',
      status: 'extinguished',
      startTime: new Date('2026-01-01T10:00:00.000Z'),
      endTime,
    });
    const drone = await Drone.create({
      model: 'DJI-Done', status: 'in_use', action: 'extinguish', fireEventId: fire.id,
    });
    const result = await fireWorkflow.resolveFireOnAgentRelease(drone);
    expect(result).toBeNull();
    await drone.reload();
    expect(drone.toJSON()).toMatchObject({
      status: 'available', action: 'patrol', fireEventId: null,
    });
    const stored = await FireEvent.findByPk(fire.id);
    expect(stored.status).toBe('extinguished');
    expect(new Date(stored.endTime).toISOString()).toBe(endTime.toISOString());

    const again = await fireWorkflow.resolveFireOnAgentRelease(drone);
    expect(again).toBeNull();
    await drone.reload();
    expect(drone.toJSON()).toMatchObject({
      status: 'available', action: 'patrol', fireEventId: null,
    });
  });

  test('createFireEvent ricava le coordinate da una location numerica "lat,lng"', async () => {
    const fire = await fireWorkflow.createFireEvent({
      areaId: area.id,
      location: ' 37.5, 15.25 ',
    });
    expect(fire.location).toBe('37.5, 15.25');
    expect(fire.latitude).toBeCloseTo(37.5);
    expect(fire.longitude).toBeCloseTo(15.25);
  });

  test('un incendio già assegnato non riceve un secondo drone', async () => {
    const fire = await fireWorkflow.createFireEvent({
      areaId: area.id,
      latitude: 37,
      longitude: 15,
    });
    const first = await Drone.create({
      model: 'DJI-One',
      status: 'available',
      location: { latitude: 37, longitude: 15 },
    });
    const second = await Drone.create({
      model: 'DJI-Two',
      status: 'available',
      location: { latitude: 37.1, longitude: 15.1 },
    });

    expect(await fireWorkflow.assignDroneToFireEvent(first, fire)).not.toBeNull();
    expect(await fireWorkflow.assignDroneToFireEvent(second, fire)).toBeNull();

    await first.reload();
    await second.reload();
    expect(first.toJSON()).toMatchObject({ status: 'in_use', fireEventId: fire.id });
    expect(second.toJSON()).toMatchObject({ status: 'available', fireEventId: null });
  });
});

describe('fire workflow route wiring', () => {
  test('POST /api/fire-events/detect senza token -> 401 (mutazione protetta)', async () => {
    const res = await request(app).post('/api/fire-events/detect').send({});
    expect(res.status).toBe(401);
  });
});
