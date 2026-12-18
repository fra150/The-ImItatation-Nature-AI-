// Import the necessary services
const weatherService = require('../services/weatherService');
const logger = require('../utils/logger');
const { WeatherData } = require('../models/weatherData');
const {trainSupervisedClassifier,} = require('../services/classificationService/supervisedClassification');
const {trainUnsupervisedClusterer,} = require('../services/classificationService/unsupervisedClassification');
const { createCompositeImage } = require('../services/classificationService/dataPreparation');
const { evaluateAccuracy } = require('../services/classificationService/accuracyEvaluation');


// Function to classify a fire event (These examples can be modified as needed)
const classifyweatherService = async (req, res) => {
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
const clusterweatherService = async (req, res) => {
  const { startDate, endDate, region } = req.body;
  const { image } = createCompositeImage(startDate, endDate);

  const clusteredImage = await trainUnsupervisedClusterer(image, region);

  res.json(clusteredImage);
};
// Controller to get weather data
const getWeatherData = async (req, res) => {
  try {
    const { startDate, endDate } = req.query;
    const data = await weatherService.getERA5Data(startDate, endDate);
    res.status(200).json(data);
  } catch (error) {
    res.status(500).json({ message: 'Error getting weather data', error });
  }
};

// Handler legacy non montati. La visualizzazione ERA5 usa la thumbnail
// esistente. Per GOES manca una sorgente di immagini configurata.
const visualizeWeatherData = (req, res) => getEra5Thumbnail(req, res);
const getWeatherDataGoes = async (_req, res) =>
  res.status(501).json({ error: 'GOES RGB visualization is not implemented' });

// Controller function to get wind speed data
const getWindSpeedData = async (req, res) => {
  try {
    const data = await weatherService.getWindSpeedData();
    res.json(data);
  } catch (error) {
    const code = /not configured/i.test(error.message) ? 503 : 500;
    res.status(code).json({ error: 'Error retrieving wind speed data' });
  }
};

// ---------------------------------------------------------------------------
// CRUD su WeatherData (DB-backed, NON richiede Earth Engine). Questa è la
// superficie "core" di /api/weather: salva e legge osservazioni meteo nel DB.
// Gli endpoint Earth Engine (ERA5/GOES/classify/cluster) restano differiti
// in attesa di integrazione. Le thumbnail sono gestite separatamente.
// ---------------------------------------------------------------------------
function weatherWriteError(res, error) {
  if (error.name === 'SequelizeForeignKeyConstraintError') {
    return res.status(400).json({ error: 'Area not found' });
  }
  logger.error('Error writing weather data: ' + error.name);
  return res.status(500).json({ error: 'Failed to save weather data' });
}

const createWeatherData = async (req, res) => {
  try {
    const created = await WeatherData.create(req.validatedBody);
    res.status(201).json(created);
  } catch (error) {
    weatherWriteError(res, error);
  }
};

const getAllWeatherData = async (_req, res) => {
  try {
    const rows = await WeatherData.findAll();
    res.json(rows);
  } catch (error) {
    logger.error(`Error fetching weather data: ${error.message}`);
    res.status(500).json({ error: 'Failed to fetch weather data' });
  }
};

const getWeatherDataById = async (req, res) => {
  try {
    const row = await WeatherData.findByPk(req.params.id);
    if (!row) return res.status(404).json({ error: 'Weather data not found' });
    res.json(row);
  } catch (error) {
    logger.error(`Error fetching weather data: ${error.message}`);
    res.status(500).json({ error: 'Failed to fetch weather data' });
  }
};

const updateWeatherData = async (req, res) => {
  try {
    const row = await WeatherData.findByPk(req.params.id);
    if (!row) return res.status(404).json({ error: 'Weather data not found' });
    await row.update(req.validatedBody);
    res.json(row);
  } catch (error) {
    weatherWriteError(res, error);
  }
};

const deleteWeatherData = async (req, res) => {
  try {
    const row = await WeatherData.findByPk(req.params.id);
    if (!row) return res.status(404).json({ error: 'Weather data not found' });
    await row.destroy();
    res.json({ message: 'Weather data deleted' });
  } catch {
    res.status(500).json({ error: 'Failed to delete weather data' });
  }
};

// Endpoint Earth Engine REALE: thumbnail della temperatura media ERA5.
// Degrada a 503 se EE non è configurato. Query opzionali: startDate, endDate,
// bbox (es. ?bbox=-10,35,30,60).
const getEra5Thumbnail = async (req, res) => {
  try {
    const data = await weatherService.getEra5TemperatureThumbnail(
      req.query.startDate,
      req.query.endDate,
      req.query.bbox ? req.query.bbox.split(',').map(Number) : undefined,
    );
    res.json(data);
  } catch (error) {
    const code = /not configured/i.test(error.message) ? 503 : 500;
    logger.error(`Error fetching ERA5 thumbnail: ${error.message}`);
    res.status(code).json({ error: 'Weather Earth Engine error', detail: error.message });
  }
};

// Endpoint Earth Engine REALE: thumbnail della velocità del vento (NOAA/NWS RTMA).
const getWindThumbnail = async (req, res) => {
  try {
    const data = await weatherService.getWindSpeedThumbnail(
      req.query.startDate,
      req.query.endDate,
      req.query.bbox ? req.query.bbox.split(',').map(Number) : undefined,
    );
    res.json(data);
  } catch (error) {
    const code = /not configured/i.test(error.message) ? 503 : 500;
    logger.error(`Error fetching wind thumbnail: ${error.message}`);
    res.status(code).json({ error: 'Weather Earth Engine error', detail: error.message });
  }
};

// Exporting the controllers for use in other modules
module.exports = {
  // DB-backed CRUD (core, nessuna dipendenza Earth Engine)
  createWeatherData,
  getAllWeatherData,
  getWeatherDataById,
  updateWeatherData,
  deleteWeatherData,
  // Earth Engine (reali)
  getEra5Thumbnail, // temperatura ERA5
  getWindThumbnail, // velocità vento RTMA
  // Earth Engine (ancora da cablare/sistemare)
  getWeatherData,
  visualizeWeatherData,
  getWeatherDataGoes,
  getWindSpeedData,
  classifyweatherService,
  clusterweatherService,
};
