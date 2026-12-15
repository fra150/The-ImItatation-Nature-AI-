import { RefreshCw } from 'lucide-react';
import './overview/overview.css';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { errorMessage, fmtDateTime } from './format';
import useRealtimeRefresh from './useRealtimeRefresh';
import KpiGrid from './overview/KpiGrid';
import AlertsCard from './overview/AlertsCard';
import ActiveIncidentsCard from './overview/ActiveIncidentsCard';
import FleetStatusCard from './overview/FleetStatusCard';
import QuickActions from './overview/QuickActions';

// Gli eventi che possono cambiare KPI, incendi o stato flotta. Il refresh è
// già debounced dal hook; qui si resta in ascolto finché la pagina è montata.
const REALTIME_EVENTS = [
  'drone:update',
  'drone:offline',
  'drone:weak-signal',
  'fire:new',
  'fire:dispatch',
  'fire:resolved',
];

const toItems = (payload) => {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.items)) return payload.items;
  return [];
};

/**
 * Situazione operativa: KPI, allerte, incendi attivi e stato della flotta.
 * La summary è la fonte principale; l'elenco incendi (limit 5) e i droni
 * completano le sezioni che la summary espone solo in forma aggregata.
 */
export default function OverviewPage() {
  const [summary, setSummary] = useState(null);
  const [incidents, setIncidents] = useState([]);
  const [drones, setDrones] = useState([]);
  const [errors, setErrors] = useState({ summary: '', incidents: '', drones: '' });
  const [initialLoading, setInitialLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [updatedAt, setUpdatedAt] = useState(null);

  const mountedRef = useRef(true);
  const requestRef = useRef(0);

  const load = useCallback(async () => {
    const requestId = ++requestRef.current;
    setRefreshing(true);

    // allSettled: un endpoint lento o rotto non deve azzerare le altre sezioni.
    const results = await Promise.allSettled([
      api('/api/ops/summary'),
      api('/api/incidents?limit=5'),
      api('/drones'),
    ]);

    // Un refresh più recente (o lo smontaggio) ha reso questa risposta obsoleta.
    if (!mountedRef.current || requestId !== requestRef.current) return;

    const [summaryResult, incidentsResult, dronesResult] = results;
    const nextErrors = { summary: '', incidents: '', drones: '' };

    if (summaryResult.status === 'fulfilled') {
      const data = summaryResult.value;
      setSummary(data && typeof data === 'object' ? data : {});
      setUpdatedAt(new Date());
    } else {
      nextErrors.summary = errorMessage(summaryResult.reason);
    }

    if (incidentsResult.status === 'fulfilled') {
      setIncidents(toItems(incidentsResult.value));
    } else {
      nextErrors.incidents = errorMessage(incidentsResult.reason);
    }

    if (dronesResult.status === 'fulfilled') {
      setDrones(toItems(dronesResult.value));
    } else {
      nextErrors.drones = errorMessage(dronesResult.reason);
    }

    setErrors(nextErrors);
    setInitialLoading(false);
    setRefreshing(false);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    load();
    return () => {
      mountedRef.current = false;
      requestRef.current += 1;
    };
  }, [load]);

  useRealtimeRefresh(load, REALTIME_EVENTS);

  const activeIncidents = incidents.filter((incident) => incident && incident.status !== 'extinguished');
  const alerts = Array.isArray(summary?.alerts) ? summary.alerts.filter(Boolean) : [];
  const fleet = Array.isArray(summary?.drones?.items) ? summary.drones.items : drones;

  return (
    <div className="ops-page ov-page">
      <div className="ops-page-head">
        <div>
          <h1 className="ops-title">Situazione operativa</h1>
          <p className="ops-subtitle" aria-live="polite">Ultimo aggiornamento · {updatedAt ? fmtDateTime(updatedAt) : '—'}</p>
        </div>
        <div className="ops-actions">
          <button
            type="button"
            className="ops-btn ops-btn-primary"
            onClick={() => load()}
            disabled={refreshing || initialLoading}
          >
            <RefreshCw size={16} aria-hidden /> {refreshing ? "Aggiornamento…" : "Aggiorna"}
          </button>
        </div>
      </div>

      {errors.summary ? (
        <div className="ops-error" role="alert">
          <div>
            {summary ? 'Aggiornamento non riuscito' : 'Impossibile caricare la situazione operativa'}: {errors.summary}
          </div>
          <button
            type="button"
            className="ops-btn ops-btn-ghost"
            onClick={() => load()}
            disabled={refreshing}
            style={{ marginTop: 8 }}
          >
            Riprova
          </button>
        </div>
      ) : null}

      {initialLoading ? (
        <div className="ops-loading">Caricamento situazione operativa…</div>
      ) : (
        <>
          {summary ? <KpiGrid summary={summary} /> : null}

          <div className="ov-layout">
            <div className="ov-stack">
              {summary && <AlertsCard alerts={alerts} />}
              <ActiveIncidentsCard incidents={activeIncidents} error={errors.incidents} />
            </div>
            <FleetStatusCard drones={fleet} error={errors.drones} summary={summary?.drones} />
          </div>
          <QuickActions />
        </>
      )}
    </div>
  );
}
