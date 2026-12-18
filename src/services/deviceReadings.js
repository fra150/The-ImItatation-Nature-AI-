'use strict';

// Solo misure numeriche, mai identità, stato operativo o comandi dal payload.
const percentage = [0, 100];
const shared = { batteryLevel: percentage, signalStrength: [-200, 0], linkQuality: percentage, latencyMs: [0, 3600000] };
const coordinates = { latitude: [-90, 90], longitude: [-180, 180] };
const fields = {
  drones: { ...shared, ...coordinates, altitude: [-12000, 100000], speed: [0, 2000], heading: [0, 360] },
  sensors: {
    ...shared, ...coordinates, temperature: [-273.15, 5000], humidity: percentage,
    smokeLevel: percentage, pressure: [0, 2000], co2: [0, 1e6], light: [0, 1e9],
    distance: [0, 1e7], motion: [0, 1], value: [-1e12, 1e12],
  },
};

function normalizeReading(domain, data) {
  if (typeof domain !== 'string' || !Object.hasOwn(fields, domain)) return null;
  if (!data || typeof data !== 'object' || Array.isArray(data)) return null;
  const reading = {};
  for (const [field, [min, max]] of Object.entries(fields[domain])) {
    if (!Object.hasOwn(data, field)) continue;
    const n = data[field];
    if (!Number.isFinite(n) || n < min || n > max) return null;
    // La colonna drones.batteryLevel è INTEGER anche su PostgreSQL.
    reading[field] = field === 'batteryLevel' && domain === 'drones' ? Math.round(n) : n;
  }
  if (('latitude' in reading) !== ('longitude' in reading)) return null;
  if ('motion' in reading && !Number.isInteger(reading.motion)) return null;
  return Object.keys(reading).length ? reading : null;
}

module.exports = { normalizeReading };
