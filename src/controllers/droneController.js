const Drone = require('../models/drone');
const { DroneData, Area } = require('../models');
const { sequelize } = require('../config/database');
const FireIncident = require('../models/fireEvents');
const WeatherService = require('../services/weatherService');
const AIAnalysisService = require('../services/aiAnalysisService');
const { analyzeData } = require('../services/geminiService');
const logger = require('../utils/logger');
const auditService = require('../services/auditService');
const notificationService = require('../services/notificationService');

const { uploadDroneImage } = require('../utils/droneUtils');
const fireWorkflow = require('../services/fireWorkflowService');
const realtime = require('../services/realtimeService');
const iotGateway = require('../services/iotGateway');
const { normalizeReading } = require('../services/deviceReadings');

// Enum di stato del Drone (allineato al model). Validiamo qui per restituire
// un 400 leggibile invece di lasciar fallire l'INSERT/UPDATE a livello DB.
const DRONE_STATUSES = ['available', 'in_use', 'maintenance'];

const hasField = (body, field) => Object.prototype.hasOwnProperty.call(body, field);

// Il model Mission appartiene alla parte missions della console ops: lo
// risolviamo in modo tollerante (registrato in sequelize.models oppure require
// del file). Se non esiste ancora — o la sua tabella non è sincronizzata — la
// lettura del dettaglio drone resta valida e activeMission vale null.
const resolveMissionModel = () => {
  if (sequelize.models && sequelize.models.Mission) return sequelize.models.Mission;
  try {
    const missionModule = require('../models/mission');
    const Mission = missionModule && (missionModule.Mission || missionModule);
    return Mission && typeof Mission.findOne === 'function' ? Mission : null;
  } catch (_error) {
    return null;
  }
};

const findActiveMissionForDrone = async (drone) => {
  const Mission = resolveMissionModel();
  if (!Mission) return null;
  try {
    return await Mission.findOne({ where: { droneId: drone.id, status: 'active' } });
  } catch (error) {
    logger.warn(`Active mission lookup failed for drone ${drone.id}: ${error.message}`);
    return null;
  }
};

// Cervello "Bot Padre": legge i dati dei droni, li analizza con l'AI (Gemini)
// e rimanda indietro le indicazioni ai droni. L'analisi AI degrada con grazia
// se Gemini non è configurato (GEMINI_API_KEY assente).
const analyzeDroneData = async (req, res) => {
  try {
    const droneData = await Drone.findAll();
    if (!droneData || droneData.length === 0) {
      return res.status(404).json({ error: 'No drone data found' });
    }

    // Analisi AI (graceful): senza chiave Gemini restituiamo un 503 chiaro.
    let analysisResult;
    try {
      analysisResult = await analyzeData(droneData);
    } catch (aiError) {
      logger.warn(`Drone AI analysis unavailable: ${aiError.message}`);
      return res.status(503).json({
        error: 'AI analysis unavailable',
        detail: 'Gemini not configured or unreachable (set GEMINI_API_KEY).',
      });
    }

    // Dispatch verso i droni (simulato: il canale hardware reale non è ancora
    // implementato — vedi visione "Bot Padre controlla i droni").
    const sendResult = dispatchToDrones(analysisResult, droneData);

    res.status(200).json({ analysis: analysisResult, sendStatus: sendResult });
  } catch (error) {
    logger.error(`Error during drone data analysis: ${error.message}`);
    res.status(500).json({ error: 'Error during drone data analysis' });
  }
};

// Invio REALE delle indicazioni ai droni via MQTT (iotGateway). Se non c'è un
// broker connesso, i publish sono no-op (published=0) e il flusso resta ok.
const dispatchToDrones = (analysis, drones) => {
  let published = 0;
  for (const drone of drones) {
    if (iotGateway.sendCommand(drone, { type: 'analysis', payload: analysis })) published += 1;
  }
  logger.info(`Dispatched analysis to ${drones.length} drone(s); ${published} published over MQTT`);
  return { dispatched: drones.length, published, broker: published > 0 };
};

