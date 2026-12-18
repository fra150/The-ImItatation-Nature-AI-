const { EventEmitter } = require('events');
const { sequelize } = require('../src/config/database');
const { Area, Sensor, Drone, DroneData, FireEvent } = require('../src/models');
const iotGateway = require('../src/services/iotGateway');
const realtime = require('../src/services/realtimeService');
const { healthSnapshot } = require('../src/services/healthService');

// Strato IoT/droni su MQTT testato SENZA broker reale: handler diretti su DB
// in-memory + un client MQTT finto (EventEmitter) per i publish/subscribe.
function makeClient() {
  const c = new EventEmitter();
  c.connected = true;
  c.published = [];
  c.subscribed = [];
  c.subscribe = (topics, cb) => {
    c.subscribed.push(...(Array.isArray(topics) ? topics : [topics]));
    if (cb) cb(null, topics.map(topic => ({ topic, qos: 0 })));
  };
  c.publish = (topic, payload, opts) => c.published.push({ topic, payload, opts });
  return c;
}

describe('iotGateway — topic schema', () => {
  test('parseTopic riconosce solo i topic a 3 segmenti di drones/sensors', () => {
    expect(iotGateway.parseTopic('drones/SKYDIO-01/telemetry')).toEqual({
      domain: 'drones',
      id: 'SKYDIO-01',
      kind: 'telemetry',
    });
    expect(iotGateway.parseTopic('sensors/5/telemetry')).toEqual({
      domain: 'sensors',
      id: '5',
      kind: 'telemetry',
    });
    expect(iotGateway.parseTopic('foo/bar')).toBeNull();
    expect(iotGateway.parseTopic('weird/a/b/c')).toBeNull();
  });

  test('le factory dei topic usano la wildcard MQTT di default', () => {
    expect(iotGateway.topics.droneTelemetry()).toBe('drones/+/telemetry');
    expect(iotGateway.topics.droneCommands('SKYDIO-01')).toBe('drones/SKYDIO-01/commands');
  });
});

