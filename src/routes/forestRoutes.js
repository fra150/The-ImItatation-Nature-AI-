// Forest data API — superficie "core" DB-backed (NON richiede Earth Engine):
// CRUD sui record di forest-change nel model ForestData. Gli endpoint Earth
// Engine / chart restano differiti (501): richiedono una sessione EE e
// chartjs-node-canvas (dipendenza nativa non installata). Montato su '/api'.
const express = require('express');
const router = express.Router();
const { validate, validateId, observationField, validatedBody } = require('../middleware/validator');
const forestController = require('../controllers/forestController');

// --- CRUD DB-backed (forest data) ---
const integer = (name, min = 0, max = 2147483647) => observationField(name)
  .custom(value => ['number', 'string'].includes(typeof value)).bail().isInt({ min, max }).toInt();
const flag = name => observationField(name)
  .custom(value => ['boolean', 'string', 'number'].includes(typeof value)).bail().isBoolean().toBoolean();
const forestInput = validate([
  integer('treeCover2000', 0, 100), flag('loss'), flag('gain'), integer('lossYear'), integer('dataMask'),
  ...['firstB30', 'firstB40', 'firstB50', 'firstB70', 'lastB30', 'lastB40', 'lastB50', 'lastB70']
    .map(name => integer(name)),
]);

router.post('/data', forestInput, validatedBody, forestController.insertForestData);
router.get('/data', forestController.getAllForestData);
router.get('/data/:id', validateId, forestController.getForestDataById);
router.put('/data/:id', validateId, forestInput, validatedBody, forestController.updateForestData);
router.delete('/data/:id', validateId, forestController.deleteForestData);

// --- Endpoint Earth Engine differiti (501 informativo) ---
const eeDeferred = (req, res) =>
  res.status(501).json({
    error: 'Not Implemented',
    feature: 'forest',
    message:
      'Forest Earth Engine endpoints are deferred (require an EE session and chartjs-node-canvas).',
  });
// Forest change: thumbnail REALE dal dataset Hansen (Earth Engine).
// 503 se EE non è configurato (manca la chiave service account).
router.get('/forestChange', forestController.getForestData);
// Ancora differiti (501): il chart richiede chartjs-node-canvas, la visualize i Map.*
router.get('/chart/forestChange', eeDeferred);
router.get('/visualizeForestChange', eeDeferred);

module.exports = router;
