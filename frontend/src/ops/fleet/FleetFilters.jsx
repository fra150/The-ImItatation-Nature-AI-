import { DRONE_STATUS_LABEL } from '../format';

export default function FleetFilters({ value, onChange, onReset, dirty }) {
  const update = (key) => (event) => onChange({ ...value, [key]: event.target.value });

  return (
    <div className="ops-filters fleet-filters">
      <label className="ops-field fleet-search">
        <span className="ops-label">Cerca</span>
        <input
          className="ops-input"
          type="search"
          placeholder="Modello o identificativo…"
          value={value.q}
          onChange={update('q')}
        />
      </label>

      <label className="ops-field">
        <span className="ops-label">Stato</span>
        <select className="ops-select" value={value.status} onChange={update('status')}>
          <option value="">Tutti gli stati</option>
          {Object.entries(DRONE_STATUS_LABEL).map(([status, label]) => (
            <option key={status} value={status}>
              {label}
            </option>
          ))}
        </select>
      </label>

      <label className="ops-field">
        <span className="ops-label">Connettività</span>
        <select className="ops-select" value={value.online} onChange={update('online')}>
          <option value="">Tutti</option>
          <option value="online">Online</option>
          <option value="offline">Offline</option>
        </select>
      </label>

      <button type="button" className="ops-btn ops-btn-ghost" onClick={onReset} disabled={!dirty}>
        Azzera filtri
      </button>
    </div>
  );
}
