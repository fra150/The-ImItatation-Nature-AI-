import { useEffect, useRef, useState } from 'react';
import { Activity, Bluetooth, Cable, Drone, Play, RadioTower, RefreshCw, Square, Wifi } from 'lucide-react';
import { api } from '../../api';
import { fmtDateTime } from '../format';
import { connectDevice, supportFor } from './deviceAdapters';
import { connectMavlink } from './mavlink';
import './connections.css';

const endpoint = '/api/ops/devices';
const profiles = {
  demo: 'Simulatore',
  temperature: 'Bluetooth LE · Temperatura',
  battery: 'Bluetooth LE · Batteria',
  uart: 'Bluetooth LE · Nordic UART',
  serial: 'USB · JSON a 115200 baud',
  mavlink: 'USB · MAVLink',
};
const labels = {
  latitude: 'Latitudine', longitude: 'Longitudine', temperature: 'Temperatura °C', batteryLevel: 'Batteria %',
  altitude: 'Quota m', speed: 'Velocità m/s', heading: 'Direzione °', humidity: 'Umidità %',
  signalStrength: 'Segnale dBm', linkQuality: 'Qualità %', latencyMs: 'Latenza ms', smokeLevel: 'Fumo %',
  light: 'Luce lx', co2: 'CO₂ ppm', pressure: 'Pressione hPa', motion: 'Movimento', value: 'Valore', distance: 'Distanza m',
};
const nameOf = item => item.name || item.identifier || item.model;
const number = new Intl.NumberFormat('it-IT', { maximumFractionDigits: 6 });
function sample(domain, tick) {
  return domain === 'drones'
    ? { latitude: 37.75 + (tick % 20) / 10000, longitude: 14.994, altitude: 45 + tick % 5,
      speed: 3, batteryLevel: 92 - tick % 30, linkQuality: 87 + tick % 8 }
    : { temperature: 22 + (tick % 15) / 5, humidity: 52 - tick % 7, batteryLevel: 81 };
}

