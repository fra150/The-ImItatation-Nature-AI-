// Helper condivisi dalle pagine Missioni della console ops.

// Le API della console restituiscono `{ items, count }`; alcune GET storiche
// (droni, aree, fire-events) restituiscono direttamente un array. Normalizza
// entrambe le forme senza far crashare le pagine su risposte inattese.
export function asArray(data) {
  if (Array.isArray(data)) return data;
  if (Array.isArray(data?.items)) return data.items;
  if (Array.isArray(data?.drones)) return data.drones;
  if (Array.isArray(data?.incidents)) return data.incidents;
  if (Array.isArray(data?.fireEvents)) return data.fireEvents;
  if (Array.isArray(data?.areas)) return data.areas;
  if (Array.isArray(data?.data)) return data.data;
  return [];
}

// Il backend confronta status per uguaglianza e accetta un solo stato per richiesta.
export async function loadActiveFires(request) {
  const statuses = ['detected', 'in_progress'];
  try {
    const pages = await Promise.all(statuses.map(async (status) => {
      const url = `/api/incidents?status=${status}&limit=100`;
      const first = await request(url);
      const rows = [...asArray(first)];
      // Limita la lettura al conteggio iniziale anche se arrivano nuovi eventi.
      const total = Number(first?.count);
      while (rows.length && Number.isSafeInteger(total) && rows.length < total) {
        const next = asArray(await request(`${url}&offset=${rows.length}`));
        if (!next.length) break;
        rows.push(...next);
      }
      return rows;
    }));
    // Un incidente pu� cambiare stato tra le due letture.
    const fires = new Map();
    for (const page of pages) {
      for (const fire of page) {
        if (statuses.includes(fire.status)) fires.set(String(fire.id), fire);
      }
    }
    return [...fires.values()];
  } catch (error) {
    try {
      const data = await request('/api/fire-events');
      return asArray(data).filter((fire) => statuses.includes(fire.status));
    } catch {
      throw error;
    }
  }
}

// `waypoints` è JSON nel model Mission: può arrivare array, stringa JSON o
// null a seconda del driver/DB. Restituisce sempre un array di oggetti.
export function parseWaypoints(value) {
  if (Array.isArray(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }
  return [];
}

export function droneLabel(drone) {
  if (!drone) return '';
  const identifier = drone.identifier || drone.name;
  const model = drone.model;
  if (identifier && model && identifier !== model) return `${identifier} · ${model}`;
  if (identifier || model) return identifier || model;
  return drone.id != null ? `Drone #${drone.id}` : '';
}

export function fireLabel(fire) {
  if (!fire) return '';
  return fire.location || fire.areaName || (fire.id != null ? `Incendio #${fire.id}` : '');
}

export function droneIdOf(mission) {
  return mission?.droneId ?? mission?.drone?.id ?? null;
}

export function fireIdOf(mission) {
  return mission?.fireEventId ?? mission?.fireEvent?.id ?? null;
}

// Coordinate da un Drone/Area/Incendio. `location` può essere un oggetto
// {latitude, longitude} (Area/Drone), un GeoJSON Point oppure una stringa
// (etichetta FireEvent).
export function coordOf(entity) {
  if (!entity) return null;
  const location = entity.location && typeof entity.location === 'object' ? entity.location : null;
  let rawLat = entity.latitude ?? location?.latitude ?? location?.lat;
  let rawLng = entity.longitude ?? location?.longitude ?? location?.lng ?? location?.lon;
  if (
    (rawLat == null || rawLng == null) &&
    location?.type === 'Point' &&
    Array.isArray(location.coordinates) &&
    location.coordinates.length >= 2
  ) {
    rawLng = location.coordinates[0];
    rawLat = location.coordinates[1];
  }
  if (rawLat == null || rawLng == null || rawLat === '' || rawLng === '') return null;
  const lat = Number(rawLat);
  const lng = Number(rawLng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  if (lat < -90 || lat > 90 || lng < -180 || lng > 180) return null;
  return [lat, lng];
}

// Gli incendi storici possono non avere coordinate proprie: in quel caso si
// usa il centro dell'area collegata (stessa logica di MapView).
export function fireCoord(fire, areas = []) {
  const own = coordOf(fire);
  if (own) return own;
  const area = areas.find((item) => String(item.id) === String(fire?.areaId));
  return coordOf(area);
}

function toRadians(value) {
  return (value * Math.PI) / 180;
}

export function pathLengthMeters(waypoints = []) {
  let total = 0;
  for (let index = 1; index < waypoints.length; index += 1) {
    const a = waypoints[index - 1];
    const b = waypoints[index];
    const lat1 = Number(a?.latitude);
    const lng1 = Number(a?.longitude);
    const lat2 = Number(b?.latitude);
    const lng2 = Number(b?.longitude);
    if (![lat1, lng1, lat2, lng2].every(Number.isFinite)) continue;
    const dLat = toRadians(lat2 - lat1);
    const dLng = toRadians(lng2 - lng1);
    const h =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(toRadians(lat1)) * Math.cos(toRadians(lat2)) * Math.sin(dLng / 2) ** 2;
    total += 2 * 6371000 * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  return total;
}

export function formatDistance(meters) {
  if (!Number.isFinite(meters) || meters <= 0) return '0 m';
  if (meters < 1000) return `${Math.round(meters)} m`;
  return `${(meters / 1000).toLocaleString('it-IT', { maximumFractionDigits: 1 })} km`;
}
