// Registrazione PWA sicura: solo in build di produzione, solo in contesto
// sicuro (HTTPS o localhost), mai in dev/E2E (Vite dev server). Ogni errore
// viene assorbito: un service worker non disponibile non deve rompere l'app.
export const SERVICE_WORKER_URL = '/sw.js';
export const SERVICE_WORKER_SCOPE = '/';

let registrationPromise = null;

export function registerServiceWorker({
  env = import.meta.env,
  navigatorRef = typeof navigator !== 'undefined' ? navigator : null,
  windowRef = typeof window !== 'undefined' ? window : null,
} = {}) {
  if (!env || String(env.PROD) !== 'true') return null;
  if (!navigatorRef || !navigatorRef.serviceWorker) return null;
  if (windowRef && windowRef.isSecureContext === false) return null;
  if (registrationPromise) return registrationPromise;

  try {
    const registration = navigatorRef.serviceWorker.register(SERVICE_WORKER_URL, {
      scope: SERVICE_WORKER_SCOPE,
      updateViaCache: 'none',
    });
    registrationPromise = Promise.resolve(registration)
      .then((value) => value || null)
      .catch(() => null);
    return registrationPromise;
  } catch {
    return null;
  }
}

// Solo per i test: azzera il single-flight tra un caso e l'altro.
export function resetServiceWorkerRegistrationForTests() {
  registrationPromise = null;
}
