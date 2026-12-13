import { useEffect, useRef, useState } from 'react';
import { ChevronDown, Crosshair, Layers, MapPin, Maximize, Minimize, Minus, Plus } from 'lucide-react';
import L from 'leaflet';
import { areaCoords, droneCoords, parseCoords } from '../ops/incidents/geo';
import { SEVERITY_LABEL, FIRE_STATUS_LABEL, DRONE_STATUS_LABEL } from '../ops/format';
import etna from '../assets/etna.webp';
import aspromonte from '../assets/aspromonte.webp';
import gennargentu from '../assets/gennargentu.webp';


// Punto di destinazione dato un punto di partenza, una rotta (gradi) e una
// distanza (metri) — formula sferica standard, usata per disegnare la freccia
// di propagazione stimata (vedi GET /api/fire-events/:id/spread).
function destinationPoint(lat, lng, bearingDeg, distanceMeters) {
  const R = 6371000;
  const δ = distanceMeters / R;
  const θ = (bearingDeg * Math.PI) / 180;
  const φ1 = (lat * Math.PI) / 180;
  const λ1 = (lng * Math.PI) / 180;
  const φ2 = Math.asin(Math.sin(φ1) * Math.cos(δ) + Math.cos(φ1) * Math.sin(δ) * Math.cos(θ));
  const λ2 =
    λ1 + Math.atan2(Math.sin(θ) * Math.sin(δ) * Math.cos(φ1), Math.cos(δ) - Math.sin(φ1) * Math.sin(φ2));
  return [(φ2 * 180) / Math.PI, (λ2 * 180) / Math.PI];
}

// Dati altimetrici Mapzen / Copernicus, renderizzati in Web Mercator.
const reliefs = [
  { image:etna, bounds:[[37.57941251343839,14.677734375],[37.92686760148134,15.380859375]],
    labels:[[37.7982,15.0289,'Piano Provenzana'],[37.7006,14.9984,'Rifugio Sapienza'],
      [37.736,15.062,'Valle del Bove'],[37.785,14.918,'Parco dell’Etna'],[37.693,15.105,'Zafferana Etnea'],
      [37.788,14.834,'Bronte'],[37.843,15.14,'Linguaglossa']] },
  { image:gennargentu, bounds:[[39.842286020743394,9.052734375],[40.17887331434696,9.580078125]] },
  { image:aspromonte, bounds:[[37.99616267972812,15.64453125],[38.34165619279593,16.171875]] },
];
const layers = { fires:'Incendi', drones:'Droni', sensors:'Sensori', areas:'Aree', archive:'Estinti' };
const shapes = {
  fires: '<path fill="currentColor" stroke="none" d="M12 1C13 8 4 9 4 15a8 8 0 0 0 16 0c0-3-1-6-4-9 1 4-1 5-1 5 0-5-1-7-3-10Zm0 11c0 3 3 4 3 6a3 3 0 1 1-6 0c0-2 2-3 3-6Z"/>',
  drones: '<circle cx="6" cy="6" r="4"/><circle cx="18" cy="6" r="4"/><circle cx="6" cy="18" r="4"/><circle cx="18" cy="18" r="4"/><path d="M6 6l12 12M6 18 18 6"/>',
  sensors: '<path d="M3.9 14a10 10 0 0 1 1-11M20 14a10 10 0 0 0-1-11M8 12a5 5 0 0 1 0-6m8 6a5 5 0 0 0 0-6m-8 15 4-12 4 12m-7-3h6"/><circle cx="12" cy="9" r="1.4"/>',
  areas: '<path d="M12 2 6 11h3l-5 7h16l-5-7h3Zm0 16v4"/>',
  archive: '<path d="m4 12 5 5L20 6"/>',
};
const pair = p => p && [p.latitude,p.longitude];
const isSame = (a,b) => a != null && b != null && String(a)===String(b);
const centerOf = (item,areas) => areaCoords(areas.find(a=>isSame(a.id,item.areaId ?? item.AreaId)));
const pointOf = (kind,r) => kind==='areas' ? areaCoords(r) :
  kind==='fires' ? parseCoords(r) || parseCoords(r.location) : droneCoords(r);

