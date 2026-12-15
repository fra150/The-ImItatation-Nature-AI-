import { RefreshCw, ScrollText, Files, FileSpreadsheet, Download, Search, LockKeyhole } from 'lucide-react';
import { useEffect, useState } from 'react';
import { API_BASE, api } from '../api';
import { useAuth } from '../auth';
import { errorMessage, fmtNumber } from './format';
import useRealtimeRefresh from './useRealtimeRefresh';
import AuditLogTable from './reports/AuditLogTable';
import IncidentReportsTable from './reports/IncidentReportsTable';
import ReportSummary from './reports/ReportSummary';
import { AUDIT_ACTIONS, isForbiddenError } from './reports/reportUtils';
import './reports/reports.css';

function normalizeList(data) {
  const items = Array.isArray(data?.items) ? data.items : [];
  const rawCount = data?.count;
  const count =
    rawCount !== null && rawCount !== undefined && Number.isFinite(Number(rawCount))
      ? Number(rawCount)
      : items.length;
  return { items, count };
}

export default function ReportsPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === 'admin';

  const [refreshKey, setRefreshKey] = useState(0);
  const [actionFilter, setActionFilter] = useState('');
  const [entityFilter, setEntityFilter] = useState('');
  const [appliedFilters, setAppliedFilters] = useState({ action: '', entity: '' });

  const [audit, setAudit] = useState(null);
  const [auditLoading, setAuditLoading] = useState(false);
  const [auditError, setAuditError] = useState('');
  const [auditForbidden, setAuditForbidden] = useState(() => user?.role !== 'admin');

  const [incidents, setIncidents] = useState(null);
  const [incidentsLoading, setIncidentsLoading] = useState(true);
  const [incidentsError, setIncidentsError] = useState('');

  const [missionsCount, setMissionsCount] = useState(null);
  const [missionsLoading, setMissionsLoading] = useState(true);
  const [missionsUnavailable, setMissionsUnavailable] = useState(false);

  useRealtimeRefresh(() => setRefreshKey((key) => key + 1));

  useEffect(() => {
    if (!isAdmin) {
      setAudit(null);
      setAuditError('');
      setAuditLoading(false);
      setAuditForbidden(true);
      return undefined;
    }

    let cancelled = false;
    setAuditForbidden(false);
    setAuditError('');
    setAuditLoading(true);

    const params = new URLSearchParams({ limit: '100' });
    if (appliedFilters.action) params.set('action', appliedFilters.action);
    if (appliedFilters.entity) params.set('entity', appliedFilters.entity);

    api(`/api/audit?${params.toString()}`)
      .then((data) => {
        if (!cancelled) setAudit(normalizeList(data));
      })
      .catch((error) => {
        if (cancelled) return;
        setAudit(null);
        if (isForbiddenError(error)) {
          setAuditForbidden(true);
        } else {
          setAuditError(errorMessage(error));
        }
      })
      .finally(() => {
        if (!cancelled) setAuditLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isAdmin, appliedFilters.action, appliedFilters.entity, refreshKey]);

  useEffect(() => {
    let cancelled = false;
    setIncidentsLoading(true);
    setIncidentsError('');

    api('/api/incidents?limit=20')
      .then((data) => {
        if (!cancelled) setIncidents(normalizeList(data));
      })
      .catch((error) => {
        if (cancelled) return;
        setIncidents(null);
        setIncidentsError(errorMessage(error));
      })
      .finally(() => {
        if (!cancelled) setIncidentsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [refreshKey]);

  useEffect(() => {
    let cancelled = false;
    setMissionsLoading(true);
    setMissionsUnavailable(false);

    api('/api/missions?limit=1')
      .then((data) => {
        if (cancelled) return;
        const rawCount = data?.count;
        if (
          rawCount !== null &&
          rawCount !== undefined &&
          Number.isFinite(Number(rawCount))
        ) {
          setMissionsCount(Number(rawCount));
        } else if (Array.isArray(data?.items)) {
          setMissionsCount(data.items.length);
        } else {
          setMissionsCount(null);
          setMissionsUnavailable(true);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setMissionsCount(null);
          setMissionsUnavailable(true);
        }
      })
      .finally(() => {
        if (!cancelled) setMissionsLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [refreshKey]);

  function reloadAll() {
    setRefreshKey((key) => key + 1);
  }

  function handleFilterSubmit(event) {
    event.preventDefault();
    setAudit(null);
    setAppliedFilters({
      action: actionFilter.trim(),
      entity: entityFilter.trim(),
    });
    reloadAll();
  }

  function resetFilters() {
    setActionFilter('');
    setEntityFilter('');
    setAudit(null);
    setAppliedFilters({ action: '', entity: '' });
    reloadAll();
  }

  const filtersActive = Boolean(
    actionFilter.trim() || entityFilter.trim() || appliedFilters.action || appliedFilters.entity,
  );
  const refreshing = auditLoading || incidentsLoading || missionsLoading;
  const auditItems = audit?.items || [];
  const incidentItems = incidents?.items || [];

  return (
    <div className="ops-page report-index">
      <div className="ops-page-head">
        <div>
          <h1 className="ops-title">Report &amp; audit</h1>
          <p className="ops-subtitle">
            Registro azioni, fascicoli incidente ed esportazioni.
          </p>
        </div>
        <div className="ops-actions">
          <button
            type="button"
            className="ops-btn"
            onClick={reloadAll}
            disabled={refreshing}
          >
            <RefreshCw size={16} aria-hidden="true" /> {refreshing ? 'Aggiornamento…' : 'Aggiorna dati'}
          </button>
        </div>
      </div>

      <ReportSummary
        auditCount={audit?.count ?? null}
        incidentsCount={incidents?.count ?? null}
        missionsCount={missionsCount}
        auditRestricted={auditForbidden}
        auditLoading={auditLoading}
        incidentsLoading={incidentsLoading}
        missionsLoading={missionsLoading}
        missionsUnavailable={missionsUnavailable}
      />

      <section className="ops-card">
        <div className="ops-card-head">
          <div>
            <h2 className="case-heading"><ScrollText size={18} aria-hidden="true" /> Registro audit</h2>
            <span className="ops-help">Ultime 100 azioni registrate.</span>
          </div>
          <div className="ops-actions">
            {auditLoading && audit ? <span className="ops-help">Aggiornamento…</span> : null}
            {audit && !auditForbidden ? (
              <span className="ops-badge is-muted">{`${fmtNumber(audit.count)} ${audit.count === 1 ? 'voce' : 'voci'}`}</span>
            ) : null}
          </div>
        </div>

        {auditForbidden ? (
          <div className="ops-empty ops-report-state">
            <LockKeyhole size={22} aria-hidden="true" />
            <strong>Accesso riservato agli amministratori</strong>
            <p className="ops-help">
              Il registro audit è consultabile solo con ruolo amministratore.
            </p>
          </div>
        ) : (
          <>
            <form className="ops-filters" onSubmit={handleFilterSubmit}>
              <label className="ops-field" htmlFor="audit-action-filter">
                <span className="ops-label">Azione</span>
                <input
                  id="audit-action-filter"
                  className="ops-input"
                  list="audit-action-options"
                  value={actionFilter}
                  onChange={(event) => setActionFilter(event.target.value)}
                  placeholder="es. fire.update"
                  autoComplete="off"
                />
              </label>
              <datalist id="audit-action-options">
                {AUDIT_ACTIONS.map((action) => (
                  <option key={action} value={action} />
                ))}
              </datalist>
              <label className="ops-field" htmlFor="audit-entity-filter">
                <span className="ops-label">Entità</span>
                <input
                  id="audit-entity-filter"
                  className="ops-input"
                  value={entityFilter}
                  onChange={(event) => setEntityFilter(event.target.value)}
                  placeholder="es. FireEvent"
                  autoComplete="off"
                />
              </label>
              <button type="submit" className="ops-btn ops-btn-primary" disabled={auditLoading}>
                <Search size={16} aria-hidden="true" /> Aggiorna
              </button>
              {filtersActive ? (
                <button
                  type="button"
                  className="ops-btn ops-btn-ghost"
                  onClick={resetFilters}
                  disabled={auditLoading}
                >
                  Azzera filtri
                </button>
              ) : null}
            </form>

            {auditError ? <div className="ops-error">{auditError}</div> : null}
            {auditLoading && !audit ? (
              <div className="ops-loading">Caricamento registro audit…</div>
            ) : null}
            {!auditLoading && !auditError && audit && auditItems.length === 0 ? (
              <div className="ops-empty">
                Nessuna azione registrata per i filtri selezionati.
              </div>
            ) : null}
            {auditItems.length > 0 ? <AuditLogTable items={auditItems} /> : null}
          </>
        )}
      </section>

      <div className="ops-grid report-archive">
        <section className="ops-card">
          <div className="ops-card-head">
            <div>
              <h2 className="case-heading"><Files size={18} aria-hidden="true" /> Report incidenti</h2>
              <span className="ops-help">Ultimi 20 incidenti registrati.</span>
            </div>
            <div className="ops-actions">
              {incidentsLoading && incidents ? (
                <span className="ops-help">Aggiornamento…</span>
              ) : null}
              {incidents ? (
                <span className="ops-badge is-muted">{`${fmtNumber(incidents.count)} totali`}</span>
              ) : null}
            </div>
          </div>

          {incidentsError ? <div className="ops-error">{incidentsError}</div> : null}
          {incidentsLoading && !incidents ? (
            <div className="ops-loading">Caricamento incidenti…</div>
          ) : null}
          {!incidentsLoading && !incidentsError && incidents && incidentItems.length === 0 ? (
            <div className="ops-empty">Nessun incidente registrato.</div>
          ) : null}
          {incidentItems.length > 0 ? <IncidentReportsTable items={incidentItems} /> : null}
        </section>

        <section className="ops-card">
          <div className="ops-card-head">
            <h2 className="case-heading"><FileSpreadsheet size={18} aria-hidden="true" /> Esportazioni</h2>
          </div>
          <p className="ops-help">
            Scarica il registro completo degli incendi in formato CSV, compatibile con fogli di
            calcolo.
          </p>
          <div className="ops-actions">
            <a
              className="ops-btn ops-btn-primary"
              href={`${API_BASE}/api/fire-events/export.csv`}
              target="_blank"
              rel="noreferrer"
            >
              <Download size={16} aria-hidden="true" /> Scarica CSV incidenti
            </a>
          </div>
          <p className="ops-report-note">
            Il file contiene tutti gli incendi disponibili, non solo quelli elencati in questa
            pagina.
          </p>
        </section>
      </div>
    </div>
  );
}
