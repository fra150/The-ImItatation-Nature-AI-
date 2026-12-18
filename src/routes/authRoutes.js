const express = require('express');
const router = express.Router();
const { body } = require('express-validator');
const { validate } = require('../middleware/validator');
const authController = require('../controllers/authController');
const csrf = require('../middleware/csrf');
const accountValidation = require('../middleware/accountValidation');
const { readRefreshToken } = require('../utils/authCookie');

// Allineato al TTL del refresh token (default 7 giorni): il cookie CSRF deve
// vivere quanto la sessione che protegge, non oltre.
const CSRF_COOKIE_MAX_AGE_MS =
  Number(process.env.REFRESH_TOKEN_TTL_DAYS || 7) * 24 * 60 * 60 * 1000;

const registerValidations = accountValidation({ roles: ['viewer'] });

const loginValidations = [
  body('username').isString().bail().notEmpty().withMessage('Username is required'),
  body('password').hide().isString().bail().notEmpty().withMessage('Password is required'),
];

// Il refresh token può arrivare dal cookie HttpOnly (preferito) oppure dal
// body (client legacy/API). Se manca in entrambi → 400.
const refreshValidations = [
  body('refreshToken').hide().custom((_, { req }) => {
    const token = readRefreshToken(req);
    return typeof token === 'string' && token.length > 0;
  }).withMessage('refreshToken is required'),
];

// Emette (o rinnova) il token CSRF double-submit. Il frontend lo chiama se
// il cookie csrf_token è assente (es. dopo riavvio del browser con refresh
// cookie ancora valido) prima di una mutazione cookie-authenticated.
router.get('/csrf', (req, res) => {
  const csrfToken = csrf.issueCsrfToken(res, CSRF_COOKIE_MAX_AGE_MS);
  res.set('Cache-Control', 'no-store');
  res.json({ csrfToken });
});

router.post('/register', validate(registerValidations), authController.register);
router.post('/login', validate(loginValidations), authController.login);
router.post('/refresh', validate(refreshValidations), authController.refresh);
router.post('/logout', authController.logout);

module.exports = router;
