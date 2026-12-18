'use strict';

// Affidabilità comandi IoT: commandId stabile, dedupe, timeout/retry con stesso
// commandId, ACK correlato, outbox offline con flush alla sottoscrizione.
const { EventEmitter } = require('events');
const { sequelize } = require('../src/config/database');
const { Drone } = require('../src/models');
const iotGateway = require('../src/services/iotGateway');
const realtime = require('../src/services/realtimeService');
const metrics = require('../src/services/metricsService');

function makeClient({ connected = true } = {}) {
  const client = new EventEmitter();
  client.connected = connected;
  client.published = [];
  client.subscribed = [];
  client.subscribe = (topics, cb) => {
    client.subscribed.push(...(Array.isArray(topics) ? topics : [topics]));
    if (cb) cb(null, topics.map((topic) => ({ topic, qos: 1 })));
  };
  client.publish = (topic, payload, opts, cb) => {
    client.published.push({ topic, payload, opts });
    if (cb) cb(null);
  };
  return client;
}

describe('iotGateway — affidabilità comandi', () => {
  beforeEach(() => {
    metrics.resetMetrics();
  });

  afterEach(() => {
    iotGateway._reset();
  });

  test('ogni comando riceve un commandId stabile e viene tracciato come pending', () => {
    const client = makeClient();
    const ok = iotGateway.sendCommand('SKYDIO-01', { type: 'land' }, client);

    expect(ok).toBe(true);
    expect(client.published).toHaveLength(1);
    const payload = JSON.parse(client.published[0].payload);
    expect(payload.commandId).toMatch(/^[A-Za-z0-9._:-]{1,128}$/);
    expect(payload.type).toBe('land');

    const pending = iotGateway.getPendingCommands();
    expect(pending).toHaveLength(1);
    expect(pending[0]).toMatchObject({
      commandId: payload.commandId,
      droneId: 'SKYDIO-01',
      type: 'land',
      status: 'pending',
      attempts: 1,
      retries: 0,
    });
    expect(iotGateway.getCommandStatus(payload.commandId)).toMatchObject({ status: 'pending' });
  });

  test('commandId esplicito viene usato e deduplicato finché il comando è in corso', () => {
    const client = makeClient();
    expect(iotGateway.sendCommand('D1', { type: 'goto' }, client, { commandId: 'cmd-fixed-1' })).toBe(true);
    expect(iotGateway.sendCommand('D1', { type: 'goto' }, client, { commandId: 'cmd-fixed-1' })).toBe(true);
    expect(client.published).toHaveLength(1);
    expect(JSON.parse(client.published[0].payload).commandId).toBe('cmd-fixed-1');
    expect(metrics.snapshotMetrics().counters).toEqual(
      expect.objectContaining({
        'nature_iot_command_deduped_total{type="goto"}': 1,
      }),
    );
  });

  test('commandId non valido viene sostituito da un UUID', () => {
    const client = makeClient();
    iotGateway.sendCommand('D1', { type: 'goto' }, client, { commandId: 'bad id!' });
    const id = JSON.parse(client.published[0].payload).commandId;
    expect(id).not.toBe('bad id!');
    expect(id).toMatch(/^[0-9a-f-]{36}$/);
  });

  test('publish che lancia viene gestito, comando messo in outbox e ritorna false', () => {
    const client = makeClient();
    client.publish = () => {
      throw new Error('publish rejected');
    };

    expect(iotGateway.sendCommand('D1', { type: 'takeoff' }, client, { commandId: 'cmd-throw' })).toBe(false);
    expect(iotGateway.getOutboxCommands()).toHaveLength(1);
    expect(iotGateway.getOutboxCommands()[0]).toMatchObject({
      commandId: 'cmd-throw',
      status: 'queued',
      attempts: 0,
    });
    expect(iotGateway.getPendingCommands()).toHaveLength(0);
    expect(metrics.snapshotMetrics().counters).toEqual(
      expect.objectContaining({
        'nature_iot_command_publish_errors_total{type="takeoff"}': 1,
        'nature_iot_commands_total{result="queued",type="takeoff"}': 1,
      }),
    );
  });

  test('timeout ritenta con lo stesso payload/commandId e alla fine emette timeout', () => {
    jest.useFakeTimers();
    try {
      const client = makeClient();
      const emit = jest.spyOn(realtime, 'emit').mockImplementation(() => {});
      try {
        expect(iotGateway.sendCommand(
          'D1',
          { type: 'goto', latitude: 1, longitude: 2 },
          client,
          { commandId: 'cmd-timeout', ackTimeoutMs: 100, maxRetries: 2 },
        )).toBe(true);

        expect(client.published).toHaveLength(1);
        const firstPayload = client.published[0].payload;

        jest.advanceTimersByTime(100);
        expect(client.published).toHaveLength(2);
        expect(client.published[1].payload).toBe(firstPayload);
        expect(iotGateway.getPendingCommands()[0]).toMatchObject({
          commandId: 'cmd-timeout',
          attempts: 2,
          retries: 1,
        });

        jest.advanceTimersByTime(100);
        expect(client.published).toHaveLength(3);
        expect(client.published[2].payload).toBe(firstPayload);
        expect(iotGateway.getPendingCommands()[0]).toMatchObject({ attempts: 3, retries: 2 });

        jest.advanceTimersByTime(100);
        expect(client.published).toHaveLength(3);
        expect(iotGateway.getPendingCommands()).toEqual([]);
        expect(iotGateway.getCommandStatus('cmd-timeout')).toMatchObject({
          status: 'timeout',
          attempts: 3,
          retries: 2,
        });
        expect(emit).toHaveBeenCalledWith('drone:command-timeout', {
          commandId: 'cmd-timeout',
          droneId: 'D1',
          type: 'goto',
          retries: 2,
        });
        expect(metrics.snapshotMetrics().counters).toEqual(
          expect.objectContaining({
            'nature_iot_command_retries_total{type="goto"}': 2,
            'nature_iot_commands_total{result="timeout",type="goto"}': 1,
            'nature_iot_commands_total{result="retried",type="goto"}': 2,
          }),
        );
      } finally {
        emit.mockRestore();
      }
    } finally {
      jest.useRealTimers();
    }
  });

  test('senza broker il comando va in outbox, deduplica e viene pubblicato al SUBACK', () => {
    expect(iotGateway.sendCommand('D1', { type: 'land' }, null, { commandId: 'cmd-offline' })).toBe(false);
    expect(iotGateway.sendCommand('D1', { type: 'land' }, null, { commandId: 'cmd-offline' })).toBe(false);

    const outbox = iotGateway.getOutboxCommands();
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ commandId: 'cmd-offline', status: 'queued' });
    expect(iotGateway.getCommandStatus('cmd-offline')).toMatchObject({
      status: 'queued',
      published: false,
    });

    const client = makeClient({ connected: false });
    iotGateway.init(client);
    expect(client.published).toHaveLength(0);
    expect(iotGateway.getOutboxCommands()).toHaveLength(1);

    client.connected = true;
    client.emit('connect');

    expect(client.published).toHaveLength(1);
    expect(client.published[0].topic).toBe('drones/D1/commands');
    expect(JSON.parse(client.published[0].payload)).toMatchObject({
      type: 'land',
      commandId: 'cmd-offline',
    });
    expect(iotGateway.getOutboxCommands()).toEqual([]);
    expect(iotGateway.getPendingCommands()).toEqual([
      expect.objectContaining({ commandId: 'cmd-offline', status: 'pending', attempts: 1 }),
    ]);
  });

  test('queueOffline=false lascia il comando fallito e fuori dall\'outbox', () => {
    expect(iotGateway.sendCommand(
      'D1',
      { type: 'land' },
      null,
      { commandId: 'cmd-no-queue', queueOffline: false },
    )).toBe(false);
    expect(iotGateway.getOutboxCommands()).toEqual([]);
    expect(iotGateway.getCommandStatus('cmd-no-queue')).toMatchObject({
      status: 'failed',
      published: false,
    });
  });

  test('stop() cancella i timer pendenti e svuota i pending', () => {
    jest.useFakeTimers();
    try {
      const client = makeClient();
      iotGateway.sendCommand('D1', { type: 'land' }, client, { ackTimeoutMs: 5000, maxRetries: 1 });
      expect(iotGateway.getPendingCommands()).toHaveLength(1);
      iotGateway.stop();
      expect(iotGateway.getPendingCommands()).toEqual([]);
      // Nessun retry/timeout residuo dopo lo stop.
      jest.advanceTimersByTime(20000);
      expect(client.published).toHaveLength(1);
    } finally {
      jest.useRealTimers();
    }
  });
});

