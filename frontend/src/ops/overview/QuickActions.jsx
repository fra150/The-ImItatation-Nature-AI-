import { Link } from 'react-router-dom';

/** Scorciatoie alle azioni operative più frequenti dalla situazione generale. */
export default function QuickActions() {
  return (
    <div className="ops-card">
      <div className="ops-card-head">
        <h2>Azioni rapide</h2>
        <span className="ops-help">Scorciatoie operative</span>
      </div>
      <div className="ops-actions">
        <Link to="/ops/incidents" className="ops-btn ops-btn-primary">
          🔥 Gestisci incidenti
        </Link>
        <Link to="/ops/missions/new" className="ops-btn">
          🗺️ Pianifica missione
        </Link>
        <Link to="/ops/fleet" className="ops-btn ops-btn-ghost">
          🚁 Gestisci flotta
        </Link>
      </div>
    </div>
  );
}
