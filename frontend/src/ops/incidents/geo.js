// Normalizzazione coordinate condivisa dalle viste incidenti.
// Le API possono restituire coordinate numeriche, stringhe "lat,lng" (formato
// storico di FireEvent.location), oggetti { latitude, longitude } oppure
// GeoJSON. Qui accettiamo tutte le forme e scartiamo i valori fuori range.

function toFiniteNumber(value) {
  if (typeof value !== 'number' && !(typeof value === 'string' && value.trim())) return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function inRange(latitude, longitude) {
  return latitude >= -90 && latitude <= 90 && longitude >= -180 && longitude <= 180;
}

/**
 * Converte un valore eterogeneo in `{ latitude, longitude }` oppure null.
 * @param {*} value
 * @returns {{latitude:number, longitude:number}|null}
 */
export function parseCoords(value) {
  if (value === null || value === undefined || value === '') return null;

  if (typeof value === 'object') {
    // GeoJSON Point: coordinates = [longitude, latitude].
    if (Array.isArray(value.coordinates) && value.coordinates.length >= 2) {
      const lng = toFiniteNumber(value.coordinates[0]);
      const lat = toFiniteNumber(value.coordinates[1]);
      if (lat !== null && lng !== null && inRange(lat, lng)) return { latitude: lat, longitude: lng };
    }
    const lat = toFiniteNumber(value.latitude ?? value.lat);
    const lng = toFiniteNumber(value.longitude ?? value.lng ?? value.lon);
    if (lat !== null && lng !== null && inRange(lat, lng)) return { latitude: lat, longitude: lng };
    return null;
  }

  if (typeof value === 'string') {
    // Accetta sia "37.75, 15.0" sia etichette che contengono le coordinate.
    const match = value.match(/(-?\d+(?:\.\d+)?)\s*[,;]\s*(-?\d+(?:\.\d+)?)/);
    if (!match) return null;
    const lat = toFiniteNumber(match[1]);
    const lng = toFiniteNumber(match[2]);
    if (lat === null || lng === null || !inRange(lat, lng)) return null;
    return { latitude: lat, longitude: lng };
  }

  return null;
}

export function areaCoords(area) {
  if (!area) return null;
  return parseCoords(area.location) ||
    parseCoords({ latitude: area.latitude, longitude: area.longitude }) ||
    null;
}

export function incidentCoords(incident, area) {
  if (!incident) return null;
  return (
    parseCoords({ latitude: incident.latitude, longitude: incident.longitude }) ||
    areaCoords(area || incident.area) ||
    parseCoords(incident.location)
  );
}

export function droneCoords(drone) {
  if (!drone) return null;
  return parseCoords(drone.location) ||
    parseCoords({ latitude: drone.latitude, longitude: drone.longitude });
}
