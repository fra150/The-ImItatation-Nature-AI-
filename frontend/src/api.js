// Client API verso il backend (default http://localhost:3001; override con
// VITE_API_URL).
//
// Sicurezza: l'access token vive SOLO in memoria (niente localStorage), il
// refresh token vive in un cookie HttpOnly impostato dal backend. Un XSS può
// usare la sessione finché la tab resta aperta, ma non può leggere/esfiltrare
// il refresh token (né riusarlo dopo la chiusura della tab).
const BASE = import.meta.env.VITE_API_URL || 'http://localhost:3001';
const CSRF_COOKIE = import.meta.env.VITE_CSRF_COOKIE_NAME || 'csrf_token';
const CSRF_HEADER = import.meta.env.VITE_CSRF_HEADER_NAME || 'X-CSRF-Token';

let accessToken = null;
let sessionUser = null;
let sessionVersion = 0;
let logoutPromise = null;
let refreshPromise = null;
let bootRestore = null;
let csrfBootstrap = null;
let csrfTokenMemory = null;

export const getAccessToken = () => accessToken;

export function setAccessToken(value, user = null) {
  // Login e logout cambiano sessione, la rotazione del token no.
  sessionVersion++;
  accessToken = value || null;
  storeUser(accessToken ? user : null);
}

// CSRF double-submit: il backend emette un cookie `csrf_token` leggibile da JS
// (non HttpOnly) e si aspetta lo stesso valore nell'header X-CSRF-Token sulle
// mutazioni autenticate da cookie (refresh, logout). Non è un segreto: senza il
// cookie HttpOnly di refresh da solo non autentica nulla.
function readCsrfToken() {
  // Un'altra tab può aver ruotato il token. Il cookie condiviso ha priorità.
  if (typeof document === 'undefined') return csrfTokenMemory;
  const prefix = CSRF_COOKIE + '=';
  let cookies;
  try {
    cookies = document.cookie;
  } catch {
    // Il browser può impedire l'accesso a document.cookie.
    return csrfTokenMemory;
  }
  const entry = cookies.split(/;\s*/).find((item) => item.startsWith(prefix));
  if (!entry) return csrfTokenMemory;
  try {
    return decodeURIComponent(entry.slice(prefix.length)) || null;
  } catch {
    // Cookie malformato: richiedi un nuovo token tramite /auth/csrf.
    return null;
  }
}

// Se il cookie CSRF manca (browser riavviato, cookie scaduto ma refresh token
// ancora valido) lo richiede una volta sola, con single-flight.
async function ensureCsrfToken() {
  const existing = readCsrfToken();
  if (existing) return existing;
  if (!csrfBootstrap) {
    csrfBootstrap = fetch(BASE + '/auth/csrf', { credentials: 'include' })
      .then(async (res) => {
        if (!res.ok) return null;
        const data = await res.json().catch(() => ({}));
        const token = data.csrfToken || readCsrfToken();
        if (token) csrfTokenMemory = token;
        return token;
      })
      .catch(() => null)
      .finally(() => {
        csrfBootstrap = null;
      });
  }
  return csrfBootstrap;
}

// L'identità della sessione rimane legata al token di questa scheda.
// La cache condivisa può essere sovrascritta da un altro account o disabilitata.
function storeUser(user) {
  sessionUser = user?.username
    ? { id: user.id, username: user.username, role: user.role }
    : null;
  try {
    if (sessionUser) localStorage.setItem('user', JSON.stringify(sessionUser));
    else localStorage.removeItem('user');
  } catch {
    // Lo storage non deve impedire il login o la notifica di logout.
  }
}

// Il refresh è fallito in modo definitivo (401/400): la sessione non è più
// rinnovabile. Avvisa AuthProvider, che riporta l'utente al login.
function clearSession() {
  setAccessToken(null);
  csrfTokenMemory = null;
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('auth:logout'));
}

// Serializza il refresh tra TAB dello stesso browser quando Web Locks è
// disponibile: due tab che partono insieme condividono lo stesso cookie, e due
// refresh concorrenti farebbero scattare la reuse-detection lato server.
// Senza Web Locks resta il single-flight per tab.
async function withRefreshLock(fn) {
  let started = false;
  try {
    const locks = globalThis.navigator?.locks;
    if (typeof locks?.request === 'function') {
      return await locks.request('inai-auth-refresh', () => {
        started = true;
        return fn();
      });
    }
  } catch (error) {
    // Alcuni browser espongono Web Locks ma ne negano l'uso. Mai ripetere
    // un'operazione che potrebbe avere già ruotato il cookie.
    if (started || error.name !== 'SecurityError') throw error;
  }
  return fn();
}

