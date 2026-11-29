import { MISSION_STATUS_LABEL, badgeClass } from '../format';

export function MissionStatusBadge({ status }) {
  if (!status) return <span className="ops-badge is-muted">—</span>;
  return (
    <span className={`ops-badge ${badgeClass(status)}`}>{MISSION_STATUS_LABEL[status] || status}</span>
  );
}

export function PublishedBadge({ published, dispatched = false }) {
  if (published === true) return <span className="ops-badge is-ok">Pubblicata sul drone</span>;
  if (published === false) {
    return (
      <span className={`ops-badge ${dispatched ? 'is-warn' : 'is-muted'}`}>
        {dispatched ? 'Non pubblicata' : 'Non inviata'}
      </span>
    );
  }
  if (dispatched) return <span className="ops-badge is-warn">Invio richiesto</span>;
  return <span className="ops-badge is-muted">Invio non richiesto</span>;
}
