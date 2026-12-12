'use strict';

// Header HTTP e CORS per l'API JSON.
//
// Questo modulo NON sostituisce l'autenticazione: CORS e controllo
// dell'Origin sono difese del browser, non autorizzazione lato server. Un
// client non-browser (curl, script) può omettere o falsificare l'header
// Origin. Vedi docs/SECURITY.md per i limiti e i rischi residui.

const helmet = require('helmet');
const { headerName: csrfHeaderName } = require('./csrf');

const DEFAULT_CORS_ORIGINS = [
  'http://localhost:5173',
  'http://127.0.0.1:5173',
];

const CORS_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'];
const CORS_ALLOWED_HEADERS = ['Content-Type', 'Authorization', 'X-Request-Id'];

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

// 180 giorni: valore HSTS prudente per un pilot. Non abilitare preload finché
// tutti i sottodomini non sono serviti stabilmente in HTTPS.
const HSTS_MAX_AGE_SECONDS = 15552000;

const CSP_DIRECTIVES = {
  // L'API restituisce solo JSON: non deve caricare script, stili, frame o
  // risorse. Se in futuro servirà HTML (es. Swagger UI) questa policy andrà
  // ridefinita o applicata solo alle route JSON.
  defaultSrc: ["'none'"],
  baseUri: ["'none'"],
  formAction: ["'none'"],
  frameAncestors: ["'none'"],
};

function normalizeOrigin(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  // Origin ha scheme+host+porta, senza path. Tolleriamo slash finale e
  // maiuscole nella configurazione, ma non allarghiamo il confronto ad altro.
  return trimmed.toLowerCase().replace(/\/+$/, '');
}

function parseOrigins(value) {
  if (typeof value !== 'string') return [];
  const seen = new Set();
  const origins = [];
  for (const entry of value.split(',')) {
    const origin = normalizeOrigin(entry);
    if (origin && !seen.has(origin)) {
      seen.add(origin);
      origins.push(origin);
    }
  }
  return origins;
}

/**
 * Allowlist CORS effettiva.
 * `CORS_ORIGINS` è una lista separata da virgole. Se non è impostata (o è
 * vuota) usa i due origin di sviluppo del frontend Vite.
 * @param {NodeJS.ProcessEnv|Record<string, string|undefined>} [env]
 * @returns {string[]}
 */
function getAllowedOrigins(env = process.env) {
  const configured = env && typeof env.CORS_ORIGINS === 'string' ? env.CORS_ORIGINS : '';
  if (!configured.trim()) return [...DEFAULT_CORS_ORIGINS];
  // Una lista configurata ma senza voci valide fallisce chiusa: nessun
  // browser origin è consentito (le richieste senza Origin restano permesse).
  return parseOrigins(configured);
}

/**
 * @param {string|undefined} origin header Origin della richiesta
 * @param {NodeJS.ProcessEnv|Record<string, string|undefined>} [env]
 * @returns {boolean}
 */
function isAllowedOrigin(origin, env = process.env) {
  const normalized = normalizeOrigin(origin);
  if (!normalized) return false;
  return getAllowedOrigins(env).includes(normalized);
}

function hstsEnabled(env = process.env) {
  return (
    env.NODE_ENV === 'production' ||
    String(env.ENABLE_HSTS || '').trim().toLowerCase() === 'true'
  );
}

function helmetOptions(enableHsts) {
  return {
    contentSecurityPolicy: {
      useDefaults: false,
      directives: CSP_DIRECTIVES,
    },
    // L'API deve poter essere consumata/incorporata da origin diverse
    // (frontend Vite separato, eventuali widget). Non blocchiamo quindi le
    // risorse cross-origin; la riservatezza resta affidata a CORS + auth.
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    referrerPolicy: { policy: 'no-referrer' },
    frameguard: { action: 'deny' },
    strictTransportSecurity: enableHsts
      ? { maxAge: HSTS_MAX_AGE_SECONDS, includeSubDomains: true, preload: false }
      : false,
    hidePoweredBy: true,
  };
}

// Due istanze precompilate: l'HSTS dipende dall'ambiente e viene scelto a
// ogni richiesta (utile nei test e se ENABLE_HSTS cambia prima del boot).
const helmetWithHsts = helmet(helmetOptions(true));
const helmetWithoutHsts = helmet(helmetOptions(false));

/**
 * Middleware header di sicurezza (Helmet).
 * HSTS è inviato solo con NODE_ENV=production oppure ENABLE_HSTS=true.
 */
function securityHeaders(req, res, next) {
  const middleware = hstsEnabled() ? helmetWithHsts : helmetWithoutHsts;
  return middleware(req, res, next);
}

/**
 * Opzioni per il middleware `cors`.
 * - richieste senza Origin (curl, server-to-server) sono permesse;
 * - solo gli origin in allowlist ricevono Access-Control-Allow-Origin;
 * - credentials=true è predisposto per la futura migrazione a cookie.
 * @param {NodeJS.ProcessEnv|Record<string, string|undefined>} [env]
 */
function buildCorsOptions(env = process.env) {
  return {
    origin(origin, callback) {
      // Nessun Origin: non è una richiesta CORS del browser. Non aggiungiamo
      // ACAO, ma lasciamo passare il client (es. health check, CLI, job).
      if (!origin) return callback(null, true);
      return callback(null, isAllowedOrigin(origin, env));
    },
    credentials: true,
    methods: [...CORS_METHODS],
    allowedHeaders: [...CORS_ALLOWED_HEADERS, csrfHeaderName(env)],
    maxAge: 600,
    optionsSuccessStatus: 204,
  };
}

/**
 * Blocca le mutazioni browser provenienti da Origin non in allowlist.
 *
 * Limite noto (CSRF): le richieste SENZA header Origin passano, perché così
 * funzionano curl e integrazioni server-to-server, e perché Origin non è un
 * token CSRF. Questo middleware è defense-in-depth, non una protezione CSRF
 * completa: quando l'auth passerà ai cookie HttpOnly serviranno anche
 * SameSite + token CSRF. OPTIONS non è considerato unsafe, quindi il
 * preflight CORS non viene mai bloccato da qui.
 * @param {NodeJS.ProcessEnv|Record<string, string|undefined>} [env]
 */
function buildOriginGuard(env = process.env) {
  return function originGuard(req, res, next) {
    const method = String(req.method || '').toUpperCase();
    if (!UNSAFE_METHODS.has(method)) return next();

    const origin = req.headers.origin;
    if (!origin) return next();

    if (isAllowedOrigin(origin, env)) return next();
    return res.status(403).json({ message: 'Origin not allowed' });
  };
}

module.exports = {
  securityHeaders,
  buildCorsOptions,
  buildOriginGuard,
  isAllowedOrigin,
};