describe('iotGateway — comandi verso il drone', () => {
  afterEach(() => iotGateway._reset());

  test('nessun listener duplicato, riconnessione e dismissione del trasporto', () => {
    const client = makeClient();
    client.connected = false;
    iotGateway.init(client);
    expect(iotGateway.getConnectionStatus()).toEqual({ configured: true, connected: false, subscribed: false });
    expect(iotGateway.sendCommand('A')).toBe(false);
    expect(client.published).toHaveLength(0);
    expect(client.subscribed).toHaveLength(0);
    client.connected = true;
    client.emit('connect');
    iotGateway.init(client);
    expect(client.listenerCount('message')).toBe(1);
    expect(client.subscribed).toHaveLength(4);
    expect(iotGateway.getConnectionStatus().subscribed).toBe(true);
    client.emit('error', new Error('test'));
    client.connected = false;
    client.emit('close');
    expect(iotGateway.getConnectionStatus().subscribed).toBe(false);
    client.connected = true;
    client.emit('connect');
    expect(client.subscribed).toHaveLength(8);
    expect(iotGateway.getConnectionStatus().subscribed).toBe(true);
    iotGateway.init(null);
    expect(client.listenerCount('message')).toBe(0);
    expect(client.listenerCount('connect')).toBe(0);
    expect(iotGateway.getConnectionStatus().connected).toBe(false);
  });

  test('un SUBACK parziale o tardivo non dichiara pronto il gateway', () => {
    const client = makeClient();
    const replies = [];
    client.subscribe = (topics, cb) => replies.push(qos => cb(null,
      topics.map((topic, index) => ({ topic, qos: index ? 0 : qos }))));
    iotGateway.init(client);
    client.emit('offline');
    client.emit('connect');
    replies[1](128);
    replies[0](0);
    expect(iotGateway.getConnectionStatus().subscribed).toBe(false);
  });

  test('un SUBACK malformato non interrompe la riconnessione', () => {
    const client = makeClient();
    const subscribe = client.subscribe;
    let reply;
    client.subscribe = (_topics, cb) => { reply = cb; };
    iotGateway.init(client);
    expect(() => reply(null, [null])).not.toThrow();
    expect(iotGateway.getConnectionStatus().subscribed).toBe(false);
    client.subscribe = subscribe;
    client.emit('connect');
    expect(iotGateway.getConnectionStatus().subscribed).toBe(true);
  });

  test('la readiness attende tutte le sottoscrizioni anche dopo una riconnessione', async () => {
    const client = makeClient();
    const probe = () => healthSnapshot({
      sequelize: { query: async () => [] },
      mqttClient: client,
      mqttStatus: iotGateway.getConnectionStatus(),
    });
    const subscribe = client.subscribe;
    client.subscribe = jest.fn();
    iotGateway.init(client);
    expect((await probe()).status).toBe('degraded');
    client.subscribe = subscribe;
    client.emit('connect');
    expect((await probe()).status).toBe('ok');
    client.emit('offline');
    expect((await probe()).status).toBe('degraded');
  });

  test('un broker configurato ma non inizializzato non risulta disabilitato', async () => {
    const snapshot = await healthSnapshot({
      sequelize: { query: async () => [] }, mqttClient: null,
      mqttStatus: { configured: true, connected: false, subscribed: false },
    });
    expect(snapshot.status).toBe('degraded');
    expect(snapshot.mqtt.status).toBe('disconnected');
  });

  test('sendCommand senza broker degrada a no-op (false)', () => {
    iotGateway._reset();
    expect(iotGateway.sendCommand('SKYDIO-01', { type: 'land' })).toBe(false);
  });

  test('sendCommand pubblica sul topic comandi col payload JSON corretto', () => {
    const c = makeClient();
    const ok = iotGateway.sendCommand('SKYDIO-01', { type: 'goto', latitude: 37.7 }, c);
    expect(ok).toBe(true);
    expect(c.published).toHaveLength(1);
    expect(c.published[0].topic).toBe('drones/SKYDIO-01/commands');
    const msg = JSON.parse(c.published[0].payload);
    expect(msg.type).toBe('goto');
    expect(msg.latitude).toBe(37.7);
    expect(typeof msg.ts).toBe('number');
  });

  test('sendMission rifiuta waypoints vuoti e pubblica quando validi', () => {
    const c = makeClient();
    expect(() => iotGateway.sendMission('SKYDIO-01', [], c)).toThrow(/waypoints/);
    iotGateway.sendMission('SKYDIO-01', [{ latitude: 1, longitude: 2 }], c);
    expect(JSON.parse(c.published[0].payload).type).toBe('mission');
  });

  test('init si sottoscrive ai topic di telemetria droni e sensori', () => {
    const c = makeClient();
    iotGateway.init(c);
    expect(c.subscribed).toEqual(
      expect.arrayContaining(['drones/+/telemetry', 'drones/+/status', 'drones/+/ack', 'sensors/+/telemetry']),
    );
  });
});

