import { ChevronRight } from 'lucide-react';
import { Fragment } from 'react';
import { Link } from 'react-router-dom';
import { fmtDateTime } from '../format';
import { MissionStatusBadge } from './MissionBadges';
import { WaypointReadList } from './WaypointList';
import { droneIdOf, droneLabel, fireIdOf, fireLabel, parseWaypoints } from './missionUtils';

// Tabella missioni con riga espandibile (waypoint + note) e azioni operative.
export default function MissionsTable({
  missions = [],
  canWrite = false,
  expandedId = null,
  onToggle,
  onAbort,
  onDispatch,
  busy = null,
}) {
  const columns = canWrite ? 9 : 8;

  return (
    <div className="ops-table-wrap missions-table-wrap">
      <table className="ops-table">
        <thead>
          <tr>
            <th>Missione</th>
            <th>Drone</th>
            <th>Incendio</th>
            <th>Stato</th>
            <th>Waypoint</th>
            <th>Creata</th>
            <th>Avviata</th>
            <th>Conclusa</th>
            {canWrite && <th>Azioni</th>}
          </tr>
        </thead>
        <tbody>
          {missions.map((mission) => {
            const waypoints = parseWaypoints(mission.waypoints);
            const droneId = droneIdOf(mission);
            const fireId = fireIdOf(mission);
            const drone = { ...(mission.drone || {}), id: mission.drone?.id ?? droneId };
            const fire = { ...(mission.fireEvent || {}), id: mission.fireEvent?.id ?? fireId };
            const expanded = String(expandedId) === String(mission.id);
            const isBusy = String(busy?.id) === String(mission.id);
            const canAbort = mission.status === 'planned' || mission.status === 'active';
            const canDispatch = mission.status === 'planned';
            const missionName = mission.name || `Missione #${mission.id}`;

            return (
              <Fragment key={mission.id}>
                <tr className="mission-entry">
                  <td data-label="Missione">
                    <div className="missions-name-cell">
                      <button
                        type="button"
                        className="missions-expand"
                        aria-expanded={expanded}
                        aria-label={`${expanded ? 'Nascondi' : 'Mostra'} waypoint di ${missionName}`}
                        onClick={() => onToggle(mission.id)}
                      >
                        <ChevronRight size={17} aria-hidden="true" />
                      </button>
                      <div className="missions-name">
                        <strong>{missionName}</strong>
                        <small className="missions-muted">#{mission.id}</small>
                      </div>
                    </div>
                  </td>
                  <td data-label="Drone">
                    {droneId != null ? (
                      <Link to={`/ops/fleet/${droneId}`}>{droneLabel(drone) || `Drone #${droneId}`}</Link>
                    ) : (
                      <span className="ops-help">—</span>
                    )}
                  </td>
                  <td data-label="Incendio">
                    {fireId != null ? (
                      <Link to={`/ops/incidents/${fireId}`}>{fireLabel(fire) || `Incendio #${fireId}`}</Link>
                    ) : (
                      <span className="ops-help">—</span>
                    )}
                  </td>
                  <td data-label="Stato">
                    <MissionStatusBadge status={mission.status} />
                  </td>
                  <td data-label="Waypoint">{waypoints.length}</td>
                  <td data-label="Creata">{fmtDateTime(mission.createdAt)}</td>
                  <td data-label="Avviata">{fmtDateTime(mission.startedAt)}</td>
                  <td data-label="Conclusa">{fmtDateTime(mission.completedAt)}</td>
                  {canWrite && (
                    <td className="missions-actions-cell">
                      <div className="ops-actions">
                        {canDispatch && (
                          <button
                            type="button"
                            className="ops-btn ops-btn-ghost"
                            disabled={isBusy}
                            onClick={() => onDispatch(mission)}
                          >
                            {isBusy && busy?.action === 'dispatch' ? 'Invio…' : 'Invia di nuovo'}
                          </button>
                        )}
                        {canAbort && (
                          <button
                            type="button"
                            className="ops-btn ops-btn-danger"
                            disabled={isBusy}
                            onClick={() => onAbort(mission)}
                          >
                            {isBusy && busy?.action === 'abort' ? 'Annullo…' : 'Annulla'}
                          </button>
                        )}
                        {!canAbort && !canDispatch && <span className="ops-help">—</span>}
                      </div>
                    </td>
                  )}
                </tr>
                {expanded && (
                  <tr className="missions-expanded-row">
                    <td colSpan={columns}>
                      <div className="missions-expanded">
                        <div className="missions-expanded-head">
                          <strong>Waypoint ({waypoints.length})</strong>
                          {mission.notes && <span className="missions-muted">Note: {mission.notes}</span>}
                        </div>
                        <WaypointReadList waypoints={waypoints} />
                      </div>
                    </td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
