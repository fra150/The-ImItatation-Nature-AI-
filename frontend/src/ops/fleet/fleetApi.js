// Accesso API e normalizzazione dei dati per le pagine Flotta.
// Il backend può restituire liste come array semplici (GET /drones) oppure
// come { items, count } (contratto OPS): qui accettiamo entrambe le forme.
import { api } from '../../api';

export const DRONE_STATUS_OPTIONS = [
  { value: 'available', label: 'Disponibile' },
  { value: 'in_use', label: 'In missione' },
  { value: 'maintenance', label: 'Manutenzione' },
];

export function asNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(String(value).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

export function asList(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.items)) return payload.items;
  if (Array.isArray(payload?.data)) return payload.data;
  return [];
}

function unwrapDrone(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const nested = payload.drone || payload.item;
  if (nested && typeof nested === 'object' && nested.id != null) return nested;
  if (payload.id != null && (payload.model != null || payload.identifier != null || payload.status != null)) {
    return payload;
  }
  return null;
}

function telemetryTime(row) {
  const t = new Date(row?.timestamp ?? row?.createdAt ?? 0).getTime();
  return Number.isFinite(t) ? t : 0;
}

function normalizeTelemetry(value) {
  return asList(value)
    .filter((row) => row && typeof row === 'object')
    .slice()
    .sort((a, b) => telemetryTime(b) - telemetryTime(a));
}

function normalizeDetail(payload, drone) {
  return {
    drone,
    telemetry: normalizeTelemetry(payload?.telemetry ?? payload?.history ?? payload?.droneData),
    activeMission: payload?.activeMission || payload?.mission || drone.activeMission || null,
    assignedFire: payload?.assignedFire || payload?.fireEvent || drone.assignedFire || drone.FireEvent || null,
    partial: false,
    detailError: '',
  };
}

export async function fetchDrones() {
  const payload = await api('/drones');
  return asList(payload).filter((drone) => drone && drone.id != null);
}

export async function fetchAreas() {
  const payload = await api('/api/areas/areas');
  return asList(payload).filter((area) => area && area.id != null);
}

// Il dettaglio è esposto dal backend come GET /api/drones/:id. Durante il
// rollout proviamo anche /drones/:id e, se nessuno dei due risponde, ricostruiamo
// il drone dall'elenco flotta (GET /drones) per non rompere la pagina.
export async function fetchDroneDetail(id) {
  const encoded = encodeURIComponent(id);
  let detailError = null;

  for (const path of [`/drones/${encoded}`, `/api/drones/${encoded}`]) {
    try {
      const payload = await api(path);
      const drone = unwrapDrone(payload);
      if (drone) return normalizeDetail(payload, drone);
      detailError = new Error('Risposta di dettaglio non valida.');
    } catch (error) {
      detailError = error;
    }
  }

  const drones = await fetchDrones();
  const drone = drones.find((item) => String(item.id) === String(id));
  if (!drone) {
    const error = new Error('Drone non trovato.');
    error.notFound = true;
    throw error;
  }

  return {
    drone,
    telemetry: [],
    activeMission: null,
    assignedFire: null,
    partial: true,
    detailError: detailError?.message || '',
  };
}

export function latestTelemetry(telemetry) {
  return Array.isArray(telemetry) && telemetry.length ? telemetry[0] : null;
}

// Lo snapshot del drone è la fonte principale; se un campo live è assente
// usiamo l'ultima lettura storica (stessa telemetria, ma più vecchia).
export function telemetryValue(drone, latest, key) {
  const direct = drone?.[key];
  if (direct !== null && direct !== undefined && direct !== '') return asNumber(direct);
  const fromHistory = latest?.[key];
  if (fromHistory !== null && fromHistory !== undefined && fromHistory !== '') return asNumber(fromHistory);
  return null;
}

export function isDroneOnline(drone) {
  const value = drone?.online;
  return value === true || value === 1 || value === 'true' || value === '1';
}

export function droneTitle(drone) {
  if (!drone) return 'Drone';
  return drone.identifier || drone.model || `Drone ${drone.id}`;
}

export function droneSubtitle(drone) {
  if (!drone) return '';
  return [drone.model, drone.id != null ? `#${drone.id}` : ''].filter(Boolean).join(' · ');
}

export function droneAreaId(drone) {
  const raw = drone?.areaId ?? drone?.AreaId ?? drone?.area?.id ?? drone?.Area?.id;
  return raw === null || raw === undefined ? '' : String(raw);
}

export function droneAreaName(drone, areas = []) {
  const direct = drone?.area?.name || drone?.Area?.name || drone?.areaName;
  if (direct) return direct;
  const expected = droneAreaId(drone);
  if (!expected) return '';
  const area = areas.find((item) => String(item.id) === expected);
  return area?.name || '';
}

function coordsFrom(value) {
  if (!value) return null;
  let source = value;
  if (typeof source === 'string') {
    try {
      source = JSON.parse(source);
    } catch {
      return null;
    }
  }
  if (!source || typeof source !== 'object') return null;
  const latitude = asNumber(source.latitude ?? source.lat);
  const longitude = asNumber(source.longitude ?? source.lng ?? source.lon);
  if (latitude === null || longitude === null) return null;
  return { latitude, longitude };
}

export function droneCoords(drone, latest) {
  return coordsFrom(drone?.location) || coordsFrom(latest);
}

// Preferisce il focolaio (bersaglio dell'incendio), poi la posizione nota del
// drone, infine l'ultima coordinata in telemetria. Il backend storico richiede
// ancora un target per lo sgancio: senza coordinate blocchiamo l'azione in UI.
export function releaseTarget(drone, assignedFire, latest) {
  return coordsFrom(assignedFire) || coordsFrom(drone?.location) || coordsFrom(latest);
}

export function lastSeenAt(drone, latest) {
  return drone?.lastSeenAt || latest?.timestamp || null;
}

export function missionWaypointCount(mission) {
  const raw = mission?.waypoints;
  if (Array.isArray(raw)) return raw.length;
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.length : 0;
    } catch {
      return 0;
    }
  }
  return 0;
}

export function batteryTone(value) {
  const n = asNumber(value);
  if (n === null) return '';
  if (n <= 20) return 'danger';
  if (n <= 40) return 'warn';
  return '';
}

export function linkTone(value) {
  const n = asNumber(value);
  if (n === null) return '';
  if (n <= 30) return 'danger';
  if (n <= 60) return 'warn';
  return '';
}

export async function createDrone(body) {
  return api('/drones', { method: 'POST', body });
}

export async function updateDrone(id, body) {
  return api(`/drones/${encodeURIComponent(id)}`, { method: 'PATCH', body });
}

export async function deleteDrone(id) {
  return api(`/drones/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export async function sendDroneCommand(id, type) {
  return api(`/drones/${encodeURIComponent(id)}/command`, { method: 'POST', body: { type } });
}

export async function releaseDroneAgent(id, body) {
  return api(`/drones/${encodeURIComponent(id)}/release-agent`, { method: 'POST', body });
}

export function droneErrorMessage(error, fallback = 'Operazione non riuscita.') {
  const message = error?.message?.trim() || fallback;
  if (/unique|duplicate|already exists|esiste già|già (?:in uso|esistente)/i.test(message)) {
    return `${message} — l'identificativo deve essere univoco tra i droni.`;
  }
  return message;
}

export function deleteDroneErrorMessage(error) {
  const message = error?.message?.trim() || 'Eliminazione non riuscita.';
  if (/assign|fire|mission|incend|missione/i.test(message)) {
    return `${message} — il drone risulta assegnato a un incendio o a una missione attiva.`;
  }
  return message;
}
