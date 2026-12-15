import { Activity } from 'lucide-react';
import { coordsText, fmtDateTime, fmtNumber, timeAgo } from '../format';
import Meter from './Meter';
import {
  asNumber,
  batteryTone,
  droneAreaName,
  droneCoords,
  lastSeenAt,
  linkTone,
  telemetryValue,
} from './fleetApi';

function Stat({ label, value, hint = '' }) {
  return (
    <div className="fleet-stat">
      <span className="fleet-stat-label">{label}</span>
      <span className={`fleet-stat-value ${hint ? 'is-small' : ''}`}>{value}</span>
      {hint && <span className="ops-help">{hint}</span>}
    </div>
  );
}

export default function DroneTelemetry({ drone, latest, areas = [] }) {
  const battery = telemetryValue(drone, latest, 'batteryLevel');
  const link = telemetryValue(drone, latest, 'linkQuality');
  const altitude = telemetryValue(drone, latest, 'altitude');
  const speed = telemetryValue(drone, latest, 'speed');
  const heading = telemetryValue(drone, latest, 'heading');
  const payload = asNumber(drone?.payloadCapacity);
  const areaName = droneAreaName(drone, areas);
  const position = droneCoords(drone, latest);
  const seen = lastSeenAt(drone, latest);

  return (
    <div className="ops-card">
      <div className="ops-card-head">
        <h2 className="flight-heading"><Activity size={19} aria-hidden="true" /> Telemetria</h2>
        <span className="ops-help">
          {latest?.timestamp ? `Ultimo campione: ${fmtDateTime(latest.timestamp)}` : 'Snapshot del drone'}
        </span>
      </div>

      <div className="fleet-meter-grid">
        <Meter label="Batteria" value={battery} tone={batteryTone(battery)} />
        <Meter label="Qualità link" value={link} tone={linkTone(link)} />
      </div>

      <div className="fleet-stat-grid">
        <Stat label="Quota" value={altitude === null ? '—' : `${fmtNumber(altitude, 1)} m`} />
        <Stat label="Velocità" value={speed === null ? '—' : `${fmtNumber(speed, 1)} m/s`} />
        <Stat label="Direzione" value={heading === null ? '—' : `${fmtNumber(heading, 0)}°`} />
        <Stat label="Carico residuo" value={payload === null ? '—' : `${fmtNumber(payload, 1)} L`} />
        <Stat label="Area" value={areaName || 'Non assegnata'} />
        <Stat
          label="Ultima telemetria"
          value={seen ? timeAgo(seen) : '—'}
          hint={seen ? fmtDateTime(seen) : 'Nessun contatto registrato'}
        />
        <Stat
          label="Posizione"
          value={position ? coordsText(position.latitude, position.longitude) : '—'}
          hint={position ? '' : 'Coordinate non disponibili'}
        />
      </div>

      {!latest && (
        <p className="ops-help">
          Nessun campione storico disponibile: i valori mostrati provengono dallo snapshot del drone.
        </p>
      )}
    </div>
  );
}
