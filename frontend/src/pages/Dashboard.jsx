import { useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowRight, ArrowUpRight, Bell, CalendarDays, ChevronRight, CircleCheck, Clock3, Download, Drone, Flame,
  LayoutDashboard, LogOut, MapPin, Menu, Mountain, RadioTower, RefreshCw, Route, ChartNoAxesColumn, TriangleAlert,
  Trees, Wind, X, Navigation, LocateFixed, Satellite, SlidersHorizontal, Activity } from 'lucide-react';
import { API_BASE } from '../api';
import { useAuth } from '../auth';
import { useDashboardData } from '../hooks/useDashboardData';
import { ROLE_LABEL, DRONE_STATUS_LABEL, SEVERITY_LABEL, FIRE_STATUS_LABEL, timeAgo, fmtDateTime } from '../ops/format';
import Brand from '../components/Brand';
import Landscape from '../components/Landscape';
import MapView from '../components/MapView';
import EEPanel from '../components/EEPanel';
import DroneCommander from '../components/DroneCommander';
import DroneHistory from '../components/DroneHistory';
import './dashboard.css';

const nav = [
  ['Dashboard', '/', LayoutDashboard], ['Incidenti', '/ops/incidents', Flame],
  ['Flotta', '/ops/fleet', Drone], ['Missioni', '/ops/missions', Route],
  ['Risorse', '/ops/resources', Trees], ['Report', '/ops/reports', ChartNoAxesColumn],
];
const resources = { areas: 'Aree', sensors: 'Sensori', drones: 'Droni', fires: 'Incendi' };
const tabs = [
  ['areas', 'Aree', Mountain], ['sensors', 'Sensori', RadioTower], ['history', 'Telemetria', Activity],
  ['command', 'Comandi', SlidersHorizontal], ['satellite', 'Satellite', Satellite],
];
const rank = { high: 3, medium: 2, low: 1 };
const same = (a,b) => a != null && b != null && String(a) === String(b);
const areaName = (areas, id) => areas.find(a => same(a.id, id))?.name || 'Area non indicata';
const roleOf = user => ROLE_LABEL[user?.role] || 'Osservatore';

function Header({ user, logout, active, offline, inactive, errors, live }) {
  const [menu, setMenu] = useState('');
  const head = useRef(null);
  const notices = [
    ...Object.keys(errors).map(key => [resources[key] + ': dati non aggiornati', '/']),
    ...active.map(f => ['Incendio · ' + f.location, '/ops/incidents/' + f.id]),
    ...offline.map(d => [d.identifier + ' offline', '/ops/fleet/' + d.id]),
    ...inactive.map(s => [s.name + ' non attivo', '/ops/resources?tab=sensors']),
  ];
  useEffect(() => {
    const hide = e => { if (!head.current?.contains(e.target) || e.key === 'Escape') setMenu(''); };
    document.addEventListener('pointerdown', hide);
    document.addEventListener('keydown', hide);
    return () => { document.removeEventListener('pointerdown', hide); document.removeEventListener('keydown', hide); };
  }, []);
  return <header className="na-header" ref={head}>
    <div className="na-width na-header-in">
      <button className="na-icon na-hamburger" aria-expanded={menu==='nav'} aria-label="Menu" onClick={()=>setMenu(menu==='nav'?'':'nav')}>
        {menu==='nav'? <X/> : <Menu/>}
      </button>
      <Link to="/" className="na-logo" onClick={()=>setMenu('')}><Brand/></Link>
      <nav className={menu==='nav'?'open':''} aria-label="Principale">
        {nav.map(([title,to,Icon]) => <Link key={to} to={to} aria-current={to==='/'?'page':undefined} onClick={()=>setMenu('')}>
          <Icon size={17}/>{title}
        </Link>)}
      </nav>
      <span className={'na-live '+(live?'':'off')} title={live?'Canale in tempo reale connesso':'Canale in tempo reale disconnesso'}>
        <i/>{live?'In diretta':'Disconnesso'}
      </span>
      <button className="na-icon na-bell" aria-label={'Avvisi ('+notices.length+')'} aria-expanded={menu==='notices'}
        onClick={()=>setMenu(menu==='notices'?'':'notices')}><Bell size={20}/>{notices.length>0 && <b/>}</button>
      <div className="na-account">
        <span className="na-avatar">{user?.username?.slice(0,2).toUpperCase() || 'U'}</span>
        <div><strong>{user?.username}</strong><small>{roleOf(user)}</small></div>
        <button className="na-icon" aria-label="Esci" title="Esci" onClick={logout}><LogOut size={18}/></button>
      </div>
      {menu==='notices' && <div className="na-notices">
        <h2>Avvisi <button className="na-icon" aria-label="Chiudi avvisi" onClick={()=>setMenu('')}><X size={17}/></button></h2>
        {!notices.length && <p>Nessun avviso.</p>}
        {notices.map(([label, to],i)=><Link key={i} to={to} onClick={()=>setMenu('')}>{label}<ChevronRight size={15}/></Link>)}
      </div>}
    </div>
  </header>;
}

