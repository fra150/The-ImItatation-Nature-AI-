// Client API verso il backend (default http://localhost:3001; override con
// VITE_API_URL).
//
// Sicurezza: l'access token vive SOLO in memoria (niente localStorage), il
// refresh token vive in un cookie HttpOnly impostato dal backend. Un XSS può
// usare la sessione finché la tab resta aperta, ma non può leggere/esfiltrare
// il refresh token (né riusarlo dopo la chiusura della tab).
const BASE = import.meta.env.VITE_API_URL || 'http://localhost:3001';

let accessToken = null;
let refreshPromise = null;
let bootRestore = null;

export const getAccessToken = () => accessToken;

export function setAccessToken(value) {
  accessToken = value || null;
}

function readStoredUser() {
  try {
    return JSON.parse(localStorage.getItem('user'));
  } catch {
    return null;
  }
}

function storeUser(user) {
  if (user && user.username) {
    localStorage.setItem(
      'user',
      JSON.stringify({ id: user.id, username: user.username, role: user.role }),
    );
  } else {
    localStorage.removeItem('user');
  }
}

// Il refresh è fallito in modo definitivo (401/400): la sessione non è più
// rinnovabile. Avvisa AuthProvider, che riporta l'utente al login.
function clearSession() {
  accessToken = null;
  localStorage.removeItem('user');
  if (typeof window !== 'undefined') window.dispatchEvent(new Event('auth:logout'));
}

// Serializza il refresh tra TAB dello stesso browser quando Web Locks è
// disponibile: due tab che partono insieme condividono lo stesso cookie, e due
// refresh concorrenti farebbero scattare la reuse-detection lato server.
// Senza Web Locks resta il single-flight per tab.
function withRefreshLock(fn) {
  if (
    typeof navigator !== 'undefined'
    && navigator.locks
    && typeof navigator.locks.request === 'function'
  ) {
    return navigator.locks.request('inai-auth-refresh', fn);
  }
  return fn();
}

// Single-flight: N richieste in 401 parallelo (e il restore iniziale in
// StrictMode) condividono UN solo refresh. Con la rotazione lato server due
// refresh concorrenti con lo stesso cookie farebbero scattare la reuse
// detection, revocando tutte le sessioni.
async function requestRefresh() {
  if (refreshPromise) return refreshPromise;
  refreshPromise = withRefreshLock(async () => {
    try {
      const res = await fetch(BASE + '/auth/refresh', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      // Rate-limit / errore transitorio: NON cancellare la sessione locale.
      if (res.status === 429) return { ok: false, transient: true };
      if (!res.ok) {
        clearSession();
        return { ok: false };
      }
      const data = await res.json().catch(() => ({}));
      if (!data?.token) {
        clearSession();
        return { ok: false };
      }
      accessToken = data.token;
      storeUser(data.user);
      return { ok: true, token: data.token, user: data.user || readStoredUser() };
    } catch {
      // Rete assente: conserva lo stato locale e riprova alla prossima 401.
      return { ok: false, transient: true };
    } finally {
      refreshPromise = null;
    }
  });
  return refreshPromise;
}

async function tryRefresh() {
  const result = await requestRefresh();
  return result.ok;
}

/**
 * Ripristina la sessione al boot usando il solo cookie HttpOnly.
 * Il risultato è memoizzato: in React StrictMode l'effetto di mount gira due
 * volte e la seconda chiamata deve riusare lo stesso refresh.
 * Ritorna `{ token, user }` oppure `null`.
 */
export function restoreSession() {
  if (bootRestore) return bootRestore;
  bootRestore = requestRefresh().then((result) => {
    if (!result.ok) return null;
    return { token: accessToken, user: readStoredUser() };
  });
  return bootRestore;
}

export async function api(path, { method = 'GET', body, auth = true, _retried = false } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (auth && accessToken) headers.Authorization = `Bearer ${accessToken}`;
  const res = await fetch(BASE + path, {
    method,
    headers,
    credentials: 'include',
    body: body ? JSON.stringify(body) : undefined,
  });

  // Un solo tentativo di rinnovo, mai su /auth/* stessa (eviterebbe loop).
  if (res.status === 401 && auth && !_retried && !path.startsWith('/auth/')) {
    const refreshed = await tryRefresh();
    if (refreshed) return api(path, { method, body, auth, _retried: true });
  }

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const first = Array.isArray(data.errors) && data.errors[0];
    const msg = data.message || first?.msg || data.detail || data.error || `HTTP ${res.status}`;
    throw new Error(msg);
  }
  return data;
}

export const API_BASE = BASE;
export const readUser = readStoredUser;