describe('iotGateway — telemetria & rilevamento (DB in-memory)', () => {
  let area;

  beforeAll(async () => {
    await sequelize.sync({ force: true });
    area = await Area.create({
      name: 'Zona IoT',
      location: { latitude: 37.75, longitude: 14.99 },
      riskLevel: 'high',
    });
  });
  afterAll(async () => {
    await sequelize.close();
  });
  beforeEach(async () => {
    await Drone.destroy({ where: {} });
    await Sensor.destroy({ where: {} });
    await FireEvent.destroy({ where: {} });
    await DroneData.destroy({ where: {} });
    iotGateway._reset();
  });

  test('il trasporto HTTP usa la PK anche con identifier numerici sovrapposti', async () => {
    const first = await Drone.create({ model: 'PK', identifier: 'PK-1' });
    const second = await Drone.create({ model: 'Identifier', identifier: String(first.id) });
    await iotGateway.handleDroneTelemetry(first.id, { batteryLevel: 42 }, { byPk: true });
    expect((await first.reload()).batteryLevel).toBe(42);
    expect((await second.reload()).online).toBe(false);
  });

  test('pacchetti retained o malformati non risvegliano dispositivi inattivi', async () => {
    const drone = await Drone.create({ model: 'Test', identifier: 'UNKNOWN-STATUS' });
    const path = 'drones/UNKNOWN-STATUS/';
    await iotGateway.onMessage(path + 'telemetry', '{"batteryLevel":10}', { retain: true });
    await iotGateway.onMessage(path + 'telemetry', '{"latitude":1000,"longitude":40}');
    await iotGateway.onMessage(path + 'telemetry', 'null');
    await iotGateway.onMessage(path + 'status', '{"online":true,"action":"unknown"}');
    expect((await drone.reload()).online).toBe(false);
    await iotGateway.onMessage(path + 'status', '{"online":true,"action":"patrol"}');
    expect((await drone.reload()).online).toBe(true);
  });

  test('ignora le conferme malformate o sconosciute e inoltra solo i campi previsti', async () => {
    await Drone.create({ model: 'Demo', identifier: 'DEMO' });
    const ack = { command: 'test', result: 'ok', ts: 100 };
    const emit = jest.spyOn(realtime, 'emit');
    try {
      await iotGateway.onMessage('drones/UNKNOWN/ack', JSON.stringify(ack));
      await iotGateway.onMessage('drones/DEMO/ack', '{}');
      await iotGateway.onMessage('drones/DEMO/ack', JSON.stringify({ ...ack, result: [] }));
      await iotGateway.onMessage('drones/DEMO/ack', JSON.stringify({ ...ack, droneId: 99, extra: true }));
      expect(emit).toHaveBeenCalledTimes(1);
      expect(emit).toHaveBeenCalledWith('drone:ack', { ...ack, droneId: 'DEMO' });
    } finally {
      emit.mockRestore();
    }
  });

  test('il monitoraggio sensori filtra identità e non avvia il workflow', async () => {
    const sensor = await Sensor.create({ name: 'S', type: 'thermal', location: area.location, AreaId: area.id });
    const spy = jest.spyOn(realtime, 'emit');
    const payload = { temperature: 95, sensorId: 0, type: 'gas' };
    const result = await iotGateway.handleSensorTelemetry(sensor.id, payload, { monitorOnly: true });
    expect(result.fire).toBeNull();
    expect(await FireEvent.count()).toBe(0);
    expect(spy).toHaveBeenCalledWith('sensor:reading', expect.objectContaining({
      sensorId: sensor.id, type: 'thermal', temperature: 95,
    }));
    spy.mockRestore();
    await iotGateway.handleSensorTelemetry(sensor.id, { temperature: null });
    expect(iotGateway.getSensorReading(String(sensor.id))).toEqual({
      data: { temperature: 95 }, receivedAt: expect.any(String),
    });
    iotGateway._reset();
    expect(iotGateway.getSensorReading(sensor.id)).toBeNull();
  });

  test('un nuovo messaggio tra SELECT e UPDATE protegge dal watchdog', async () => {
    const drone = await Drone.create({ model: 'Test', identifier: 'Race', online: true,
      lastSeenAt: new Date(Date.now() - 60000) });
    const previous = await Drone.findByPk(drone.id);
    await iotGateway.handleDroneTelemetry('Race', { batteryLevel: 70 });
    const spy = jest.spyOn(Drone, 'findAll').mockResolvedValueOnce([previous]);
    expect(await iotGateway.checkOfflineDrones()).toEqual([]);
    spy.mockRestore();
    expect((await drone.reload()).online).toBe(true);
  });

  test('un burst MQTT sullo stesso sensore apre un solo incidente fino alla chiusura', async () => {
    const sensor = await Sensor.create({ name: 'S', type: 'thermal', location: area.location, AreaId: area.id });
    const report = temperature => iotGateway.onMessage(
      iotGateway.topics.sensorTelemetry(sensor.id), JSON.stringify({ temperature }),
    );
    await Promise.all([report(80), report(81), report(82)]);
    await report(83);
    expect(await FireEvent.count()).toBe(1);
    expect(iotGateway.getSensorReading(sensor.id).data.temperature).toBe(83);
    await FireEvent.update({ status: 'extinguished' }, { where: { detectedBySensorId: sensor.id } });
    await report(84);
    expect(await FireEvent.count()).toBe(2);
  });

  test.each(['error', 'inactive'])('il sensore %s non avvia il dispatch', async status => {
    const sensor = await Sensor.create({ name: 'S', status, type: 'thermal', location: area.location, AreaId: area.id });
    await iotGateway.handleSensorTelemetry(sensor.id, { temperature: 90 });
    expect(await FireEvent.count()).toBe(0);
    expect(iotGateway.getSensorReading(sensor.id).data.temperature).toBe(90);
  });

  test('un sensore senza area resta in monitoraggio anche sopra soglia', async () => {
    const sensor = await Sensor.create({ name: 'S', type: 'thermal', location: area.location });
    const result = await iotGateway.handleSensorTelemetry(sensor.id, { temperature: 90 });
    expect(result.fire).toBeNull();
    expect(iotGateway.getSensorReading(sensor.id).data.temperature).toBe(90);
  });

  test('se fallisce lo storico si annulla anche lo snapshot e il pacchetto seguente passa', async () => {
    const drone = await Drone.create({ model: 'Test', identifier: 'ATOMIC' });
    const sample = { latitude: 0, longitude: 0, altitude: 0, speed: 0, batteryLevel: 35 };
    const create = jest.spyOn(DroneData, 'create').mockRejectedValueOnce(new Error('history failed'));
    try {
      await expect(iotGateway.handleDroneTelemetry('ATOMIC', sample)).rejects.toThrow('history failed');
    } finally {
      create.mockRestore();
    }
    expect((await drone.reload()).toJSON()).toMatchObject({ online: false, lastSeenAt: null, batteryLevel: 100 });
    await iotGateway.handleDroneTelemetry('ATOMIC', sample);
    expect((await drone.reload()).batteryLevel).toBe(35);
    expect(await DroneData.count()).toBe(1);
  });

  test('pacchetti simultanei conservano l’ordine anche se la seconda lettura ripristina la prima', async () => {
    const drone = await Drone.create({ model: 'Test', identifier: 'BURST', batteryLevel: 80 });
    const other = await Drone.create({ model: 'Test', identifier: 'OTHER' });
    const sample = { latitude: 0, longitude: 0, altitude: 0, speed: 0 };
    const send = (id, batteryLevel) => iotGateway.handleDroneTelemetry(id, { ...sample, batteryLevel });
    await Promise.all([send('BURST', 70), send('OTHER', 55), send('BURST', 80)]);
    expect((await drone.reload()).batteryLevel).toBe(80);
    expect((await other.reload()).batteryLevel).toBe(55);
    const history = await DroneData.findAll({ where: { droneId: 'BURST' }, order: [['id', 'ASC']] });
    expect(history.map(row => row.batteryLevel)).toEqual([70, 80]);
  });

  test('handleDroneTelemetry aggiorna lo snapshot live ed emette drone:update', async () => {
    const spy = jest.spyOn(realtime, 'emitDroneUpdate');
    const drone = await Drone.create({
      identifier: 'DRN-T1',
      model: 'Test X',
      status: 'available',
      location: null,
    });

    const updated = await iotGateway.handleDroneTelemetry('DRN-T1', {
      latitude: 37.5,
      longitude: 15.0,
      batteryLevel: 80,
      altitude: 120,
      speed: 10,
      heading: 90,
    });

    expect(updated.id).toBe(drone.id);
    const reloaded = await Drone.findByPk(drone.id);
    expect(reloaded.location.latitude).toBeCloseTo(37.5);
    expect(reloaded.batteryLevel).toBe(80);
    expect(reloaded.altitude).toBe(120);
    expect(reloaded.online).toBe(true);
    expect(reloaded.lastSeenAt).toBeTruthy();
    expect(spy).toHaveBeenCalled();
    spy.mockRestore();
  });

  test('init instrada i messaggi MQTT in arrivo agli handler (message -> DB)', async () => {
    const drone = await Drone.create({
      identifier: 'DRN-WIRE',
      model: 'Wire X',
      status: 'available',
      location: null,
    });
    const c = makeClient();
    iotGateway.init(c); // registra il listener 'message' + subscribe

    // Simula la consegna del broker: il client emette un 'message'.
    c.emit(
      'message',
      'drones/DRN-WIRE/telemetry',
      Buffer.from(JSON.stringify({ batteryLevel: 42, latitude: 37.2, longitude: 15.1 })),
    );

    // onMessage è async: poll in-process fino all'aggiornamento.
    let reloaded;
    for (let i = 0; i < 30; i += 1) {
      reloaded = await Drone.findByPk(drone.id);
      if (reloaded.batteryLevel === 42) break;
      await new Promise((r) => setTimeout(r, 20));
    }
    expect(reloaded.batteryLevel).toBe(42);
    expect(reloaded.online).toBe(true);
    expect(reloaded.location.latitude).toBeCloseTo(37.2);
  });

  test('telemetria da drone sconosciuto è ignorata senza errori', async () => {
    const res = await iotGateway.handleDroneTelemetry('NOPE', { batteryLevel: 50 });
    expect(res).toBeNull();
  });

  test('handleSensorTelemetry sopra soglia crea un FireEvent e dispaccia il drone', async () => {
    await Sensor.create({
      name: 'ETNA-THERM-TEST',
      type: 'thermal',
      status: 'active',
      location: { latitude: 37.752, longitude: 14.995 },
      manufacturer: 'Bosch',
      model: 'TH-2000',
      serialNumber: 'ETN-TEST-1',
      description: 'termocamera test',
      softwareVersion: '1',
      firmwareVersion: '1',
      hardwareVersion: '1',
      AreaId: area.id,
    });
    const sensor = await Sensor.findOne({ where: { serialNumber: 'ETN-TEST-1' } });
    await Drone.create({
      identifier: 'DRN-NEAR',
      model: 'Test X',
      status: 'available',
      location: { latitude: 37.75, longitude: 14.994 },
    });

    const { fire } = await iotGateway.handleSensorTelemetry(sensor.id, { temperature: 80 });

    expect(fire).not.toBeNull();
    expect(fire.dispatched).toBe(true);
    expect(await FireEvent.count()).toBe(1);
    const reloaded = await Drone.findOne({ where: { identifier: 'DRN-NEAR' } });
    expect(reloaded.status).toBe('in_use');
  });

  test('letture sensore sotto soglia non creano incendi', async () => {
    await Sensor.create({
      name: 'ETNA-THERM-COLD',
      type: 'thermal',
      status: 'active',
      location: { latitude: 37.752, longitude: 14.995 },
      manufacturer: 'Bosch',
      model: 'TH-2000',
      serialNumber: 'ETN-TEST-2',
      description: 'termocamera test',
      softwareVersion: '1',
      firmwareVersion: '1',
      hardwareVersion: '1',
      AreaId: area.id,
    });
    const sensor = await Sensor.findOne({ where: { serialNumber: 'ETN-TEST-2' } });
    const { fire } = await iotGateway.handleSensorTelemetry(sensor.id, { temperature: 25 });
    expect(fire).toBeNull();
    expect(await FireEvent.count()).toBe(0);
  });

  test('handleDroneTelemetry persiste segnale/qualità link/latenza', async () => {
    await Drone.create({ identifier: 'DRN-SIG', model: 'Test X', status: 'available' });
    await iotGateway.handleDroneTelemetry('DRN-SIG', {
      signalStrength: -55,
      linkQuality: 80,
      latencyMs: 30,
    });
    const reloaded = await Drone.findOne({ where: { identifier: 'DRN-SIG' } });
    expect(reloaded.signalStrength).toBe(-55);
    expect(reloaded.linkQuality).toBe(80);
    expect(reloaded.latencyMs).toBe(30);
  });

  test('telemetria completa (lat/lng/alt/speed) crea una riga di storico in DroneData', async () => {
    await Drone.create({ identifier: 'DRN-HIST', model: 'Test X', status: 'available' });
    await iotGateway.handleDroneTelemetry('DRN-HIST', {
      latitude: 37.5,
      longitude: 15.0,
      altitude: 100,
      speed: 12,
      batteryLevel: 70,
      signalStrength: -60,
      linkQuality: 65,
    });

    const rows = await DroneData.findAll({ where: { droneId: 'DRN-HIST' } });
    expect(rows).toHaveLength(1);
    expect(rows[0].latitude).toBeCloseTo(37.5);
    expect(rows[0].longitude).toBeCloseTo(15.0);
    expect(rows[0].altitude).toBe(100);
    expect(rows[0].speed).toBe(12);
    expect(rows[0].batteryLevel).toBe(70);
    expect(rows[0].signalStrength).toBe(-60);
  });

  test('telemetria parziale (solo batteria, senza posizione) NON crea storico', async () => {
    await Drone.create({ identifier: 'DRN-PARTIAL', model: 'Test X', status: 'available' });
    await iotGateway.handleDroneTelemetry('DRN-PARTIAL', { batteryLevel: 50 });

    const rows = await DroneData.findAll({ where: { droneId: 'DRN-PARTIAL' } });
    expect(rows).toHaveLength(0);
  });

  test('più letture della stessa telemetria completa si accumulano in ordine', async () => {
    await Drone.create({ identifier: 'DRN-MULTI', model: 'Test X', status: 'available' });
    await iotGateway.handleDroneTelemetry('DRN-MULTI', { latitude: 1, longitude: 1, altitude: 10, speed: 5 });
    await iotGateway.handleDroneTelemetry('DRN-MULTI', { latitude: 2, longitude: 2, altitude: 20, speed: 8 });

    const rows = await DroneData.findAll({ where: { droneId: 'DRN-MULTI' }, order: [['id', 'ASC']] });
    expect(rows).toHaveLength(2);
    expect(rows[0].altitude).toBe(10);
    expect(rows[1].altitude).toBe(20);
  });

  test('segnale debole emette drone:weak-signal', async () => {
    const spy = jest.spyOn(realtime, 'emit');
    await Drone.create({ identifier: 'DRN-WEAK', model: 'Test X', status: 'available' });
    await iotGateway.handleDroneTelemetry('DRN-WEAK', { signalStrength: -90, linkQuality: 10 });
    expect(spy).toHaveBeenCalledWith('drone:weak-signal', expect.objectContaining({ identifier: 'DRN-WEAK' }));
    spy.mockRestore();
  });

  test('segnale buono NON emette drone:weak-signal', async () => {
    const spy = jest.spyOn(realtime, 'emit');
    await Drone.create({ identifier: 'DRN-GOOD', model: 'Test X', status: 'available' });
    await iotGateway.handleDroneTelemetry('DRN-GOOD', { signalStrength: -50, linkQuality: 90 });
    expect(spy).not.toHaveBeenCalledWith('drone:weak-signal', expect.anything());
    spy.mockRestore();
  });

  test('checkOfflineDrones dichiara offline un drone silenzioso oltre il timeout', async () => {
    const stale = await Drone.create({
      identifier: 'DRN-STALE',
      model: 'Test X',
      status: 'available',
      online: true,
      lastSeenAt: new Date(Date.now() - 60_000),
    });
    const fresh = await Drone.create({
      identifier: 'DRN-FRESH',
      model: 'Test X',
      status: 'available',
      online: true,
      lastSeenAt: new Date(),
    });

    const wentOffline = await iotGateway.checkOfflineDrones(30_000);

    expect(wentOffline).toEqual([stale.id]);
    expect((await Drone.findByPk(stale.id)).online).toBe(false);
    expect((await Drone.findByPk(fresh.id)).online).toBe(true);
  });

  test('checkOfflineDrones emette drone:update e drone:offline per ogni drone rilevato', async () => {
    const spy = jest.spyOn(realtime, 'emit');
    await Drone.create({
      identifier: 'DRN-STALE2',
      model: 'Test X',
      status: 'available',
      online: true,
      lastSeenAt: new Date(Date.now() - 60_000),
    });
    await iotGateway.checkOfflineDrones(30_000);
    expect(spy).toHaveBeenCalledWith('drone:offline', expect.objectContaining({ identifier: 'DRN-STALE2' }));
    spy.mockRestore();
  });

  test('un drone senza lastSeenAt non viene toccato dal watchdog', async () => {
    const drone = await Drone.create({
      identifier: 'DRN-NOSEEN',
      model: 'Test X',
      status: 'available',
      online: true,
      lastSeenAt: null,
    });
    const wentOffline = await iotGateway.checkOfflineDrones(30_000);
    expect(wentOffline).not.toContain(drone.id);
    expect((await Drone.findByPk(drone.id)).online).toBe(true);
  });
});

describe('iotGateway — watchdog offline (timer)', () => {
  afterEach(() => {
    iotGateway._reset();
    jest.useRealTimers();
  });

  test('init() pianifica un solo interval "unref"-abile (non tiene vivo il processo)', () => {
    const setIntervalSpy = jest.spyOn(global, 'setInterval');
    iotGateway.init(null); // degraded mode: il watchdog parte comunque (è DB-based)

    expect(setIntervalSpy).toHaveBeenCalledTimes(1);
    const handle = setIntervalSpy.mock.results[0].value;
    expect(typeof handle.unref).toBe('function');
    setIntervalSpy.mockRestore();
  });

  test('_reset() cancella l\'interval pianificato da init()', () => {
    const clearIntervalSpy = jest.spyOn(global, 'clearInterval');
    iotGateway.init(null);
    iotGateway._reset();

    expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
    clearIntervalSpy.mockRestore();
  });

  test('chiamare init() due volte non lascia due watchdog attivi in parallelo', () => {
    const clearIntervalSpy = jest.spyOn(global, 'clearInterval');
    iotGateway.init(null);
    iotGateway.init(null); // la seconda init ferma la precedente prima di ripartire

    expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
    clearIntervalSpy.mockRestore();
  });
});
