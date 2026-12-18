// Socket.IO ritenta gli errori di trasporto, ma non il rifiuto del JWT
// nell'handshake. Usa il rinnovo condiviso con HTTP, una volta per disconnessione.
const UNAUTHORIZED_MESSAGES = new Set([
  'unauthorized: invalid token',
  'unauthorized: missing token',
]);

export function watchSocketSession(socket, getToken, renew, target = globalThis.window, options = {}) {
  const listenerTarget = target && typeof target.addEventListener === 'function' ? target : null;
  const delay = typeof options.delay === 'function'
    ? options.delay
    : ms => new Promise(resolve => setTimeout(resolve, ms));
  const maxRenewAttempts = Number.isInteger(options.maxRenewAttempts) && options.maxRenewAttempts > 0
    ? options.maxRenewAttempts
    : 3;
  const retryDelay = Number.isFinite(options.retryDelay) && options.retryDelay >= 0
    ? options.retryDelay
    : 1000;

  let sentToken;
  let rejected = false;
  let attempted = false;
  let stopped = false;
  let generation = 0;

  const previousAuth = socket.auth;
  const auth = callback => {
    sentToken = getToken();
    callback({ token: sentToken });
  };
  socket.auth = auth;

  function connected() {
    rejected = false;
    attempted = false;
    generation += 1;
  }

  function retry() {
    if (stopped || !rejected || socket.active) return;
    const token = getToken();
    if (!token || sentToken === token) return;
    rejected = false;
    generation += 1;
    socket.connect();
  }

  async function renewWithBackoff() {
    const run = generation;
    for (let attempt = 1; attempt <= maxRenewAttempts; attempt += 1) {
      if (stopped || !rejected || run !== generation) return;
      try {
        await renew();
      } catch {
        // Errore di rete o refresh fallito: si ritenta con backoff.
      }
      if (stopped || !rejected || run !== generation) return;
      retry();
      if (!rejected || run !== generation) return;
      if (attempt >= maxRenewAttempts) return;
      try {
        await delay(retryDelay * 2 ** (attempt - 1));
      } catch {
        return;
      }
    }
  }

  function failed(error) {
    if (stopped || socket.active || !UNAUTHORIZED_MESSAGES.has(error?.message)) return;
    rejected = true;
    // L'HTTP potrebbe avere già rinnovato il token durante l'handshake.
    retry();
    if (rejected && !attempted) {
      attempted = true;
      void renewWithBackoff();
    }
  }

  const addListener = (event, handler) => {
    if (typeof socket.on === 'function') socket.on(event, handler);
  };
  const removeListener = (event, handler) => {
    if (typeof socket.off === 'function') socket.off(event, handler);
    else if (typeof socket.removeListener === 'function') socket.removeListener(event, handler);
  };

  addListener('connect', connected);
  addListener('connect_error', failed);
  listenerTarget?.addEventListener('auth:refresh', retry);

  return () => {
    stopped = true;
    generation += 1;
    removeListener('connect', connected);
    removeListener('connect_error', failed);
    listenerTarget?.removeEventListener('auth:refresh', retry);
    // Ripristina solo ciò che abbiamo installato noi: un altro watcher può
    // aver già sostituito socket.auth.
    if (socket.auth === auth) socket.auth = previousAuth;
  };
}
