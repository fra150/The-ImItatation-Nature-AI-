import { coordsText } from '../format';

/**
 * Le API esistenti non sono uniformi: alcune restituiscono un array diretto,
 * altre `{ items }`, i sensori `{ sensors }`. Normalizza senza assumere forma.
 */
export function listFrom(data, key) {
  if (Array.isArray(data)) return data;
  if (key && Array.isArray(data?.[key])) return data[key];
  if (Array.isArray(data?.items)) return data.items;
  return [];
}

/** Estrae coordinate da `location` ({ latitude, longitude }) o da campi piatti. */
export function coordsFrom(record) {
  let location = record?.location;
  if (typeof location === 'string') {
    try {
      location = JSON.parse(location);
    } catch {
      location = null;
    }
  }
  if (!location || typeof location !== 'object') location = null;

  const coordinates = Array.isArray(location?.coordinates) ? location.coordinates : null;
  const latitude =
    location?.latitude ?? location?.lat ?? coordinates?.[1] ?? record?.latitude ?? record?.lat;
  const longitude =
    location?.longitude ?? location?.lng ?? coordinates?.[0] ?? record?.longitude ?? record?.lng;
  return { latitude, longitude };
}

function hasCoordinate(value) {
  return (
    value !== null &&
    value !== undefined &&
    String(value).trim() !== '' &&
    Number.isFinite(Number(value))
  );
}

export function recordCoordsText(record) {
  const { latitude, longitude } = coordsFrom(record);
  if (!hasCoordinate(latitude) || !hasCoordinate(longitude)) return 'coordinate assenti';
  return coordsText(latitude, longitude);
}

export function toInputValue(value) {
  return value === null || value === undefined ? '' : String(value);
}

export function isBlank(value) {
  return String(value ?? '').trim() === '';
}
