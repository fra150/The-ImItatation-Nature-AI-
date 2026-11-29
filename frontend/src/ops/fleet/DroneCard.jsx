import { Link } from 'react-router-dom';
import { fmtDateTime, timeAgo } from '../format';
import { DroneStatusBadge, OnlineBadge } from './DroneBadges';
import Meter from './Meter';
import {
  asNumber,
  batteryTone,
  droneAreaName,
  droneSubtitle,
  droneTitle,
  isDroneOnline,
  linkTone,
} from './fleetApi';

export default function DroneCard({ drone, areas = [], canEdit, canDelete, onEdit, onDelete }) {
  const battery = asNumber(drone.batteryLevel);
  const link = asNumber(drone.linkQuality);
  const areaName = droneAreaName(drone, areas);

  return (
    <article className="ops-drone-card fleet-card">
      <div className="fleet-card-head">
        <div className="fleet-card-id">
          <Link className="fleet-card-title" to={`/ops/fleet/${encodeURIComponent(drone.id)}`}>
            {droneTitle(drone)}
          </Link>
          <span className="fleet-card-sub">{droneSubtitle(drone)}</span>
        </div>
        <DroneStatusBadge status={drone.status} />
      </div>

      <div className="fleet-card-tags">
        <OnlineBadge online={isDroneOnline(drone)} />
        <span className="ops-badge is-muted">{areaName || 'Area non assegnata'}</span>
      </div>

      <Meter label="Batteria" value={battery} tone={batteryTone(battery)} />
      <Meter label="Qualità link" value={link} tone={linkTone(link)} />

      <div className="fleet-card-meta">
        <span>Ultima telemetria</span>
        <strong title={drone.lastSeenAt ? fmtDateTime(drone.lastSeenAt) : undefined}>
          {drone.lastSeenAt ? timeAgo(drone.lastSeenAt) : '—'}
        </strong>
      </div>

      <div className="fleet-card-actions">
        <Link className="ops-btn ops-btn-ghost" to={`/ops/fleet/${encodeURIComponent(drone.id)}`}>
          Dettaglio
        </Link>
        {canEdit && (
          <button type="button" className="ops-btn" onClick={() => onEdit?.(drone)}>
            Modifica
          </button>
        )}
        {canDelete && (
          <button type="button" className="ops-btn ops-btn-danger" onClick={() => onDelete?.(drone)}>
            Elimina
          </button>
        )}
      </div>
    </article>
  );
}
