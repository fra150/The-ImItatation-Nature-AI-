const { validationResult, matchedData, body, param } = require('express-validator');

/**
 * Middleware function for validating request data.
 *
 * @param {Array<Function>} validations - An array of express-validator validation functions.
 * @returns {Function} - A middleware function that executes the validations and handles errors.
 */
const validate = (validations) => {
  return async (req, res, next) => {
    // Run all the validations defined in the array.
    for (const validation of validations) {
      await validation.run(req);
    }
    // Get the validation results.
    const errors = validationResult(req);
    // If there are no errors, proceed to the next middleware.
    if (errors.isEmpty()) {
      return next();
    }
    // If there are errors, return a 400 error with the list of errors.
    res.status(400).json({ errors: errors.array() });
  };
};

const validateId = validate([param('id').matches(/^\d+$/).bail().isInt({ min: 1, max: 2147483647 }).toInt()]);

// Per il CRUD delle osservazioni l'inserimento richiede tutti i campi
// obbligatori, mentre PUT consente di aggiornare un singolo valore.
const observationField = name => body(name).if((value, { req }) =>
  req.method === 'POST' || value !== undefined);

function validatedBody(req, res, next) {
  const data = matchedData(req, { locations: ['body'] });
  const values = Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined));
  if (!Object.keys(values).length) return res.status(400).json({ error: 'No recognized fields provided' });
  req.validatedBody = values;
  next();
}

module.exports = { validate, validateId, observationField, validatedBody };
