// Weather data API — superficie "core" DB-backed (NON richiede Earth Engine):
// salva e consulta osservazioni meteo nel model WeatherData.
// Gli endpoint Earth Engine (ERA5, GOES, classify/cluster) restano differiti:
// dipendono da una sessione EE e da globali del Code Editor (Map.*). I relativi
// handler restano esportati dal controller per quando si riattiverà l'EE.
const express = require('express');
const { body } = require('express-validator');
const { isFloat } = require('validator');
const router = express.Router();
const { validate, validateId, observationField, validatedBody } = require('../middleware/validator');
const weatherDataController = require('../controllers/weatherDataController');

const measurements = [
  'mean_2m_air_temperature', 'total_precipitation', 'dewpoint_2m_temperature',
  'mean_sea_level_pressure', 'surface_pressure', 'u_component_of_wind_10m', 'v_component_of_wind_10m',
];

const weatherInput = validate([
  observationField('areaId').custom(value => ['number', 'string'].includes(typeof value))
    .bail().isInt({ min: 1, max: 2147483647 }).toInt(),
  observationField('date').isString().bail()
    .matches(/^\d{4}-\d{2}-\d{2}(?:$|[T ])/).withMessage('Invalid date')
    .bail().isISO8601({ strict: true }).bail().toDate().notEmpty(),
  ...measurements.map(name => body(name).optional().custom(value =>
    value === null || (['number', 'string'].includes(typeof value) && isFloat(String(value)) &&
      Number.isFinite(Math.fround(Number(value)))),
  ).bail().customSanitizer(value => value === null ? null : Number(value))),
]);

router.post('/', weatherInput, validatedBody, weatherDataController.createWeatherData);
router.get('/', weatherDataController.getAllWeatherData);
// Endpoint Earth Engine reali (thumbnail) — PRIMA di /:id
router.get('/era5', weatherDataController.getEra5Thumbnail);
router.get('/wind', weatherDataController.getWindThumbnail);
router.get('/:id', validateId, weatherDataController.getWeatherDataById);
router.put('/:id', validateId, weatherInput, validatedBody, weatherDataController.updateWeatherData);
router.delete('/:id', validateId, weatherDataController.deleteWeatherData);

module.exports = router;
