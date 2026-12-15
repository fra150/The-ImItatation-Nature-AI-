import { Download, RefreshCw, Flame, SlidersHorizontal, List, Search, X, MapPin } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { API_BASE, api } from '../api';
import { useAuth } from '../auth';
import useRealtimeRefresh from './useRealtimeRefresh';
import {
  FIRE_STATUS_LABEL,
  SEVERITY_LABEL,
  badgeClass,
  coordsText,
  errorMessage,
  fmtDateTime,
  timeAgo,
} from './format';
import ReportFireModal from './incidents/ReportFireModal';
import './incidents/incidents.css';

const STATUS_OPTIONS = Object.entries(FIRE_STATUS_LABEL);
const SEVERITY_OPTIONS = Object.entries(SEVERITY_LABEL);

function areaNameOf(item) {
  return item?.areaName || item?.area?.name || '—';
}

function detectedAtOf(item) {
  return item?.detectedAt || item?.startTime || null;
}

function droneAssignedLabel(drone) {
  return drone?.identifier || drone?.model || `Drone #${drone?.id ?? '—'}`;
}

function matchesSearch(item, query) {
  const drones = Array.isArray(item?.assignedDrones) ? item.assignedDrones : [];
  const haystack = [
    item?.location,
    areaNameOf(item),
    item?.description,
    item?.status,
    item?.severity,
    ...drones.map(droneAssignedLabel),
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  return haystack.includes(query);
}

// Elenco incidenti: filtri stato/severità lato API, ricerca testuale locale,
// segnalazione incendio (admin/operator), export CSV e refresh realtime.
export default function IncidentsPage() {
  const { user } = useAuth();
  const canMutate = user?.role === 'admin' || user?.role === 'operator';

  const [status, setStatus] = useState('');
  const [severity, setSeverity] = useState('');
  const [search, setSearch] = useState('');
  const [items, setItems] = useState([]);
  const [count, setCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [notice, setNotice] = useState(null);
  const requestRef = useRef(0);

  const load = useCallback(async () => {
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;
    setLoading(true);
    setError('');
    try {
      const params = new URLSearchParams();
      if (status) params.set('status', status);
      if (severity) params.set('severity', severity);
      params.set('limit', '100');
      const data = await api(`/api/incidents?${params.toString()}`);
      if (requestRef.current !== requestId) return;
      const list = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : [];
      setItems(list);
      setCount(Number.isFinite(Number(data?.count)) ? Number(data.count) : list.length);
    } catch (e) {
      if (requestRef.current !== requestId) return;
      setItems([]);
      setCount(0);
      setError(errorMessage(e));
    } finally {
      if (requestRef.current === requestId) setLoading(false);
    }
  }, [status, severity]);

  useEffect(() => {
    load();
  }, [load]);

  useRealtimeRefresh(load);

  const filtered = useMemo(() => {
    const query = search.trim().toLowerCase();
    if (!query) return items;
    return items.filter((item) => matchesSearch(item, query));
  }, [items, search]);

  const hasFilters = Boolean(status || severity || search.trim());

  function resetFilters() {
    setStatus('');
    setSeverity('');
    setSearch('');
  }

  function handleCreated(result) {
    const fireEventId = result?.fireEvent?.id;
    const assigned = result?.assignedDrone;
    if (result?.dispatched && assigned) {
      setNotice({
        kind: 'ok',
        text: `Incendio segnalato${fireEventId ? ` (#${fireEventId})` : ''}. Drone ${droneAssignedLabel(assigned)} inviato sul posto.`,
      });
    } else {
      setNotice({
        kind: 'warn',
        text: `Incendio segnalato${fireEventId ? ` (#${fireEventId})` : ''}. Nessun drone disponibile: resta in attesa di dispatch.`,
      });
    }
    load();
  }

  const subtitle = error
    ? 'Conteggio non disponibile'
    : loading && items.length === 0
      ? 'Caricamento incidenti…'
      : `${search.trim() ? `${filtered.length} di ${items.length}` : count} incidenti`;

  return (
    <div className="ops-page incident-list">
      <div className="ops-page-head">
        <div>
          <h1 className="ops-title">Incidenti</h1>
          <p className="ops-subtitle">{subtitle} · gestione incendi e assegnazione droni</p>
        </div>
        <div className="ops-actions">
          <a
            className="ops-btn"
            href={`${API_BASE}/api/fire-events/export.csv`}
            target="_blank"
            rel="noreferrer"
          >
            <Download size={16} aria-hidden="true" /> Export CSV
          </a>
          <button type="button" className="ops-btn ops-btn-ghost" onClick={load} disabled={loading}>
            <RefreshCw size={16} aria-hidden="true" /> {loading ? 'Aggiornamento…' : 'Aggiorna'}
          </button>
          {canMutate && (
            <button type="button" className="ops-btn ops-btn-primary" onClick={() => setModalOpen(true)}>
              <Flame size={16} aria-hidden="true" /> Segnala incendio
            </button>
          )}
        </div>
      </div>

      {notice && (
        <div
          className={`incident-notice${notice.kind === 'warn' ? ' is-warn' : ''}`}
          role="status"
        >
          <span>{notice.text}</span>
          <button type="button" className="ops-btn ops-btn-ghost" onClick={() => setNotice(null)} aria-label="Chiudi avviso">
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      )}

      <div className="ops-card">
        <div className="ops-card-head">
          <h2 className="case-heading"><SlidersHorizontal size={18} aria-hidden="true" /> Filtri</h2>
          {hasFilters && (
            <button type="button" className="ops-btn ops-btn-ghost" onClick={resetFilters}>
              Azzera filtri
            </button>
          )}
        </div>
        <div className="ops-filters">
          <div className="ops-field">
            <label className="ops-label" htmlFor="incidents-status">Stato</label>
            <select
              id="incidents-status"
              className="ops-select"
              value={status}
              onChange={(e) => setStatus(e.target.value)}
            >
              <option value="">Tutti</option>
              {STATUS_OPTIONS.map(([value, text]) => (
                <option key={value} value={value}>{text}</option>
              ))}
            </select>
          </div>
          <div className="ops-field">
            <label className="ops-label" htmlFor="incidents-severity">Severità</label>
            <select
              id="incidents-severity"
              className="ops-select"
              value={severity}
              onChange={(e) => setSeverity(e.target.value)}
            >
              <option value="">Tutte</option>
              {SEVERITY_OPTIONS.map(([value, text]) => (
                <option key={value} value={value}>{text}</option>
              ))}
            </select>
          </div>
          <div className="ops-field incident-filter-search">
            <label className="ops-label" htmlFor="incidents-search">Ricerca</label>
            <div className="incident-search-box">
              <Search size={16} aria-hidden="true" />
              <input
                id="incidents-search"
                className="ops-input"
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Località, area, descrizione, drone…"
              />
            </div>
          </div>
        </div>
      </div>

      <div className="ops-card">
        <div className="ops-card-head">
          <h2 className="case-heading"><List size={18} aria-hidden="true" /> Elenco</h2>
          {loading && items.length > 0 && <span className="ops-help">Aggiornamento…</span>}
        </div>

        {error && (
          <div className="ops-error" role="alert">
            Impossibile caricare gli incidenti: {error}{' '}
            <button type="button" className="ops-btn ops-btn-ghost" onClick={load}>Riprova</button>
          </div>
        )}

        {!error && loading && items.length === 0 && (
          <div className="ops-loading">Caricamento incidenti…</div>
        )}

        {!error && !loading && items.length === 0 && (
          <div className="ops-empty">
            {hasFilters
              ? 'Nessun incidente corrisponde ai filtri selezionati.'
              : canMutate
                ? 'Nessun incidente registrato. Usa “Segnala incendio” per aprire il primo evento.'
                : 'Nessun incidente registrato.'}
            {hasFilters && (
              <div className="incident-empty-actions">
                <button type="button" className="ops-btn" onClick={resetFilters}>Azzera filtri</button>
              </div>
            )}
          </div>
        )}

        {!error && items.length > 0 && filtered.length === 0 && (
          <div className="ops-empty">Nessun incidente corrisponde alla ricerca “{search.trim()}”.</div>
        )}

        {filtered.length > 0 && (
          <div className="ops-table-wrap">
            <table className="ops-table">
              <thead>
                <tr>
                  <th scope="col">Località</th>
                  <th scope="col">Area</th>
                  <th scope="col">Severità</th>
                  <th scope="col">Stato</th>
                  <th scope="col">Droni assegnati</th>
                  <th scope="col">Rilevato</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((item, index) => {
                  const drones = Array.isArray(item?.assignedDrones) ? item.assignedDrones : [];
                  const detectedAt = detectedAtOf(item);
                  return (
                    <tr key={item?.id ?? `incident-${index}`}>
                      <td data-label="Località">
                        {item?.id != null ? (
                          <Link to={`/ops/incidents/${item.id}`}>
                            <strong>{item.location || `Incidente #${item.id}`}</strong>
                          </Link>
                        ) : (
                          <strong>{item?.location || 'Incidente'}</strong>
                        )}
                        {Number.isFinite(Number(item?.latitude)) && Number.isFinite(Number(item?.longitude)) && (
                          <div className="incident-coords"><MapPin size={13} aria-hidden="true" /> {coordsText(item.latitude, item.longitude)}</div>
                        )}
                      </td>
                      <td data-label="Area">{areaNameOf(item)}</td>
                      <td data-label="Severità">
                        <span className={`ops-badge ${badgeClass(item?.severity)}`}>
                          {SEVERITY_LABEL[item?.severity] || item?.severity || '—'}
                        </span>
                      </td>
                      <td data-label="Stato">
                        <span className={`ops-badge ${badgeClass(item?.status)}`}>
                          {FIRE_STATUS_LABEL[item?.status] || item?.status || '—'}
                        </span>
                      </td>
                      <td data-label="Droni assegnati">
                        {drones.length === 0 ? (
                          <span className="ops-help">Nessuno</span>
                        ) : (
                          <div className="incident-drone-chips">
                            {drones.slice(0, 3).map((drone, droneIndex) => (
                              <span
                                className="ops-badge is-muted"
                                key={drone?.id ?? `${item?.id}-drone-${droneIndex}`}
                                title={`${droneAssignedLabel(drone)} · ${drone?.status || 'stato n.d.'}`}
                              >
                                {droneAssignedLabel(drone)}
                              </span>
                            ))}
                            {drones.length > 3 && (
                              <span className="ops-badge is-muted">+{drones.length - 3}</span>
                            )}
                          </div>
                        )}
                        {Number(item?.missionCount) > 0 && (
                          <div className="incident-mission-count">{item.missionCount} missioni</div>
                        )}
                      </td>
                      <td data-label="Rilevato">
                        <span title={fmtDateTime(detectedAt)}>{fmtDateTime(detectedAt)}</span>
                        <div className="incident-coords">{timeAgo(detectedAt)}</div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {modalOpen && (
        <ReportFireModal onClose={() => setModalOpen(false)} onCreated={handleCreated} />
      )}
    </div>
  );
}
