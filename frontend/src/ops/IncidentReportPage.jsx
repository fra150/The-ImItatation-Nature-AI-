import { Printer } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { api } from '../api';
import { useAuth } from '../auth';
import { errorMessage } from './format';
import useRealtimeRefresh from './useRealtimeRefresh';
import IncidentSheet from './reports/IncidentSheet';
import { isNotFoundError } from './reports/reportUtils';
import './reports/reports.css';

export default function IncidentReportPage() {
  const { id } = useParams();
  const { user } = useAuth();

  const [data, setData] = useState(null);
  const [loadedId, setLoadedId] = useState(null);
  const [generatedAt, setGeneratedAt] = useState(null);
  const [error, setError] = useState('');
  const [notFound, setNotFound] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  useRealtimeRefresh(() => setReloadKey((key) => key + 1));

  useEffect(() => {
    if (!id) {
      setData(null);
      setNotFound(true);
      setError('');
      return undefined;
    }

    let cancelled = false;
    setError('');
    setNotFound(false);

    api(`/api/incidents/${encodeURIComponent(id)}`)
      .then((payload) => {
        if (cancelled) return;
        setData(payload);
        setLoadedId(id);
        setGeneratedAt(new Date());
      })
      .catch((requestError) => {
        if (cancelled) return;
        if (isNotFoundError(requestError)) {
          setData(null);
          setLoadedId(null);
          setNotFound(true);
        } else {
          setError(errorMessage(requestError));
        }
      });

    return () => {
      cancelled = true;
    };
  }, [id, reloadKey]);

  const reportReady = Boolean(data && loadedId === id);
  const showLoading = !reportReady && !notFound && !error;

  return (
    <div className="ops-page">
      <div className="ops-page-head ops-report-toolbar">
        <div>
          <h1 className="ops-title">Report incidente</h1>
          <p className="ops-subtitle">
            Fascicolo stampabile dell&apos;incidente{id ? ` #${id}` : ''}.
          </p>
        </div>
        <div className="ops-actions">
          <Link className="ops-btn" to={`/ops/incidents/${encodeURIComponent(id || '')}`}>
            Torna al dettaglio
          </Link>
          <button
            type="button"
            className="ops-btn ops-btn-primary"
            onClick={() => window.print()}
            disabled={!reportReady}
          >
            <Printer size={16} aria-hidden="true" /> Stampa
          </button>
        </div>
      </div>

      {showLoading ? (
        <div className="ops-card">
          <div className="ops-loading">Caricamento report incidente…</div>
        </div>
      ) : null}

      {notFound ? (
        <div className="ops-card">
          <div className="ops-empty ops-report-state">
            <strong>Incidente non trovato</strong>
            <p className="ops-help">
              Il fascicolo richiesto non esiste o è stato rimosso.
            </p>
            <div className="ops-actions">
              <Link className="ops-btn" to="/ops/incidents">
                Torna all&apos;elenco incidenti
              </Link>
            </div>
          </div>
        </div>
      ) : null}

      {error ? (
        <div className="ops-card">
          <div className="ops-error">{error}</div>
          <div className="ops-actions">
            <button
              type="button"
              className="ops-btn"
              onClick={() => setReloadKey((key) => key + 1)}
            >
              Riprova
            </button>
          </div>
        </div>
      ) : null}

      {reportReady ? (
        <IncidentSheet
          data={data}
          generatedAt={generatedAt}
          incidentId={id}
          operator={user}
        />
      ) : null}
    </div>
  );
}
