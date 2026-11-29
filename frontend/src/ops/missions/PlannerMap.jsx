import { useEffect, useMemo, useRef } from 'react';
import L from 'leaflet';
import { coordOf, fireCoord } from './missionUtils';

const DEFAULT_CENTER = [41.8, 13.5];
const DEFAULT_ZOOM = 6;

function waypointIcon(index) {
  return L.divIcon({
    className: 'missions-marker-wrap',
    html: `<span class="missions-marker">${index + 1}</span>`,
    iconSize: [28, 28],
    iconAnchor: [14, 14],
  });
}

// Mappa Leaflet del planner: click per aggiungere waypoint, marker numerati e
// trascinabili, linea di percorso, aree/incendio/drone di contesto.
export default function PlannerMap({
  waypoints = [],
  onChange,
  editable = true,
  areas = [],
  fire = null,
  drone = null,
}) {
  const hostRef = useRef(null);
  const mapRef = useRef(null);
  const layerRef = useRef(null);
  const waypointsRef = useRef(waypoints);
  const onChangeRef = useRef(onChange);
  const editableRef = useRef(editable);

  waypointsRef.current = waypoints;
  onChangeRef.current = onChange;
  editableRef.current = editable;

  useEffect(() => {
    if (!hostRef.current || mapRef.current) return undefined;

    const map = L.map(hostRef.current).setView(DEFAULT_CENTER, DEFAULT_ZOOM);
    mapRef.current = map;

    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    }).addTo(map);

    layerRef.current = L.layerGroup().addTo(map);

    const handleClick = (event) => {
      if (!editableRef.current) return;
      const next = [
        ...waypointsRef.current,
        {
          latitude: Number(event.latlng.lat.toFixed(6)),
          longitude: Number(event.latlng.lng.toFixed(6)),
          altitude: 100,
        },
      ];
      // Aggiorna subito il ref: due click ravvicinati non si sovrascrivono.
      waypointsRef.current = next;
      onChangeRef.current?.(next);
    };
    map.on('click', handleClick);

    const resizeTimer = setTimeout(() => map.invalidateSize(), 150);
    return () => {
      clearTimeout(resizeTimer);
      map.off('click', handleClick);
      map.remove();
      mapRef.current = null;
      layerRef.current = null;
    };
  }, []);

  // Centra la mappa su incendio/drone selezionato (o sull'unica area nota).
  const focus = useMemo(() => {
    const firePoint = fire ? fireCoord(fire, areas) : null;
    if (firePoint) return { point: firePoint, zoom: 14 };
    const dronePoint = coordOf(drone);
    if (dronePoint) return { point: dronePoint, zoom: 13 };
    const areaPoint = areas.length === 1 ? coordOf(areas[0]) : null;
    if (areaPoint) return { point: areaPoint, zoom: 12 };
    return null;
  }, [fire, drone, areas]);

  useEffect(() => {
    if (!mapRef.current || !focus) return;
    mapRef.current.setView(focus.point, focus.zoom);
  }, [focus]);

  // Ridisegna contesto e waypoint a ogni modifica del percorso.
  useEffect(() => {
    const layer = layerRef.current;
    if (!layer) return;
    layer.clearLayers();

    areas.forEach((area) => {
      const point = coordOf(area);
      if (!point) return;
      L.circleMarker(point, {
        radius: 12,
        color: '#e2581f',
        weight: 1,
        fillColor: '#e2581f',
        fillOpacity: 0.07,
        interactive: false,
      }).addTo(layer);
    });

    const firePoint = fire ? fireCoord(fire, areas) : null;
    if (firePoint) {
      L.circleMarker(firePoint, {
        radius: 11,
        color: '#ef4444',
        weight: 2,
        fillColor: '#ef4444',
        fillOpacity: 0.55,
        interactive: false,
      }).addTo(layer);
    }

    const dronePoint = coordOf(drone);
    if (dronePoint) {
      L.circleMarker(dronePoint, {
        radius: 7,
        color: '#2563eb',
        weight: 2,
        fillColor: '#3b82f6',
        fillOpacity: 0.9,
        interactive: false,
      }).addTo(layer);
    }

    const points = waypoints
      .map((waypoint) => [Number(waypoint.latitude), Number(waypoint.longitude)])
      .filter(([lat, lng]) => Number.isFinite(lat) && Number.isFinite(lng));
    if (points.length > 1) {
      L.polyline(points, { color: '#e2581f', weight: 3, dashArray: '6 4', opacity: 0.9 }).addTo(layer);
    }

    waypoints.forEach((waypoint, index) => {
      const lat = Number(waypoint.latitude);
      const lng = Number(waypoint.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;

      const marker = L.marker([lat, lng], {
        icon: waypointIcon(index),
        draggable: editable,
        autoPan: true,
        keyboard: false,
      });
      marker.bindTooltip(`Waypoint ${index + 1}`, { direction: 'top', offset: [0, -14] });
      marker.on('click', (event) => {
        if (event.originalEvent) L.DomEvent.stopPropagation(event.originalEvent);
      });
      if (editable) {
        marker.on('dragend', () => {
          const position = marker.getLatLng();
          const next = waypointsRef.current.map((item, i) =>
            i === index
              ? {
                  ...item,
                  latitude: Number(position.lat.toFixed(6)),
                  longitude: Number(position.lng.toFixed(6)),
                }
              : item,
          );
          waypointsRef.current = next;
          onChangeRef.current?.(next);
        });
      }
      marker.addTo(layer);
    });
  }, [waypoints, editable, areas, fire, drone]);

  return (
    <div className="missions-map-wrap">
      <div className="ops-planner-map" ref={hostRef} aria-label="Mappa pianificazione waypoint" />
      <div className={`missions-map-hint${editable ? '' : ' is-readonly'}`}>
        {editable
          ? 'Clicca sulla mappa per aggiungere un waypoint · trascina i marker per spostarli'
          : 'Mappa in sola lettura'}
      </div>
    </div>
  );
}