// Single-flight: N richieste in 401 parallelo (e il restore iniziale in
// StrictMode) condividono UN solo refresh. Con la rotazione lato server due
// refresh concorrenti con lo stesso cookie farebbero scattare la reuse
// detection, revocando tutte le sessioni.
async function requestRefresh() {
  if (logoutPromise) return { ok: false };
  if (refreshPromise) return refreshPromise;
  const version = sessionVersion;
  refreshPromise = withRefreshLock(async () => {
    try {
      if (version !== sessionVersion) return { ok: false };
      const csrfToken = await ensureCsrfToken();
      if (version !== sessionVersion) return { ok: false };
      const headers = { 'Content-Type': 'application/json' };
      if (csrfToken) headers[CSRF_HEADER] = csrfToken;
      const res = await fetch(BASE + '/auth/refresh', {
        method: 'POST',
        credentials: 'include',
        headers,
        body: JSON.stringify({}),
      });
      // Rate-limit / errore transitorio: NON cancellare la sessione locale.
      if (res.status === 429 || res.status === 408 || res.status >= 500) return { ok: false, transient: true };
      if (!res.ok) {
        if (version !== sessionVersion) return { ok: false };
        clearSession();
        return { ok: false };
      }
      const data = await res.json().catch(() => ({}));
      if (version !== sessionVersion) {
        // Il logout dovrà revocare il cookie appena ruotato anche tra host distinti.
        if (logoutPromise && typeof data?.csrfToken === 'string') csrfTokenMemory = data.csrfToken;
        return { ok: false };
      }
      // Un login in un'altra scheda può aver cambiato il cookie di refresh.
      // Evita di ripetere una mutazione con l'identità del nuovo account.
      if (!data?.token || (sessionUser?.id != null && sessionUser.id !== data.user?.id)) {
        clearSession();
        return { ok: false };
      }
      accessToken = data.token;
      if (typeof data.csrfToken === 'string') csrfTokenMemory = data.csrfToken;
      storeUser(data.user);
      if (typeof window !== 'undefined') window.dispatchEvent(new Event('auth:refresh'));
      return { ok: true, token: data.token, user: sessionUser };
    } catch {
      // Rete assente: conserva lo stato locale e riprova alla prossima 401.
      return { ok: false, transient: true };
    }
  }).catch(() => ({ ok: false, transient: true }))
    .finally(() => {
      refreshPromise = null;
    });
  return refreshPromise;
}

export function logoutSession() {
  if (logoutPromise) return logoutPromise;
  // Invalida subito le richieste della vecchia sessione. Prima della revoca
  // attendi il Set-Cookie di un eventuale refresh già partito.
  setAccessToken(null);
  logoutPromise = Promise.resolve(refreshPromise)
    .then(() => withRefreshLock(() => api('/auth/logout', { method: 'POST', auth: false })))
    .catch(() => { /* Logout locale anche in assenza di rete. */ })
    .finally(() => {
      csrfTokenMemory = null;
      logoutPromise = null;
    });
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('auth:logout'));
  return logoutPromise;
}

/**
 * Ripristina la sessione al boot usando il solo cookie HttpOnly.
 * Il risultato è memoizzato: in React StrictMode l'effetto di mount gira due
 * volte e la seconda chiamata deve riusare lo stesso refresh.
 * Ritorna `{ token, user }` oppure `null`.
 */
export function restoreSession() {
  if (bootRestore) return bootRestore;
  const version = sessionVersion;
  bootRestore = requestRefresh().then((result) => {
    if (!result.ok || version !== sessionVersion) return null;
    return { token: accessToken, user: sessionUser };
  }).finally(() => {
    bootRestore = null;
  });
  return bootRestore;
}

export async function api(path, { method = 'GET', body, auth = true, signal, _retried = false } = {}) {
  signal?.throwIfAborted();
  if (path === '/auth/login' && logoutPromise) await logoutPromise;
  const version = sessionVersion;
  const sentToken = accessToken;
  const headers = { 'Content-Type': 'application/json' };
  if (auth && accessToken) headers.Authorization = `Bearer ${accessToken}`;
  // Mutazioni autenticate da cookie (es. /auth/logout): serve il token CSRF.
  // Login/register non hanno ancora credenziali ambientali e non lo richiedono.
  const unsafe = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(String(method).toUpperCase());
  if (unsafe && !headers.Authorization && path !== '/auth/login' && path !== '/auth/register') {
    const csrfToken = await ensureCsrfToken();
    if (csrfToken) headers[CSRF_HEADER] = csrfToken;
  }
  signal?.throwIfAborted();
  const res = await fetch(BASE + path, {
    method,
    headers,
    signal,
    credentials: 'include',
    body: body ? JSON.stringify(body) : undefined,
  });

  signal?.throwIfAborted();
  // Un solo tentativo di rinnovo, mai su /auth/* stessa (eviterebbe loop).
  if (res.status === 401 && auth && sentToken && version === sessionVersion && !_retried && !path.startsWith('/auth/')) {
    // Una risposta lenta può arrivare dopo il rinnovo effettuato da un'altra richiesta.
    const refreshed = sentToken !== accessToken || (await requestRefresh()).ok;
    if (refreshed && version === sessionVersion) return api(path, { method, body, auth, signal, _retried: true });
  }

  const data = await res.json().catch(() => ({}));
  signal?.throwIfAborted();
  if (!res.ok) {
    const first = Array.isArray(data?.errors) && data.errors[0];
    const msg = data?.message || first?.msg || data?.detail || data?.error || `HTTP ${res.status}`;
    throw new Error(msg);
  }
  if (auth && version !== sessionVersion) throw new DOMException('Sessione cambiata', 'AbortError');
  if (version === sessionVersion && data && typeof data.csrfToken === 'string') csrfTokenMemory = data.csrfToken;
  return data;
}

export const API_BASE = BASE;
export const readUser = () => sessionUser;