describe('iotGateway — correlazione ACK (DB in-memory)', () => {
  beforeAll(async () => {
    await sequelize.sync({ force: true });
  });

  afterAll(async () => {
    await sequelize.close();
  });

  beforeEach(async () => {
    await Drone.destroy({ where: {} });
    iotGateway._reset();
  });

  afterEach(() => {
    iotGateway._reset();
  });

  test('ACK con commandId chiude il comando e emette drone:command-ack + drone:ack', async () => {
    await Drone.create({ model: 'Test', identifier: 'DRN-ACK', status: 'available' });
    const client = makeClient();
    const sent = JSON.parse(
      iotGateway.sendCommand('DRN-ACK', { type: 'goto', latitude: 1 }, client, {
        commandId: 'cmd-ack-1',
      }) && client.published[0].payload,
    );
    expect(sent.commandId).toBe('cmd-ack-1');

    const emit = jest.spyOn(realtime, 'emit').mockImplementation(() => {});
    try {
      const ok = await iotGateway.handleDroneAck('DRN-ACK', {
        command: 'goto',
        result: 'ok',
        commandId: 'cmd-ack-1',
        ts: 1234,
      });
      expect(ok).toBe(true);
      expect(iotGateway.getPendingCommands()).toEqual([]);
      expect(iotGateway.getCommandStatus('cmd-ack-1')).toMatchObject({
        status: 'acked',
        result: 'ok',
        ackedAt: expect.any(Number),
      });
      expect(emit).toHaveBeenCalledWith('drone:command-ack', {
        commandId: 'cmd-ack-1',
        droneId: 'DRN-ACK',
        command: 'goto',
        result: 'ok',
        ts: 1234,
      });
      expect(emit).toHaveBeenCalledWith('drone:ack', {
        command: 'goto',
        result: 'ok',
        ts: 1234,
        droneId: 'DRN-ACK',
        commandId: 'cmd-ack-1',
      });
    } finally {
      emit.mockRestore();
    }
  });

  test('ACK con commandId sconosciuto non chiude altri comandi pendenti', async () => {
    await Drone.create({ model: 'Test', identifier: 'DRN-ACK2', status: 'available' });
    const client = makeClient();
    iotGateway.sendCommand('DRN-ACK2', { type: 'goto' }, client, { commandId: 'cmd-real' });

    const emit = jest.spyOn(realtime, 'emit').mockImplementation(() => {});
    try {
      await iotGateway.handleDroneAck('DRN-ACK2', {
        command: 'goto',
        result: 'ok',
        commandId: 'cmd-other',
      });
      expect(iotGateway.getPendingCommands()).toHaveLength(1);
      expect(iotGateway.getPendingCommands()[0].commandId).toBe('cmd-real');
    } finally {
      emit.mockRestore();
    }
  });

  test('ACK legacy senza commandId correla per tipo e drone', async () => {
    await Drone.create({ model: 'Test', identifier: 'DRN-ACK3', status: 'available' });
    const client = makeClient();
    iotGateway.sendCommand('DRN-ACK3', { type: 'land' }, client, { commandId: 'cmd-land' });
    iotGateway.sendCommand('DRN-ACK3', { type: 'goto' }, client, { commandId: 'cmd-goto' });

    const emit = jest.spyOn(realtime, 'emit').mockImplementation(() => {});
    try {
      const ok = await iotGateway.handleDroneAck('DRN-ACK3', { command: 'land', result: 'done' });
      expect(ok).toBe(true);
      const remaining = iotGateway.getPendingCommands();
      expect(remaining).toHaveLength(1);
      expect(remaining[0].commandId).toBe('cmd-goto');
      expect(iotGateway.getCommandStatus('cmd-land')).toMatchObject({ status: 'acked', result: 'done' });
    } finally {
      emit.mockRestore();
    }
  });

  test('ACK senza comando pendente mantiene invariato l\'evento storico drone:ack', async () => {
    await Drone.create({ model: 'Test', identifier: 'DRN-ACK4', status: 'available' });
    const emit = jest.spyOn(realtime, 'emit').mockImplementation(() => {});
    try {
      await iotGateway.handleDroneAck('DRN-ACK4', { command: 'ping', result: 'ok', ts: 10 });
      expect(emit).toHaveBeenCalledTimes(1);
      expect(emit).toHaveBeenCalledWith('drone:ack', {
        command: 'ping',
        result: 'ok',
        ts: 10,
        droneId: 'DRN-ACK4',
      });
    } finally {
      emit.mockRestore();
    }
  });
});
