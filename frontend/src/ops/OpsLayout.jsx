import { useEffect, useRef, useState } from 'react';
import { Link, NavLink, Outlet, useLocation } from 'react-router-dom';
import { ArrowUpRight, ChartNoAxesCombined, ChevronRight, Drone, Flame, Layers, LayoutGrid, LogOut, Map, PanelLeft, Route, WifiOff } from 'lucide-react';
import { useAuth } from '../auth';
import Brand from '../components/Brand';
import Landscape from '../components/Landscape';
import { socket, watchSocketAuth } from '../socket';
import './ops.css';

const NAV = [
  { to: '/ops', label: 'Situazione', short: 'Stato', icon: LayoutGrid, end: true },
  { to: '/ops/incidents', label: 'Incidenti', icon: Flame },
  { to: '/ops/fleet', label: 'Flotta droni', short: 'Flotta', icon: Drone },
  { to: '/ops/missions', label: 'Missioni', icon: Route },
  { to: '/ops/resources', label: 'Risorse', icon: Layers },
  { to: '/ops/reports', label: 'Report & audit', short: 'Report', icon: ChartNoAxesCombined },
];

export default function OpsLayout() {
  const { user, logout } = useAuth();
  const [live, setLive] = useState(socket.connected);
  const [compact, setCompact] = useState(false);
  const content = useRef(null);
  const nav = useRef(null);
  const { pathname } = useLocation();
  const current = NAV.slice(1).find(item => pathname.startsWith(item.to)) || NAV[0];
  const username = user?.username || 'operatore';

  useEffect(() => {
    content.current.scrollTop = 0;
    nav.current.querySelector('.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [pathname]);

  useEffect(watchSocketAuth, []);
  useEffect(() => {
    const on = () => setLive(true);
    const off = () => setLive(false);
    socket.on('connect', on);
    socket.on('disconnect', off);
    socket.connect();
    return () => {
      socket.off('connect', on);
      socket.off('disconnect', off);
      socket.disconnect();
    };
  }, []);

  return (
    <div className={compact ? 'ops-app is-compact' : 'ops-app'}>
      <aside className="ops-sidebar">
        <Link to="/" className="ops-brand" aria-label="Nature AI · Dashboard"><Brand /></Link>
        <div className="ops-nav-caption">Centro operativo</div>
        <nav className="ops-nav" ref={nav} aria-label="Centro operativo">
          {NAV.map(({to, label, short, icon: Icon, end}) => (
            <NavLink key={to} to={to} end={end} aria-label={label} title={label}>
              <Icon size={19} aria-hidden="true" />
              <span>{label}</span><span className="ops-nav-short">{short || label}</span>
            </NavLink>
          ))}
        </nav>
        <div className="ops-sidebar-foot">
          <Landscape kind="areas" />
          <Link to="/" title="Dashboard" aria-label="Dashboard">
            <Map size={18}/><span>Dashboard</span><ArrowUpRight size={16}/>
          </Link>
        </div>
      </aside>

      <div className="ops-main">
        <header className="ops-topbar">
          <div className="ops-trail">
            <button type="button" aria-label={compact ? 'Espandi menu' : 'Riduci menu'}
              aria-expanded={!compact} onClick={() => setCompact(value => !value)}><PanelLeft size={18}/></button>
            <Link to="/ops">Centro operativo</Link><ChevronRight size={15}/><strong>{current.label}</strong>
          </div>
          <div className="ops-user">
            <span className={live ? 'ops-status online' : 'ops-status'} role="status">
              {live ? <><i />In diretta</> : <><WifiOff size={14}/>Offline</>}
            </span>
            <span className="ops-avatar" aria-hidden="true">{username.slice(0, 2).toUpperCase()}</span>
            <div className="ops-identity"><strong>{username}</strong><small>{{admin: 'Amministratore', operator: 'Operatore', viewer: 'Osservatore'}[user?.role] || 'Osservatore'}</small></div>
            <button className="ops-exit" onClick={logout} title="Esci" aria-label="Esci"><LogOut size={18}/></button>
          </div>
        </header>
        <main className="ops-content" ref={content}><Outlet /></main>
      </div>
    </div>
  );
}
