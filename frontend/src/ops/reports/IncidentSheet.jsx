import {
  DRONE_STATUS_LABEL,
  FIRE_STATUS_LABEL,
  MISSION_STATUS_LABEL,
  ROLE_LABEL,
  SEVERITY_LABEL,
  coordsText,
  fmtDateTime,
  fmtNumber,
} from '../format';

const AREA_RISK_LABEL = { low: 'basso', medium: 'medio', high: 'alto' };

function textOr(value, fallback = '—') {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value === 'string' || typeof value === 'number') return String(value);
  return fallback;
}

function actorText(actor) {
  if (!actor) return '';
  if (typeof actor === 'number') return `Utente #${actor}`;
  if (typeof actor === 'string') return actor;
  return actor.username || actor.name || '';
}

function weatherValue(value, unit = '') {
  if (value === null || value === undefined || value === '') return null;
  const number = Number(value);
  if (!Number.isFinite(number)) return null;
  return `${fmtNumber(number, 1)}${unit ? ` ${unit}` : ''}`;
}

function sortTimeline(items) {
  return [...items].filter(Boolean).sort((first, second) => {
    const firstAt = new Date(first?.at).getTime();
    const secondAt = new Date(second?.at).getTime();
    if (!Number.isFinite(firstAt) && !Number.isFinite(secondAt)) return 0;
    if (!Number.isFinite(firstAt)) return 1;
    if (!Number.isFinite(secondAt)) return -1;
    return firstAt - secondAt;
  });
}

