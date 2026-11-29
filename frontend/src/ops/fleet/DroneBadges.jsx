import { DRONE_STATUS_LABEL, badgeClass } from '../format';

export function DroneStatusBadge({ status }) {
  return (
    <span className={`ops-badge ${badgeClass(status)}`}>
      {DRONE_STATUS_LABEL[status] || status || 'Stato sconosciuto'}
    </span>
  );
}

export function OnlineBadge({ online }) {
  return (
    <span className={`ops-badge ${online ? 'is-ok' : 'is-danger'}`}>
      {online ? '● Online' : '○ Offline'}
    </span>
  );
}
