import { ArrowUpRight, BellRing } from 'lucide-react';
import { Link } from 'react-router-dom';
import { SEVERITY_LABEL, badgeClass, fmtDateTime, timeAgo } from '../format';

function alertIncidentId(alert) {
  const explicit = alert?.incidentId ?? alert?.fireEventId ?? alert?.fireId;
  if (explicit != null) return explicit;
  // La summary deriva gli alert "incendio senza drone" con id `fire-<id>-unassigned`;
  // l'id dell'incendio è quindi recuperabile anche se il payload non lo espone.
  if (typeof alert?.id === 'string') {
    const match = /^fire-(\d+)-/.exec(alert.id);
    if (match) return match[1];
  }
  return null;
}

function alertTargets(alert) {
  const targets = [];
  if (alert?.droneId != null) {
    targets.push({ to: `/ops/fleet/${alert.droneId}`, label: 'Drone' });
  }
  const incidentId = alertIncidentId(alert);
  if (incidentId != null) {
    targets.push({ to: `/ops/incidents/${incidentId}`, label: 'Incendio' });
  }
  if (targets.length === 0 && alert?.missionId != null) {
    targets.push({ to: '/ops/missions', label: 'Missioni' });
  }
  return targets;
}

/**
 * Allerte derivate dal backend (`summary.alerts`): severità, dettaglio, orario
 * e collegamenti contestuali a drone o incendio quando gli id sono presenti.
 */
export default function AlertsCard({ alerts = [] }) {
  const list = (Array.isArray(alerts) ? alerts : []).filter(Boolean);
  const hasHigh = list.some((alert) => alert.severity === 'high');

  return (
    <div className="ops-card">
      <div className="ops-card-head">
        <h2><BellRing size={18} aria-hidden />Allerte</h2>
        <span className={`ops-badge ${list.length === 0 ? 'is-muted' : hasHigh ? 'is-danger' : 'is-warn'}`}>
          {list.length}
        </span>
      </div>

      {list.length === 0 ? (
        <div className="ops-empty">Nessuna allerta attiva.</div>
      ) : (
        <div className="ops-list">
          {list.map((alert, index) => {
            const targets = alertTargets(alert);
            return (
              <div className={`ops-alert ${badgeClass(alert.severity)}`} key={alert.id ?? `alert-${index}`}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0, flex: '1 1 auto' }}>
                  <div className="ops-actions">
                    <span className={`ops-badge ${badgeClass(alert.severity)}`}>
                      {SEVERITY_LABEL[alert.severity] || alert.severity || 'Info'}
                    </span>
                    <strong>{alert.title || 'Allerta'}</strong>
                  </div>
                  {alert.detail ? <span className="ops-help">{alert.detail}</span> : null}
                  <span className="ops-help" title={fmtDateTime(alert.at)}>
                    {timeAgo(alert.at)}
                  </span>
                </div>

                {targets.length > 0 ? (
                  <div className="ops-actions">
                    {targets.map((target) => (
                      <Link key={target.to} to={target.to} className="ops-badge is-muted" style={{ textDecoration: 'none' }}>
                        {target.label} <ArrowUpRight size={13} aria-hidden />
                      </Link>
                    ))}
                  </div>
                ) : null}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
