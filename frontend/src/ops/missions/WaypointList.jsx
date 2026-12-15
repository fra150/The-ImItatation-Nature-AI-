import { ArrowDown, ArrowUp, X } from 'lucide-react';
import { coordsText, fmtNumber } from '../format';

function altitudeText(value) {
  if (value === '' || value == null) return 'quota —';
  const number = Number(value);
  return Number.isFinite(number) ? `${fmtNumber(number)} m` : 'quota —';
}

// Elenco di sola lettura usato nella riga espansa della tabella missioni.
export function WaypointReadList({ waypoints = [], emptyText = 'Nessun waypoint registrato.' }) {
  if (!waypoints.length) return <p className="ops-help">{emptyText}</p>;
  return (
    <ol className="missions-wp-list">
      {waypoints.map((waypoint, index) => (
        <li key={index} className="missions-wp-item">
          <span className="ops-waypoint-index">{index + 1}</span>
          <span className="missions-wp-coords">{coordsText(waypoint.latitude, waypoint.longitude)}</span>
          <span className="missions-wp-alt">{altitudeText(waypoint.altitude)}</span>
        </li>
      ))}
    </ol>
  );
}

// Editor del percorso: quota modificabile, riordino con frecce e rimozione.
export default function WaypointEditor({ waypoints = [], onChange, readOnly = false, disabled = false }) {
  const locked = readOnly || disabled;

  if (!waypoints.length) {
    return (
      <p className="ops-help">
        {readOnly
          ? 'Nessun waypoint pianificato.'
          : 'Nessun waypoint. Clicca sulla mappa per aggiungerne uno.'}
      </p>
    );
  }

  const update = (index, patch) => {
    onChange(waypoints.map((waypoint, i) => (i === index ? { ...waypoint, ...patch } : waypoint)));
  };

  const remove = (index) => {
    onChange(waypoints.filter((_, i) => i !== index));
  };

  const move = (index, delta) => {
    const target = index + delta;
    if (target < 0 || target >= waypoints.length) return;
    const next = waypoints.slice();
    [next[index], next[target]] = [next[target], next[index]];
    onChange(next);
  };

  return (
    <ol className="missions-wp-editor">
      {waypoints.map((waypoint, index) => (
        <li key={index} className="ops-waypoint">
          <span className="ops-waypoint-index">{index + 1}</span>
          <div className="missions-wp-body">
            <span className="missions-wp-coords">{coordsText(waypoint.latitude, waypoint.longitude)}</span>
            {readOnly ? (
              <span className="ops-help">Quota: {altitudeText(waypoint.altitude)}</span>
            ) : (
              <label className="missions-wp-alt-field">
                Quota
                <input
                  className="ops-input"
                  type="number"
                  min="0"
                  step="10"
                  value={waypoint.altitude ?? ''}
                  disabled={locked}
                  onChange={(event) => {
                    const raw = event.target.value;
                    update(index, { altitude: raw === '' ? '' : Number(raw) });
                  }}
                  aria-label={`Quota waypoint ${index + 1} in metri`}
                />
                <span>m</span>
              </label>
            )}
          </div>
          {!locked && (
            <div className="missions-wp-buttons">
              <button
                type="button"
                className="missions-icon-btn"
                onClick={() => move(index, -1)}
                disabled={index === 0}
                title="Sposta su"
                aria-label={`Sposta waypoint ${index + 1} su`}
              >
                <ArrowUp size={16} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="missions-icon-btn"
                onClick={() => move(index, 1)}
                disabled={index === waypoints.length - 1}
                title="Sposta giù"
                aria-label={`Sposta waypoint ${index + 1} giù`}
              >
                <ArrowDown size={16} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="missions-icon-btn is-danger"
                onClick={() => remove(index)}
                title="Rimuovi waypoint"
                aria-label={`Rimuovi waypoint ${index + 1}`}
              >
                <X size={16} aria-hidden="true" />
              </button>
            </div>
          )}
        </li>
      ))}
    </ol>
  );
}
