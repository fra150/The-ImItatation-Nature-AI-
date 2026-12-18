const FireEvent = require('../models/fireEvents');
const incidentService = require('../services/incidentService');
const logger = require('../utils/logger');
const { analyzeData } = require('../services/geminiService');
const fireWorkflow = require('../services/fireWorkflowService');
const fireSpreadService = require('../services/fireSpreadService');
const fireBriefingService = require('../services/fireBriefingService');
const auditService = require('../services/auditService');
const { trainSupervisedClassifier,} = require('../services/classificationService/supervisedClassification');
const {trainUnsupervisedClusterer,} = require('../services/classificationService/unsupervisedClassification');
const { createCompositeImage } = require('../services/classificationService/dataPreparation');
const { evaluateAccuracy } = require('../services/classificationService/accuracyEvaluation');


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
  } catch {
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

function handleFireError(error, res, next) {
  if (error.statusCode === 400) return res.status(400).json({ error: error.message });
  return next(error);
}

// Inserimento manuale senza assegnazione automatica. Supporta anche i nomi
// storici "sensorId" e "date" del vecchio form.
const createFireEvent = async (req, res, next) => {
  const body = req.body || {};
  try {
    const fireEvent = await fireWorkflow.createFireEvent({
      ...body,
      detectedBySensorId: body.detectedBySensorId ?? body.sensorId,
      startTime: body.startTime ?? body.date,
    }, body.status);
    return res.status(201).json({ message: 'Fire event created successfully', fireEvent });
  } catch (error) {
    return handleFireError(error, res, next);
  }
};

const updateFireEvent = async (req, res, next) => {
  try {
    const fireEvent = await incidentService.updateIncident(req.params.id, req.body || {});
    if (!fireEvent) return res.status(404).json({ error: 'Fire event not found' });
    return res.json({ message: 'Fire event updated successfully', fireEvent });
  } catch (error) {
    return handleFireError(error, res, next);
  }
};

const deleteFireEvent = async (req, res, next) => {
  try {
    const id = fireWorkflow.parseId(req.params.id);
    const fire = id && await fireWorkflow.updateFireRecord(id, {}, { remove: true });
    if (!fire) return res.status(404).json({ error: 'Fire event not found' });
    return res.json({ message: 'Fire event deleted successfully' });
  } catch (error) {
    return handleFireError(error, res, next);
  }
};

const getActiveFireIncidents = async (req, res, next) => {
  try {
    const activeFires = await FireEvent.findAll({ where: { status: fireWorkflow.ACTIVE_FIRE_STATUSES } });
    res.status(200).json(activeFires);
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
const detectAndDispatch = async (req, res, next) => {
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
    return handleFireError(error, res, next);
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
  addFireEvent: createFireEvent,
  getActiveFireIncidents,
  updateFireIncidentStatus: updateFireEvent,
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
