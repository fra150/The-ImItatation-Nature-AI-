import { Plus, RefreshCw, Route } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import { MISSION_STATUS_LABEL, errorMessage } from './format';
import useRealtimeRefresh from './useRealtimeRefresh';
import MissionsTable from './missions/MissionsTable';
import { asArray, droneLabel } from './missions/missionUtils';
import './missions/missions.css';

const STATUS_OPTIONS = ['planned', 'active', 'completed', 'aborted', 'failed'];

export default function MissionsPage() {
  const { user } = useAuth();
  const canWrite = user?.role === 'admin' || user?.role === 'operator';

  const [missions, setMissions] = useState([]);
  const [count, setCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const [notice, setNotice] = useState('');
  const [status, setStatus] = useState('');
  const [droneId, setDroneId] = useState('');
  const [drones, setDrones] = useState([]);
  const [droneFilterError, setDroneFilterError] = useState('');
  const [expandedId, setExpandedId] = useState(null);
  const [busy, setBusy] = useState(null);
  const requestId = useRef(0);

  const refresh = useCallback(async () => {
    const current = requestId.current + 1;
    requestId.current = current;
    setLoading(true);
    setError('');
    try {
      const query = new URLSearchParams({ limit: '100' });
      if (status) query.set('status', status);
      if (droneId) query.set('droneId', droneId);
      const data = await api(`/api/missions?${query.toString()}`);
      if (requestId.current !== current) return;
      const items = asArray(data);
      setMissions(items);
      setCount(Number.isFinite(Number(data?.count)) ? Number(data.count) : items.length);
    } catch (err) {
      if (requestId.current !== current) return;
      setMissions([]);
      setCount(0);
      setError(errorMessage(err));
    } finally {
      if (requestId.current === current) setLoading(false);
    }
  }, [status, droneId]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  useRealtimeRefresh(refresh);

  // Elenco droni per il filtro; un errore qui non deve bloccare la lista.
  useEffect(() => {
    let cancelled = false;
    api('/drones')
      .then((data) => {
        if (!cancelled) setDrones(asArray(data));
      })
      .catch((err) => {
        if (!cancelled) setDroneFilterError(errorMessage(err));
      });
    return () => {
      cancelled = true;
    };
  }, []);

  function toggleExpanded(id) {
    setExpandedId((current) => (String(current) === String(id) ? null : id));
  }

  async function runAction(mission, action, request, successMessage) {
    setBusy({ id: mission.id, action });
    setActionError('');
    setNotice('');
    try {
      const response = await request();
      if (action === 'dispatch') {
        const published = response?.published ?? response?.mission?.published;
        if (published === false) {
          setNotice('Missione reinviata ma non pubblicata: resta pianificata.');
        } else if (published === true) {
          setNotice('Missione reinviata e pubblicata sul drone.');
        } else {
          setNotice('Richiesta di invio completata.');
        }
      } else if (successMessage) {
        setNotice(successMessage);
      }
      await refresh();
    } catch (err) {
      setActionError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  }

  async function handleAbort(mission) {
    const name = mission.name || `Missione #${mission.id}`;
    if (!window.confirm(`Annullare la missione "${name}"?`)) return;
    await runAction(
      mission,
      'abort',
      () => api(`/api/missions/${mission.id}`, { method: 'PATCH', body: { status: 'aborted' } }),
      'Missione annullata.',
    );
  }

  async function handleDispatch(mission) {
    const name = mission.name || `Missione #${mission.id}`;
    if (!window.confirm(`Inviare di nuovo la missione "${name}" al drone?`)) return;
    await runAction(mission, 'dispatch', () => api(`/api/missions/${mission.id}/dispatch`, { method: 'POST' }));
  }

  function handleStatusChange(event) {
    setStatus(event.target.value);
    setExpandedId(null);
    setNotice('');
    setActionError('');
  }

  function handleDroneChange(event) {
    setDroneId(event.target.value);
    setExpandedId(null);
    setNotice('');
    setActionError('');
  }

  const summary = loading && missions.length === 0
    ? 'Caricamento missioni…'
    : `${count} missioni · ${missions.length} visualizzate`;

  return (
    <div className="ops-page missions-page">
      <div className="ops-page-head">
        <div>
          <h1 className="ops-title">Missioni</h1>
          <p className="ops-subtitle">{summary}</p>
        </div>
        {canWrite && (
          <div className="ops-actions">
            <Link className="ops-btn ops-btn-primary" to="/ops/missions/new">
              <Plus size={17} aria-hidden="true" /> Nuova missione
            </Link>
          </div>
        )}
      </div>

      <div className="ops-card">
        <div className="ops-filters" role="search">
          <label className="ops-field">
            <span className="ops-label">Stato</span>
            <select className="ops-select" value={status} onChange={handleStatusChange}>
              <option value="">Tutti gli stati</option>
              {STATUS_OPTIONS.map((value) => (
                <option key={value} value={value}>
                  {MISSION_STATUS_LABEL[value] || value}
                </option>
              ))}
            </select>
          </label>
          <label className="ops-field">
            <span className="ops-label">Drone</span>
            <select className="ops-select" value={droneId} onChange={handleDroneChange}>
              <option value="">Tutti i droni</option>
              {drones.map((drone) => (
                <option key={drone.id} value={drone.id}>
                  {droneLabel(drone)}
                </option>
              ))}
            </select>
          </label>
          <button type="button" className="ops-btn ops-btn-ghost" onClick={refresh} disabled={loading}>
            <RefreshCw size={15} aria-hidden="true" /> {loading ? 'Aggiornamento…' : 'Aggiorna'}
          </button>
          {droneFilterError && <span className="ops-help">Filtro droni non disponibile: {droneFilterError}</span>}
        </div>
      </div>

      {notice && (
        <div className="ops-notice" role="status">
          {notice}
        </div>
      )}
      {actionError && (
        <div className="ops-error" role="alert">
          Azione non riuscita: {actionError}
        </div>
      )}

      <div className="ops-card" aria-busy={loading}>
        <div className="ops-card-head">
          <h2 className="flight-heading"><Route size={19} aria-hidden="true" /> Elenco missioni</h2>
          <span className="ops-badge is-muted">{missions.length} righe</span>
        </div>

        {error && (
          <div className="ops-error" role="alert">
            Impossibile caricare le missioni: {error}
          </div>
        )}

        {loading && missions.length === 0 && !error && (
          <div className="ops-loading" role="status">
            Caricamento missioni…
          </div>
        )}

        {!loading && !error && missions.length === 0 && (
          <div className="ops-empty">
            {status || droneId ? (
              'Nessuna missione corrisponde ai filtri selezionati.'
            ) : (
              <>
                Nessuna missione registrata.{' '}
                {canWrite && <Link to="/ops/missions/new">Pianifica la prima missione</Link>}
              </>
            )}
          </div>
        )}

        {missions.length > 0 && (
          <MissionsTable
            missions={missions}
            canWrite={canWrite}
            expandedId={expandedId}
            onToggle={toggleExpanded}
            onAbort={handleAbort}
            onDispatch={handleDispatch}
            busy={busy}
          />
        )}
      </div>
    </div>
  );
}
