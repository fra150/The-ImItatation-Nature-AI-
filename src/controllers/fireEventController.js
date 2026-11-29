const FireIncident = require('../models/fireEvents');
const FireEvent = FireIncident; // stesso model: il file usa entrambi i nomi
const logger = require('../utils/logger');
const Drone = require('../models/drone');
const { analyzeData } = require('../services/geminiService');
const fireWorkflow = require('../services/fireWorkflowService');
const fireSpreadService = require('../services/fireSpreadService');
const fireBriefingService = require('../services/fireBriefingService');
const auditService = require('../services/auditService');
// check/validationResult erano USATI in createFireEvent/addFireEvent ma mai
// importati: ogni chiamata lanciava ReferenceError. Import aggiunto qui.
const { check, validationResult } = require('express-validator');
const { trainSupervisedClassifier,} = require('../services/classificationService/supervisedClassification');
const {trainUnsupervisedClusterer,} = require('../services/classificationService/unsupervisedClassification');
const { createCompositeImage } = require('../services/classificationService/dataPreparation');
const { evaluateAccuracy } = require('../services/classificationService/accuracyEvaluation');
const { exportClassifier } = require('../services/classificationService/classifierExport');


// Function to classify a fire event (These examples can be modified as needed)
const classifyFireEvent = async (req, res) => {
  const { startDate, endDate, points, label } = req.body;
  const { image, bands } = createCompositeImage(startDate, endDate);

  const classifiedImage = await trainSupervisedClassifier(image, points, bands, label);
  const accuracy = await evaluateAccuracy(classifiedImage, image, label, bands, req.body.region);

  res.json({
    classifiedImage,
    accuracy,
  });
};

// Example of an endpoint that uses unsupervised classification (These examples can be modified as needed)
const clusterFireEvent = async (req, res) => {
  const { startDate, endDate, region } = req.body;
  const { image } = createCompositeImage(startDate, endDate);

  const clusteredImage = await trainUnsupervisedClusterer(image, region);

  res.json(clusteredImage);
};

const analyzeFireEventData = async (req, res) => {
  try {
    const data = req.body;
    const analysisResult = await analyzeData(data);
    res.status(200).json({ analysis: analysisResult });
  } catch (error) {
    res.status(500).json({ error: 'Error during data analysis' });
  }
};

/**
 * Fetches all fire events
 * @param {Object} req - Request object
 * @param {Object} res - Response object
 * @returns {Array} FireEvents
 */
const getAllFireEvents = async (req, res, next) => {
  try {
    const fireEvents = await FireEvent.findAll();
    res.status(200).json(fireEvents);
  } catch (error) {
    logger.error('Error fetching fire events:', error);
    return next(error);
  }
};