function Summary({ data, active, openTab }) {
  const { drones, areas, sensors, errors, loading, updatedAt } = data;
  const stats = [
    ['fires', Flame, 'Incendi attivi', active.length, active.filter(f=>f.severity==='high').length+' ad alta gravità', '/ops/incidents'],
    ['areas', Trees, 'Aree monitorate', areas.length, areas.filter(a=>a.riskLevel==='high').length+' ad alto rischio'],
    ['drones', Drone, 'Flotta droni', drones.length, drones.filter(d=>d.online===true).length+' online', '/ops/fleet'],
    ['sensors', RadioTower, 'Sensori', sensors.length, sensors.filter(s=>s.status==='active').length+' attivi'],
  ];
  return <section className="na-stats" aria-label="Indicatori">
    {stats.map(([kind,Icon,title,count,note,to])=>{
      const content = <>
        <Landscape kind={kind}/>
        <span className="na-label"><span><Icon size={19}/></span>{title}</span>
        <span className="na-amount">
          <strong>{errors[kind] || (!updatedAt && loading) ? '—' : count}</strong>
          <small>{errors[kind] ? 'Non disponibile' : !updatedAt && loading ? 'Caricamento…' : note}</small>
        </span>
      </>;
      const className = 'na-card na-stat na-'+kind;
      return to ? <Link key={kind} className={className} to={to}>{content}</Link> :
        <button key={kind} className={className} onClick={()=>openTab(kind)}>{content}</button>;
    })}
  </section>;
}

function PanelTitle({ title, to, label }) {
  return <div className="na-panel-title"><h2>{title}</h2><Link to={to}>{label}<ArrowRight size={15}/></Link></div>;
}

function Incidents({ active, data, focus }) {
  return <section className="na-card na-incidents">
    <PanelTitle title="Incendi attivi" label="Tutti" to="/ops/incidents"/>
    <div className="na-feed">
      {!active.length && <div className="na-empty">
        {data.errors.fires ? 'Dati incendi non disponibili' : data.loading ? 'Caricamento…' : <><CircleCheck size={23}/>Nessun incendio attivo</>}
      </div>}
      {active.map(f=>{
        const estimate=data.spreadByFireId[f.id];
        const stamp=f.startTime || f.detectedAt;
        return <article key={f.id}>
          <div className="na-fire-line">
            <span className={'na-severity '+f.severity}><i/>Gravità {SEVERITY_LABEL[f.severity]?.toLowerCase() || 'n.d.'}</span>
            <time title={fmtDateTime(stamp)}><Clock3 size={14}/>{timeAgo(stamp)}</time>
          </div>
          <div className="na-fire-name">
            <div><Link to={'/ops/incidents/'+f.id}>{f.location || 'Incendio #'+f.id}<ChevronRight size={19}/></Link>
              <p><MapPin size={14}/>{areaName(data.areas, f.areaId)}<span>·</span>{FIRE_STATUS_LABEL[f.status]}</p>
            </div>
            <button className="na-icon" title="Mostra sulla mappa" aria-label="Mostra sulla mappa" onClick={()=>focus('fires',f)}><LocateFixed size={19}/></button>
          </div>
          {estimate?.available && Number.isFinite(estimate.windSpeedMs) ?
            <div className="na-wind" title={'Lettura del '+fmtDateTime(estimate.weatherDate)}>
              <Wind size={17}/>Vento <b>{Math.round(estimate.windSpeedMs*3.6)} km/h</b>
              <span/><Navigation size={14} style={{transform:'rotate('+(estimate.bearingDeg-45)+'deg)'}}/>Verso <b>{estimate.bearingDeg}°</b>
            </div> : <div className="na-wind"><Wind size={17}/>Dati vento non disponibili</div>}
        </article>;
      })}
    </div>
  </section>;
}

function Fleet({ data }) {
  return <section className="na-card na-fleet">
    <PanelTitle title="Flotta droni" to="/ops/fleet" label="Gestisci"/>
    <div className="na-fleet-list">
      {!data.drones.length && <div className="na-empty">{data.errors.drones?'Dati flotta non disponibili': data.loading?'Caricamento…':'Nessun drone registrato'}</div>}
      {data.drones.map(d=>{
        const level = Number.isFinite(d.batteryLevel) ? Math.min(100, Math.max(0,d.batteryLevel)) : null;
        return <Link key={d.id} to={'/ops/fleet/'+d.id} title={d.identifier + (d.linkQuality != null ? ' · Segnale ' + d.linkQuality + '%' : '')}>
          <span className="na-copter"><Drone size={22}/></span>
          <div><strong>{d.model || d.identifier}</strong><small>
            <i className={d.online?'on':''}/>{d.online ? 'Online' : d.online===false?'Offline':'Stato ignoto'} · {DRONE_STATUS_LABEL[d.status] || d.status}
          </small></div>
          <span className="na-battery" aria-label="Batteria"><i><b style={{width:(level??0)+'%',background:level<=25?'#dc603e':level<50?'#e6a024':'#179573'}}/></i>
            {level===null?'—':level+'%'}</span><ChevronRight size={16}/>
        </Link>;
      })}
    </div>
  </section>;
}

