// src/services/fireWorkflowService.js
//
// Pipeline reale "rilevamento incendio -> creazione FireEvent -> dispatch del
// drone più vicino". Questo è il cuore concreto della visione "Bot Padre
// controlla i droni": chiude il loop fra ciò che Earth Engine / i sensori
// rilevano e l'azione della flotta.
//
// Perché questo file esiste: la logica precedente (droneController /
// fireEventController) cercava droni e fuochi con `status: 'active'`, ma gli
// ENUM reali dei modelli sono Drone=available|in_use|maintenance e
// FireEvent=detected|in_progress|extinguished. Quel mismatch rendeva
// l'assegnazione un no-op silenzioso (zero risultati, sempre). Qui usiamo gli
// enum corretti e coordinate reali per il calcolo della distanza.
const geolib = require('geolib');
const { writeTransaction: fleetTransaction } = require('../config/database');
const { Area, Sensor, FireEvent, Drone } = require('../models');
const logger = require('../utils/logger');
const realtime = require('./realtimeService');

// Stati di un incendio ancora "aperto" (da gestire). 'extinguished' è escluso.
const ACTIVE_FIRE_STATUSES = ['detected', 'in_progress'];
const INCIDENT_STATUSES = [...ACTIVE_FIRE_STATUSES, 'extinguished'];
const INCIDENT_SEVERITIES = ['low', 'medium', 'high'];

function invalidFire(message) {
  return Object.assign(new Error(message), { statusCode: 400 });
}

function parseId(value) {
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+$/.test(value.trim()))) return null;
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 2147483647 ? parsed : null;
}

/**
 * Normalizza un input geografico in `{ latitude, longitude }` numerico.
 * Accetta:
 *  - oggetti { latitude/lat, longitude/lng/lon }
 *  - stringhe "lat,lng" (è il formato in cui salviamo FireEvent.location)
 * Ritorna null se non è interpretabile come coordinata.
 */
function parseCoords(value) {
  if (!value) return null;
  if (typeof value === 'object') {
    const lat = value.latitude ?? value.lat;
    const lng = value.longitude ?? value.lng ?? value.lon;
    return Number.isFinite(lat) && Math.abs(lat) <= 90 && Number.isFinite(lng) && Math.abs(lng) <= 180
      ? { latitude: lat, longitude: lng }
      : null;
  }
  if (typeof value === 'string') {
    const parts = value.split(',').map((s) => s.trim());
    // Non interpretare etichette come "37 strada, 12 zona" come coordinate.
    const decimal = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;
    if (parts.length === 2 && parts.every((part) => decimal.test(part))) {
      return parseCoords({ latitude: Number(parts[0]), longitude: Number(parts[1]) });
    }
  }
  return null;
}

/**
 * Crea un FireEvent reale rispettando lo schema Sequelize (areaId, location,
 * startTime, severity, status). La location viene salvata come stringa
 * "lat,lng" quando arrivano coordinate, così resta interrogabile e
 * ri-parseabile per l'assegnazione batch.
 * @returns {Promise<FireEvent>}
 */
async function createFireEvent({
  areaId,
  location,
  latitude,
  longitude,
  severity = 'medium',
  detectedBySensorId = null,
  description = null,
  startTime = new Date(),
} = {}, initialStatus = 'detected') {
  const validAreaId = parseId(areaId);
  if (!validAreaId) throw invalidFire('A valid areaId is required');
  if (!INCIDENT_SEVERITIES.includes(severity)) throw invalidFire('Invalid severity');
  if (!INCIDENT_STATUSES.includes(initialStatus)) throw invalidFire('Invalid status');
  if (description !== null && typeof description !== 'string') throw invalidFire('Invalid description');
  if (!(startTime instanceof Date || typeof startTime === 'string' || typeof startTime === 'number') ||
      !Number.isFinite(new Date(startTime).getTime())) throw invalidFire('Invalid startTime');

  const hasCoords = latitude != null || longitude != null;
  const explicitCoords = hasCoords ? parseCoords({ latitude, longitude }) : null;
  if (hasCoords && !explicitCoords) {
    throw invalidFire('Invalid latitude/longitude pair');
  }
  if (location != null && typeof location !== 'string') throw invalidFire('Invalid location');
  const locationLabel = location?.trim() || (hasCoords ? latitude + ',' + longitude : null);
  if (!locationLabel || locationLabel.length > 255) {
    throw invalidFire('A valid location or latitude/longitude pair is required');
  }
  // Anche una location in forma "lat,lng" popola le colonne numeriche usate
  // da mappa, spread e dispatch.
  const coords = explicitCoords || parseCoords(locationLabel);
  const sensorId = parseId(detectedBySensorId);
  if (detectedBySensorId != null && (!sensorId || !(await Sensor.findOne({
    where: { id: sensorId, AreaId: validAreaId }, attributes: ['id'],
  })))) throw invalidFire('Invalid sensor for this area');
  if (!(await Area.findByPk(validAreaId, { attributes: ['id'] }))) throw invalidFire('Area not found');

  return fleetTransaction(transaction => FireEvent.create({
    areaId: validAreaId,
    location: locationLabel,
    latitude: coords ? coords.latitude : null,
    longitude: coords ? coords.longitude : null,
    severity,
    status: initialStatus,
    startTime: new Date(startTime),
    endTime: initialStatus === 'extinguished' ? new Date() : null,
    detectedBySensorId: sensorId,
    description,
  }, { transaction }));
}

