const { writeTransaction } = require('../config/database');
const Area = require('../models/area');
const Sensor = require('../models/sensor');
const Drone = require('../models/drone');
const Fire = require('../models/fireEvents');
const { body, validationResult } = require('express-validator');
const logger = require('../utils/logger');
const geminiService = require('../services/geminiService');
const {trainSupervisedClassifier,} = require('../services/classificationService/supervisedClassification');
const {trainUnsupervisedClusterer,} = require('../services/classificationService/unsupervisedClassification');
const { createCompositeImage } = require('../services/classificationService/dataPreparation');
const { evaluateAccuracy } = require('../services/classificationService/accuracyEvaluation');

// Function to classify a area (These examples can be modified as needed)
const classifyareaController = async (req, res) => {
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
const clusterareaController = async (req, res) => {
  const { startDate, endDate, region } = req.body;
  const { image } = createCompositeImage(startDate, endDate);

  const clusteredImage = await trainUnsupervisedClusterer(image, region);

  res.json(clusteredImage);
};

// This is an alternative AI-based monitoring option for the Area
const monitorAreaai = async (req, res) => {
  try {
    const { id } = req.params;
    const area = await Area.findByPk(id, {
      include: [{ model: Sensor }, { model: Drone }],
    });
    if (!area) {
      return res.status(404).json({ error: 'Area not found' });
    }
    // Simulate real-time monitoring
    const monitoringData = await simulateMonitoring();
    // Analyze data using the Gemini service
    const analysis = await geminiService.analyzeData(monitoringData);


    res.json({ area, monitoringData, simulated: true, analysis });
  } catch (error) {
    logger.error('Error during area monitoring:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * Middleware for validating area data.
 */
const validateAreaData = [
  body('name')
    .isString().bail().trim()
    .isLength({ min: 1, max: 255 })
    .withMessage('Area name must contain 1 to 255 characters'),
  // The schema has no dimensions column. Never acknowledge a discarded write.
  body('dimensions').not().exists().withMessage('Area dimensions are not supported'),
  body('location')
    .if((value, { req }) => req.method === 'POST' || value !== undefined)
    .isObject().bail()
    .custom(value => {
      if ('latitude' in value || 'longitude' in value) {
        return ['latitude', 'longitude'].every(key => ['string', 'number'].includes(typeof value[key]));
      }
      // Preserve the GeoJSON representation supported by the model.
      return typeof value.type === 'string' && Array.isArray(value.coordinates) && value.coordinates.length > 0;
    })
    .withMessage('Provide latitude and longitude or a GeoJSON geometry'),
  body('location.latitude')
    .isFloat({ min: -90, max: 90 })
    .withMessage('Latitude must be a decimal number between -90 and 90')
    .optional(),
  body('location.longitude')
    .isFloat({ min: -180, max: 180 })
    .withMessage('Longitude must be a decimal number between -180 and 180')
    .optional(),
  body('description').optional().isString().withMessage('Description must be a string'),
  body('riskLevel')
    .optional().isString().bail()
    .isIn(['low', 'medium', 'high'])
    .withMessage('Risk level must be one of: low, medium, high'),
  body('sensorIds').isArray().withMessage('Sensor IDs must be an array').optional(),
  body('sensorIds.*')
    .custom(id => ['number', 'string'].includes(typeof id)).bail()
    .isInt({ min: 1, max: 2147483647 }).toInt(),
];

class MissingSensorError extends Error {}

async function associateSensors(area, ids, transaction) {
  if (ids === undefined) return;
  const uniqueIds = [...new Set(ids)];
  const sensors = await Sensor.findAll({
    where: { id: uniqueIds }, transaction, lock: transaction.LOCK.UPDATE,
    order: [['id', 'ASC']],
  });
  if (sensors.length !== uniqueIds.length) throw new MissingSensorError();
  await area.setSensors(sensors, { transaction });
}

function areaWriteError(error, res) {
  if (error instanceof MissingSensorError) {
    return res.status(400).json({ error: 'One or more sensors do not exist' });
  }
  if (error.name === 'SequelizeUniqueConstraintError') {
    return res.status(409).json({ error: 'An area with this name already exists' });
  }
  logger.error('Error saving area:', error);
  return res.status(500).json({ error: 'Internal server error' });
}

/**
 * Create a new area.
 * @route POST /areas
 * @param {Object} req - The HTTP request.
 * @param {Object} req.body - The request body containing area data.
 * @param {string} req.body.name - The name of the area.
 * @param {Object} req.body.location - The location of the area.
 * @param {number} req.body.location.latitude - The latitude of the area.
 * @param {number} req.body.location.longitude - The longitude of the area.
 * @param {Array} req.body.sensorIds - An array of sensor IDs to associate with the area (optional).
 * @param {Object} res - The HTTP response.
 * @returns {Object} - A JSON object containing the data of the newly created area or an error message.
 */
const createArea = async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ errors: errors.array() });
  }
  try {
    const { name, location, description, riskLevel, sensorIds } = req.body;
    const newArea = await writeTransaction(async transaction => {
      const area = await Area.create({
        name, location, description: description ?? null, riskLevel: riskLevel || 'low',
      }, { transaction });
      await associateSensors(area, sensorIds, transaction);
      return area;
    });
    logger.info(`New area created: ${newArea.name}`);
    res.status(201).json(newArea);
  } catch (error) {
    return areaWriteError(error, res);
  }
};

