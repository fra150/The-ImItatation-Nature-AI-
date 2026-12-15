import { Link } from 'react-router-dom';
import { Flame, Drone, Route } from 'lucide-react';

export default function QuickActions() {
  return (
    <nav className="ov-quick" aria-label="Azioni rapide">
      <Link to="/ops/incidents"><Flame aria-hidden size={17} /> Gestisci incidenti</Link>
      <Link to="/ops/missions/new"><Route aria-hidden size={17} /> Pianifica missione</Link>
      <Link to="/ops/fleet"><Drone aria-hidden size={17} /> Gestisci flotta</Link>
    </nav>
  );
}
