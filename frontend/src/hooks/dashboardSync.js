const paths = {
  areas: '/api/areas/areas',
  sensors: '/sensors',
  drones: '/drones',
  fires: '/api/fire-events',
};

export const initialDashboard = {
  areas: [], sensors: [], drones: [], fires: [],
  loading: true, live: false, errors: {}, updatedAt: null,
};

function rows(key, data) {
  const list = Array.isArray(data) ? data : data?.[key] ?? data?.items ?? data?.data;
  if (!Array.isArray(list)) throw new Error('Risposta del server non valida');
  return list;
}

function upsert(list, item) {
  const index = list.findIndex((entry) => String(entry.id) === String(item.id));
  if (index < 0) return [...list, item];
  const next = list.slice();
  next[index] = { ...list[index], ...item };
  return next;
}

// L'API condivisa non supporta AbortSignal. Scaduto il termine, ignoriamo la risposta.
export async function dashboardRequest(request, path, timeout = 20000) {
  let timer;
  try {
    return await Promise.race([
      request(path),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error('Tempo di attesa scaduto')), timeout);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function startDashboardSync(request, socket, notify, page = globalThis.document) {
  let state = { ...initialDashboard, live: socket.connected === true };
  let pending = null;
  function onVisibilityChange() {
    if (page.visibilityState === 'visible') refresh();
  }

  function update(patch) {
    state = { ...state, ...patch };
    notify(state);
  }

  async function refresh() {
    // Solo l'ultimo ciclo può applicare risultati. Accorpa gli eventi per id
    // finché non arriva la lista HTTP della risorsa interessata.
    const batch = { drones: new Map(), fires: new Map() };
    pending = batch;
    update({ loading: true });
    await Promise.all(Object.entries(paths).map(async ([key, path]) => {
      try {
        const response = await dashboardRequest(request, path);
        if (pending !== batch) return;
        let list = rows(key, response);
        if (batch[key]) {
          for (const item of batch[key].values()) list = upsert(list, item);
        }
        const errors = { ...state.errors };
        delete errors[key];
        update({ [key]: list, errors });
      } catch (error) {
        if (pending === batch) {
          update({ errors: { ...state.errors, [key]: String(error?.message || 'Errore di rete') } });
        }
      } finally {
        delete batch[key];
      }
    }));
    if (pending !== batch) return;
    pending = null;
    // L'orario si riferisce all'ultimo aggiornamento completo delle quattro liste.
    update({ loading: false, updatedAt: Object.keys(state.errors).length ? state.updatedAt : new Date() });
  }

  function receive(key, item) {
    if (item?.id == null) return;
    const queue = pending?.[key];
    const id = String(item.id);
    if (queue) queue.set(id, { ...queue.get(id), ...item });
    update({ [key]: upsert(state[key], item) });
  }

  const handlers = {
    connect() {
      update({ live: true });
      // Include anche il primo handshake tardivo: la GET iniziale potrebbe
      // precedere eventi trasmessi prima della sottoscrizione.
      refresh();
    },
    disconnect: () => update({ live: false }),
    'drone:update': (item) => receive('drones', item),
    'fire:new': (item) => receive('fires', item),
    'fire:resolved': (item) => receive('fires', item),
    'fire:dispatch': (event) => {
      receive('fires', event?.fireEvent);
      receive('drones', event?.assignedDrone);
    },
  };
  for (const [name, handler] of Object.entries(handlers)) socket.on(name, handler);
  page?.addEventListener('visibilitychange', onVisibilityChange);
  socket.connect();
  // Se connect è sincrono, il suo handler ha già avviato il caricamento.
  if (!pending) refresh();

  return {
    refresh,
    stop() {
      pending = null;
      for (const [name, handler] of Object.entries(handlers)) socket.off(name, handler);
      page?.removeEventListener('visibilitychange', onVisibilityChange);
      socket.disconnect();
    },
  };
}