// Serializza un singolo valore in una cella CSV secondo RFC 4180: null e
// undefined diventano stringa vuota, le virgolette doppie vengono raddoppiate
// e il campo viene racchiuso tra virgolette se contiene virgola, virgolette o
// newline.
const csvCell = (value) => {
  if (value === null || value === undefined) return '';
  let text = value instanceof Date ? value.toISOString() : String(value);
  // CSV/formula injection: Excel e LibreOffice eseguono come formula una cella
  // che inizia con = + - @ (o tab/CR). Anteponiamo un apostrofo SOLO ai valori
  // testuali: i numeri negativi restano numeri e non vengono alterati.
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text.trimStart())) {
    text = `'${text}`;
  }
  if (/[",\r\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
};

/**
 * Esporta tutti gli incidenti incendio in CSV (RFC 4180), con BOM UTF-8 per
 * l'apertura diretta in Excel.
 * @param {Object} req - Request object
 * @param {Object} res - Response object
 * @returns {string} CSV scaricabile
 */
const getFireEventsCsv = async (req, res, next) => {
  try {
    // Ordina per data di rilevamento (dal più recente), con l'id come
    // tie-breaker per due eventi nello stesso millisecondo.
    const fireEvents = await FireEvent.findAll({
      order: [
        ['detectedAt', 'DESC'],
        ['id', 'DESC'],
      ],
    });

    // Header derivato dagli attributi reali del model; createdAt/updatedAt
    // restano fuori perché sono metadati tecnici, non dati dell'incidente.
    const columns = Object.keys(FireEvent.rawAttributes).filter(
      (name) => name !== 'createdAt' && name !== 'updatedAt',
    );

    const lines = [columns.join(',')];
    fireEvents.forEach((fireEvent) => {
      lines.push(columns.map((column) => csvCell(fireEvent.get(column))).join(','));
    });

    // BOM UTF-8 in testa + righe separate da CRLF come da RFC 4180.
    const csv = `\uFEFF${lines.join('\r\n')}\r\n`;
    const today = new Date().toISOString().slice(0, 10);

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="fire-events-${today}.csv"`);
    return res.status(200).send(csv);
  } catch (error) {
    logger.error('Error exporting fire events CSV:', error);
    return next(error);
  }
};

/**
 * Creates a new fire event
 * @param {Object} req - Request object
 * @param {Object} res - Response object
 * @returns {Object} FireEvent
 */
const createFireEvent = async (req, res, next) => {
  await check('sensorId', 'Sensor ID is required').notEmpty().run(req);
  await check('location', 'Location is required').notEmpty().run(req);
  await check('status', 'Status is required').notEmpty().run(req);
  await check('severity', 'Severity is required').notEmpty().run(req);
  await check('date', 'Date is required').notEmpty().run(req);

  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ errors: errors.array() });
  }

  try {
    const { sensorId, location, status, severity, date } = req.body;
    const fireEvent = await FireEvent.create({ sensorId, location, status, severity, date });
    res.status(201).json({ message: 'Fire event created successfully', fireEvent });
  } catch (error) {
    logger.error('Error creating fire event:', error);
    res.status(500).json({ error: 'Failed to create fire event' });
    next(error);
  }
};

/**
 * Updates an existing fire event
 * @param {Object} req - Request object
 * @param {Object} res - Response object
 * @returns {Object} FireEvent
 */
const updateFireEvent = async (req, res, next) => {
  const { id } = req.params;
  const { status, severity, location } = req.body;
  try {
    const fireEvent = await FireEvent.findByPk(id);
    if (!fireEvent) {
      return res.status(404).json({ error: 'Fire event not found' });
    }
    fireEvent.status = status;
    fireEvent.severity = severity;
    fireEvent.location = location;
    await fireEvent.save();
    res.json({ message: 'Fire event updated successfully', fireEvent });
  } catch (error) {
    logger.error('Error updating fire event:', error);
    res.status(500).json({ error: 'Failed to update fire event' });
    next(error);
  }
};

/**
 * Deletes an existing fire event
 * @param {Object} req - Request object
 * @param {Object} res - Response object
 * @returns {Object} Message
 */
const deleteFireEvent = async (req, res, next) => {
  const { id } = req.params;
  try {
    const fireEvent = await FireEvent.findByPk(id);
    if (!fireEvent) {
      return res.status(404).json({ error: 'Fire event not found' });
    }
    await fireEvent.destroy();
    res.json({ message: 'Fire event deleted successfully' });
  } catch (error) {
    logger.error('Error deleting fire event:', error);
    res.status(500).json({ error: 'Failed to delete fire event' });
    next(error);
  }
};

// Adds a new fire event
const addFireEvent = async (req, res) => {
  try {
    // Validation
    await Promise.all([
      check('sensorId', 'Sensor ID is required').notEmpty().run(req),
      check('location', 'Location is required').notEmpty().run(req),
      check('status', 'Status is required').notEmpty().run(req),
      check('model', 'Model is required').notEmpty().run(req),
      check('serialNumber', 'Serial Number is required').notEmpty().run(req),
      check('firmwareVersion', 'Firmware Version is required').notEmpty().run(req),
      check('hardwareVersion', 'Hardware Version is required').notEmpty().run(req),
      check('softwareVersion', 'Software Version is required').notEmpty().run(req),
      check('description', 'Description is required').notEmpty().run(req),
      check('manufacturer', 'Manufacturer is required').notEmpty().run(req),
      check('name', 'Name is required').notEmpty().run(req),
      check('type', 'Type is required').notEmpty().run(req),
      check('date', 'Date is required').notEmpty().run(req),
    ]);

    const errors = validationResult(req);
    if (!errors.isEmpty()) {
      return res.status(400).json({ errors: errors.array() });
    }

    // Creation of the event
    const {
      sensorId,
      location,
      status,
      model,
      serialNumber,
      firmwareVersion,
      hardwareVersion,
      softwareVersion,
      description,
      manufacturer,
      name,
      type,
      date,
    } = req.body;

    const fireEvent = await FireEvent.create({
      sensorId,
      location,
      status,
      model,
      serialNumber,
      firmwareVersion,
      hardwareVersion,
      softwareVersion,
      description,
      manufacturer,
      name,
      type,
      date,
    });

    res.status(201).json(fireEvent);
  } catch (error) {
    logger.error('Error adding fire event:', error);
    res.status(500).json({ error: 'Failed to add fire event' });
  }
};

// Fetches all active fire incidents
const getActiveFireIncidents = async (req, res, next) => {
  try {
    const activeFires = await FireIncident.findAll({ where: { status: 'active' } });
    res.status(200).json(activeFires);
  } catch (error) {
    next(error);
  }
};

// Updates the status of a fire incident
const updateFireIncidentStatus = async (req, res, next) => {
  const { id } = req.params;
  const { status } = req.body;
  try {
    const fireIncident = await FireIncident.findByPk(id);
    if (!fireIncident) {
      return res.status(404).json({ error: 'Fire incident not found' });
    }
    fireIncident.status = status;
    await fireIncident.save();
    res.json(fireIncident);
  } catch (error) {
    next(error);
  }
};

// Automatically assigns drones to detected fires (enum corretti via service).
const assignDronesToFires = async (req, res, next) => {
  try {
    const result = await fireWorkflow.assignDronesToActiveFires();
    res.json({ message: 'Drones assigned successfully', ...result });
  } catch (error) {
    next(error);
  }
};

// Rilevamento -> creazione FireEvent -> dispatch del drone più vicino.
// Endpoint che chiude il loop "Bot Padre controlla i droni": riceve un
// rilevamento (areaId + coordinate + severity) e restituisce l'incendio creato
// e il drone assegnato (o dispatched:false se nessun drone è disponibile).
const detectAndDispatch = async (req, res) => {
  try {
    const result = await fireWorkflow.detectAndDispatch(req.body);
    await auditService.record({
      req,
      action: 'fire.detect',
      entity: 'FireEvent',
      entityId: result.fireEvent.id,
      detail: {
        location: result.fireEvent.location,
        severity: result.fireEvent.severity,
        assignedDroneId: result.assignedDrone ? result.assignedDrone.id : null,
        dispatched: result.dispatched,
      },
    });
    res.status(201).json(result);
  } catch (error) {
    logger.warn(`detectAndDispatch rejected: ${error.message}`);
    res.status(400).json({ error: error.message });
  }
};

// Stima locale (gratuita, nessuna chiamata esterna) della propagazione
// guidata dal vento — vedi fireSpreadService per i limiti (euristica, non un
// modello fisico).
const getFireSpreadEstimate = async (req, res) => {
  try {
    const fireEvent = await FireEvent.findByPk(req.params.id);
    if (!fireEvent) {
      return res.status(404).json({ error: 'Fire event not found' });
    }
    const estimate = await fireSpreadService.estimateSpreadForFireEvent(fireEvent);
    res.json(estimate);
  } catch (error) {
    logger.error(`Error estimating fire spread: ${error.message}`);
    res.status(500).json({ error: 'Failed to estimate fire spread' });
  }
};

// Briefing testuale generato da Gemini a partire dai dati reali dell'incidente
// (incendio + area + meteo + stima propagazione + droni assegnati). Costa una
// chiamata esterna: degrada a 503 se GEMINI_API_KEY non è configurata.
const getFireBriefing = async (req, res) => {
  try {
    const { context, briefing } = await fireBriefingService.generateBriefing(req.params.id);
    await auditService.record({
      req,
      action: 'fire.briefing',
      entity: 'FireEvent',
      entityId: context.fireEvent.id,
      detail: { characters: typeof briefing === 'string' ? briefing.length : null },
    });
    res.json({
      fireEventId: context.fireEvent.id,
      spread: context.spread,
      assignedDrones: context.assignedDrones.map((d) => ({ id: d.id, model: d.model, status: d.status })),
      briefing,
    });
  } catch (error) {
    if (error.statusCode === 404) {
      return res.status(404).json({ error: error.message });
    }
    logger.warn(`Fire briefing unavailable: ${error.message}`);
    res.status(503).json({
      error: 'AI briefing unavailable',
      detail: 'Gemini not configured or unreachable (set GEMINI_API_KEY).',
    });
  }
};

/**
 * Calculates the fire intensity based on various parameters
 * @param {number} temperature - The temperature of the area where the fire is located
 * @param {number} humidity - The humidity of the area where the fire is located
 * @param {number} windSpeed - The wind speed in the area where the fire is located
 * @returns {number} - The estimated fire intensity
 */
function calculateFireIntensity(temperature, humidity, windSpeed) {
  const intensity = temperature * 0.6 + humidity * -0.3 + windSpeed * 0.7;
  return Math.max(0, intensity); // Ensures that the intensity is not negative
}

module.exports = {
  addFireEvent,
  getActiveFireIncidents,
  updateFireIncidentStatus,
  assignDronesToFires,
  detectAndDispatch,
  getFireSpreadEstimate,
  getFireBriefing,
  getAllFireEvents,
  getFireEventsCsv,
  createFireEvent,
  updateFireEvent,
  deleteFireEvent,
  calculateFireIntensity,
  analyzeFireEventData,
  classifyFireEvent,
  clusterFireEvent,
};

/* In this code, I have created a module to handle fire events in a system.
The module includes various functions to perform operations such as getting, creating, updating, and deleting fire events.
for `analyze FireEvent Data` I created a link with gemini AI.
I also inserted two classification examples both linked to service classificationService,they are just two incomplete examples
getAllFireEvents: This function retrieves all fire events from the database and returns them as a response.
createFireEvent: This function creates a new fire event in the database. Before creating the event,
the code checks that all necessary fields are present in the request. If a field is missing, the function returns an error.
updateFireEvent: This function updates an existing fire event in the database. The function retrieves the event from the database using the ID provided in the request.
If the event does not exist, the function returns an error. Otherwise, the function updates the event's fields with the new values provided in the request and saves the updated event to the database.
deleteFireEvent: This function deletes an existing fire event from the database.
The function retrieves the event from the database using the ID provided in the request. If the event does not exist, the function returns an error.
Otherwise, the function deletes the event from the database.
addFireEvent: This function adds a new fire event to the database. Before adding the event,
the code checks that all necessary fields are present in the request. If a field is missing, the function returns an error. Otherwise,
the function creates a new fire event in the database using the values provided in the request.
getActiveFireIncidents: This function retrieves all active fire incidents from the database and returns them as a response.
updateFireIncidentStatus: This function updates the status of an existing fire incident in the database.
The function retrieves the incident from the database using the ID provided in the request. If the incident does not exist, the function returns an error.
Otherwise, the function updates the incident's status with the new value provided in the request and saves the updated incident to the database.
assignDronesToFires: This function automatically assigns drones to detected fires.
The function retrieves all active fire incidents from the database and all available drones from the database. For each fire incident, the function finds the nearest drone using the findNearestDrone function.
If a drone is available, the function assigns the drone to the fire incident using the assignDroneToFire function.
calculateFireIntensity: This function calculates the intensity of the fire based on various parameters.
The function uses a mathematical formula to calculate the fire intensity based on temperature, humidity, and wind speed.
The function returns the estimated fire intensity.*/
