import { Zap } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api';
import {
  DRONE_STATUS_LABEL,
  FIRE_STATUS_LABEL,
  badgeClass,
  errorMessage,
} from '../format';

function droneLabel(drone) {
  return drone?.identifier || drone?.model || `Drone #${drone?.id ?? '—'}`;
}

function dispatchFailure(message) {
  const text = message || '';
  if (/already extinguished/i.test(text)) {
    return "L'incendio è già estinto: riaprilo prima di inviare un drone.";
  }
  if (/not available/i.test(text)) {
    return 'Il drone selezionato non è più disponibile. Scegli un altro drone o l’assegnazione automatica.';
  }
  if (/no available|nessun drone|no drone|unavailable|409/i.test(text)) {
    return 'Nessun drone disponibile per il dispatch (HTTP 409). Rifornisci o libera un drone e riprova.';
  }
  return text;
}

function briefingFailure(message) {
  if (/unavailable|gemini|503|not configured/i.test(message || '')) {
    return 'Briefing AI non disponibile: Gemini non è configurato o non è raggiungibile (imposta GEMINI_API_KEY e riprova).';
  }
  return message;
}

// Pannello azioni del dettaglio incendio: cambio stato, dispatch drone,
// briefing AI. Tutte le chiamate sono mutazioni: il backend richiede
// admin/operator anche se qui il pannello è già nascosto ai viewer.
export default function IncidentActions({ incident, canMutate, onChanged }) {
  const [nextStatus, setNextStatus] = useState(incident?.status || 'detected');
  const [statusBusy, setStatusBusy] = useState(false);
  const [statusMessage, setStatusMessage] = useState('');
  const [statusError, setStatusError] = useState('');

  const [drones, setDrones] = useState([]);
  const [dronesLoading, setDronesLoading] = useState(true);
  const [dronesError, setDronesError] = useState('');
  const [droneId, setDroneId] = useState('');
  const [dispatchBusy, setDispatchBusy] = useState(false);
  const [dispatchMessage, setDispatchMessage] = useState('');
  const [dispatchError, setDispatchError] = useState('');

  const [briefingBusy, setBriefingBusy] = useState(false);
  const [briefing, setBriefing] = useState('');
  const [briefingError, setBriefingError] = useState('');

  useEffect(() => {
    setNextStatus(incident?.status || 'detected');
  }, [incident?.id, incident?.status]);

  const loadDrones = useCallback(async () => {
    setDronesLoading(true);
    setDronesError('');
    try {
      const data = await api('/drones');
      const list = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : [];
      setDrones(list.filter((drone) => drone?.status === 'available'));
    } catch (e) {
      setDronesError(errorMessage(e));
    } finally {
      setDronesLoading(false);
    }
  }, []);

  useEffect(() => {
    loadDrones();
  }, [loadDrones]);

  const isExtinguished = incident?.status === 'extinguished';

  async function applyStatus() {
    setStatusMessage('');
    setStatusError('');
    if (!incident?.id) return;
    if (nextStatus === incident.status) {
      setStatusMessage('Lo stato selezionato coincide già con quello attuale.');
      return;
    }
    if (nextStatus === 'extinguished' && !window.confirm("Segnare l'incendio come estinto? Verrà impostata l'ora di fine.")) {
      return;
    }
    if (incident.status === 'extinguished' && nextStatus !== 'extinguished' &&
      !window.confirm("Riaprire l'incendio? L'ora di fine verrà azzerata.")) {
      return;
    }

    setStatusBusy(true);
    try {
      await api(`/api/incidents/${incident.id}`, {
        method: 'PATCH',
        body: { status: nextStatus },
      });
      setStatusMessage(`Stato aggiornato: ${FIRE_STATUS_LABEL[nextStatus] || nextStatus}.`);
      onChanged?.();
    } catch (e) {
      setStatusError(errorMessage(e));
    } finally {
      setStatusBusy(false);
    }
  }

  async function dispatchDrone() {
    setDispatchMessage('');
    setDispatchError('');
    if (!incident?.id) return;
    setDispatchBusy(true);
    try {
      const result = await api(`/api/incidents/${incident.id}/dispatch`, {
        method: 'POST',
        body: droneId ? { droneId: Number(droneId) } : {},
      });
      const assigned = result?.assignedDrone;
      setDispatchMessage(
        assigned
          ? `Drone ${droneLabel(assigned)} inviato sull'incendio.`
          : 'Dispatch completato.',
      );
      setDroneId('');
      await loadDrones();
      onChanged?.();
    } catch (e) {
      setDispatchError(dispatchFailure(errorMessage(e)));
    } finally {
      setDispatchBusy(false);
    }
  }

  async function generateBriefing() {
    setBriefing('');
    setBriefingError('');
    if (!incident?.id) return;
    setBriefingBusy(true);
    try {
      const result = await api(`/api/fire-events/${incident.id}/briefing`, { method: 'POST' });
      if (result?.briefing) {
        setBriefing(result.briefing);
      } else {
        setBriefingError('Il servizio non ha restituito un briefing.');
      }
    } catch (e) {
      setBriefingError(briefingFailure(errorMessage(e)));
    } finally {
      setBriefingBusy(false);
    }
  }

  return (
    <div className="ops-card">
      <div className="ops-card-head">
        <h2 className="case-heading"><Zap size={18} aria-hidden="true" /> Azioni incidente</h2>
        <span className={`ops-badge ${badgeClass(incident?.status)}`}>
          {FIRE_STATUS_LABEL[incident?.status] || incident?.status || '—'}
        </span>
      </div>

      {!canMutate ? (
        <p className="ops-help">
          Sola lettura: cambio stato, dispatch e briefing AI sono riservati ad admin/operator.
        </p>
      ) : (
        <>
          <section className="incident-action-block">
            <h3>Cambia stato</h3>
            <div className="incident-action-row">
              <div className="ops-field">
                <label className="ops-label" htmlFor="incident-status-select">Nuovo stato</label>
                <select
                  id="incident-status-select"
                  className="ops-select"
                  value={nextStatus}
                  onChange={(e) => setNextStatus(e.target.value)}
                  disabled={statusBusy}
                >
                  {Object.entries(FIRE_STATUS_LABEL).map(([value, text]) => (
                    <option key={value} value={value}>{text}</option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                className="ops-btn ops-btn-primary"
                onClick={applyStatus}
                disabled={statusBusy}
              >
                {statusBusy ? 'Aggiornamento…' : 'Aggiorna stato'}
              </button>
            </div>
            {statusMessage && <div className="incident-notice" role="status">{statusMessage}</div>}
            {statusError && <div className="ops-error" role="alert">{statusError}</div>}
          </section>

          <section className="incident-action-block">
            <h3>Assegna drone</h3>
            <div className="incident-action-row">
              <div className="ops-field">
                <label className="ops-label" htmlFor="incident-dispatch-drone">Drone</label>
                <select
                  id="incident-dispatch-drone"
                  className="ops-select"
                  value={droneId}
                  onChange={(e) => setDroneId(e.target.value)}
                  disabled={dispatchBusy || dronesLoading || isExtinguished}
                >
                  <option value="">Più vicino disponibile</option>
                  {drones.map((drone) => (
                    <option key={drone.id} value={drone.id}>
                      {droneLabel(drone)} · {DRONE_STATUS_LABEL[drone.status] || drone.status}
                      {Number.isFinite(Number(drone.batteryLevel)) ? ` · Batteria ${Math.round(Number(drone.batteryLevel))}%` : ''}
                    </option>
                  ))}
                </select>
              </div>
              <button
                type="button"
                className="ops-btn"
                onClick={dispatchDrone}
                disabled={dispatchBusy || dronesLoading || isExtinguished}
              >
                {dispatchBusy ? 'Invio…' : 'Invia drone'}
              </button>
            </div>
            {dronesLoading && <span className="ops-help">Caricamento droni disponibili…</span>}
            {dronesError && (
              <div className="ops-error">
                Impossibile caricare i droni: {dronesError}{' '}
                <button type="button" className="ops-btn ops-btn-ghost" onClick={loadDrones}>Riprova</button>
              </div>
            )}
            {!dronesLoading && !dronesError && drones.length === 0 && (
              <span className="ops-help">
                Nessun drone in stato disponibile. Puoi tentare il dispatch automatico: se la flotta è occupata il
                backend risponde 409.
              </span>
            )}
            {isExtinguished && (
              <span className="ops-help">Incendio estinto: riaprilo con un cambio stato prima di inviare un drone.</span>
            )}
            {dispatchMessage && <div className="incident-notice" role="status">{dispatchMessage}</div>}
            {dispatchError && <div className="ops-error" role="alert">{dispatchError}</div>}
          </section>

          <section className="incident-action-block">
            <h3>Briefing AI</h3>
            <p className="ops-help">
              Sintesi operativa generata da Gemini con incendio, area, meteo, propagazione stimata e droni assegnati.
            </p>
            <div>
              <button
                type="button"
                className="ops-btn"
                onClick={generateBriefing}
                disabled={briefingBusy}
              >
                {briefingBusy ? 'Generazione…' : 'Genera briefing AI'}
              </button>
            </div>
            {briefingError && <div className="ops-error" role="alert">{briefingError}</div>}
            {briefing && <div className="incident-briefing">{briefing}</div>}
          </section>
        </>
      )}
    </div>
  );
}
