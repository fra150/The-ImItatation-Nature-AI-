const Sensor = require('../models/sensor');
const logger = require('../utils/logger');
const { isFloat } = require('validator');
const { trainSupervisedClassifier,} = require('../services/classificationService/supervisedClassification');
const {trainUnsupervisedClusterer,} = require('../services/classificationService/unsupervisedClassification');
const { createCompositeImage } = require('../services/classificationService/dataPreparation');
const { evaluateAccuracy } = require('../services/classificationService/accuracyEvaluation');

const SENSOR_TYPES = [
  'thermal',
  'smoke',
  'gas',
  'lidar',
  'motion',
  'light',
  'proximity',
  'vibration',
  'position',
  'biometric',
  'level',
  'seismic',
  'magnetic',
];
const SENSOR_STATUSES = ['active', 'inactive', 'error'];

// AreaId arriva come "AreaId" (model Sequelize) o "areaId" (form): normalizza.
const parseAreaId = (value) => {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'number' && !(typeof value === 'string' && /^\d+$/.test(value))) {
    return NaN;
  }
  const parsed = Number(value);
  return Number.isInteger(parsed) && parsed > 0 && parsed <= 2147483647 ? parsed : NaN;
};

const sensorTextFields = [
  'name', 'manufacturer', 'model', 'serialNumber',
  'firmwareVersion', 'hardwareVersion', 'softwareVersion', 'description',
];
const nullableSensorTextFields = new Set(sensorTextFields.filter(field => field !== 'name'));
const sensorFields = [...sensorTextFields, 'type', 'status', 'location'];

function validCoordinate(value, limit) {
  return ['number', 'string'].includes(typeof value) &&
    isFloat(String(value), { min: -limit, max: limit }) && Number.isFinite(Number(value));
}

function validateSensorFields(body, { allowNullOptional = false } = {}) {
  if (!sensorFields.some(field => body[field] !== undefined) &&
      body.AreaId === undefined && body.areaId === undefined) {
    return 'No sensor fields provided';
  }
  if (body.type !== undefined && !SENSOR_TYPES.includes(body.type)) {
    return `type must be one of: ${SENSOR_TYPES.join(', ')}`;
  }
  if (body.status !== undefined && !SENSOR_STATUSES.includes(body.status)) {
    return `status must be one of: ${SENSOR_STATUSES.join(', ')}`;
  }
  for (const field of sensorTextFields) {
    const value = body[field];
    if (value === undefined) continue;
    // In modifica i campi testuali opzionali possono essere svuotati con null
    // o "": vengono normalizzati a null. Spazi soli restano input non valido.
    if (value === null || (value === '' && allowNullOptional)) {
      if (allowNullOptional && nullableSensorTextFields.has(field)) {
        body[field] = null;
        continue;
      }
      return 'Invalid sensor field: ' + field;
    }
    if (typeof value !== 'string' || !value.trim() || (field !== 'description' && value.length > 255)) {
      return 'Invalid sensor field: ' + field;
    }
  }
  if (body.location !== undefined) {
    const { latitude, longitude } = body.location || {};
    if (!validCoordinate(latitude, 90) || !validCoordinate(longitude, 180)) {
      return 'Provide valid latitude and longitude';
    }
    body.location = { ...body.location, latitude: Number(latitude), longitude: Number(longitude) };
  }
  const area = parseAreaId(body.AreaId !== undefined ? body.AreaId : body.areaId);
  if (Number.isNaN(area)) return 'AreaId must be a positive integer or null';
  if (body.AreaId !== undefined && body.areaId !== undefined && area !== parseAreaId(body.areaId)) {
    return 'AreaId and areaId must agree';
  }
  return null;
}

