import { Link } from 'react-router-dom';
import { ArrowRight, Clock3, Drone, Flame } from 'lucide-react';
import { FIRE_STATUS_LABEL, SEVERITY_LABEL, badgeClass, fmtDateTime, timeAgo } from '../format';

export default function ActiveIncidentsCard({ incidents = [], error }) {
  return (
    <section className="ops-card">
      <div className="ops-card-head">
        <h2><Flame size={19} aria-hidden />Incendi attivi</h2>
        <Link to="/ops/incidents" className="ov-link">Tutti gli incidenti <ArrowRight size={15} aria-hidden /></Link>
      </div>
      {error && <div className="ops-error" role="alert">{error}</div>}
      {!error && !incidents.length && <div className="ops-empty">Nessun incendio attivo tra gli incidenti recenti.</div>}
      <div className="ov-rows">
        {incidents.map((incident, i) => {
          const { id, severity, status, assignedDrones } = incident;
          const area = incident.areaName || incident.area?.name;
          const name = incident.location || area || `Incendio #${id ?? '—'}`;
          const start = incident.startTime || incident.detectedAt;
          return (
            <article key={id ?? i}>
              <div className="ov-line">
                {id == null ? <strong>{name}</strong> : <Link to={`/ops/incidents/${id}`}>{name}</Link>}
                <span className={`ops-badge ${badgeClass(severity)}`}>{SEVERITY_LABEL[severity] || severity || '—'}</span>
                <span className={`ops-badge ${badgeClass(status)}`}>{FIRE_STATUS_LABEL[status] || status || '—'}</span>
              </div>
              <div className="ov-line ov-note">
                {area && name !== area && <span>{area}</span>}
                <span title={fmtDateTime(start)}><Clock3 size={14} aria-hidden />{timeAgo(start)}</span>
                <span><Drone size={15} aria-hidden />{assignedDrones?.length ? 'Droni' : 'Nessun drone assegnato'}</span>
                {Array.isArray(assignedDrones) && assignedDrones.map((d, j) => {
                  const label = d?.identifier || d?.model || `#${d?.id ?? '—'}`;
                  return d?.id != null ? <Link key={d.id} to={`/ops/fleet/${d.id}`}>{label}</Link> : <span key={j}>{label}</span>;
                })}
              </div>
            </article>
          );
        })}
      </div>
    </section>
  );
}