// Creazione e modifica devono applicare le stesse regole alla chiave MQTT e all'area.
async function validateRegistryFields(body, changes) {
  if (hasField(body, 'identifier')) {
    if (body.identifier !== null && typeof body.identifier !== 'string') return 'identifier must be a string';
    const identifier = body.identifier?.trim() || null;
    if (identifier && !iotGateway.parseTopic(iotGateway.topics.droneTelemetry(identifier))) {
      return 'identifier is not a valid MQTT topic segment';
    }
    changes.identifier = identifier;
  }
  if (hasField(body, 'areaId')) {
    if (body.areaId === null || body.areaId === '') {
      changes.areaId = null;
    } else {
      const areaId = fireWorkflow.parseId(body.areaId);
      if (!areaId || !await Area.findByPk(areaId, { attributes: ['id'] })) return 'areaId must reference an existing area';
      changes.areaId = areaId;
    }
  }
  return null;
}

// La PK assegnata dall'INSERT potrebbe essere già usata come identifier.
// Verificare prima del commit consente di annullare anche quel caso.
function saveRegistration(changes, drone = null) {
  return fireWorkflow.fleetTransaction(async transaction => {
    // Il controllo identifier <-> PK coinvolge più righe: bloccare l'intera
    // tabella in ordine di id serializza le registrazioni concorrenti (su
    // PostgreSQL due transazioni non vedrebbero altrimenti le righe nuove).
    await Drone.findAll({
      transaction,
      lock: transaction.LOCK.UPDATE,
      attributes: ['id'],
      order: [['id', 'ASC']],
    });
    let saved;
    if (drone) {
      saved = await Drone.findByPk(drone.id, { transaction, lock: transaction.LOCK.UPDATE });
      if (!saved) return null;
      await saved.update(changes, { transaction });
    } else {
      saved = await Drone.create(changes, { transaction });
    }
    if (await iotGateway.hasDroneKeyConflict(saved, transaction)) {
      throw Object.assign(new Error('Ambiguous device identifier'), { code: 'DRONE_KEY_CONFLICT' });
    }
    return saved;
  });
}

const addDrone = async (req, res, next) => {
  try {
    const body = req.body || {};
    const model = typeof body.model === 'string' ? body.model.trim() : '';
    if (!model) {
      return res.status(400).json({ error: 'model is required' });
    }
    if (hasField(body, 'status') && !DRONE_STATUSES.includes(body.status)) {
      return res.status(400).json({ error: `status must be one of: ${DRONE_STATUSES.join(', ')}` });
    }

    const droneData = { model };
    const error = await validateRegistryFields(body, droneData);
    if (error) return res.status(400).json({ error });
    if (hasField(body, 'status')) droneData.status = body.status;

    if (hasField(body, 'payloadCapacity')) {
      const payloadCapacity = Number(body.payloadCapacity);
      if (!Number.isFinite(payloadCapacity) || payloadCapacity < 0) {
        return res.status(400).json({ error: 'payloadCapacity must be a non-negative number' });
      }
      droneData.payloadCapacity = payloadCapacity;
    }

    const drone = await saveRegistration(droneData);
    await auditService.record({
      req,
      action: 'drone.create',
      entity: 'drone',
      entityId: drone.id,
      detail: { model: drone.model, identifier: drone.identifier, status: drone.status },
    });
    return res.status(201).json(drone);
  } catch (error) {
    if (error.name === 'SequelizeUniqueConstraintError' || error.code === 'DRONE_KEY_CONFLICT') {
      return res.status(409).json({ error: 'identifier already exists' });
    }
    logger.error(`Error adding drone: ${error.message}`);
    return next(error);
  }
};

// Get all drones
const getDrones = async (req, res) => {
  try {
    const drones = await Drone.findAll();
    res.status(200).json(drones);
  } catch (error) {
    logger.error('Error fetching drones:', error);
    res.status(500).json({ error: 'Failed to fetch drones' });
  }
};

// Dettaglio per la console ops: drone + ultime 20 letture DroneData +
// missione attiva (se il model Mission è disponibile) + incendio assegnato.
const getDroneById = async (req, res, next) => {
  const { id } = req.params;
  try {
    const drone = await Drone.findByPk(id);
    if (!drone) {
      return res.status(404).json({ error: 'Drone not found' });
    }

    const telemetryConflict = await iotGateway.hasDroneKeyConflict(drone);
    const [telemetry, activeMission, assignedFire] = await Promise.all([
      telemetryConflict ? [] : DroneData.findAll({
        where: { droneId: iotGateway.droneKey(drone) },
        order: [['timestamp', 'DESC'], ['id', 'DESC']],
        limit: 20,
      }),
      findActiveMissionForDrone(drone),
      drone.fireEventId ? FireIncident.findByPk(drone.fireEventId) : Promise.resolve(null),
    ]);

    return res.json({ drone, telemetry, activeMission, assignedFire, telemetryConflict });
  } catch (error) {
    return next(error);
  }
};

