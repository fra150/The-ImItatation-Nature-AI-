import { fmtNumber } from '../format';

const toNumber = (value) => {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
};

const pair = (first, second) => {
  if (first == null && second == null) return '—';
  return `${first == null ? '—' : fmtNumber(first)} / ${second == null ? '—' : fmtNumber(second)}`;
};

function Kpi({ label, value, help, tone = '' }) {
  return (
    <div className={`ops-kpi ${tone}`.trim()}>
      <div className="ops-kpi-value">{value}</div>
      <div className="ops-kpi-label">{label}</div>
      {help ? <span className="ops-help">{help}</span> : null}
    </div>
  );
}

/**
 * Riepilogo KPI della situazione operativa. Ogni valore mancante diventa "—"
 * invece di far fallire il rendering: la summary può degradare per dati parziali.
 */
export default function KpiGrid({ summary }) {
  const drones = summary?.drones || {};
  const incidents = summary?.incidents || {};
  const missions = summary?.missions || {};
  const sensors = summary?.sensors || {};

  const activeIncidents = toNumber(incidents.active);
  const inProgress = toNumber(incidents.in_progress);
  const available = toNumber(drones.available);
  const inUse = toNumber(drones.in_use);
  const online = toNumber(drones.online);
  const totalDrones = toNumber(drones.total);
  const lowBattery = toNumber(drones.lowBattery);
  const activeMissions = toNumber(missions.active);
  const plannedMissions = toNumber(missions.planned);
  const activeSensors = toNumber(sensors.active);
  const totalSensors = toNumber(sensors.total);

  const offline = online != null && totalDrones != null ? Math.max(0, totalDrones - online) : null;

  return (
    <div className="ops-grid ops-grid-3">
      <Kpi
        label="Incendi attivi"
        value={activeIncidents == null ? '—' : fmtNumber(activeIncidents)}
        help={
          activeIncidents == null
            ? 'Dato non disponibile'
            : inProgress != null
              ? `${fmtNumber(inProgress)} in corso`
              : 'Interventi in corso'
        }
        tone={activeIncidents == null ? '' : activeIncidents > 0 ? 'is-danger' : 'is-ok'}
      />

      <Kpi
        label="Droni disponibili / in missione"
        value={pair(available, inUse)}
        help={totalDrones == null ? 'Dato non disponibile' : `${fmtNumber(totalDrones)} droni in flotta`}
      />

      <Kpi
        label="Droni online"
        value={online == null ? '—' : fmtNumber(online)}
        help={
          offline == null
            ? 'Dato non disponibile'
            : totalDrones == null
              ? `${fmtNumber(offline)} offline`
              : `su ${fmtNumber(totalDrones)} · ${fmtNumber(offline)} offline`
        }
        tone={offline == null ? '' : offline > 0 ? 'is-warn' : 'is-ok'}
      />

      <Kpi
        label="Missioni attive"
        value={activeMissions == null ? '—' : fmtNumber(activeMissions)}
        help={plannedMissions == null ? 'Dato non disponibile' : `${fmtNumber(plannedMissions)} pianificate`}
      />

      <Kpi
        label="Sensori attivi"
        value={activeSensors == null ? '—' : fmtNumber(activeSensors)}
        help={totalSensors == null ? 'Dato non disponibile' : `su ${fmtNumber(totalSensors)} sensori`}
      />

      <Kpi
        label="Batterie basse"
        value={lowBattery == null ? '—' : fmtNumber(lowBattery)}
        help={lowBattery == null ? 'Dato non disponibile' : lowBattery > 0 ? 'Soglia sotto il 20%' : 'Nessuna batteria critica'}
        tone={lowBattery == null ? '' : lowBattery > 0 ? 'is-danger' : 'is-ok'}
      />
    </div>
  );
}