// Function to classify a fire event (These examples can be modified as needed)
const classifysensorController = async (req, res) => {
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
const clustersensorController = async (req, res) => {
  const { startDate, endDate, region } = req.body;
  const { image } = createCompositeImage(startDate, endDate);

  const clusteredImage = await trainUnsupervisedClusterer(image, region);

  res.json(clusteredImage);
};

// Function to get sensors by type
const getSensorsByType = async (req, res) => {
  const { type } = req.params;
  if (!SENSOR_TYPES.includes(type)) return res.status(400).json({ error: 'Invalid sensor type' });
  try {
    const sensors = await Sensor.findAll({ where: { type } });
    res.json({
      message: `Sensors of type ${type} retrieved successfully`,
      sensors,
    });
  } catch (error) {
    logger.error('Error fetching sensors:', error);
    res.status(500).json({ error: 'Failed to fetch sensors' });
  }
};

/**
 * Function to retrieve all sensors
 * @param {Object} req - Request object
 * @param {Object} res - Response object
 * @returns {Array} sensors - Array of sensors
 */
const getAllSensors = async (req, res) => {
  try {
    const sensors = await Sensor.findAll();
    res.json({ message: 'Sensors retrieved successfully', sensors });
  } catch (error) {
    logger.error('Error fetching sensors:', error);
    res.status(500).json({ error: 'Failed to fetch sensors' });
  }
};

/**
 * Create a new sensor
 * @param {Object} req - Request object
 * @param {Object} res - Response object
 * @returns {Object} Sensor
 */
const createSensor = async (req, res) => {

  const error = validateSensorFields(req.body);
  if (error) return res.status(400).json({ error });

  const {
    type,
    name,
    description,
    manufacturer,
    model,
    serialNumber,
    firmwareVersion,
    hardwareVersion,
    location,
    status,
    softwareVersion,
    AreaId,
    areaId,
  } = req.body;

  try {
    const sensor = await Sensor.create({
      type,
      name,
      description,
      manufacturer,
      model,
      serialNumber,
      firmwareVersion,
      hardwareVersion,
      location,
      status,
      softwareVersion,
      AreaId: parseAreaId(AreaId !== undefined ? AreaId : areaId),
    });
    res.status(201).json({ message: 'Sensor created successfully', sensor });
  } catch (error) {
    if (error.name === 'SequelizeForeignKeyConstraintError') {
      return res.status(400).json({ error: 'Area not found' });
    }
    logger.error('Error creating sensor:', error);
    res.status(500).json({ error: 'Failed to create sensor' });
  }
};

/**
 * Update an existing sensor
 * @param {Object} req - Request object
 * @param {Object} res - Response object
 * @returns {Object} Sensor
 */
const updateSensor = async (req, res) => {
  try {
    const { id } = req.params;
    const body = req.body || {};
    const sensor = await Sensor.findByPk(id);
    if (!sensor) {
      return res.status(404).json({ error: 'Sensor not found' });
    }

    const error = validateSensorFields(body, { allowNullOptional: true });
    if (error) return res.status(400).json({ error });

    // Whitelist: niente aggiornamenti arbitrari dal body.
    for (const field of sensorFields) {
      if (body[field] !== undefined) sensor[field] = body[field];
    }
    if (body.AreaId !== undefined || body.areaId !== undefined) {
      sensor.AreaId = parseAreaId(body.AreaId !== undefined ? body.AreaId : body.areaId);
    }

    await sensor.save();
    res.json({ message: 'Sensor updated successfully', sensor });
  } catch (error) {
    if (error.name === 'SequelizeForeignKeyConstraintError') {
      return res.status(400).json({ error: 'Area not found' });
    }
    logger.error('Error updating sensor:', error);
    res.status(500).json({ error: 'Failed to update sensor' });
  }
};

/**
 * Delete an existing sensor
 * @param {Object} req - Request object
 * @param {Object} res - Response object
 * @returns {void}
 */
const deleteSensor = async (req, res) => {
  try {
    const { id } = req.params;
    const sensor = await Sensor.findByPk(id);
    if (!sensor) {
      return res.status(404).json({ error: 'Sensor not found' });
    }
    await sensor.destroy();
    res.status(204).json({ message: 'Sensor deleted successfully' });
  } catch (error) {
    logger.error('Error deleting sensor:', error);
    res.status(500).json({ error: 'Failed to delete sensor' });
  }
};

/* Additional functions to consider:
1. Add a function to insert a sensor using GPS
2. Analyze the sensor and its status using AI (Gemini)
3. Enable communication between sensors using IoT (MQTT) */

module.exports = {
  getAllSensors,
  createSensor,
  updateSensor,
  deleteSensor,
  getSensorsByType,
  classifysensorController,
  clustersensorController,
};

/* That's a great explanation of your code! You've created a module to handle CRUD operations on sensors, which is a common task in many applications. Here's a summary of what you've done:
1. You've imported the `Sensor` module, which represents the sensor model in your database.
2. You've imported the `logger` module to log any errors that may occur.
3. You've imported the `express-validator` module to validate sensor data.
4. You've created a `getSensorsByType` function that retrieves sensors from the database based on the specified type.
5. You've created a `getAllSensors` function that retrieves all sensors from the database.
6. You've created a `createSensor` function that creates a new sensor in the database. Before creating the sensor, the sensor data is validated using `express-validator`.
7. You've created an `updateSensor` function that updates an existing sensor in the database. Again, the sensor data is validated before being updated.
8. You've created a `deleteSensor` function that deletes an existing sensor from the database.
These functions can be used as route handlers in an Express application to handle HTTP requests related to sensors. For example, the `getAllSensors` function can be used to handle GET requests to the `/sensors` endpoint to retrieve all sensors from the database.*/
 