// PATCH /drones/:id — anagrafica e stato operativo del drone. batteryLevel è
// volutamente ignorato: lo aggiorna solo la telemetria (updateDroneStatus).
const updateDrone = async (req, res, next) => {
  const { id } = req.params;
  try {
    const drone = await Drone.findByPk(id);
    if (!drone) {
      return res.status(404).json({ error: 'Drone not found' });
    }

    const body = req.body || {};
    const updates = {};

    if (hasField(body, 'model')) {
      const model = typeof body.model === 'string' ? body.model.trim() : '';
      if (!model) {
        return res.status(400).json({ error: 'model must be a non-empty string' });
      }
      updates.model = model;
    }

    if (hasField(body, 'status')) {
      if (!DRONE_STATUSES.includes(body.status)) {
        return res.status(400).json({ error: `status must be one of: ${DRONE_STATUSES.join(', ')}` });
      }
      updates.status = body.status;
    }

    if (hasField(body, 'payloadCapacity')) {
      const payloadCapacity = Number(body.payloadCapacity);
      if (!Number.isFinite(payloadCapacity) || payloadCapacity < 0) {
        return res.status(400).json({ error: 'payloadCapacity must be a non-negative number' });
      }
      updates.payloadCapacity = payloadCapacity;
    }

    const error = await validateRegistryFields(body, updates);
    if (error) return res.status(400).json({ error });

    // body.batteryLevel non viene mai copiato in `updates`.
    const saved = await saveRegistration(updates, drone);
    if (!saved) return res.status(404).json({ error: 'Drone not found' });
    realtime.emitDroneUpdate(saved);
    await auditService.record({
      req,
      action: 'drone.update',
      entity: 'drone',
      entityId: saved.id,
      detail: updates,
    });
    return res.json({ drone: saved });
  } catch (error) {
    if (error.name === 'SequelizeUniqueConstraintError' || error.code === 'DRONE_KEY_CONFLICT') {
      return res.status(409).json({ error: 'identifier already exists' });
    }
    return next(error);
  }
};

// DELETE /drones/:id — solo admin (il gate ruolo è nella route). Un drone
// impegnato in un incendio o in una missione attiva non è cancellabile.
const deleteDrone = async (req, res, next) => {
  const { id } = req.params;
  try {
    const drone = await Drone.findByPk(id);
    if (!drone) {
      return res.status(404).json({ error: 'Drone not found' });
    }
    if (drone.fireEventId) {
      return res.status(409).json({ error: 'Drone is assigned to a fire event' });
    }
    const activeMission = await findActiveMissionForDrone(drone);
    if (activeMission) {
      return res.status(409).json({ error: 'Drone has an active mission' });
    }

    const snapshot = { model: drone.model, identifier: drone.identifier };
    await drone.destroy();
    await auditService.record({
      req,
      action: 'drone.delete',
      entity: 'drone',
      entityId: id,
      detail: snapshot,
    });
    return res.json({ message: 'Drone deleted successfully' });
  } catch (error) {
    return next(error);
  }
};

// Automatically assign drones to detected fires.
// Delega a fireWorkflowService, che usa gli ENUM corretti
// (Drone='available', FireEvent='detected'|'in_progress') e coordinate reali.
// La versione precedente qui filtrava per status:'active' — valore inesistente
// in entrambi gli enum — quindi non assegnava mai nulla.
const assignDronesToFires = async (req, res, next) => {
  try {
    const result = await fireWorkflow.assignDronesToActiveFires();
    res.json({ message: 'Drones assigned successfully', ...result });
  } catch (error) {
    next(error);
  }
};

