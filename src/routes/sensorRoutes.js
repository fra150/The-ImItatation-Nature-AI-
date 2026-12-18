const express = require('express');
const { body } = require('express-validator');
const router = express.Router();
const sensorController = require('../controllers/sensorController');
const { validate, validateId } = require('../middleware/validator');

// Crea un nuovo sensore (con validazione dell'input)
router.post(
  '/',
  validate([
    body('name').notEmpty().withMessage('Name is required'),
    body('type').notEmpty().withMessage('Type is required'),
    body('location').notEmpty().withMessage('Location is required'),
    body('status').notEmpty().withMessage('Status is required'),
    body('softwareVersion').notEmpty().withMessage('Software version is required'),
    body('firmwareVersion').notEmpty().withMessage('Firmware version is required'),
    body('hardwareVersion').notEmpty().withMessage('Hardware version is required'),
    body('manufacturer').notEmpty().withMessage('Manufacturer is required'),
    body('model').notEmpty().withMessage('Model is required'),
    body('serialNumber').notEmpty().withMessage('Serial number is required'),
    body('description').notEmpty().withMessage('Description is required'),
  ]),
  sensorController.createSensor,
);

router.get('/', sensorController.getAllSensors);
router.get('/:type', sensorController.getSensorsByType); // Recupera i sensori per tipo
router.put('/:id', validateId, sensorController.updateSensor);
router.delete('/:id', validateId, sensorController.deleteSensor);

module.exports = router;
