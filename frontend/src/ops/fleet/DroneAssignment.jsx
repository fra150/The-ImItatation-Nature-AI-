import { Link } from 'react-router-dom';
import {
  FIRE_STATUS_LABEL,
  MISSION_STATUS_LABEL,
  SEVERITY_LABEL,
  badgeClass,
  fmtDateTime,
} from '../format';
import { missionWaypointCount } from './fleetApi';

export default function DroneAssignment({ drone, assignedFire, activeMission }) {
  const fireCandidate =
    assignedFire && typeof assignedFire === 'object'
      ? assignedFire
      : assignedFire != null
        ? { id: assignedFire }
        : drone?.fireEventId != null
          ? { id: drone.fireEventId }
          : drone?.FireEvent && typeof drone.FireEvent === 'object'
            ? drone.FireEvent
            : null;
  const fire = fireCandidate?.id != null ? fireCandidate : null;
  const mission = activeMission && typeof activeMission === 'object' ? activeMission : null;
  const waypointCount = missionWaypointCount(mission);

  return (
    <div className="ops-card">
      <div className="ops-card-head">
        <h2>Impiego operativo</h2>
      </div>

      <div className="fleet-info-block">
        <span className="fleet-info-label">Incendio assegnato</span>
        {fire ? (
          <>
            <div className="fleet-detail-tags">
              <Link to={`/ops/incidents/${encodeURIComponent(fire.id)}`}>
                {fire.location || `Incendio #${fire.id}`}
              </Link>
              {fire.status && (
                <span className={`ops-badge ${badgeClass(fire.status)}`}>
                  {FIRE_STATUS_LABEL[fire.status] || fire.status}
                </span>
              )}
              {fire.severity && (
                <span className={`ops-badge ${badgeClass(fire.severity)}`}>
                  Gravità {SEVERITY_LABEL[fire.severity] || fire.severity}
                </span>
              )}
            </div>
            {fire.id != null && (
              <div className="fleet-info-actions">
                <Link className="ops-btn ops-btn-ghost" to={`/ops/incidents/${encodeURIComponent(fire.id)}`}>
                  Apri incendio
                </Link>
              </div>
            )}
          </>
        ) : (
          <span className="ops-help">Nessun incendio assegnato al drone.</span>
        )}
      </div>

      <div className="fleet-info-block">
        <span className="fleet-info-label">Missione attiva</span>
        {mission ? (
          <>
            <div className="fleet-detail-tags">
              <strong>{mission.name || `Missione #${mission.id}`}</strong>
              {mission.status && (
                <span className={`ops-badge ${badgeClass(mission.status)}`}>
                  {MISSION_STATUS_LABEL[mission.status] || mission.status}
                </span>
              )}
            </div>
            <span className="ops-help">
              {mission.startedAt ? `Avviata ${fmtDateTime(mission.startedAt)}` : 'Non ancora avviata'}
              {` · ${waypointCount} waypoint`}
            </span>
          </>
        ) : (
          <span className="ops-help">Nessuna missione attiva per questo drone.</span>
        )}
        <div className="fleet-info-actions">
          <Link className="ops-btn ops-btn-ghost" to="/ops/missions">
            Tutte le missioni
          </Link>
        </div>
      </div>
    </div>
  );
}
