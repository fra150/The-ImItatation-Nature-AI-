const { body } = require('express-validator');
const { ROLES } = require('../utils/accessClaims');

// La registrazione pubblica e le modifiche amministrative devono usare
// gli stessi criteri. I login esistenti non vengono limitati retroattivamente.
function accountValidation({ partial = false, roles = ROLES } = {}) {
  const field = name => partial ? body(name).optional() : body(name);
  return [
    field('username').isString().bail()
      .isLength({ min: 3, max: 20 }).withMessage('Username must be between 3 and 20 characters')
      .matches(/^[a-zA-Z0-9_]+$/).withMessage('Username can only contain letters, numbers, and underscores'),
    field('password').hide().isString().bail()
      .isLength({ min: 8 }).withMessage('Password must be at least 8 characters')
      .custom(value => Buffer.byteLength(value, 'utf8') <= 72)
      .withMessage('Password must not exceed 72 bytes in UTF-8'),
    body('role').optional().isString().bail().isIn(roles).withMessage('Invalid role'),
  ];
}

module.exports = accountValidation;
