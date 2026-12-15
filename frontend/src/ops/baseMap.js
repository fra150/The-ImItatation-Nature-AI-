import L from 'leaflet';
import { reliefs } from '../components/reliefs';

// Se le tile stradali non arrivano, mantieni i rilievi georeferenziati sotto
// lo strato stradale. I simboli e le tracce restano nei pannelli superiori.
export function addBaseMap(map, maxZoom) {
  map.attributionControl.setPrefix(false);
  const streets = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
    maxZoom, zIndex: 2,
  });
  const fallback = L.layerGroup();
  const notice = L.control({ position: 'topright' });
  notice.onAdd = () => {
    const node = L.DomUtil.create('div', 'ops-map-notice');
    node.textContent = 'Cartografia stradale incompleta';
    return node;
  };
  const failed = new Set();
  const sync = () => {
    if (failed.size && !map.hasLayer(fallback)) {
      fallback.addTo(map);
      notice.addTo(map);
    } else if (!failed.size && map.hasLayer(fallback)) {
      fallback.remove();
      notice.remove();
    }
  };
  streets.on('tileerror', ({ tile }) => {
    failed.add(tile);
    if (!fallback.getLayers().length) {
      for (const {image, bounds} of reliefs) {
        L.imageOverlay(image, bounds, {
          pane: 'tilePane', zIndex: 1,
          attribution: '<a href="https://github.com/tilezen/joerd/blob/master/docs/attribution.md">Rilievo © Mapzen · EU-DEM / Copernicus</a>',
        }).addTo(fallback);
      }
    }
    sync();
  });
  streets.on('tileunload', ({ tile }) => {
    if (failed.delete(tile) && map.hasLayer(streets)) sync();
  });
  streets.addTo(map);
}
