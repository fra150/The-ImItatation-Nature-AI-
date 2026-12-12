import { parseCoords } from './incidents/geo.js';

// Etichette e formattazione condivise dalla console ops.
export const ROLE_LABEL = { admin: 'Amministratore', operator: 'Operatore', viewer: 'Osservatore' };
export const DRONE_STATUS_LABEL = { available: 'Disponibile', in_use: 'In missione', maintenance: 'Manutenzione' };
export const FIRE_STATUS_LABEL = { detected: 'Rilevato', in_progress: 'In corso', extinguished: 'Estinto' };
export const SEVERITY_LABEL = { low: 'Bassa', medium: 'Media', high: 'Alta' };
export const MISSION_STATUS_LABEL = {
  planned: 'Pianificata',
  active: 'Attiva',
  completed: 'Completata',
  aborted: 'Annullata',
  failed: 'Fallita',
};

export function badgeClass(value) {
  if (['high', 'failed', 'maintenance', 'error', 'offline'].includes(value)) return 'is-danger';
  if (['medium', 'in_progress', 'in_use', 'active', 'warn'].includes(value)) return 'is-warn';
  if (['low', 'available', 'completed', 'extinguished', 'online', 'ok'].includes(value)) return 'is-ok';
  return 'is-muted';
}

export function fmtDate(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleDateString('it-IT');
}

export function fmtDateTime(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return '—';
  return d.toLocaleString('it-IT', { dateStyle: 'short', timeStyle: 'short' });
}

export function fmtNumber(value, digits = 0) {
  const n = Number(value);
  if (!Number.isFinite(n)) return '—';
  return n.toLocaleString('it-IT', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}

export function timeAgo(value) {
  if (!value) return '—';
  const d = new Date(value).getTime();
  if (!Number.isFinite(d)) return '—';
  const diff = Math.max(0, Date.now() - d);
  const min = Math.floor(diff / 60000);
  if (min < 1) return 'adesso';
  if (min < 60) return `${min} min fa`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} h fa`;
  return `${Math.floor(h / 24)} g fa`;
}

export function coordsText(lat, lng) {
  const point = parseCoords({ latitude: lat, longitude: lng });
  if (!point) return 'coordinate assenti';
  return `${point.latitude.toFixed(5)}, ${point.longitude.toFixed(5)}`;
}

export function errorMessage(error) {
  return error?.message || 'Errore imprevisto';
}