// Update the status of a drone
const updateDroneStatus = async (req, res, next) => {
  const id = fireWorkflow.parseId(req.params.id);
  if (!id) return res.status(400).json({ error: 'Invalid drone id' });
  const { status, location, batteryLevel, sensorData } = req.body || {};
  const changes = {};
  if (status !== undefined) {
    if (!DRONE_STATUSES.includes(status)) return res.status(400).json({ error: 'Invalid status' });
    changes.status = status;
  }
  if (location !== undefined) {
    changes.location = fireWorkflow.parseCoords(location);
    if (location !== null && !changes.location) return res.status(400).json({ error: 'Invalid location' });
  }
  if (batteryLevel !== undefined) {
    const reading = normalizeReading('drones', { batteryLevel });
    if (!reading) return res.status(400).json({ error: 'Invalid batteryLevel' });
    changes.batteryLevel = reading.batteryLevel;
  }
  // Il model non ha una colonna lastSensorData: sensorData resta valido per
  // l'analisi AI anche da solo, ma non viene persistito sul drone.
  if (!Object.keys(changes).length && sensorData === undefined) {
    return res.status(400).json({ error: 'No status fields provided' });
  }
  try {
    const drone = await fireWorkflow.fleetTransaction(async transaction => {
      const current = await Drone.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
      if (!current) return null;
      return Object.keys(changes).length ? current.update(changes, { transaction }) : current;
    });
    if (!drone) {
      return res.status(404).json({ error: 'Drone not found' });
    }
    realtime.emitDroneUpdate(drone); // telemetria live verso la dashboard

    // Analisi AI dei dati sensore (opzionale/graceful): il metodo dedicato non
    // è ancora implementato in aiAnalysisService, quindi degrada a null senza
    // far fallire l'aggiornamento di stato del drone.
    let aiAnalysis = null;
    if (typeof AIAnalysisService.analyzeSensorData === 'function') {
      try {
        aiAnalysis = await AIAnalysisService.analyzeSensorData(sensorData);
      } catch (aiError) {
        logger.warn(`Sensor AI analysis failed: ${aiError.message}`);
      }
    }

    // Batteria bassa: oltre al log, usa il canale di notifica configurato
    // (EMAIL_*); se non configurato il servizio degrada senza bloccare l'update.
    if (typeof batteryLevel === 'number' && batteryLevel < 20) {
      logger.warn(`Drone ${id} battery low: ${batteryLevel}%`);
      try {
        await notificationService.sendAlert({
          message: `Drone ${drone.identifier || drone.id} battery low: ${batteryLevel}%`,
          areaId: drone.areaId ?? null,
          severity: 'high',
        });
      } catch (notifyError) {
        logger.warn(`Low battery notification failed: ${notifyError.message}`);
      }
    }

    res.json({ drone, aiAnalysis });
  } catch (error) {
    next(error);
  }
};

