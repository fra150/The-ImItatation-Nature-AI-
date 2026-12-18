const express = require('express');
const router = express.Router();
const fireEventController = require('../controllers/fireEventController');

router.get('/', fireEventController.getAllFireEvents);
// Export CSV pubblico come le altre letture. Registrato prima delle route
// parametriche per evitare che un futuro '/:id' possa intercettare 'export.csv'.
router.get('/export.csv', fireEventController.getFireEventsCsv);
router.post('/', fireEventController.createFireEvent);
// Rilevamento incendio -> crea FireEvent + dispatch del drone più vicino.
// È una MUTAZIONE: protetta da JWT a livello di app (protectMutations).
router.post('/detect', fireEventController.detectAndDispatch);
// Stima propagazione (locale, gratuita, GET pubblico come le altre letture).
router.get('/:id/spread', fireEventController.getFireSpreadEstimate);
// Briefing AI (Gemini, costo esterno): MUTAZIONE protetta da JWT.
router.post('/:id/briefing', fireEventController.getFireBriefing);
router.put('/:id', fireEventController.updateFireEvent);
router.delete('/:id', fireEventController.deleteFireEvent);
module.exports = router;