function popup(name, text, href, note) {
  const box = document.createElement('div');
  const label = document.createElement('strong');
  label.textContent = name;
  box.append(label, document.createElement('br'),text);
  if (note) box.append(document.createElement('br'),note);
  if (href) {
    const link = document.createElement('a');
    link.href=href;
    link.textContent='Apri dettagli →';
    box.append(document.createElement('br'),link);
  }
  return box;
}

// Gli indicatori vicini hanno un richiamo sul punto esatto, che resta fisso.
function iconAt(kind, offset) {
  const [x,y] = offset;
  const line = x || y ? '<span class="na-leader" style="width:'+Math.hypot(x,y)+'px;transform:rotate('+Math.atan2(y,x)+'rad)"></span>' : '';
  return L.divIcon({
    className:'na-pin '+kind, iconSize:[0,0], iconAnchor:[0,0], popupAnchor:[x,y-20],
    html: line+'<span class="na-dot" style="left:'+x+'px;top:'+y+'px"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round">'+shapes[kind]+'</svg></span>',
  });
}

function drawFeatures(map, group, { areas, fires, sensors, drones, spreadByFireId, visible }) {
  const taken = [];
  function mark(kind, point, title, detail, href, note) {
    if (!point || !visible[kind]) return;
    const pos = pair(point);
    const anchor = map.latLngToLayerPoint(pos);
    const dir = kind==='drones' ? .16 : kind==='areas' ? 1.77 : 3.55;
    let offset = [0,0];
    for (let i=0; i<24 && taken.some(p=>p.distanceTo(anchor.add(offset))<51); i++) {
      const r=80+Math.floor(i/8)*48;
      const angle=dir+i*Math.PI/4;
      offset=[Math.round(r*Math.cos(angle)), Math.round(r*Math.sin(angle))];
    }
    taken.push(anchor.add(offset));
    L.marker(pos,{icon:iconAt(kind,offset),title,alt:title,zIndexOffset:kind==='fires'?500:0})
      .bindPopup(popup(title,detail,href,note)).addTo(group);
  }
  for(const f of fires) {
    const own=pointOf('fires',f);
    const p=own || centerOf(f,areas);
    const kind=f.status==='extinguished'?'archive':'fires';
    if (!p || !visible[kind]) continue;
    mark(kind,p,f.location || 'Incendio', (FIRE_STATUS_LABEL[f.status] || 'Incendio')+' · Gravità '+(SEVERITY_LABEL[f.severity] || 'n.d.'),
      '/ops/incidents/'+encodeURIComponent(f.id),own?null:'Posizione indicativa al centro dell’area');
    const spread=spreadByFireId[f.id];
    if (kind==='fires' && spread?.available && Number.isFinite(spread.bearingDeg) && Number.isFinite(spread.projectedDistanceMeters)) {
      const tip=destinationPoint(p.latitude,p.longitude,spread.bearingDeg,spread.projectedDistanceMeters);
      L.polyline([pair(p),tip],{color:'#f97316',weight:3,dashArray:'6,6'}).bindPopup(
        popup('Propagazione stimata',spread.bearingDeg+'° · '+spread.projectedDistanceMeters+' m'+(spread.horizonMinutes?' in '+spread.horizonMinutes+' min':''),null,spread.disclaimer || 'Stima indicativa')
      ).addTo(group);
      L.circleMarker(tip,{radius:4,color:'#f97316',fillOpacity:1}).addTo(group);
    }
  }
  for (const d of drones) mark('drones',droneCoords(d),d.model || d.identifier,
    (DRONE_STATUS_LABEL[d.status] || 'Drone')+' · '+(d.online?'Online':'Offline')+' · '+(d.batteryLevel??'—')+'%',
    '/ops/fleet/'+encodeURIComponent(d.id),d.online===false?'Ultima posizione nota':null);
  for (const s of sensors) mark('sensors',pointOf('sensors',s),s.name,(s.status==='active'?'Attivo':s.status==='error'?'Errore':'Inattivo')+' · '+s.type,'/ops/resources?tab=sensors');
  for (const a of areas) mark('areas',areaCoords(a),a.name,'Rischio '+({low:'basso',medium:'medio',high:'alto'}[a.riskLevel] || 'n.d.'),'/ops/resources');
}

