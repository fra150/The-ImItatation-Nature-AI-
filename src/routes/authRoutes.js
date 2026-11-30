const express = require('express');
const router = express.Router();
const { body } = require('express-validator');
const { validate } = require('../middleware/validator');
const authController = require('../controllers/authController');
const { cookieName } = require('../utils/authCookie');

const registerValidations = [
  body('username')
    .notEmpty()
    .withMessage('Username is required')
    .isLength({ min: 3, max: 20 })
    .withMessage('Username must be between 3 and 20 characters')
    .matches(/^[a-zA-Z0-9_]+$/)
    .withMessage('Username can only contain letters, numbers, and underscores'),
  body('password')
    .notEmpty()
    .withMessage('Password is required')
    .isLength({ min: 8 })
    .withMessage('Password must be at least 8 characters'),
  body('role').optional().isIn(['viewer']).withMessage('Invalid role'),
];

const loginValidations = [
  body('username').notEmpty().withMessage('Username is required'),
  body('password').notEmpty().withMessage('Password is required'),
];

// Il refresh token può arrivare dal cookie HttpOnly (preferito) oppure dal
// body (client legacy/API). Se manca in entrambi → 400.
const refreshValidations = [
  body('refreshToken').custom((value, { req }) => {
    if (value) return true;
    if (req.cookies && req.cookies[cookieName()]) return true;
    throw new Error('refreshToken is required');
  }),
];

router.post('/register', validate(registerValidations), authController.register);
router.post('/login', validate(loginValidations), authController.login);
router.post('/refresh', validate(refreshValidations), authController.refresh);
router.post('/logout', authController.logout);

module.exports = router;
