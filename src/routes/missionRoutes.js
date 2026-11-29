// src/routes/missionRoutes.js
//
// API missioni della console ops. Il mount in src/app.js aggiunge auth JWT su
// tutte le rotte (anche le GET) e il controllo admin/operator sulle mutazioni.
const express = require('express');
const router = express.Router();
const missionController = require('../controllers/missionController');

router.get('/', missionController.listMissions);
router.post('/', missionController.createMission);

router.get('/:id', missionController.getMission);
router.patch('/:id', missionController.updateMission);
router.post('/:id/dispatch', missionController.dispatchMission);

module.exports = router;