export default function MapView({ areas, fires, sensors, drones, spreadByFireId, target, loading }) {
  const el=useRef(null);
  const map=useRef(null);
  const initialized=useRef(false);
  const [ready,setReady]=useState(false);
  const [selection,setSelection]=useState('');
  const [full,setFull]=useState(false);
  const [options,setOptions]=useState(false);
  const [relief,setRelief]=useState(true);
  const lastTarget=useRef(null);
  const [unavailable,setUnavailable]=useState(false);
  const [message,setMessage]=useState('');
  const [visible,setVisible]=useState({areas:false, fires:true, sensors:true, drones:true, archive:false});

  useEffect(()=>{
    const m=L.map(el.current,{zoomControl:false,scrollWheelZoom:false,zoomSnap:.25,minZoom:3,maxZoom:18}).setView([41.8,13.5],6);
    map.current=m;
    m.attributionControl.setPrefix(false);
    L.control.scale({imperial:false,maxWidth:92}).addTo(m);
    m.on('click',()=>setOptions(false));
    const observer=new ResizeObserver(()=>m.invalidateSize({pan:true}));
    observer.observe(el.current);
    return ()=>{ observer.disconnect(); m.remove(); map.current=null; initialized.current=false; };
  },[]);

  useEffect(()=>{
    const m=map.current;
    if (!ready) return;
    const streets=L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png',{
      attribution:'© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    });
    streets.on('tileerror',()=>setUnavailable(true)).on('tileload',()=>setUnavailable(false));
    const local=L.layerGroup().addTo(m);
    let shown=null;
    const change=()=>{
      const zoom=m.getZoom();
      const entry=relief && zoom>=11 && zoom<=13.5 &&
        reliefs.find(r=>L.latLngBounds(r.bounds).contains(m.getBounds()));
      local.clearLayers();
      if (!entry) {
        shown?.overlay.remove();
        shown=null;
        if(!m.hasLayer(streets)) streets.addTo(m);
        return;
      }
      streets.remove();
      setUnavailable(false);
      if (shown?.entry!==entry) {
        shown?.overlay.remove();
        shown={entry,overlay:L.imageOverlay(entry.image,entry.bounds,{
          attribution:'<a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md">Rilievo © Mapzen · EU-DEM / Copernicus</a>',
        }).addTo(m)};
      }
      const size=m.getSize();
      for (const [lat,lng,name] of entry.labels || []) {
        const {x,y}=m.latLngToContainerPoint([lat,lng]);
        if (x<65 || x>size.x-88 || y<17 || y>size.y-24) continue;
        L.marker([lat,lng],{interactive:false, keyboard:false, zIndexOffset:-900,icon:L.divIcon({
          className:'na-place',html:name,iconSize:[148,18],
        })}).addTo(local);
      }
    };
    m.on('moveend resize',change);
    change();
    return ()=>{
      m.off('moveend resize',change);
      streets.off('tileerror tileload');
      streets.remove();
      shown?.overlay.remove();
      local.remove();
    };
  },[relief,ready]);

  useEffect(()=>{
    const m=map.current;
    const group=L.layerGroup().addTo(m);
    function draw(){
      group.clearLayers();
      drawFeatures(m,group,{areas,fires,sensors,drones,spreadByFireId,visible});
    }
    draw();
    m.on('zoomend',draw);
    return ()=>{ m.off('zoomend',draw);group.remove(); };
  },[areas,sensors,drones,fires,spreadByFireId,visible]);

  function overview() {
    const points=[...areas.map(areaCoords),...fires.map(f=>pointOf('fires',f)),...drones.map(droneCoords),...sensors.map(s=>pointOf('sensors',s))].filter(Boolean).map(pair);
    if(points.length) map.current.fitBounds(points,{padding:[65,65],maxZoom:12,animate:false});
    else map.current.setView([41.8,13.5],6);
    setSelection('');
    setMessage('');
  }
  function locate(area) {
    const p=areaCoords(area);
    if (!p) {setMessage('Coordinate non disponibili');return;}
    setSelection(String(area.id));
    map.current.setView(pair(p),12,{animate:false});
    setMessage('');
  }

  useEffect(()=>{
    if(loading || initialized.current) return;
    initialized.current=true;
    setReady(true);
    const first=fires.find(f=>f.status!=='extinguished');
    const area=areas.find(a=>isSame(a.id,first?.areaId));
    if (area && areaCoords(area)) {
      locate(area);
      const p=pointOf('fires',first);
      if(p && !map.current.getBounds().pad(-.15).contains(pair(p))) map.current.setView(pair(p),12,{animate:false});
    }
    else if(first && pointOf('fires',first)) map.current.setView(pair(pointOf('fires',first)),12,{animate:false});
    else if(areas.length===1 && areaCoords(areas[0])) locate(areas[0]);
    else overview();
  },[loading,areas,fires,drones,sensors]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(()=>{
    if(!target || target===lastTarget.current) return;
    lastTarget.current=target;
    const {kind,item}=target;
    const p=pointOf(kind,item) || (kind==='fires' && centerOf(item,areas));
    if(!p) {setMessage('Coordinate non disponibili');return;}
    setMessage('');
    setSelection(String((kind==='areas'?item.id:item.areaId??item.AreaId)??''));
    setVisible(v=>({...v,[kind]:true}));
    map.current.setView(pair(p),kind==='areas'?12:13,{animate:false});
  },[target,areas]);

  useEffect(()=>{
    if(!full) return;
    const close=e=>{if(e.key==='Escape')setFull(false);};
    document.addEventListener('keydown',close);
    return ()=>document.removeEventListener('keydown',close);
  },[full]);
  const toggle=key=>setVisible(v=>({...v,[key]:!v[key]}));
  return <section className={'na-map na-card'+(full?' expanded':'')} id="mappa" aria-label="Mappa operativa">
    <div className="na-map-title">
      <h2>Mappa operativa</h2>
      <label><MapPin size={15}/><select aria-label="Inquadra area" value={selection}
        onChange={e=>e.target.value?locate(areas.find(a=>isSame(a.id,e.target.value))):overview()}>
        <option value="">Tutte le aree</option>{areas.map(a=><option key={a.id} value={a.id}>{a.name}</option>)}
      </select><ChevronDown size={15}/></label>
      <button className="na-icon" aria-label={full?'Riduci mappa':'Espandi mappa'} onClick={()=>setFull(!full)}>{full?<Minimize size={17}/>:<Maximize size={17}/>}</button>
    </div>
    <div className="na-canvas">
      <div className="map" ref={el}/>
      <div className="na-map-buttons">
        <button aria-label="Livelli" title="Livelli" onClick={()=>setOptions(!options)} aria-expanded={options}><Layers size={18}/></button>
        <button aria-label="Inquadra tutte le aree" title="Inquadra tutte le aree" onClick={overview}><Crosshair size={18}/></button>
        <button aria-label="Aumenta zoom" onClick={()=>map.current.zoomIn()}><Plus size={19}/></button>
        <button aria-label="Riduci zoom" onClick={()=>map.current.zoomOut()}><Minus size={19}/></button>
      </div>
      {options && <div className="na-map-options">
        {Object.keys(layers).map(key=><label key={key}><input type="checkbox" checked={visible[key]} onChange={()=>toggle(key)}/>{layers[key]}</label>)}
        <label><input type="checkbox" checked={relief} onChange={()=>setRelief(!relief)}/>Rilievo locale</label>
      </div>}
      {(message||unavailable) && <div className="na-map-alert" role="status">{message || 'Mappa di base non disponibile'}</div>}
    </div>
    <div className="na-legend">{['fires','drones','sensors','archive'].map(key=>
      <button key={key} className={key} onClick={()=>toggle(key)} aria-pressed={visible[key]}><i/>{layers[key]}</button>)}
      {visible.fires && fires.some(f=>f.status!=='extinguished' && spreadByFireId[f.id]?.available) &&
        <span className="na-estimate" title="Proiezione indicativa basata sul vento. Non è una previsione certificata.">Propagazione stimata</span>}
    </div>
  </section>;
}
