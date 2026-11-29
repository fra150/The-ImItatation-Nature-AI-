import { Link } from 'react-router-dom';
import { DRONE_STATUS_LABEL, badgeClass } from '../format';

const droneLabel = (drone) =>
  drone?.identifier || drone?.model || (drone?.id != null ? `Drone #${drone.id}` : 'Drone');

const STATUS_ORDER = { in_use: 0, available: 1, maintenance: 2 };

const isOnline = (drone) => drone?.online === true || drone?.online === 1 || drone?.online === 'true';

const batteryTone = (value) => {
  if (value == null) return '';
  if (value < 20) return 'is-danger';
  if (value < 50) return 'is-warn';
  return '';
};

const linkBadge = (value) => {
  if (value == null) return 'is-muted';
  if (value < 30) return 'is-danger';
  if (value < 70) return 'is-warn';
  return 'is-ok';
};

/**
 * Stato sintetico di ogni drone della flotta: batteria, qualità del link e
 * collegamento al dettaglio. L'elenco arriva da `GET /drones` (la summary
 * espone solo i totali) e viene riordinato mettendo in testa i droni in missione.
 */
export default function FleetStatusCard({ drones = [], error = '' }) {
  const list = (Array.isArray(drones) ? drones : []).filter(Boolean);
  const sorted = [...list].sort((a, b) => {
    const byStatus = (STATUS_ORDER[a.status] ?? 9) - (STATUS_ORDER[b.status] ?? 9);
    if (byStatus !== 0) return byStatus;
    return droneLabel(a).localeCompare(droneLabel(b), 'it');
  });

  return (
    <div className="ops-card">
      <div className="ops-card-head">
        <h2>Stato flotta</h2>
        <div className="ops-actions">
          <span className="ops-badge is-muted">{list.length}</span>
          <Link to="/ops/fleet" className="ops-btn ops-btn-ghost">
            Flotta completa →
          </Link>
        </div>
      </div>

      {error ? (
        <div className="ops-error" role="alert">
          {error}
        </div>
      ) : null}

      {sorted.length === 0 ? (
        error ? null : <div className="ops-empty">Nessun drone registrato.</div>
      ) : (
        <div className="ops-list">
          {sorted.map((drone, index) => {
            const battery = drone.batteryLevel == null ? null : Number(drone.batteryLevel);
            const batteryValue = Number.isFinite(battery) ? Math.max(0, Math.min(100, battery)) : null;
            const link = drone.linkQuality == null ? null : Number(drone.linkQuality);
            const linkValue = Number.isFinite(link) ? Math.round(link) : null;
            const batteryPercent = batteryValue == null ? null : Math.round(batteryValue);
            const online = isOnline(drone);
            const onlineKnown = drone.online !== null && drone.online !== undefined;
            const detailTo = drone.id != null ? `/ops/fleet/${drone.id}` : '/ops/fleet';

            return (
              <div className="ops-list-item" key={drone.id ?? `drone-${index}`}>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0, flex: '1 1 auto' }}>
                  <div className="ops-actions">
                    <strong>{droneLabel(drone)}</strong>
                    <span className={`ops-badge ${badgeClass(drone.status)}`}>
                      {DRONE_STATUS_LABEL[drone.status] || drone.status || '—'}
                    </span>
                    <span className={`ops-badge ${onlineKnown ? (online ? 'is-ok' : 'is-danger') : 'is-muted'}`}>
                      {onlineKnown ? (online ? 'Online' : 'Offline') : 'Stato n/d'}
                    </span>
                  </div>

                  {drone.model ? <span className="ops-help">{drone.model}</span> : null}

                  <div
                    className={`ops-battery ${batteryTone(batteryValue)}`.trim()}
                    title={batteryPercent == null ? 'Batteria non disponibile' : `Batteria ${batteryPercent}%`}
                  >
                    <span style={{ width: `${batteryValue ?? 0}%` }} />
                  </div>

                  <div className="ops-actions">
                    <span className="ops-help">Batteria {batteryPercent == null ? '—' : `${batteryPercent}%`}</span>
                    <span className={`ops-badge ${linkBadge(linkValue)}`}>
                      Link {linkValue == null ? '—' : `${linkValue}%`}
                    </span>
                  </div>
                </div>

                <Link to={detailTo} className="ops-btn ops-btn-ghost">
                  Dettaglio
                </Link>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
