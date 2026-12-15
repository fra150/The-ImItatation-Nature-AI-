const express = require('express');
const router = express.Router();
const opsController = require('../controllers/opsController');

// Il JWT è applicato al mount (/api/ops) in src/app.js: tutte le API ops,
// comprese le GET, richiedono autenticazione.
router.get('/summary', opsController.getSummary);
router.use('/devices', require('./deviceRoutes'));

module.exports = router;
