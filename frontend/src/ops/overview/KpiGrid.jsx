import { Link } from 'react-router-dom';
import { Drone, Flame, RadioTower, Route } from 'lucide-react';
import { fmtNumber } from '../format';

const count = n => n == null || n === '' ? '—' : fmtNumber(n);

export default function KpiGrid({ summary }) {
  const { drones, sensors, missions, incidents } = summary;
  const items = [
    ['incidents', Flame, 'Incendi attivi', incidents?.active, `${count(incidents?.in_progress)} in corso`],
    ['fleet', Drone, 'Droni online', drones?.online, `Su ${count(drones?.total)} in flotta`],
    ['missions', Route, 'Missioni attive', missions?.active, `${count(missions?.planned)} pianificate`],
    ['resources', RadioTower, 'Sensori attivi', sensors?.active, `Su ${count(sensors?.total)} sensori`],
  ];
  return (
    <div className="ov-kpis">
      {items.map(([page, Icon, label, value, note]) => (
        <Link key={page} className={`ops-kpi ov-${page}`} to={`/ops/${page}`}>
          <span className="ov-icon"><Icon size={21} aria-hidden /></span>
          <span className="ov-label">{label}</span>
          <strong>{count(value)}</strong>
          <span className="ov-note">{value == null ? 'Dato non disponibile' : note}</span>
        </Link>
      ))}
    </div>
  );
}