function Tools({ data, focus, tab, openTab }) {
  return <section className="na-card na-tools" id="strumenti" aria-label="Dettagli e strumenti">
    <div className="na-tool-tabs">
      {tabs.map(([key,label,Icon])=><button key={key} aria-pressed={tab===key} onClick={()=>openTab(key,false)}><Icon size={17}/>{label}</button>)}
    </div>
    {['areas','sensors'].includes(tab) && <div className="na-resources">
      {!data[tab].length && <div className="na-empty">{data.errors[tab]?'Dati non disponibili':data.loading?'Caricamento…':'Nessun risultato'}</div>}
      {data[tab].map(r=><button key={r.id} onClick={()=>focus(tab,r)}>
        {tab==='areas'? <Trees size={20}/> : <RadioTower size={20}/>}
        <span><strong>{r.name}</strong><small>{tab==='areas' ? r.description : areaName(data.areas,r.AreaId ?? r.areaId)}</small></span>
        {tab==='areas' ? <span className={'na-risk '+r.riskLevel}>Rischio {({low:'basso',medium:'medio',high:'alto'})[r.riskLevel] || 'n.d.'}</span> :
          <span className="na-risk">{r.status==='active'?'Attivo':r.status==='inactive'?'Inattivo':'Errore'}</span>}
        <LocateFixed size={17}/>
      </button>)}
    </div>}
    {tab==='command' && <DroneCommander drones={data.drones} onChanged={data.refresh}/>}
    {tab==='history' && <DroneHistory drones={data.drones}/>}
    {tab==='satellite' && <EEPanel/>}
  </section>;
}

export default function Dashboard() {
  const { user, logout } = useAuth();
  const data = useDashboardData();
  const { fires, sensors, drones, updatedAt, errors, live, refresh, loading } = data;
  const [tab,setTab] = useState('areas');
  const [target,setTarget] = useState(null);
  const [now,setNow] = useState(()=>new Date());
  useEffect(()=>{
    const timer=setInterval(()=>setNow(new Date()),60000);
    return ()=>clearInterval(timer);
  },[]);
  const active = fires.filter(f=>f.status!=='extinguished').sort((a,b)=>
    (rank[b.severity]||0)-(rank[a.severity]||0) || Date.parse(b.startTime)-Date.parse(a.startTime));
  function focus(kind,item) {
    setTarget({kind,item});
    document.getElementById('mappa')?.scrollIntoView({block:'nearest'});
  }
  function openTab(key,scroll=true) {
    setTab(key);
    if (scroll) document.getElementById('strumenti')?.scrollIntoView({block:'start'});
  }
  const date = now.toLocaleDateString('it-IT',{weekday:'long',day:'numeric',month:'long',year:'numeric'});
  return <div className="na">
    <Header user={user} logout={logout} active={active} live={live} errors={errors}
      offline={drones.filter(d=>d.online===false)} inactive={sensors.filter(s=>s.status!=='active')}/>
    <main className="na-width">
      <div className="na-intro">
        <div>
          <h1>Panoramica</h1>
          <div className="na-time"><CalendarDays size={15}/><span>{date}</span><b>·</b>
            {updatedAt ? 'Aggiornato alle '+updatedAt.toLocaleTimeString('it-IT') : loading?'Caricamento…':'Dati parziali'}
            <button className="na-icon" title="Aggiorna dati" aria-label="Aggiorna dati" disabled={loading} onClick={refresh}><RefreshCw size={14}/></button>
          </div>
        </div>
        <div className="na-actions">
          <a className="na-btn" href={API_BASE+'/api/fire-events/export.csv'} aria-label={'Scarica CSV ('+fires.length+')'} title="Esporta tutti gli incendi, compreso lo storico"><Download size={17}/>Scarica CSV</a>
          <Link className="na-btn primary" to="/ops">Centro operativo<ArrowUpRight size={17}/></Link>
        </div>
      </div>
      {Object.keys(errors).length>0 && <div role="alert" className="na-error"><TriangleAlert size={18}/>
        Dati non aggiornati per {Object.keys(errors).map(k=>resources[k]).join(', ')}.
        <button disabled={loading} onClick={refresh}>Riprova</button></div>}
      <Summary data={data} active={active} openTab={openTab}/>
      <div className="na-grid">
        <MapView areas={data.areas} sensors={sensors} fires={fires} drones={drones}
          spreadByFireId={data.spreadByFireId} target={target} loading={loading}/>
        <div className="na-rail"><Incidents active={active} data={data} focus={focus}/><Fleet data={data}/></div>
      </div>
      <Tools data={data} focus={focus} tab={tab} openTab={openTab}/>
    </main>
  </div>;
}
