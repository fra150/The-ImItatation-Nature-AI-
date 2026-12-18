'use strict';
const router = require('express').Router();
const { Drone, Sensor } = require('../models');
const gateway = require('../services/iotGateway');
const { normalizeReading } = require('../services/deviceReadings');
const requireRole = require('../middleware/rbac');

const bridgeEnabled = () => process.env.DEVICE_BRIDGE_ENABLED === 'true';
router.use((_req, res, next) => {
  res.set('Cache-Control', 'no-store');
  next();
});

router.get('/', async (_req, res, next) => {
  try {
    const [drones, sensors] = await Promise.all([
      Drone.findAll({ attributes: ['id', 'identifier', 'model', 'online', 'lastSeenAt', 'batteryLevel'], order: [['id', 'ASC']] }),
      Sensor.findAll({ attributes: ['id', 'name', 'type', 'status', 'createdAt'], order: [['id', 'ASC']] }),
    ]);
    const keyCounts = new Map();
    for (const drone of drones) {
      const key = gateway.droneKey(drone);
      keyCounts.set(key, (keyCounts.get(key) || 0) + 1);
    }
    res.json({
      mqtt: gateway.getConnectionStatus(), bridgeEnabled: bridgeEnabled(),
      drones: drones.map(drone => {
        const key = gateway.droneKey(drone);
        const topic = gateway.topics.droneTelemetry(key);
        const usable = keyCounts.get(key) === 1 && gateway.parseTopic(topic);
        return { ...drone.toJSON(), topic: usable ? topic : null };
      }),
      sensors: sensors.map(s => {
        const last = gateway.getSensorReading(s.id);
        return {
          id: s.id, name: s.name, type: s.type, status: s.status,
          topic: gateway.topics.sensorTelemetry(s.id),
          last: last && new Date(last.receivedAt) >= s.createdAt ? last : null,
        };
      }),
    });
  } catch (error) { next(error); }
});

// Endpoint separato, senza accesso ai modelli o al broker. Anche un valore
// oltre soglia resta un esempio e non entra nel flusso degli incidenti.
router.post('/preview', (req, res) => {
  const { domain, data } = req.body || {};
  const reading = normalizeReading(domain, data);
  if (!reading) return res.status(422).json({ error: 'Misura assente o fuori intervallo' });
  res.json({ preview: true, domain, data: reading, receivedAt: new Date() });
});

router.post('/:domain/:id/telemetry', requireRole('admin', 'operator'), async (req, res, next) => {
  if (!bridgeEnabled()) return res.status(403).json({ error: 'Acquisizione dispositivi disabilitata' });
  const { domain, id } = req.params;
  if (!/^[1-9]\d{0,9}$/.test(id) || Number(id) > 2147483647 || !['sensors', 'drones'].includes(domain)) {
    return res.status(400).json({ error: 'Dispositivo non valido' });
  }
  const data = normalizeReading(domain, req.body);
  if (!data) return res.status(422).json({ error: 'Misura assente o fuori intervallo' });
  try {
    const result = domain === 'drones'
      ? await gateway.handleDroneTelemetry(Number(id), data, { byPk: true })
      : await gateway.handleSensorTelemetry(Number(id), data, { monitorOnly: true });
    if (!result) return res.status(404).json({ error: 'Dispositivo non registrato' });
    res.json({ domain, id: Number(id), data, receivedAt: new Date() });
  } catch (error) {
    if (error.code === 'DRONE_KEY_CONFLICT') {
      return res.status(409).json({ error: 'Identificativo dispositivo ambiguo' });
    }
    next(error);
  }
});

module.exports = router;