export default function IncidentSheet({ data, generatedAt, incidentId, operator }) {
  const payload = data || {};
  const incident = payload.incident || payload;
  const drones = (Array.isArray(payload.assignedDrones) ? payload.assignedDrones : []).filter(Boolean);
  const missions = (Array.isArray(payload.missions) ? payload.missions : []).filter(Boolean);
  const timeline = sortTimeline(Array.isArray(payload.timeline) ? payload.timeline : []);
  const weather =
    payload.weather && typeof payload.weather === 'object' ? payload.weather : null;

  const area = incident.area || {};
  const areaName = incident.areaName || area.name || '';
  const areaRisk = AREA_RISK_LABEL[area.riskLevel] || area.riskLevel || '';
  const reportId = incident.id ?? incidentId ?? '—';
  const statusLabel = FIRE_STATUS_LABEL[incident.status] || incident.status || '—';
  const severityLabel = SEVERITY_LABEL[incident.severity] || incident.severity || '—';

  const droneName = (drone) =>
    drone?.identifier || (drone?.id !== null && drone?.id !== undefined ? `Drone #${drone.id}` : 'Drone');

  const weatherFields = weather
    ? [
        ['Temperatura media (2 m)', weatherValue(weather.mean_2m_air_temperature, '°C')],
        ['Precipitazioni totali', weatherValue(weather.total_precipitation, 'mm')],
        ['Punto di rugiada', weatherValue(weather.dewpoint_2m_temperature, '°C')],
        ['Pressione media sul livello del mare', weatherValue(weather.mean_sea_level_pressure, 'hPa')],
        ['Pressione superficiale', weatherValue(weather.surface_pressure, 'hPa')],
        ['Vento U (10 m)', weatherValue(weather.u_component_of_wind_10m, 'm/s')],
        ['Vento V (10 m)', weatherValue(weather.v_component_of_wind_10m, 'm/s')],
      ].filter(([, value]) => value !== null)
    : [];

  const operatorLabel = operator?.username
    ? `${operator.username}${
        operator.role ? ` (${ROLE_LABEL[operator.role] || operator.role})` : ''
      }`
    : '';

  return (
    <article className="ops-report ops-report-sheet">
      <header className="ops-report-head">
        <div className="ops-report-head-main">
          <p className="ops-report-kicker">The Imitatation Nature AI — Centro Operativo</p>
          <h1 className="ops-report-title">Rapporto incidente #{reportId}</h1>
          <p className="ops-report-subtitle">
            {textOr(incident.location, 'Località non indicata')}
          </p>
        </div>
        <div className="ops-report-head-meta">
          <div>Generato il</div>
          <strong>{fmtDateTime(generatedAt)}</strong>
          <div className="ops-report-muted">Fascicolo operativo</div>
        </div>
      </header>

      <dl className="ops-report-facts">
        <div>
          <dt>Luogo</dt>
          <dd>{textOr(incident.location)}</dd>
        </div>
        <div>
          <dt>Area</dt>
          <dd>
            {textOr(areaName)}
            {areaRisk ? <span className="ops-report-muted"> · rischio {areaRisk}</span> : null}
          </dd>
        </div>
        <div>
          <dt>Stato</dt>
          <dd>{statusLabel}</dd>
        </div>
        <div>
          <dt>Severità</dt>
          <dd>{severityLabel}</dd>
        </div>
        <div>
          <dt>Coordinate</dt>
          <dd>{coordsText(incident.latitude, incident.longitude)}</dd>
        </div>
        <div>
          <dt>Rilevato il</dt>
          <dd>{fmtDateTime(incident.detectedAt)}</dd>
        </div>
        <div>
          <dt>Inizio</dt>
          <dd>{fmtDateTime(incident.startTime)}</dd>
        </div>
        <div>
          <dt>Fine</dt>
          <dd>{fmtDateTime(incident.endTime)}</dd>
        </div>
      </dl>

      <section className="ops-report-section">
        <h2>Descrizione</h2>
        {incident.description ? (
          <p className="ops-report-desc">{incident.description}</p>
        ) : (
          <p className="ops-report-empty">Nessuna descrizione disponibile.</p>
        )}
      </section>

      <section className="ops-report-section">
        <h2>Timeline</h2>
        {timeline.length === 0 ? (
          <p className="ops-report-empty">Nessun evento registrato nella timeline.</p>
        ) : (
          <div className="ops-timeline">
            {timeline.map((event, index) => {
              const actor = actorText(event?.actor);
              return (
                <div
                  className="ops-timeline-item"
                  key={event?.id || `${event?.at || 'event'}-${index}`}
                >
                  <span className="ops-timeline-dot" aria-hidden="true" />
                  <div className="ops-timeline-body">
                    <strong>{event?.title || event?.type || 'Evento'}</strong>
                    <small>
                      {fmtDateTime(event?.at)}
                      {actor ? ` · ${actor}` : ''}
                    </small>
                    {event?.detail ? (
                      <p className="ops-report-timeline-detail">{event.detail}</p>
                    ) : null}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      <section className="ops-report-section">
        <h2>Droni assegnati</h2>
        {drones.length === 0 ? (
          <p className="ops-report-empty">Nessun drone assegnato all&apos;incidente.</p>
        ) : (
          <table className="ops-report-table">
            <thead>
              <tr>
                <th scope="col">Identificativo</th>
                <th scope="col">Modello</th>
                <th scope="col">Stato</th>
                <th scope="col">Batteria</th>
                <th scope="col">Connessione</th>
              </tr>
            </thead>
            <tbody>
              {drones.map((drone, index) => (
                <tr key={drone?.id ?? `drone-${index}`}>
                  <td data-label="Identificativo">{droneName(drone)}</td>
                  <td data-label="Modello">{textOr(drone?.model)}</td>
                  <td data-label="Stato">{DRONE_STATUS_LABEL[drone?.status] || drone?.status || '—'}</td>
                  <td data-label="Batteria">
                    {drone?.batteryLevel !== null && drone?.batteryLevel !== undefined
                      ? `${fmtNumber(drone.batteryLevel)}%`
                      : '—'}
                  </td>
                  <td data-label="Connessione">
                    {drone?.online === true ? 'Online' : drone?.online === false ? 'Offline' : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      <section className="ops-report-section">
        <h2>Missioni</h2>
        {missions.length === 0 ? (
          <p className="ops-report-empty">Nessuna missione associata all&apos;incidente.</p>
        ) : (
          <table className="ops-report-table">
            <thead>
              <tr>
                <th scope="col">Missione</th>
                <th scope="col">Stato</th>
                <th scope="col">Drone</th>
                <th scope="col">Inizio</th>
                <th scope="col">Fine</th>
              </tr>
            </thead>
            <tbody>
              {missions.map((mission, index) => (
                <tr key={mission?.id ?? `mission-${index}`}>
                  <td data-label="Missione">
                    <strong>
                      {mission?.name ||
                        (mission?.id !== null && mission?.id !== undefined
                          ? `Missione #${mission.id}`
                          : 'Missione')}
                    </strong>
                    {mission?.notes ? (
                      <div className="ops-report-note-sm">{mission.notes}</div>
                    ) : null}
                  </td>
                  <td data-label="Stato">
                    {MISSION_STATUS_LABEL[mission?.status] || mission?.status || '—'}
                  </td>
                  <td data-label="Drone">
                    {mission?.drone
                      ? droneName(mission.drone)
                      : mission?.droneId !== null && mission?.droneId !== undefined
                        ? `Drone #${mission.droneId}`
                        : '—'}
                  </td>
                  <td data-label="Inizio">{fmtDateTime(mission?.startedAt || mission?.createdAt)}</td>
                  <td data-label="Fine">{fmtDateTime(mission?.completedAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>

      {weather ? (
        <section className="ops-report-section">
          <h2>Meteo</h2>
          {weatherFields.length === 0 ? (
            <p className="ops-report-empty">Nessun parametro meteo disponibile.</p>
          ) : (
            <dl className="ops-report-facts ops-report-weather">
              {weatherFields.map(([label, value]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ))}
            </dl>
          )}
          {weather.date ? (
            <p className="ops-report-source">
              Rilevazione del {fmtDateTime(weather.date)}
            </p>
          ) : null}
        </section>
      ) : null}

      <footer className="ops-report-footer">
        Documento generato dalla console operativa il {fmtDateTime(generatedAt)}.
      </footer>

      <div className="ops-print-only ops-report-print-foot">
        <p>
          Documento generato dalla console operativa The Imitatation Nature AI. Le informazioni
          riflettono i dati disponibili al momento della generazione.
        </p>
        {operatorLabel ? <p>Operatore: {operatorLabel}</p> : null}
        <div className="ops-report-signature">Firma del responsabile operativo</div>
      </div>
    </article>
  );
}
