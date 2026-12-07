'use strict';

// HTTPS obbligatorio lato applicazione.
//
// TLS resta dell'infrastruttura (nginx/Traefik/cloud LB): questo middleware
// non termina TLS, ma rifiuta il traffico in chiaro quando il deployment
// dichiara che solo HTTPS è accettabile. Senza, un cookie `Secure` non viene
// mai inviato e un attaccante sulla rete può intercettare login e token.
//
// Attivazione esplicita con FORCE_HTTPS=true (consigliato in staging e
// produzione, vedi docs/SECURITY.md). Non è automatico su NODE_ENV=production
// perché un proxy mal configurato senza TRUST_PROXY causerebbe redirect loop:
// il flag rende la scelta intenzionale e verificabile.
//
// Dietro reverse proxy: impostare TRUST_PROXY (1 o numero di hop) così
// `req.secure` riflette `X-Forwarded-Proto`. Fidarsi dell'header senza proxy
// vorrebbe dire permettere a chiunque di falsificarlo.

const REDIRECT_STATUS = 308; // preserva metodo e body; i browser lo seguono

function httpsForced(env = process.env) {
  return String(env.FORCE_HTTPS || '').trim().toLowerCase() === 'true';
}

function skipHealthProbes(env = process.env) {
  // I probe di Kubernetes/Compose arrivano spesso in HTTP sul pod: un 308 li
  // farebbe fallire. Di default /health* resta in chiaro (nessun dato
  // sensibile, nessuna mutazione); HTTPS_REDIRECT_INCLUDE_HEALTH=true include
  // anche i probe nel redirect.
  return String(env.HTTPS_REDIRECT_INCLUDE_HEALTH || '').trim().toLowerCase() !== 'true';
}

function isHealthPath(path) {
  return path === '/health' || path.startsWith('/health/');
}

function firstHeaderValue(value) {
  if (typeof value !== 'string') return '';
  return value.split(',')[0].trim().toLowerCase();
}

/**
 * Redirect 308 http→https quando FORCE_HTTPS=true.
 * Considera sicura la richiesta se `req.secure` è true (TLS diretto oppure
 * X-Forwarded-Proto=https con TRUST_PROXY configurato).
 */
function buildHttpsRedirect(env = process.env) {
  return function httpsRedirect(req, res, next) {
    if (!httpsForced(env)) return next();
    if (req.secure) return next();

    // Rete di sicurezza per proxy che inoltrano l'header ma non sono elencati
    // in TRUST_PROXY: accettiamo esplicitamente solo "https", mai "http".
    const forwardedProto = firstHeaderValue(req.headers['x-forwarded-proto']);
    if (forwardedProto === 'https') return next();

    if (skipHealthProbes(env) && isHealthPath(req.path)) return next();

    const host = req.get('host');
    if (!host) {
      return res.status(400).json({ message: 'Host header required' });
    }

    const target = `https://${host}${req.originalUrl || req.url}`;
    return res.redirect(REDIRECT_STATUS, target);
  };
}

module.exports = {
  buildHttpsRedirect,
  httpsForced,
};
