const Drone = require('../models/drone');
const { DroneData } = require('../models');
const { sequelize } = require('../config/database');
const { Op } = require('sequelize');
const FireIncident = require('../models/fireEvents');
const WeatherService = require('../services/weatherService');
const AIAnalysisService = require('../services/aiAnalysisService');
const { analyzeData } = require('../services/geminiService');
const logger = require('../utils/logger');
const auditService = require('../services/auditService');

const { uploadDroneImage } = require('../utils/droneUtils');
const fireWorkflow = require('../services/fireWorkflowService');
const realtime = require('../services/realtimeService');
const iotGateway = require('../services/iotGateway');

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

// Add a new drone. Il model Sequelize NON ha `name`: l'identità operativa è
// `identifier` (id dispositivo usato nei topic MQTT), il tipo è `model`.
// Accettiamo anche status/areaId/payloadCapacity, validandoli prima del DB.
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

    if (hasField(body, 'identifier')) {
      if (body.identifier !== null && typeof body.identifier !== 'string') {
        return res.status(400).json({ error: 'identifier must be a string' });
      }
      const identifier = typeof body.identifier === 'string' ? body.identifier.trim() : null;
      if (identifier) {
        const existing = await Drone.findOne({ where: { identifier } });
        if (existing) {
          return res.status(409).json({ error: 'identifier already exists' });
        }
        droneData.identifier = identifier;
      }
    }

    if (hasField(body, 'status')) {
      droneData.status = body.status;
    }

    if (hasField(body, 'areaId')) {
      if (body.areaId === null || body.areaId === '') {
        droneData.areaId = null;
      } else {
        const areaId = Number(body.areaId);
        if (!Number.isInteger(areaId) || areaId <= 0) {
          return res.status(400).json({ error: 'areaId must be a positive integer' });
        }
        droneData.areaId = areaId;
      }
    }

    if (hasField(body, 'payloadCapacity')) {
      const payloadCapacity = Number(body.payloadCapacity);
      if (!Number.isFinite(payloadCapacity) || payloadCapacity < 0) {
        return res.status(400).json({ error: 'payloadCapacity must be a non-negative number' });
      }
      droneData.payloadCapacity = payloadCapacity;
    }

    const drone = await Drone.create(droneData);
    await auditService.record({
      req,
      action: 'drone.create',
      entity: 'drone',
      entityId: drone.id,
      detail: { model: drone.model, identifier: drone.identifier, status: drone.status },
    });
    return res.status(201).json(drone);
  } catch (error) {
    if (error.name === 'SequelizeUniqueConstraintError') {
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

    // La telemetria MQTT è indicizzata sull'identifier del dispositivo; per i
    // droni senza identifier (creati a mano) ricadiamo sulla PK come stringa.
    const telemetryDroneId = drone.identifier || String(drone.id);
    const [telemetry, activeMission, assignedFire] = await Promise.all([
      DroneData.findAll({
        where: { droneId: telemetryDroneId },
        order: [['timestamp', 'DESC']],
        limit: 20,
      }),
      findActiveMissionForDrone(drone),
      drone.fireEventId ? FireIncident.findByPk(drone.fireEventId) : Promise.resolve(null),
    ]);

    return res.json({ drone, telemetry, activeMission, assignedFire });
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

    if (hasField(body, 'areaId')) {
      if (body.areaId === null || body.areaId === '') {
        updates.areaId = null;
      } else {
        const areaId = Number(body.areaId);
        if (!Number.isInteger(areaId) || areaId <= 0) {
          return res.status(400).json({ error: 'areaId must be a positive integer' });
        }
        updates.areaId = areaId;
      }
    }

    if (hasField(body, 'identifier')) {
      if (body.identifier !== null && typeof body.identifier !== 'string') {
        return res.status(400).json({ error: 'identifier must be a string' });
      }
      const identifier = typeof body.identifier === 'string' ? body.identifier.trim() : null;
      if (identifier) {
        const existing = await Drone.findOne({
          where: { identifier, id: { [Op.ne]: drone.id } },
        });
        if (existing) {
          return res.status(409).json({ error: 'identifier already exists' });
        }
      }
      updates.identifier = identifier || null;
    }

    // body.batteryLevel non viene mai copiato in `updates`.
    await drone.update(updates);
    realtime.emitDroneUpdate(drone);
    await auditService.record({
      req,
      action: 'drone.update',
      entity: 'drone',
      entityId: drone.id,
      detail: updates,
    });
    return res.json({ drone });
  } catch (error) {
    if (error.name === 'SequelizeUniqueConstraintError') {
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
  const { id } = req.params;
  const { status, location, batteryLevel, sensorData } = req.body;
  try {
    const drone = await Drone.findByPk(id);
    if (!drone) {
      return res.status(404).json({ error: 'Drone not found' });
    }
    drone.status = status;
    drone.location = location;
    drone.batteryLevel = batteryLevel;
    drone.lastSensorData = sensorData;
    await drone.save();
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

    // Notifica batteria bassa (placeholder per il canale di notifica reale)
    if (typeof batteryLevel === 'number' && batteryLevel < 20) {
      logger.warn(`Drone ${id} battery low: ${batteryLevel}%`);
    }

    res.json({ drone, aiAnalysis });
  } catch (error) {
    next(error);
  }
};

// Get real-time data from a specific drone
const getRealtimeData = async (req, res, next) => {
  const { droneId } = req.params;
  try {
    const drone = await Drone.findByPk(droneId);
    if (!drone) {
      return res.status(404).json({ error: 'Drone not found' });
    }
    // Simulate obtaining real-time data
    const realtimeData = {
      location: drone.location,
      batteryLevel: drone.batteryLevel,
      videoFeed: `https://drone-video-feed.com/${droneId}`, // this site should be the front-end part for firefighters the site is just an example.
      sensorData: drone.lastSensorData,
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
    const history = await DroneData.findAll({
      where: { droneId: drone.identifier || String(drone.id) },
      order: [['timestamp', 'DESC']],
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
    const drone = await Drone.findByPk(droneId);
    if (!drone) {
      return res.status(404).json({ error: 'Drone not found' });
    }
    // Check if the drone has enough payload capacity
    if (drone.payloadCapacity < amount) {
      return res.status(400).json({ error: 'Insufficient payload capacity' });
    }
    // Simulate releasing water or extinguishing agents
    drone.payloadCapacity -= amount;
    await drone.save();
    realtime.emitDroneUpdate(drone);
    // Log the release
    logger.info(
      `Drone ${droneId} released ${amount} liters of extinguishing agent at ${target.latitude}, ${target.longitude}`,
    );
    // Se il drone era assegnato a un incendio, lo sgancio chiude il ciclo di
    // vita: incendio -> extinguished, drone libero per la prossima missione.
    const resolvedFire = await fireWorkflow.resolveFireOnAgentRelease(drone);
    await auditService.record({
      req,
      action: 'drone.release',
      entity: 'drone',
      entityId: drone.id,
      detail: { amount, target, remainingPayload: drone.payloadCapacity, resolvedFireEventId: resolvedFire ? resolvedFire.id : null },
    });
    res.json({
      message: 'Extinguishing agent released successfully',
      remainingPayload: drone.payloadCapacity,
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
