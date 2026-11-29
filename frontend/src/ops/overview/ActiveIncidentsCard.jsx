import { Link } from 'react-router-dom';
import { FIRE_STATUS_LABEL, SEVERITY_LABEL, badgeClass, fmtDateTime, timeAgo } from '../format';

const incidentLabel = (incident) =>
  incident?.location || incident?.areaName || (incident?.id != null ? `Incendio #${incident.id}` : 'Incendio');

const areaLabel = (incident) => incident?.areaName || incident?.area?.name || '—';

const startOf = (incident) => incident?.startTime || incident?.detectedAt;

const assignedDrones = (incident) => (Array.isArray(incident?.assignedDrones) ? incident.assignedDrones : []);

/**
 * Tabella degli incendi non ancora estinti (già filtrati dal genitore).
 * Tutte le celle degradano a "—" quando il backend non invia il campo.
 */
export default function ActiveIncidentsCard({ incidents = [], error = '' }) {
  const list = (Array.isArray(incidents) ? incidents : []).filter(Boolean);

  return (
    <div className="ops-card">
      <div className="ops-card-head">
        <h2>Incendi attivi</h2>
        <div className="ops-actions">
          {list.length > 0 ? <span className="ops-badge is-danger">{list.length}</span> : null}
          <Link to="/ops/incidents" className="ops-btn ops-btn-ghost">
            Tutti gli incidenti →
          </Link>
        </div>
      </div>

      {error ? (
        <div className="ops-error" role="alert">
          {error}
        </div>
      ) : null}

      {list.length === 0 ? (
        error ? null : <div className="ops-empty">Nessun incendio attivo tra gli incidenti recenti.</div>
      ) : (
        <div className="ops-table-wrap">
          <table className="ops-table">
            <thead>
              <tr>
                <th scope="col">Località</th>
                <th scope="col">Severità</th>
                <th scope="col">Stato</th>
                <th scope="col">Area</th>
                <th scope="col">Droni assegnati</th>
                <th scope="col">Tempo</th>
              </tr>
            </thead>
            <tbody>
              {list.map((incident, index) => {
                const drones = assignedDrones(incident);
                const startedAt = startOf(incident);
                return (
                  <tr key={incident.id ?? `incident-${index}`}>
                    <td>
                      {incident.id != null ? (
                        <Link to={`/ops/incidents/${incident.id}`}>{incidentLabel(incident)}</Link>
                      ) : (
                        incidentLabel(incident)
                      )}
                    </td>
                    <td>
                      <span className={`ops-badge ${badgeClass(incident.severity)}`}>
                        {SEVERITY_LABEL[incident.severity] || incident.severity || '—'}
                      </span>
                    </td>
                    <td>
                      <span className={`ops-badge ${badgeClass(incident.status)}`}>
                        {FIRE_STATUS_LABEL[incident.status] || incident.status || '—'}
                      </span>
                    </td>
                    <td>{areaLabel(incident)}</td>
                    <td>
                      {drones.length === 0 ? (
                        <span className="ops-help">Nessuno</span>
                      ) : (
                        <div className="ops-actions">
                          {drones.map((drone, droneIndex) => {
                            const label = drone?.identifier || drone?.model || (drone?.id != null ? `#${drone.id}` : 'Drone');
                            return drone?.id != null ? (
                              <Link
                                key={drone.id}
                                to={`/ops/fleet/${drone.id}`}
                                className="ops-badge is-muted"
                                title={drone.model || label}
                              >
                                {label}
                              </Link>
                            ) : (
                              <span key={`drone-${droneIndex}`} className="ops-badge is-muted">
                                {label}
                              </span>
                            );
                          })}
                        </div>
                      )}
                    </td>
                    <td>
                      <span title={fmtDateTime(startedAt)}>{timeAgo(startedAt)}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