// URL del feed video configurabile: {id} viene sostituito con l'identificativo
// del drone (o la PK). Senza configurazione non inventiamo URL fittizi.
function buildVideoFeedUrl(drone) {
  const template = typeof process.env.DRONE_VIDEO_FEED_URL_TEMPLATE === 'string'
    ? process.env.DRONE_VIDEO_FEED_URL_TEMPLATE.trim()
    : '';
  if (!template) return null;
  const id = encodeURIComponent(String(drone.identifier || drone.id));
  try {
    const parsed = new URL(template.replace(/\{id\}/g, id));
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

// Get real-time data from a specific drone
const getRealtimeData = async (req, res, next) => {
  const { droneId } = req.params;
  try {
    const drone = await Drone.findByPk(droneId);
    if (!drone) {
      return res.status(404).json({ error: 'Drone not found' });
    }
    const realtimeData = {
      location: drone.location,
      batteryLevel: drone.batteryLevel,
      videoFeed: buildVideoFeedUrl(drone),
      sensorData: null,
    };
    // Dati meteo per la posizione del drone (opzionale/graceful): la funzione
    // dedicata non è esposta dal WeatherService, quindi se non disponibile
    // restituiamo i dati realtime senza meteo invece di far fallire la richiesta.
    let weatherData = null;
    if (typeof WeatherService.getWeatherData === 'function') {
      try {
        weatherData = await WeatherService.getWeatherData(drone.location);
      } catch (wErr) {
        logger.warn(`Weather lookup failed: ${wErr.message}`);
      }
    }
    res.json({ realtimeData, weatherData });
  } catch (error) {
    next(error);
  }
};

// Storico telemetria (drone_data): letture più recenti per il drone, per
// analisi post-volo (traccia GPS, batteria/segnale nel tempo). Sola lettura,
// gratuita: GET pubblico come le altre letture del progetto.
const getDroneHistory = async (req, res, next) => {
  const { id } = req.params;
  const { limit: rawLimit = '100' } = req.query;
  if (typeof rawLimit !== 'string' || !/^\d+$/.test(rawLimit) || Number(rawLimit) < 1) {
    return res.status(400).json({ error: 'limit must be a positive integer' });
  }
  const limit = Math.min(Number(rawLimit), 500);
  try {
    const drone = await Drone.findByPk(id);
    if (!drone) {
      return res.status(404).json({ error: 'Drone not found' });
    }
    if (await iotGateway.hasDroneKeyConflict(drone)) {
      return res.status(409).json({ error: 'Ambiguous device identifier' });
    }
    const history = await DroneData.findAll({
      where: { droneId: iotGateway.droneKey(drone) },
      order: [['timestamp', 'DESC'], ['id', 'DESC']],
      limit,
    });
    res.json({ droneId: drone.id, identifier: drone.identifier, count: history.length, history });
  } catch (error) {
    next(error);
  }
};

// Release water or extinguishing agents from the drone, such as fireball
const releaseExtinguishingAgent = async (req, res, next) => {
  const { droneId } = req.params;
  const { amount, target } = req.body;
  try {
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ error: 'amount must be a positive number' });
    }
    if (!target || typeof target.latitude !== 'number' || typeof target.longitude !== 'number') {
      return res.status(400).json({ error: 'target {latitude, longitude} is required' });
    }
    // Capacità, decremento e risoluzione incendio sono una sola transazione:
    // due sganci concorrenti non possono spendere più del carico disponibile
    // né lasciare drone e incendio in stati incoerenti.
    const release = await fireWorkflow.fleetTransaction(async (transaction) => {
      const current = await Drone.findByPk(droneId, { transaction, lock: transaction.LOCK.UPDATE });
      if (!current) return { status: 'not_found' };
      if (current.payloadCapacity < amount) return { status: 'insufficient' };
      current.payloadCapacity -= amount;
      await current.save({ transaction });
      // Se il drone era assegnato a un incendio, lo sgancio chiude il ciclo di
      // vita: incendio -> extinguished, drone libero per la prossima missione.
      const resolution = await fireWorkflow.resolveFireOnAgentReleaseInTransaction(transaction, current);
      return { status: 'ok', drone: current, resolution };
    });
    if (release.status === 'not_found') {
      return res.status(404).json({ error: 'Drone not found' });
    }
    if (release.status === 'insufficient') {
      return res.status(400).json({ error: 'Insufficient payload capacity' });
    }

    const freedDrones = release.resolution ? release.resolution.drones : [];
    const releasedDrone = freedDrones.find(drone => drone.id === release.drone.id) || release.drone;
    const resolvedFire = release.resolution && release.resolution.resolved
      ? release.resolution.fire
      : null;

    // Emissioni realtime solo dopo il commit.
    realtime.emitDroneUpdate(releasedDrone);
    for (const freed of freedDrones) {
      if (freed.id !== releasedDrone.id) realtime.emitDroneUpdate(freed);
    }
    if (resolvedFire) realtime.emitFireResolved(resolvedFire);
    // Log the release
    logger.info(
      `Drone ${droneId} released ${amount} liters of extinguishing agent at ${target.latitude}, ${target.longitude}`,
    );
    await auditService.record({
      req,
      action: 'drone.release',
      entity: 'drone',
      entityId: releasedDrone.id,
      detail: {
        amount,
        target,
        remainingPayload: releasedDrone.payloadCapacity,
        resolvedFireEventId: resolvedFire ? resolvedFire.id : null,
      },
    });
    res.json({
      message: 'Extinguishing agent released successfully',
      remainingPayload: releasedDrone.payloadCapacity,
      resolvedFireEventId: resolvedFire ? resolvedFire.id : null,
    });
  } catch (error) {
    next(error);
  }
};

// Upload and optimize a drone image
const uploadImage = (req, res) => {
  uploadDroneImage(req, res);
};