/**
 * Trova il drone DISPONIBILE più vicino a una coordinata. Filtra i droni privi
 * di posizione (geolib lancerebbe su location null) e usa la distanza reale.
 * @param {{latitude:number, longitude:number}|string} coords
 * @returns {Promise<Drone|null>}
 */
async function findNearestAvailableDrone(coords) {
  const point = parseCoords(coords);
  if (!point) return null;

  const drones = await Drone.findAll({ where: { status: 'available', fireEventId: null } });
  let nearest = null;
  let shortest = Number.MAX_VALUE;
  for (const drone of drones) {
    const location = parseCoords(drone.location);
    if (!location) continue;
    const distance = geolib.getDistance(point, location);
    if (distance < shortest) {
      shortest = distance;
      nearest = drone;
    }
  }
  return nearest;
}

/**
 * Assegna un drone a un incendio con gli enum CORRETTI: il drone passa a
 * 'in_use' con azione 'extinguish' e fireEventId valorizzato; l'incendio, se
 * appena rilevato, passa a 'in_progress'. (La vecchia util impostava
 * status='mission' — valore NON presente nell'enum Drone — e colonne
 * inesistenti: sarebbe sempre fallita.)
 * @returns {Promise<Drone|null>} il drone aggiornato oppure null se non disponibile
 */
async function assignDroneToFireEvent(drone, fireEvent) {
  const result = await fleetTransaction(async (transaction) => {
    const options = { transaction, lock: transaction.LOCK.UPDATE };
    const currentFire = await FireEvent.findByPk(fireEvent.id, options);
    if (!currentFire || !ACTIVE_FIRE_STATUSES.includes(currentFire.status)) return null;

    // Un incendio ha al massimo un drone assegnato: il controllo dentro la
    // transazione evita doppie assegnazioni concorrenti (dispatch e batch).
    const alreadyAssigned = await Drone.findOne({
      where: { fireEventId: currentFire.id },
      transaction,
      lock: transaction.LOCK.UPDATE,
      attributes: ['id'],
    });
    if (alreadyAssigned) return null;

    const currentDrone = await Drone.findByPk(drone.id, options);
    if (!currentDrone || currentDrone.status !== 'available' || currentDrone.fireEventId != null) {
      return null;
    }
    await currentDrone.update({
      status: 'in_use', action: 'extinguish', fireEventId: currentFire.id,
    }, { transaction });
    if (currentFire.status === 'detected') {
      await currentFire.update({ status: 'in_progress' }, { transaction });
    }
    return { currentFire, currentDrone };
  });
  if (!result) return null;
  drone.set(result.currentDrone.get(), { raw: true });
  fireEvent.set(result.currentFire.get(), { raw: true });

  logger.info(`Drone ${drone.id} assigned to fire event ${fireEvent.id}`);
  realtime.emitDroneUpdate(drone); // broadcast telemetria drone aggiornata
  return drone;
}

async function releaseFireDrone(drone, transaction) {
  drone.fireEventId = null;
  if (drone.status === 'in_use') drone.status = 'available';
  if (drone.action === 'extinguish') drone.action = 'patrol';
  await drone.save({ transaction });
}

// Interno alla transazione: chiude/cancella l'incendio e libera i droni.
// `resolved` è true solo quando l'incendio passa davvero a extinguished.
async function applyFireUpdate(transaction, id, changes, { remove = false, releasedBy = null } = {}) {
  const options = { transaction, lock: transaction.LOCK.UPDATE };
  const fire = await FireEvent.findByPk(id, options);
  if (!fire) return null;
  const closing = changes.status === 'extinguished';
  const previouslyExtinguished = fire.status === 'extinguished';
  const drones = closing || remove
    ? await Drone.findAll({ ...options, where: { fireEventId: fire.id }, order: [['id', 'ASC']] })
    : [];
  if (releasedBy != null && !drones.some((drone) => drone.id === releasedBy)) {
    return null;
  }
  if (releasedBy != null && previouslyExtinguished) {
    // Incendio già estinto ma assegnazione rimasta orfana: libera il drone
    // senza contarlo come una nuova risoluzione.
    for (const drone of drones) await releaseFireDrone(drone, transaction);
    return { fire, drones, resolved: false };
  }
  if (changes.status !== undefined) {
    fire.endTime = closing ? fire.endTime || new Date() : null;
  }
  for (const drone of drones) await releaseFireDrone(drone, transaction);
  if (remove) await fire.destroy({ transaction });
  else {
    fire.set(changes);
    await fire.save({ transaction });
  }
  return { fire, drones, resolved: closing && !previouslyExtinguished };
}

