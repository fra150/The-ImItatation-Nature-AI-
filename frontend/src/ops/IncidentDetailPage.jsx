import { ArrowLeft, Flame, Printer, RefreshCw, Drone, ClipboardList, MapPinned, History } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api';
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
import IncidentMiniMap from './incidents/IncidentMiniMap';
import IncidentTimeline from './incidents/IncidentTimeline';
import IncidentDroneCard from './incidents/IncidentDroneCard';
import IncidentActions from './incidents/IncidentActions';
import { incidentCoords } from './incidents/geo';
import './incidents/incidents.css';

function isNotFound(message) {
  return /not found|non trovat|404/i.test(message || '');
}

function BackLink() {
  return (
    <Link className="incident-back" to="/ops/incidents">
      <ArrowLeft size={16} aria-hidden="true" /> Torna agli incidenti
    </Link>
  );
}

// Dettaglio incendio: header operativo, mini mappa Leaflet (fuoco + droni),
// timeline, droni assegnati con comandi e pannello azioni admin/operator.
export default function IncidentDetailPage() {
  const { id } = useParams();
  const { user } = useAuth();
  const canMutate = user?.role === 'admin' || user?.role === 'operator';

  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notFound, setNotFound] = useState(false);
  const requestRef = useRef(0);

  const load = useCallback(async () => {
    const requestId = requestRef.current + 1;
    requestRef.current = requestId;
    setLoading(true);
    setError('');
    try {
      const response = await api(`/api/incidents/${encodeURIComponent(id)}`);
      if (requestRef.current !== requestId) return;
      const incident = response?.incident && typeof response.incident === 'object'
        ? response.incident
        : response?.id != null
          ? response
          : null;
      if (!incident) throw new Error('Risposta non valida dal server.');
      setData({
        id: String(id),
        incident,
        assignedDrones: Array.isArray(response?.assignedDrones)
          ? response.assignedDrones
          : Array.isArray(incident.assignedDrones)
            ? incident.assignedDrones
            : [],
        missions: Array.isArray(response?.missions) ? response.missions : [],
        weather: response?.weather || null,
        timeline: Array.isArray(response?.timeline) ? response.timeline : [],
      });
      setNotFound(false);
    } catch (e) {
      if (requestRef.current !== requestId) return;
      const message = errorMessage(e);
      setError(message);
      setNotFound(isNotFound(message));
    } finally {
      if (requestRef.current === requestId) setLoading(false);
    }
  }, [id]);

  useEffect(() => {
    setData(null);
    setError('');
    setNotFound(false);
    load();
  }, [load]);

  useRealtimeRefresh(load);

  const dataMatchesRoute = Boolean(data) && data.id === String(id);

  if (!dataMatchesRoute && (loading || (!error && !notFound))) {
    return (
      <div className="ops-page incident-detail">
        <BackLink />
        <div className="ops-loading">Caricamento incidente…</div>
      </div>
    );
  }

  if (!dataMatchesRoute && notFound) {
    return (
      <div className="ops-page incident-detail">
        <BackLink />
        <div className="ops-empty">
          <h1 className="ops-title">Incidente non trovato</h1>
          <p className="ops-subtitle">L&apos;incendio richiesto non esiste o è stato rimosso.</p>
          <div className="incident-empty-actions">
            <Link className="ops-btn ops-btn-primary" to="/ops/incidents">Torna all&apos;elenco</Link>
          </div>
        </div>
      </div>
    );
  }

  if (!dataMatchesRoute) {
    return (
      <div className="ops-page incident-detail">
        <BackLink />
        <div className="ops-error" role="alert">
          Impossibile caricare l&apos;incidente: {error || 'errore sconosciuto'}{' '}
          <button type="button" className="ops-btn ops-btn-ghost" onClick={load}>Riprova</button>
        </div>
      </div>
    );
  }

  const { incident, assignedDrones, missions, timeline } = data;
  const area = incident.area || {};
  const areaName = area.name || incident.areaName || '—';
  const detectedAt = incident.detectedAt || incident.startTime || null;
  const fireCoords = incidentCoords(incident, area);
  const sensorName = incident.detectedBySensor?.name || null;
  const missionCount = Number.isFinite(Number(incident.missionCount))
    ? Number(incident.missionCount)
    : missions.length;

  return (
    <div className="ops-page incident-detail">
      <div className="ops-page-head">
        <div>
          <BackLink />
          <h1 className="ops-title"><Flame size={24} aria-hidden="true" /> {incident.location || `Incidente #${incident.id}`}</h1>
          <p className="ops-subtitle">
            {areaName} · {coordsText(incident.latitude, incident.longitude)}
          </p>
          <div className="incident-detail-badges">
            <span className={`ops-badge ${badgeClass(incident.status)}`}>
              {FIRE_STATUS_LABEL[incident.status] || incident.status || 'stato n.d.'}
            </span>
            <span className={`ops-badge ${badgeClass(incident.severity)}`}>
              Severità {SEVERITY_LABEL[incident.severity] || incident.severity || 'n.d.'}
            </span>
            <span className="ops-badge is-muted">Area {areaName}</span>
            <span className="ops-badge is-muted">Rilevato {fmtDateTime(detectedAt)}</span>
            {incident.endTime && (
              <span className="ops-badge is-muted">Fine {fmtDateTime(incident.endTime)}</span>
            )}
            {incident.endTime && <span className="ops-badge is-ok">Intervento concluso</span>}
          </div>
        </div>
        <div className="ops-actions">
          <button type="button" className="ops-btn ops-btn-ghost" onClick={load} disabled={loading}>
            <RefreshCw size={16} aria-hidden="true" /> {loading ? 'Aggiornamento…' : 'Aggiorna'}
          </button>
          <Link
            className="ops-btn"
            to={`/ops/reports/incidents/${incident.id}`}
            target="_blank"
            rel="noreferrer"
          >
            <Printer size={16} aria-hidden="true" /> Stampa report
          </Link>
        </div>
      </div>

      {error && (
        <div className="ops-error" role="alert">
          Aggiornamento non riuscito: {error}{' '}
          <button type="button" className="ops-btn ops-btn-ghost" onClick={load}>Riprova</button>
        </div>
      )}

      <div className="ops-card">
        <div className="ops-card-head">
          <h2 className="case-heading"><ClipboardList size={18} aria-hidden="true" /> Scheda incidente</h2>
          <span className="ops-help">ID #{incident.id}</span>
        </div>
        <div className="incident-meta-grid">
          <div className="incident-meta-item">
            <span className="ops-label">Rilevato</span>
            <strong>{fmtDateTime(detectedAt)}</strong>
            <span className="ops-help">{timeAgo(detectedAt)}</span>
          </div>
          <div className="incident-meta-item">
            <span className="ops-label">Inizio</span>
            <strong>{fmtDateTime(incident.startTime)}</strong>
          </div>
          <div className="incident-meta-item">
            <span className="ops-label">Fine</span>
            <strong>{incident.endTime ? fmtDateTime(incident.endTime) : 'Intervento in corso'}</strong>
          </div>
          <div className="incident-meta-item">
            <span className="ops-label">Area</span>
            <strong>{areaName}</strong>
            {area.riskLevel && <span className="ops-help">Rischio {{ low: 'basso', medium: 'medio', high: 'alto' }[area.riskLevel] || area.riskLevel}</span>}
          </div>
          <div className="incident-meta-item">
            <span className="ops-label">Coordinate</span>
            <strong>{coordsText(incident.latitude, incident.longitude)}</strong>
            {!fireCoords && <span className="ops-help">Mappa non disponibile</span>}
          </div>
          <div className="incident-meta-item">
            <span className="ops-label">Sensore</span>
            <strong>{sensorName || (incident.detectedBySensorId ? `#${incident.detectedBySensorId}` : 'Segnalazione manuale')}</strong>
          </div>
        </div>
        {incident.description && (
          <div className="incident-meta-item">
            <span className="ops-label">Descrizione</span>
            <p className="incident-description">{incident.description}</p>
          </div>
        )}
      </div>

      <div className="ops-split">
        <div className="ops-grid">
          <section className="ops-card">
            <div className="ops-card-head">
              <h2 className="case-heading"><MapPinned size={18} aria-hidden="true" /> Mappa intervento</h2>
              <div className="incident-map-legend">
                <span><Flame size={16} aria-hidden="true" /> incendio</span>
                <span><Drone size={16} aria-hidden="true" /> drone assegnato</span>
              </div>
            </div>
            <IncidentMiniMap key={incident.id} incident={incident} drones={assignedDrones} />
            {!fireCoords && (
              <p className="ops-help">
                Coordinate del focolaio non disponibili: mappa centrata sull&apos;Italia, i droni con posizione nota
                restano visibili.
              </p>
            )}
          </section>

          <section className="ops-card">
            <div className="ops-card-head">
              <h2 className="case-heading"><History size={18} aria-hidden="true" /> Timeline eventi</h2>
              <span className="ops-badge is-muted">{timeline.length}</span>
            </div>
            <IncidentTimeline items={timeline} />
          </section>
        </div>

        <IncidentActions incident={incident} canMutate={canMutate} onChanged={load} />
      </div>

      <section className="ops-card">
        <div className="ops-card-head">
          <h2 className="case-heading"><Drone size={18} aria-hidden="true" /> Droni assegnati</h2>
          <div className="ops-actions">
            {missionCount > 0 && <span className="ops-badge is-muted">{missionCount} missioni</span>}
            <span className="ops-badge is-muted">{assignedDrones.length}</span>
          </div>
        </div>
        {assignedDrones.length === 0 ? (
          <div className="ops-empty">
            Nessun drone assegnato. Usa &ldquo;Invia drone&rdquo; nel pannello azioni per effettuare il dispatch.
          </div>
        ) : (
          <div className="incident-drone-grid">
            {assignedDrones.map((drone) => (
              <IncidentDroneCard
                key={drone.id}
                drone={drone}
                incident={incident}
                canMutate={canMutate}
                onChanged={load}
              />
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