// Invia una missione (lista di waypoint) al drone via MQTT (iotGateway).
// `published:false` se non c'è un broker connesso (degrada con grazia).
const sendMission = async (req, res, next) => {
  const { id } = req.params;
  const { waypoints } = req.body;
  try {
    const drone = await Drone.findByPk(id);
    if (!drone) {
      return res.status(404).json({ error: 'Drone not found' });
    }
    if (!Array.isArray(waypoints) || waypoints.length === 0) {
      return res.status(400).json({ error: 'waypoints must be a non-empty array' });
    }
    const published = iotGateway.sendMission(drone, waypoints);
    await auditService.record({
      req,
      action: 'drone.mission',
      entity: 'drone',
      entityId: drone.id,
      detail: { waypoints: waypoints.length, published },
    });
    res.status(202).json({ message: 'Mission queued', droneId: drone.id, waypoints: waypoints.length, published });
  } catch (error) {
    next(error);
  }
};

// Invia un comando generico al drone (takeoff/land/return/goto/release…).
const sendCommand = async (req, res, next) => {
  const { id } = req.params;
  const { type, ...params } = req.body;
  try {
    if (!type) {
      return res.status(400).json({ error: 'command "type" is required' });
    }
    const drone = await Drone.findByPk(id);
    if (!drone) {
      return res.status(404).json({ error: 'Drone not found' });
    }
    const published = iotGateway.sendCommand(drone, { type, ...params });
    await auditService.record({
      req,
      action: 'drone.command',
      entity: 'drone',
      entityId: drone.id,
      detail: { type, params, published },
    });
    res.status(202).json({ message: 'Command queued', droneId: drone.id, type, published });
  } catch (error) {
    next(error);
  }
};

module.exports = {
  addDrone,
  getDrones,
  getDroneById,
  updateDrone,
  deleteDrone,
  assignDronesToFires,
  updateDroneStatus,
  getRealtimeData,
  buildVideoFeedUrl,
  getDroneHistory,
  releaseExtinguishingAgent,
  uploadImage,
  analyzeDroneData,
  sendMission,
  sendCommand,
};

/*In this part of the code, we handle operations related to drones used for fire control. Here's an explanation of the main steps:
Importing necessary dependencies:
The Drone model is imported to interact with drone data in the database.
for `analyze Drone Data` I created a connection with gemini's AI so that it reads data from the database to send the drones to the appropriate places.
The FireIncident model is imported to interact with fire incident data in the database.
The WeatherService service is imported to get real-time weather data.
The AIAnalysisService service is imported to analyze sensor data using artificial intelligence.
The logger is imported to log errors and information.
Some utility functions are also imported for validating drone data, finding the nearest drone, assigning the drone to the fire, and uploading drone images.
Adding a new drone:
The addDrone function checks if the required fields (name, model, and status) are present in the request.
If the fields are valid, it creates a new drone in the database and returns the data of the newly created drone.
If errors occur during drone creation, errors are logged and an error response is returned.
Getting all drones:
The getDrones function retrieves all drones from the database and returns the drone data.
If errors occur during drone retrieval, errors are logged and an error response is returned.
Automatically assigning drones to detected fires:
The assignDronesToFires function retrieves all active fires from the database and all active drones from the database.
For each fire, it finds the nearest drone and assigns it to the fire.
If errors occur during drone assignment to fires, they are handled by the error handler.
Updating the status of a drone:
The updateDroneStatus function updates the status, position, battery level, and sensor data of a specific drone.
It analyzes the sensor data using artificial intelligence and returns the results of the analysis.
If the battery level is low, it sends a low battery notification.
If errors occur during drone status update, they are handled by the error handler.
Getting real-time data from a specific drone:
The getRealtimeData function returns real-time data from a specific drone, including position, battery level, video feed, and sensor data.
It also gets weather data for the drone's location using the WeatherService service.
If errors occur during real-time data retrieval, they are handled by the error handler.
Releasing water or extinguishing agents from the drone:
The releaseExtinguishingAgent function releases a specific amount of water or extinguishing agents from a specific drone.
It checks if the drone has enough payload capacity to release the specified amount.
If the drone has sufficient payload capacity, it simulates the release of water or extinguishing agents and updates the drone's payload capacity.
It logs the release of water or extinguishing agents.
If errors occur during water or extinguishing agent release, they are handled by the error handler.
Uploading and optimizing a drone's image:
The uploadImage function uploads and optimizes a drone's image using the imported uploadDroneImage function.
In summary, this code handles operations related to drones used for fire control, including adding new drones, optimizing drone images, automatically assigning drones to detected fires, updating drone status, retrieving real-time data from drones, releasing water or extinguishing agents from drones, and handling errors. */