// La chiusura o cancellazione deve lasciare coerenti tutte le assegnazioni.
// Pubblica gli aggiornamenti della flotta soltanto dopo il commit.
async function updateFireRecord(id, changes, options = {}) {
  const result = await fleetTransaction(transaction => applyFireUpdate(transaction, id, changes, options));
  if (!result) return null;
  for (const drone of result.drones) realtime.emitDroneUpdate(drone);
  return result.fire;
}

async function resolveFireOnAgentReleaseInTransaction(transaction, drone) {
  if (!drone || !drone.fireEventId) return null;
  return applyFireUpdate(
    transaction,
    drone.fireEventId,
    { status: 'extinguished' },
    { releasedBy: drone.id },
  );
}

async function resolveFireOnAgentRelease(drone) {
  if (!drone || !drone.fireEventId) return null;
  const result = await fleetTransaction(async (transaction) => {
    const current = await Drone.findByPk(drone.id, { transaction, lock: transaction.LOCK.UPDATE });
    if (!current) return null;
    return resolveFireOnAgentReleaseInTransaction(transaction, current);
  });
  if (!result) return null;
  for (const freed of result.drones) realtime.emitDroneUpdate(freed);
  await drone.reload().catch(() => {});
  if (!result.resolved) return null;
  realtime.emitFireResolved(result.fire);
  return result.fire;
}

/**
 * Orchestrazione completa: crea l'incendio e gli manda subito il drone più
 * vicino. Degrada con grazia: se non ci sono droni disponibili, l'incendio
 * resta registrato e `dispatched` è false (nessun errore).
 * @returns {Promise<{fireEvent: FireEvent, assignedDrone: Drone|null, dispatched: boolean}>}
 */
async function detectAndDispatch(payload = {}) {
  const fireEvent = await createFireEvent(payload);
  realtime.emitFireEvent(fireEvent); // nuovo incendio -> avvisa subito i client

  const coords =
    parseCoords(
      Number.isFinite(payload.latitude) && Number.isFinite(payload.longitude)
        ? { latitude: payload.latitude, longitude: payload.longitude }
        : payload.coords || payload.location,
    ) || parseCoords(fireEvent.location);

  const drone = await findNearestAvailableDrone(coords);
  if (!drone) {
    logger.warn(`Fire event ${fireEvent.id} registered, but no available drone to dispatch`);
    return { fireEvent, assignedDrone: null, dispatched: false };
  }

  if (!(await assignDroneToFireEvent(drone, fireEvent))) {
    return { fireEvent, assignedDrone: null, dispatched: false };
  }
  realtime.emitFireDispatch({ fireEvent, assignedDrone: drone }); // dispatch completato
  return { fireEvent, assignedDrone: drone, dispatched: true };
}

/**
 * Assegna in batch i droni disponibili a tutti gli incendi ancora aperti che
 * non ne hanno già uno. Usa le coordinate ricavate da FireEvent.location
 * (formato "lat,lng"); gli incendi senza coordinate interpretabili vengono
 * saltati con grazia. Rimpiazza la vecchia logica con enum sbagliati.
 * @returns {Promise<{assigned:number, assignments:Array<{fireEventId:number, droneId:number}>}>}
 */
async function assignDronesToActiveFires() {
  const fires = await FireEvent.findAll({ where: { status: ACTIVE_FIRE_STATUSES } });
  const assignments = [];

  for (const fire of fires) {
    const alreadyAssigned = await Drone.findOne({ where: { fireEventId: fire.id } });
    if (alreadyAssigned) continue;

    // Preferisci le coordinate persistite; ripiega sul parsing di `location`
    // per gli incendi storici creati prima delle colonne lat/lng.
    const coords =
      parseCoords({ latitude: fire.latitude, longitude: fire.longitude }) ||
      parseCoords(fire.location);
    if (!coords) continue;

    const drone = await findNearestAvailableDrone(coords);
    if (!drone) continue;

    if (!(await assignDroneToFireEvent(drone, fire))) continue;
    assignments.push({ fireEventId: fire.id, droneId: drone.id });
  }

  return { assigned: assignments.length, assignments };
}

module.exports = {
  ACTIVE_FIRE_STATUSES,
  INCIDENT_STATUSES,
  INCIDENT_SEVERITIES,
  parseId,
  fleetTransaction,
  parseCoords,
  createFireEvent,
  findNearestAvailableDrone,
  assignDroneToFireEvent,
  resolveFireOnAgentRelease,
  resolveFireOnAgentReleaseInTransaction,
  updateFireRecord,
  detectAndDispatch,
  assignDronesToActiveFires,
};
