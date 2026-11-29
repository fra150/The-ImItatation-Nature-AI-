const rateLimit = require('express-rate-limit');
const logger = require('../utils/logger');

const isTest = () => process.env.NODE_ENV === 'test';

// Limite globale generoso: la console /ops carica molte GET per pagina
// (summary, incidenti, flotta, aree, missioni). 100/15min blocca un turno
// operativo reale; 2000 lascia margine senza aprire a flood incontrollato.
const limiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 2000,
  standardHeaders: true,
  legacyHeaders: false,
  skip: isTest,
  handler: (req, res) => {
    logger.warn(`Rate limit exceeded from IP address: ${req.ip}`);
    res.set('Retry-After', '60').status(429).json({ message: 'Too many requests. Please try again later.' });
  },
});

// Limite severo sulle rotte di autenticazione: protegge login/refresh/register
// dal brute force senza penalizzare le letture operative.
const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 50,
  standardHeaders: true,
  legacyHeaders: false,
  skip: isTest,
  skipSuccessfulRequests: true, // contano solo i tentativi falliti (brute force)
  handler: (req, res) => {
    logger.warn(`Auth rate limit exceeded from IP address: ${req.ip}`);
    res.set('Retry-After', '900').status(429).json({ message: 'Too many authentication attempts. Please try again later.' });
  },
});

module.exports = limiter;
module.exports.authLimiter = authLimiter;
