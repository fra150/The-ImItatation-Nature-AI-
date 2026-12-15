import { Link } from 'react-router-dom';
import { ArrowRight, BatteryMedium, ChevronRight, Drone, Signal } from 'lucide-react';
import { DRONE_STATUS_LABEL, badgeClass } from '../format';

const droneLabel = d => d.identifier || d.model || `Drone #${d.id ?? '—'}`;
const order = { in_use: 0, available: 1, maintenance: 2 };
const percent = n => n == null || !Number.isFinite(Number(n)) ? '—' : Math.max(0, Math.min(100, Math.round(n))) + '%';

function FleetChart({ list, summary }) {
  const groups = [
    ['available', 'Disponibili', '#138466'],
    ['in_use', 'In missione', '#477fc6'],
    ['maintenance', 'Manutenzione', '#e3a034'],
    ['other', 'Altro', '#738680'],
  ];
  const counts = list.reduce((totals, drone) => {
    const key = Object.hasOwn(order, drone.status) ? drone.status : 'other';
    totals[key] = (totals[key] || 0) + 1;
    return totals;
  }, {});
  const slices = groups.filter(([key]) => key !== 'other' || counts.other);
  let edge = 0;
  const gradient = slices.map(([key, , color]) => {
    const start = edge;
    edge += 100 * (counts[key] || 0) / list.length;
    return `${color} ${start}% ${edge}%`;
  });
  return (
    <div className="ov-chart">
      <div className="ov-ring" style={{ background: `conic-gradient(${gradient.join(',')})` }}>
        <div><strong>{list.length}</strong>Droni</div>
      </div>
      <div className="ov-legend">
        {slices.map(([key, label, color]) => (
          <span key={key}><i style={{ background: color }} />{label}<b>{counts[key] || 0}</b></span>
        ))}
        <span><BatteryMedium size={16} aria-hidden />Batterie basse<b>{summary?.lowBattery ?? '—'}</b></span>
      </div>
    </div>
  );
}

export default function FleetStatusCard({ drones = [], error, summary }) {
  const list = drones.filter(Boolean).sort((a, b) =>
    (order[a.status] ?? 9) - (order[b.status] ?? 9) || droneLabel(a).localeCompare(droneLabel(b), 'it'));
  return (
    <section className="ops-card">
      <div className="ops-card-head">
        <h2><Drone size={20} aria-hidden />Stato flotta</h2>
        <Link to="/ops/fleet" className="ov-link">Flotta completa <ArrowRight size={15} aria-hidden /></Link>
      </div>
      {error && <div className="ops-error" role="alert">{error}</div>}
      {!error && !list.length && <div className="ops-empty">Nessun drone registrato.</div>}
      {list.length > 0 && <FleetChart list={list} summary={summary} />}
      <div className="ov-rows">
        {list.map((d, i) => {
          const online = [true, 1, 'true'].includes(d.online);
          return (
            <Link key={d.id ?? i} className="ov-drone" to={d.id == null ? '/ops/fleet' : `/ops/fleet/${d.id}`}>
              <div>
                <div className="ov-line">
                  <strong>{droneLabel(d)}</strong>
                  <span className={`ops-badge ${badgeClass(d.status)}`}>{DRONE_STATUS_LABEL[d.status] ?? d.status ?? '—'}</span>
                </div>
                <div className="ov-line ov-note">
                  {d.identifier && d.model && <span>{d.model}</span>}
                  <span>{d.online == null ? 'Stato n/d' : online ? 'Online' : 'Offline'}</span>
                  <span className={d.batteryLevel != null && d.batteryLevel < 20 ? 'ov-low' : ''}>
                    <BatteryMedium size={17} aria-label="Batteria" />{percent(d.batteryLevel)}
                  </span>
                  <span><Signal size={15} aria-label="Segnale" />{percent(d.linkQuality)}</span>
                </div>
              </div>
              <ChevronRight size={17} aria-hidden />
            </Link>
          );
        })}
      </div>
    </section>
  );
}
