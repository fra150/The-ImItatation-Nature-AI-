import { useEffect, useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import { DRONE_STATUS_LABEL, FIRE_STATUS_LABEL, errorMessage } from './format';
import PlannerMap from './missions/PlannerMap';
import WaypointEditor from './missions/WaypointList';
import { MissionStatusBadge, PublishedBadge } from './missions/MissionBadges';
import {
  asArray,
  droneLabel,
  fireLabel,
  formatDistance,
  pathLengthMeters,
} from './missions/missionUtils';
import './missions/missions.css';

function idValue(value) {
  const number = Number(value);
  return value !== '' && Number.isFinite(number) ? number : value;
}

// L'endpoint POST può restituire { mission, published }, { data: { mission } }
// o direttamente la missione: normalizza senza assumere una sola forma.
function extractMission(response) {
  if (!response) return null;
  if (response.mission) return response.mission;
  if (response.data?.mission) return response.data.mission;
  if (response.data?.id != null) return response.data;
  if (response.id != null) return response;
  return null;
}

// Preferisce /api/incidents (contratto console); se non è ancora disponibile
// o non restituisce incidenti attivi (es. backend che non supporta il filtro
// ripetuto), ripiega sulla lista storica /api/fire-events escludendo gli estinti.
async function loadActiveFires() {
  let primaryError = null;
  let primaryItems = null;
  try {
    const data = await api('/api/incidents?status=detected&status=in_progress&limit=100');
    primaryItems = asArray(data);
    if (primaryItems.length > 0) return primaryItems;
  } catch (error) {
    primaryError = error;
  }

  try {
    const data = await api('/api/fire-events');
    return asArray(data).filter((fire) => fire.status !== 'extinguished');
  } catch {
    if (primaryError) throw new Error(errorMessage(primaryError));
    return primaryItems || [];
  }
}

export default function MissionPlannerPage() {
  const { user } = useAuth();
  const canWrite = user?.role === 'admin' || user?.role === 'operator';
  const [searchParams] = useSearchParams();
  const queryDroneId = searchParams.get('droneId') || '';
  const queryFireEventId = searchParams.get('fireEventId') || '';

  const [form, setForm] = useState(() => ({
    name: '',
    droneId: queryDroneId,
    fireEventId: queryFireEventId,
    notes: '',
  }));
  const [waypoints, setWaypoints] = useState([]);
  const [drones, setDrones] = useState([]);
  const [fires, setFires] = useState([]);
  const [areas, setAreas] = useState([]);
  const [loading, setLoading] = useState(true);
  const [loadErrors, setLoadErrors] = useState([]);
  const [saving, setSaving] = useState(null);
  const [saveError, setSaveError] = useState('');
  const [result, setResult] = useState(null);

  // Se si arriva da un'altra pagina con nuovi parametri, aggiorna la selezione.
  useEffect(() => {
    setForm((current) =>
      current.droneId === queryDroneId ? current : { ...current, droneId: queryDroneId },
    );
  }, [queryDroneId]);

  useEffect(() => {
    setForm((current) =>
      current.fireEventId === queryFireEventId ? current : { ...current, fireEventId: queryFireEventId },
    );
  }, [queryFireEventId]);

  useEffect(() => {
    let cancelled = false;
    (async () => {
      const [dronesResult, firesResult, areasResult] = await Promise.allSettled([
        api('/drones'),
        loadActiveFires(),
        api('/api/areas/areas'),
      ]);
      if (cancelled) return;

      const errors = [];
      if (dronesResult.status === 'fulfilled') setDrones(asArray(dronesResult.value));
      else errors.push(`Droni: ${errorMessage(dronesResult.reason)}`);

      if (firesResult.status === 'fulfilled') setFires(asArray(firesResult.value));
      else errors.push(`Incendi: ${errorMessage(firesResult.reason)}`);

      if (areasResult.status === 'fulfilled') setAreas(asArray(areasResult.value));
      else errors.push(`Aree: ${errorMessage(areasResult.reason)}`);

      setLoadErrors(errors);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  const selectedDrone = useMemo(
    () => drones.find((drone) => String(drone.id) === String(form.droneId)) || null,
    [drones, form.droneId],
  );
  const selectedFire = useMemo(
    () => fires.find((fire) => String(fire.id) === String(form.fireEventId)) || null,
    [fires, form.fireEventId],
  );
  const pathLength = useMemo(() => pathLengthMeters(waypoints), [waypoints]);

  function setField(field) {
    return (event) => {
      setForm((current) => ({ ...current, [field]: event.target.value }));
    };
  }

  function clearWaypoints() {
    if (!waypoints.length) return;
    if (window.confirm('Rimuovere tutti i waypoint dal percorso?')) setWaypoints([]);
  }

  function validateForm() {
    if (!canWrite) return 'Solo amministratori e operatori possono salvare missioni.';
    if (!form.name.trim()) return 'Indica un nome per la missione.';
    if (!form.droneId) return 'Seleziona il drone da impiegare.';
    if (!waypoints.length) return 'Aggiungi almeno un waypoint cliccando sulla mappa.';
    const invalid = waypoints.find(
      (waypoint) =>
        !Number.isFinite(Number(waypoint.latitude)) || !Number.isFinite(Number(waypoint.longitude)),
    );
    if (invalid) return 'Alcuni waypoint hanno coordinate non valide.';
    const invalidAltitude = waypoints.find(
      (waypoint) =>
        waypoint.altitude !== '' &&
        waypoint.altitude != null &&
        (!Number.isFinite(Number(waypoint.altitude)) || Number(waypoint.altitude) < 0),
    );
    if (invalidAltitude) return 'Le quote dei waypoint devono essere numeri non negativi.';
    return '';
  }

  async function handleSave(dispatch) {
    if (!canWrite) {
      setSaveError('Solo amministratori e operatori possono salvare missioni.');
      return;
    }
    const problem = validateForm();
    if (problem) {
      setSaveError(problem);
      setResult(null);
      return;
    }

    setSaving(dispatch ? 'dispatch' : 'save');
    setSaveError('');
    setResult(null);
    try {
      const body = {
        name: form.name.trim(),
        droneId: idValue(form.droneId),
        waypoints: waypoints.map((waypoint) => {
          const item = {
            latitude: Number(waypoint.latitude),
            longitude: Number(waypoint.longitude),
          };
          if (
            waypoint.altitude !== '' &&
            waypoint.altitude != null &&
            Number.isFinite(Number(waypoint.altitude))
          ) {
            item.altitude = Number(waypoint.altitude);
          }
          return item;
        }),
        dispatch,
      };
      if (form.fireEventId) body.fireEventId = idValue(form.fireEventId);
      const notes = form.notes.trim();
      if (notes) body.notes = notes;

      const response = await api('/api/missions', { method: 'POST', body });
      const mission = extractMission(response) || response;
      const published = response?.published ?? response?.data?.published ?? mission?.published;
      setResult({
        mission,
        published,
        dispatched: dispatch,
        waypointCount: waypoints.length,
        droneId: idValue(form.droneId),
      });
    } catch (err) {
      setSaveError(errorMessage(err));
    } finally {
      setSaving(null);
    }
  }

  const droneOptions = drones.map((drone) => ({
    id: drone.id,
    label: [droneLabel(drone), DRONE_STATUS_LABEL[drone.status]].filter(Boolean).join(' · '),
  }));
  const fireOptions = fires.map((fire) => ({
    id: fire.id,
    label: [fireLabel(fire), FIRE_STATUS_LABEL[fire.status]].filter(Boolean).join(' · '),
  }));
  const unknownDrone = form.droneId && !drones.some((drone) => String(drone.id) === String(form.droneId));
  const unknownFire = form.fireEventId && !fires.some((fire) => String(fire.id) === String(form.fireEventId));
  const resultStatus = result?.mission?.status || (result?.published ? 'active' : 'planned');

  return (
    <div className="ops-page">
      <div className="ops-page-head">
        <div>
          <h1 className="ops-title">Nuova missione</h1>
          <p className="ops-subtitle">Disegna i waypoint sulla mappa e invia il drone.</p>
        </div>
        <div className="ops-actions">
          <Link className="ops-btn ops-btn-ghost" to="/ops/missions">
            Torna all'elenco
          </Link>
        </div>
      </div>

      {!canWrite && (
        <div className="ops-card missions-gate" role="status">
          <strong>Sola lettura</strong>
          <p className="ops-help">
            Il tuo ruolo ({user?.role || 'viewer'}) consente di consultare la console ma non di
            creare o inviare missioni. Accedi come amministratore o operatore per pianificare.
          </p>
        </div>
      )}

      {result && (
        <div className="ops-card missions-result" role="status">
          <div className="ops-card-head">
            <h2>Missione creata</h2>
            <MissionStatusBadge status={resultStatus} />
          </div>
          <p>
            <strong>{result.mission?.name || form.name}</strong> · {result.waypointCount} waypoint
          </p>
          <div className="missions-summary">
            <PublishedBadge published={result.published} dispatched={result.dispatched} />
            {result.published === false && result.dispatched && (
              <span className="ops-help">
                Il gateway non ha confermato l'invio: la missione resta pianificata e può essere
                reinviata dall'elenco.
              </span>
            )}
            {result.dispatched && result.published === true && (
              <span className="ops-help">Il drone ha ricevuto il percorso e la missione è attiva.</span>
            )}
            {result.dispatched && result.published == null && (
              <span className="ops-help">
                Invio richiesto: controlla lo stato aggiornato nell'elenco missioni.
              </span>
            )}
            {!result.dispatched && (
              <span className="ops-help">
                Salvata come pianificata: nessun invio richiesto, la missione può essere inviata
                dall'elenco.
              </span>
            )}
          </div>
          <div className="ops-actions">
            <Link className="ops-btn" to="/ops/missions">
              Vai all'elenco missioni
            </Link>
            {result.droneId != null && (
              <Link className="ops-btn ops-btn-ghost" to={`/ops/fleet/${result.droneId}`}>
                Dettaglio drone
              </Link>
            )}
          </div>
        </div>
      )}

      {loading ? (
        <div className="ops-card">
          <div className="ops-loading" role="status">
            Caricamento droni, incendi e aree…
          </div>
        </div>
      ) : (
        <>
          {loadErrors.length > 0 && (
            <div className="ops-error" role="alert">
              <strong>Alcuni dati non sono disponibili.</strong>
              <ul className="missions-error-list">
                {loadErrors.map((message, index) => (
                  <li key={index}>{message}</li>
                ))}
              </ul>
            </div>
          )}

          <div className="ops-planner">
            <div className="ops-card">
              <div className="ops-card-head">
                <h2>Percorso</h2>
                <span className="ops-badge is-muted">
                  {waypoints.length} waypoint · {formatDistance(pathLength)}
                </span>
              </div>
              <PlannerMap
                waypoints={waypoints}
                onChange={setWaypoints}
                editable={canWrite && !saving}
                areas={areas}
                fire={selectedFire}
                drone={selectedDrone}
              />
              <div className="ops-card-head">
                <h3>Waypoint</h3>
                {canWrite && waypoints.length > 0 && (
                  <button
                    type="button"
                    className="ops-btn ops-btn-ghost"
                    onClick={clearWaypoints}
                    disabled={Boolean(saving)}
                  >
                    Svuota
                  </button>
                )}
              </div>
              <WaypointEditor
                waypoints={waypoints}
                onChange={setWaypoints}
                readOnly={!canWrite}
                disabled={Boolean(saving)}
              />
            </div>

            <div className="ops-card">
              <div className="ops-card-head">
                <h2>Dati missione</h2>
                {!canWrite && <span className="ops-badge is-warn">Sola lettura</span>}
              </div>

              <div className="missions-form">
                <label className="ops-field">
                  <span className="ops-label">Nome missione *</span>
                  <input
                    className="ops-input"
                    type="text"
                    maxLength={255}
                    value={form.name}
                    onChange={setField('name')}
                    disabled={!canWrite || Boolean(saving)}
                    placeholder="Es. Ricognizione versante nord"
                  />
                </label>

                <label className="ops-field">
                  <span className="ops-label">Drone *</span>
                  <select
                    className="ops-select"
                    value={form.droneId}
                    onChange={setField('droneId')}
                    disabled={!canWrite || Boolean(saving)}
                  >
                    <option value="">Seleziona un drone…</option>
                    {droneOptions.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.label}
                      </option>
                    ))}
                    {unknownDrone && (
                      <option value={form.droneId}>Drone #{form.droneId} (non in elenco)</option>
                    )}
                  </select>
                </label>

                <label className="ops-field">
                  <span className="ops-label">Incendio collegato (opzionale)</span>
                  <select
                    className="ops-select"
                    value={form.fireEventId}
                    onChange={setField('fireEventId')}
                    disabled={!canWrite || Boolean(saving)}
                  >
                    <option value="">Nessun incendio collegato</option>
                    {fireOptions.map((option) => (
                      <option key={option.id} value={option.id}>
                        {option.label}
                      </option>
                    ))}
                    {unknownFire && (
                      <option value={form.fireEventId}>Incendio #{form.fireEventId} (non in elenco)</option>
                    )}
                  </select>
                  <span className="ops-help">
                    Sono elencati solo gli incendi rilevati o in corso.
                  </span>
                </label>

                <label className="ops-field">
                  <span className="ops-label">Note</span>
                  <textarea
                    className="ops-textarea"
                    value={form.notes}
                    onChange={setField('notes')}
                    disabled={!canWrite || Boolean(saving)}
                    placeholder="Indicazioni per l'equipaggio, quota di sicurezza, ostacoli…"
                  />
                </label>

                {saveError && (
                  <div className="ops-error" role="alert">
                    {saveError}
                    <p className="missions-error-help">
                      Verifica i dati (errore 400) o lo stato del drone (errore 409: drone già
                      impegnato o non disponibile).
                    </p>
                  </div>
                )}

                {canWrite ? (
                  <div className="missions-form-actions">
                    <button
                      type="button"
                      className="ops-btn"
                      onClick={() => handleSave(false)}
                      disabled={Boolean(saving)}
                    >
                      {saving === 'save' ? 'Salvataggio…' : 'Salva'}
                    </button>
                    <button
                      type="button"
                      className="ops-btn ops-btn-primary"
                      onClick={() => handleSave(true)}
                      disabled={Boolean(saving)}
                    >
                      {saving === 'dispatch' ? 'Invio…' : 'Salva e invia'}
                    </button>
                  </div>
                ) : (
                  <p className="ops-help">Il salvataggio è riservato a amministratori e operatori.</p>
                )}

                <p className="ops-help">
                  "Salva" crea una missione pianificata; "Salva e invia" tenta la pubblicazione
                  immediata al drone.
                </p>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
