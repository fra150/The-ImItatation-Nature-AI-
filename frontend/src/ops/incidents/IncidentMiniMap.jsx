import { addBaseMap } from '../baseMap';
import { useEffect, useRef } from 'react';
import L from 'leaflet';
import { DRONE_STATUS_LABEL, FIRE_STATUS_LABEL, SEVERITY_LABEL } from '../format';
import { droneCoords, incidentCoords } from './geo';

const FIRE_ICON = L.divIcon({
  className: 'incident-map-marker',
  html: '<span aria-hidden="true"><svg width="18" height="18" viewBox="0 0 24 24" fill="currentColor"><path d="M12 22a8 8 0 0 1-8-8q0-3 3-7l2 5Q13 7 11 1q9 6 9 13a8 8 0 0 1-8 8Z"/></svg></span>',
  iconSize: [30, 30],
  iconAnchor: [15, 15],
  popupAnchor: [0, -14],
});

const DRONE_ICON = L.divIcon({
  className: 'incident-map-marker incident-map-marker-drone',
  html: '<span aria-hidden="true"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3"><path d="M7 7l10 10M17 7 7 17"/><circle cx="6" cy="6" r="4"/><circle cx="18" cy="6" r="4"/><circle cx="6" cy="18" r="4"/><circle cx="18" cy="18" r="4"/></svg></span>',
  iconSize: [26, 26],
  iconAnchor: [13, 13],
  popupAnchor: [0, -12],
});

const ITALY_CENTER = [41.8, 13.5];

function escapeHtml(value) {
  return String(value ?? '').replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[ch]);
}

function droneLabel(drone) {
  return drone?.identifier || drone?.model || `Drone #${drone?.id ?? '—'}`;
}

// Mini mappa Leaflet dedicata al dettaglio incendio: marker del fuoco e dei
// droni assegnati, tile OpenStreetMap. La mappa viene creata una sola volta e
// distrutta al cleanup (map.remove()), così non resta alcun listener Leaflet
// attivo dopo il passaggio a un'altra pagina.
export default function IncidentMiniMap({ incident, drones = [] }) {
  const container = useRef(null);
  const mapRef = useRef(null);
  const layerRef = useRef(null);
  const fittedRef = useRef(false);

  const fire = incidentCoords(incident, incident?.area);
  const fireLat = fire ? fire.latitude : null;
  const fireLng = fire ? fire.longitude : null;

  useEffect(() => {
    const node = container.current;
    if (!node) return undefined;

    const map = L.map(node, { scrollWheelZoom: false });
    const hasFire = Number.isFinite(fireLat) && Number.isFinite(fireLng);
    map.setView(hasFire ? [fireLat, fireLng] : ITALY_CENTER, hasFire ? 13 : 6);

    addBaseMap(map, 18);

    layerRef.current = L.layerGroup().addTo(map);
    mapRef.current = map;

    // Il contenitore può essere ancora in fase di layout (card/route appena
    // montata): un invalidateSize differito evita tile grigie.
    const resizeTimer = setTimeout(() => map.invalidateSize(), 200);

    return () => {
      clearTimeout(resizeTimer);
      map.remove();
      mapRef.current = null;
      layerRef.current = null;
    };
    // La mappa si reinizializza solo al mount; i marker sono aggiornati sotto.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    const layer = layerRef.current;
    if (!map || !layer) return;

    layer.clearLayers();
    const points = [];

    if (Number.isFinite(fireLat) && Number.isFinite(fireLng)) {
      const marker = L.marker([fireLat, fireLng], {
        icon: FIRE_ICON,
        title: incident?.location || 'Incendio',
        zIndexOffset: 500,
      });
      marker.bindPopup(
        `<strong>${escapeHtml(incident?.location || 'Incendio')}</strong><br/>` +
          `${escapeHtml(SEVERITY_LABEL[incident?.severity] || incident?.severity || 'gravità n.d.')} · ` +
          `${escapeHtml(FIRE_STATUS_LABEL[incident?.status] || incident?.status || 'stato n.d.')}`,
      );
      marker.addTo(layer);
      points.push([fireLat, fireLng]);
    }

    drones.forEach((drone) => {
      const point = droneCoords(drone);
      if (!point) return;
      const label = droneLabel(drone);
      const battery = Number(drone?.batteryLevel);
      const marker = L.marker([point.latitude, point.longitude], {
        icon: DRONE_ICON,
        title: label,
      });
      marker.bindPopup(
        `<strong>${escapeHtml(label)}</strong><br/>` +
          `${escapeHtml(DRONE_STATUS_LABEL[drone?.status] || drone?.status || 'stato n.d.')} · ` +
          `Batteria ${Number.isFinite(battery) ? `${Math.round(battery)}%` : 'n.d.'}`,
      );
      marker.addTo(layer);
      points.push([point.latitude, point.longitude]);
    });

    // Inquadra una sola volta l'intervento: ai refresh realtime l'operatore
    // mantiene lo zoom/pan scelto manualmente.
    if (!fittedRef.current && points.length > 0) {
      if (points.length === 1) {
        map.setView(points[0], Math.max(map.getZoom(), 13));
      } else {
        map.fitBounds(L.latLngBounds(points).pad(0.35), { maxZoom: 15 });
      }
      fittedRef.current = true;
    }
  }, [fireLat, fireLng, drones, incident?.location, incident?.severity, incident?.status]);

  return (
    <div className="ops-mini-map incident-map-frame">
      <div className="incident-map-canvas" ref={container} />
    </div>
  );
}
