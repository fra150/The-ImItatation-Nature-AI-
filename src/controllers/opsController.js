const opsService = require('../services/opsService');

// GET /api/ops/summary — KPI aggregati + alert per la console operativa.
const getSummary = async (req, res, next) => {
  try {
    const summary = await opsService.getSummary();
    res.status(200).json(summary);
  } catch (error) {
    next(error);
  }
};

module.exports = { getSummary };