/**
 * Get all areas.
 */
const getAllAreas = async (req, res) => {
  try {
    const areas = await Area.findAll({
      include: [{ model: Sensor }, { model: Drone }],
    });
    res.json(areas);
  } catch (error) {
    logger.error('Error during area retrieval:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * Get a specific area.
 */
const getArea = async (req, res) => {
  try {
    const { id } = req.params;
    const area = await Area.findByPk(id, {
      include: [{ model: Sensor }, { model: Drone }],
    });
    if (!area) {
      return res.status(404).json({ error: 'Area not found' });
    }
    res.json(area);
  } catch (error) {
    logger.error('Error during area retrieval:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * Update an existing area.
 */
const updateArea = async (req, res) => {
  const errors = validationResult(req);
  if (!errors.isEmpty()) {
    return res.status(400).json({ errors: errors.array() });
  }
  try {
    const { id } = req.params;
    const { name, location, description, riskLevel, sensorIds } = req.body;
    const area = await writeTransaction(async transaction => {
      const current = await Area.findByPk(id, { transaction, lock: transaction.LOCK.UPDATE });
      if (!current) return null;
      await current.update({ name, location, description, riskLevel }, { transaction });
      await associateSensors(current, sensorIds, transaction);
      return current;
    });
    if (!area) return res.status(404).json({ error: 'Area not found' });
    logger.info(`Area updated: ${area.name}`);
    res.json(area);
  } catch (error) {
    return areaWriteError(error, res);
  }
};

/**
 * Delete an area.
 */
const deleteArea = async (req, res) => {
  try {
    const { id } = req.params;
    const area = await Area.findByPk(id);
    if (!area) {
      return res.status(404).json({ error: 'Area not found' });
    }

    await area.destroy();
    logger.info(`Area deleted: ${area.name}`);
    res.status(204).end();
  } catch (error) {
    logger.error('Error during area deletion:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * Monitor an area in real-time.
 */
const monitorArea = async (req, res) => {
  try {
    const { id } = req.params;
    const area = await Area.findByPk(id, {
      include: [{ model: Sensor }, { model: Drone }],
    });

    if (!area) {
      return res.status(404).json({ error: 'Area not found' });
    }

    // Simulate real-time monitoring
    const monitoringData = await simulateMonitoring();

    // Letture simulate e incidenti registrati sono due fonti distinte.
    const activeCount = await Fire.count({
      where: { areaId: area.id, status: ['detected', 'in_progress'] },
    });
    const analysis = { fireDetected: activeCount > 0, activeCount, source: 'database' };


    res.json({ area, monitoringData, simulated: true, analysis });
  } catch (error) {
    logger.error('Error during area monitoring:', error);
    res.status(500).json({ error: 'Internal server error' });
  }
};

/**
 * Simulate monitoring of an area.
 */
const simulateMonitoring = async () => {
  // This is just a simplified simulation. In a real system,
  // this data would come from actual sensors and drones.
  return {
    temperature: Math.random() * 30 + 10, // 10-40°C
    smokeLevel: Math.random() * 100, // 0-100%
    windSpeed: Math.random() * 20, // 0-20 km/h
    humidity: Math.random() * 100, // 0-100%
  };
};

module.exports = {
  validateAreaData, // This was added to validate input data before creating or updating an area.
  createArea,
  getAllAreas,
  getArea,
  updateArea,
  deleteArea,
  monitorArea,
  monitorAreaai,
  classifyareaController,
  clusterareaController,
};
