import { useEffect, useState } from 'react';
import { Link, NavLink, Outlet } from 'react-router-dom';
import { useAuth } from '../auth';
import { socket } from '../socket';
import './ops.css';

const NAV = [
  { to: '/ops', label: 'Situazione', icon: '◉', end: true },
  { to: '/ops/incidents', label: 'Incidenti', icon: '🔥' },
  { to: '/ops/fleet', label: 'Flotta droni', icon: '🚁' },
  { to: '/ops/missions', label: 'Missioni', icon: '🗺️' },
  { to: '/ops/resources', label: 'Risorse', icon: '🏕️' },
  { to: '/ops/reports', label: 'Report & audit', icon: '📋' },
];

export default function OpsLayout() {
  const { user, logout } = useAuth();
  const [live, setLive] = useState(false);

  // La console è una vista operativa: mantiene il socket live mentre è aperta.
  useEffect(() => {
    socket.connect();
    const on = () => setLive(true);
    const off = () => setLive(false);
    socket.on('connect', on);
    socket.on('disconnect', off);
    return () => {
      socket.off('connect', on);
      socket.off('disconnect', off);
      socket.disconnect();
    };
  }, []);

  return (
    <div className="ops-app">
      <aside className="ops-sidebar">
        <div className="ops-brand">
          <span className="ops-brand-mark">🔥</span>
          <div>
            <strong>Centro Operativo</strong>
            <small>Antincendio · droni</small>
          </div>
        </div>
        <nav className="ops-nav">
          {NAV.map((item) => (
            <NavLink key={item.to} to={item.to} end={item.end} className={({ isActive }) => (isActive ? 'active' : '')}>
              <span aria-hidden="true">{item.icon}</span>
              {item.label}
            </NavLink>
          ))}
        </nav>
        <div className="ops-sidebar-foot">
          <Link to="/">← Dashboard pubblica</Link>
          <span className="ops-version">v1 · ops console</span>
        </div>
      </aside>

      <div className="ops-main">
        <header className="ops-topbar">
          <div className="ops-topbar-title">
            <span className={`ops-live ${live ? 'is-on' : ''}`} />
            {live ? 'Live operativo' : 'Socket offline'}
          </div>
          <div className="ops-user">
            <span className="ops-badge is-muted">{user?.role || 'viewer'}</span>
            <strong>{user?.username || 'operatore'}</strong>
            <button className="ops-btn ops-btn-ghost" onClick={logout}>
              Esci
            </button>
          </div>
        </header>
        <main className="ops-content">
          <Outlet />
        </main>
      </div>
    </div>
  );
}
