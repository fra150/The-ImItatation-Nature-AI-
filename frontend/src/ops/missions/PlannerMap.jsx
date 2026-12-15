import { addBaseMap } from '../baseMap';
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

    addBaseMap(map, 19);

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
    const map = mapRef.current;
    if (!map) return;
    if (focus) map.setView(focus.point, focus.zoom);
    else {
      const points = areas.map(coordOf).filter(Boolean);
      if (points.length) map.fitBounds(points, { padding: [40, 40], maxZoom: 12 });
    }
  }, [focus, areas]);

  // A zoom ridotto i centri possono distare pochi pixel. Scegli il primo
  // lato libero e mantieni le etichette fuori dalle aree dei comandi.
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    const labels = L.layerGroup().addTo(map);
    function layoutLabels() {
      labels.clearLayers();
      const occupied = [];
      const { x: width, y: height } = map.getSize();
      for (const area of areas) {
        const point = coordOf(area);
        if (!point || !area.name) continue;
        const { x, y } = map.latLngToContainerPoint(point);
        if (x < 0 || y < 0 || x > width || y > height) continue;
        for (const direction of ['top', 'bottom']) {
          const label = document.createElement('span');
          label.textContent = area.name;
          const sign = direction === 'top' ? -1 : 1;
          const tip = L.tooltip({ direction, offset: [0, sign * 12], className: 'ops-place' })
            .setLatLng(point).setContent(label).addTo(labels);
          const box = tip.getElement().getBoundingClientRect();
          const frame = map.getContainer().getBoundingClientRect();
          const overlaps = occupied.some(b => box.left < b.right + 4 && box.right > b.left - 4 &&
            box.top < b.bottom + 5 && box.bottom > b.top - 5);
          if (!overlaps && box.left >= frame.left && box.right <= frame.right &&
              box.top > frame.top + 44 && box.bottom < frame.bottom - 64) {
            occupied.push(box);
            break;
          }
          labels.removeLayer(tip);
        }
      }
    }
    layoutLabels();
    map.on('moveend resize', layoutLabels);
    return () => {
      map.off('moveend resize', layoutLabels);
      labels.remove();
    };
  }, [areas]);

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
        color: '#097761',
        weight: 1,
        fillColor: '#097761',
        fillOpacity: 0.25,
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
      L.polyline(points, { color: '#097761', weight: 3, dashArray: '6 4', opacity: 0.9 }).addTo(layer);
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
