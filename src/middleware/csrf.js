'use strict';

// Token CSRF double-submit per le richieste autenticate da cookie.
//
// Perché serve: l'access token resta un bearer in `Authorization` (non
// allegato automaticamente dal browser), ma `/auth/refresh` e `/auth/logout`
// usano il cookie HttpOnly `refresh_token`. Un sito terzo può tentare di
// sfruttare quel cookie con una richiesta cross-site; `SameSite=Lax` e
// l'origin guard mitigano già il caso, ma non coprono deployment con
// `SameSite=None` (frontend e API su siti diversi) né attacchi same-site da
// sottodominio compromesso. Il token double-submit chiude il capitolo:
//
//   1. il backend emette un cookie `csrf_token` leggibile da JS (HttpOnly
//      false) e lo restituisce anche nel body di login/refresh/GET /auth/csrf;
//   2. ogni richiesta unsafe che porta il cookie di refresh deve mandare
//      `X-CSRF-Token` identico al cookie `csrf_token` (confronto timing-safe);
//   3. un sito cross-site non può leggere il cookie (CORS) né impostare un
//      header custom senza preflight consentito → la richiesta fallisce 403.
//
// Le richieste senza cookie di refresh (curl, job server-to-server, client
// bearer-only) non sono attaccabili via CSRF e passano: la protezione si
// attiva solo quando esistono credenziali ambientali da sfruttare.

const crypto = require('crypto');

const DEFAULT_COOKIE_NAME = 'csrf_token';
const DEFAULT_HEADER_NAME = 'x-csrf-token';
const VALID_SAME_SITE = ['lax', 'strict', 'none'];
const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
// Login/register non consumano il cookie di sessione e devono restare
// utilizzabili anche con un cookie di refresh ancora presente (re-login o
// cambio account da client API). La "login CSRF" resta un rischio accettato e
// documentato: il login non concede privilegi derivati dalla sessione
// esistente e la sessione precedente viene comunque sostituita.
const CSRF_EXEMPT_PATHS = new Set(['/auth/login', '/auth/register']);

function cookieName(env = process.env) {
  return env.CSRF_COOKIE_NAME || DEFAULT_COOKIE_NAME;
}

function headerName(env = process.env) {
  return String(env.CSRF_HEADER_NAME || DEFAULT_HEADER_NAME).toLowerCase();
}

function refreshCookieName(env = process.env) {
  return env.AUTH_COOKIE_NAME || 'refresh_token';
}

function sameSiteValue(env = process.env) {
  const value = String(env.AUTH_COOKIE_SAMESITE || 'lax').toLowerCase();
  return VALID_SAME_SITE.includes(value) ? value : 'lax';
}

function cookieOptions(env = process.env, maxAgeMs) {
  const sameSite = sameSiteValue(env);
  const secure =
    env.AUTH_COOKIE_SECURE !== undefined
      ? env.AUTH_COOKIE_SECURE === 'true'
      : env.NODE_ENV === 'production';

  const options = {
    // Double-submit: il JavaScript della stessa origine DEVE poterlo leggere
    // per copiarlo nell'header. Non è un segreto di sessione: da solo non
    // autentica nulla, vale solo se accompagnato dal cookie di refresh.
    httpOnly: false,
    secure: sameSite === 'none' ? true : secure,
    sameSite,
    // Path=/ (non /auth): il frontend su un'altra porta/host dello stesso sito
    // deve poterlo leggere con document.cookie. Non viene mai inviato alle
    // API come credenziale: il server lo confronta solo sulle richieste unsafe.
    path: '/',
  };
  if (maxAgeMs !== undefined && maxAgeMs !== null) options.maxAge = maxAgeMs;
  if (env.AUTH_COOKIE_DOMAIN) options.domain = env.AUTH_COOKIE_DOMAIN;
  return options;
}

/**
 * Genera un token CSRF, lo imposta nel cookie e lo ritorna (per il body).
 * Va chiamato a login e a ogni refresh, così il token ruota con la sessione.
 */
function issueCsrfToken(res, maxAgeMs, env = process.env) {
  const token = crypto.randomBytes(32).toString('hex');
  res.cookie(cookieName(env), token, cookieOptions(env, maxAgeMs));
  return token;
}

function clearCsrfToken(res, env = process.env) {
  res.clearCookie(cookieName(env), cookieOptions(env));
}

function tokensMatch(expected, received) {
  if (typeof expected !== 'string' || typeof received !== 'string') return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(received);
  if (a.length !== b.length || a.length === 0) return false;
  return crypto.timingSafeEqual(a, b);
}

function requestUsesRefreshCookie(req, env = process.env) {
  return Boolean(req.cookies && req.cookies[refreshCookieName(env)]);
}

/**
 * Middleware di validazione CSRF.
 * Attivo solo sulle mutazioni che portano il cookie di refresh: senza quel
 * cookie non ci sono credenziali ambientali e il controllo non ha senso.
 */
function buildCsrfGuard(env = process.env) {
  return function csrfGuard(req, res, next) {
    const method = String(req.method || '').toUpperCase();
    if (!UNSAFE_METHODS.has(method)) return next();
    if (CSRF_EXEMPT_PATHS.has(req.path)) return next();
    if (!requestUsesRefreshCookie(req, env)) return next();

    const cookieToken = req.cookies && req.cookies[cookieName(env)];
    const headerToken = req.get(headerName(env));
    if (!tokensMatch(cookieToken, headerToken)) {
      return res.status(403).json({ message: 'Invalid CSRF token' });
    }
    return next();
  };
}

module.exports = {
  issueCsrfToken,
  clearCsrfToken,
  buildCsrfGuard,
  cookieName,
  headerName,
  tokensMatch,
};
