// Cookie HttpOnly per il refresh token.
//
// Perché: un refresh token in localStorage è leggibile da qualunque XSS e
// sopravvive alla chiusura del tab. In cookie HttpOnly il JavaScript della
// pagina non lo vede, `Secure` lo protegge in transito e `SameSite` limita
// l'invio cross-site. L'access token JWT resta breve e stateless: il cookie
// serve solo a rinnovarlo.
//
// Retrocompatibilità: finché `AUTH_REFRESH_IN_BODY` non è `false`, il refresh
// token viene restituito anche nel body (client/API legacy e test). In un
// deployment hardened impostarlo a `false` e usare solo il cookie.
//
// Nota deployment: `SameSite=Lax` funziona se frontend e API sono sullo stesso
// sito (es. reverse proxy nginx che serve SPA e /auth). Su domini diversi serve
// `AUTH_COOKIE_SAMESITE=none` + HTTPS + CORS con credenziali.

const DEFAULT_COOKIE_NAME = 'refresh_token';
const DEFAULT_COOKIE_PATH = '/auth';
const VALID_SAME_SITE = ['lax', 'strict', 'none'];

function cookieName() {
  return process.env.AUTH_COOKIE_NAME || DEFAULT_COOKIE_NAME;
}

function cookiePath() {
  return process.env.AUTH_COOKIE_PATH || DEFAULT_COOKIE_PATH;
}

function isProduction() {
  return process.env.NODE_ENV === 'production';
}

function sameSiteValue() {
  const value = String(process.env.AUTH_COOKIE_SAMESITE || 'lax').toLowerCase();
  return VALID_SAME_SITE.includes(value) ? value : 'lax';
}

function cookieOptions(maxAgeMs) {
  const sameSite = sameSiteValue();
  const secure =
    process.env.AUTH_COOKIE_SECURE !== undefined
      ? process.env.AUTH_COOKIE_SECURE === 'true'
      : isProduction();

  const options = {
    httpOnly: true,
    // SameSite=None richiede Secure, altrimenti il browser scarta il cookie.
    secure: sameSite === 'none' ? true : secure,
    sameSite,
    path: cookiePath(),
  };
  if (maxAgeMs !== undefined && maxAgeMs !== null) options.maxAge = maxAgeMs;
  if (process.env.AUTH_COOKIE_DOMAIN) options.domain = process.env.AUTH_COOKIE_DOMAIN;
  return options;
}

function setRefreshCookie(res, rawToken, maxAgeMs) {
  res.cookie(cookieName(), rawToken, cookieOptions(maxAgeMs));
}

function clearRefreshCookie(res) {
  res.clearCookie(cookieName(), cookieOptions());
}

/** Legge il refresh token dal cookie, con fallback al body (client legacy). */
function readRefreshToken(req) {
  const fromCookie = req.cookies && req.cookies[cookieName()];
  if (fromCookie) return fromCookie;
  return (req.body && req.body.refreshToken) || null;
}

/** In produzione hardened: `AUTH_REFRESH_IN_BODY=false` → solo cookie. */
function refreshTokenExposedInBody() {
  return process.env.AUTH_REFRESH_IN_BODY !== 'false';
}

module.exports = {
  cookieName,
  cookieOptions,
  setRefreshCookie,
  clearRefreshCookie,
  readRefreshToken,
  refreshTokenExposedInBody,
};
