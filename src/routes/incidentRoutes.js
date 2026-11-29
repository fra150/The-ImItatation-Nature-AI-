// src/routes/incidentRoutes.js
//
// Router "puro": nessuna auth qui. L'orchestratore lo monta su /api/incidents
// con JWT su tutte le richieste e RBAC admin/operator sulle mutazioni.
const express = require('express');
const incidentController = require('../controllers/incidentController');

const router = express.Router();

router.get('/', incidentController.listIncidents);
router.get('/:id', incidentController.getIncident);
router.patch('/:id', incidentController.updateIncident);
router.post('/:id/dispatch', incidentController.dispatchIncident);

module.exports = router;