function Stream({ inventory, enabled }) {
  const [profile, setProfile] = useState('demo');
  const [domain, setDomain] = useState('drones');
  const [id, setId] = useState('');
  const [systemId, setSystemId] = useState('1');
  const [baudRate, setBaudRate] = useState('57600');
  const [state, setState] = useState('');
  const [error, setError] = useState('');
  const [readings, setReadings] = useState([]);
  const active = useRef(null);
  const demo = profile === 'demo';
  const available = demo || supportFor(profile === 'mavlink' ? 'serial' : profile);
  const registered = inventory?.[domain]?.some(item => String(item.id) === id);
  const allowed = demo || (available && enabled && registered);

  function stop() {
    const run = active.current;
    active.current = null;
    run?.controller.abort();
    clearTimeout(run?.timer);
    run?.connection?.disconnect().catch(() => {});
  }
  useEffect(() => stop, []);
  useEffect(() => {
    if (!allowed && active.current) {
      stop();
      setState('');
      setError('Acquisizione interrotta. Verifica dispositivo e autorizzazioni.');
    }
  }, [allowed]);

  async function start() {
    if (!allowed || active.current) return;
    const run = { controller: new AbortController() };
    active.current = run;
    setError('');
    setReadings([]);
    setState(demo ? 'Simulazione attiva' : 'In attesa di collegamento');
    const current = () => active.current === run;
    const finish = message => {
      if (!current()) return;
      stop();
      setState('');
      if (message) setError(message);
    };
    let tick = 0;
    let pending = null;
    // Un invio per volta. Accorpa le letture ad alta frequenza dello stesso dispositivo.
    async function flush() {
      if (!current()) return;
      const data = demo ? sample(domain, tick++) : pending;
      pending = null;
      if (data) {
        try {
          const result = await api(demo ? endpoint + '/preview' : endpoint + '/' + domain + '/' + id + '/telemetry',
            { method: 'POST', body: demo ? { domain, data } : data, signal: run.controller.signal });
          if (!current()) return;
          setReadings(previous => [result, ...previous].slice(0, 6));
          setError('');
        } catch (e) {
          finish(e.message);
          return;
        }
      }
      if (current()) run.timer = setTimeout(flush, 1500);
    }
    if (demo) return flush();
    const options = {
      profile, systemId: Number(systemId), baudRate: Number(baudRate), signal: run.controller.signal,
      onReading: data => { if (current()) pending = { ...pending, ...data }; },
      onDisconnect: () => finish('Dispositivo disconnesso.'),
      onError: () => { if (current()) setError('Lettura non valida. Controlla il formato del dispositivo.'); },
    };
    try {
      const connection = await (profile === 'mavlink' ? connectMavlink(options) : connectDevice(options));
      if (!current()) return await connection.disconnect();
      run.connection = connection;
      setState(connection.name || 'Collegato');
      flush();
    } catch (e) {
      finish(e.name === 'NotFoundError' ? 'Selezione annullata.' : e.message);
    }
  }

  function change(next, kind) {
    setProfile(next);
    setDomain(kind);
    setId('');
    setError('');
    setReadings([]);
  }
  const last = readings[0];
  return <section className="ops-card device-stream">
    <div className="ops-card-head">
      <h2><Activity size={19}/> Monitor telemetria</h2>
      <span className={'ops-badge ' + (state ? 'is-ok' : 'is-muted')} role="status">{state || 'In pausa'}</span>
    </div>
    <div className="device-settings">
      <label className="ops-field">Sorgente
        <select className="ops-select" disabled={!!state} value={profile} onChange={e => {
          const p = e.target.value;
          change(p, p === 'temperature' ? 'sensors' : ['battery','mavlink'].includes(p) ? 'drones' : domain);
        }}>
          {Object.entries(profiles).map(([key,label]) => <option key={key} value={key}>{label}</option>)}
        </select>
      </label>
      <label className="ops-field">Tipo dispositivo
        <select className="ops-select" disabled={!!state || !['demo','uart','serial'].includes(profile)}
          value={domain} onChange={e => change(profile,e.target.value)}>
          <option value="drones">Drone</option><option value="sensors">Sensore IoT</option>
        </select>
      </label>
      {!demo && enabled && <label className="ops-field">Destinazione
        <select className="ops-select" value={id} disabled={!!state} onChange={e=>setId(e.target.value)}>
          <option value="">Scegli dispositivo</option>
          {inventory[domain].map(item=><option key={item.id} value={item.id}>{nameOf(item)} · #{item.id}</option>)}
        </select>
      </label>}
      {profile === 'mavlink' && enabled && <>
        <label className="ops-field">System ID<input className="ops-input" type="number" min="1" max="255"
          disabled={!!state} value={systemId} onChange={e=>setSystemId(e.target.value)}/></label>
        <label className="ops-field">Baud<select className="ops-select" disabled={!!state} value={baudRate}
          onChange={e=>setBaudRate(e.target.value)}><option>57600</option><option>115200</option></select></label>
      </>}
      {state ? <button className="ops-btn" onClick={()=>{stop();setState('');}}><Square size={15}/> Interrompi</button>
        : <button className="ops-btn ops-btn-primary" onClick={start} disabled={!allowed}>
          <Play size={16}/> {demo ? 'Avvia simulazione' : 'Collega dispositivo'}</button>}
    </div>
    <p className="ops-help">{demo ? 'Dati sintetici validati dal server. Nessuna modifica alla flotta, agli incidenti o allo storico.'
      : !enabled ? 'Acquisizione fisica disabilitata. Puoi utilizzare il simulatore.'
      : !available ? 'Interfaccia non disponibile. Verifica il supporto del browser e la connessione HTTPS.'
      : 'Le letture aggiornano il dispositivo selezionato. Nessun comando inviato. Tieni aperta questa scheda.'}</p>
    {error && <div role="alert" className="ops-error">{error}</div>}
    {last && <>
      <div className="device-values">
        {Object.entries(last.data).map(([key,value])=><div key={key}><small>{labels[key] || key}</small><strong>{number.format(value)}</strong></div>)}
      </div>
      <div className="device-log"><strong>{demo ? 'Anteprima simulata' : 'Letture ricevute'}</strong>
        {readings.map(row=><time key={row.receivedAt} dateTime={row.receivedAt}>{new Date(row.receivedAt).toLocaleTimeString('it-IT')}</time>)}
      </div>
    </>}
  </section>;
}

export default function ConnectionsPanel({canMutate, refreshKey}) {
  const [inventory, setInventory] = useState(null);
  const [error, setError] = useState('');
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let timer;
    const controller = new AbortController();
    const { signal } = controller;
    async function load() {
      try {
        const data = await api(endpoint, { signal });
        if (!signal.aborted) { setInventory(data); setError(''); }
      } catch (e) {
        if (!signal.aborted) setError(e.message);
      }
      if (!signal.aborted) timer = setTimeout(load, 15000);
    }
    load();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [refreshKey,retry]);
  const broker = inventory?.mqtt;
  const enabled = !!(canMutate && inventory?.bridgeEnabled);
  return <>
    <div className="device-sources">
      <div><Wifi/><span>MQTT<small>{error ? 'Stato sconosciuto' : !broker ? 'Verifica…' : !broker.configured ? 'Non configurato'
        : broker.subscribed ? 'In ascolto' : broker.connected ? 'Iscrizione in attesa' : 'Disconnesso'}</small></span></div>
      <div><Bluetooth/><span>Bluetooth LE<small>{supportFor('temperature') ? 'Browser compatibile' : 'API non disponibile'}</small></span></div>
      <div><Cable/><span>USB e MAVLink<small>{supportFor('serial') ? 'Browser compatibile' : 'API non disponibile'}</small></span></div>
    </div>
    <Stream enabled={enabled} inventory={inventory}/>
    <section className="ops-card">
      <div className="ops-card-head"><h2>Dispositivi registrati</h2>
        <button className="ops-btn ops-btn-ghost" onClick={()=>setRetry(x=>x+1)}><RefreshCw size={15}/> Aggiorna</button>
      </div>
      {error && <div className="ops-error" role="alert">{error}</div>}
      {inventory && !error && <>
        {[...inventory.drones,...inventory.sensors].length === 0 && <p>Nessun dispositivo registrato.</p>}
        {[...inventory.drones,...inventory.sensors].map(item=>{
          const drone = 'online' in item;
          const time = drone ? item.lastSeenAt : item.last?.receivedAt;
          return <div key={item.topic+':'+item.id} className="device-row">
            {drone ? <Drone/> : <RadioTower/>}
            <div><strong>{nameOf(item)}</strong><code>{item.topic || 'Topic MQTT non disponibile'}</code></div>
            <div>{drone ? (item.online ? 'Online' : 'Offline') : item.last
              ? Object.entries(item.last.data).map(([k,v])=>(labels[k] || k)+' '+number.format(v)).join(' · ') : 'In attesa'}
              <small>{time ? fmtDateTime(time) : 'Nessuna lettura'}</small>
            </div>
          </div>;
        })}
      </>}
    </section>
  </>;
}
