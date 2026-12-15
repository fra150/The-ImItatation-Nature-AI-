import { Link } from 'react-router-dom';
import {
  FIRE_STATUS_LABEL,
  SEVERITY_LABEL,
  badgeClass,
  fmtDateTime,
  fmtNumber,
} from '../format';

function missionCountText(count) {
  if (count === null || count === undefined) return '—';
  const value = Number(count);
  return Number.isFinite(value) ? fmtNumber(value) : '—';
}

export default function IncidentReportsTable({ items }) {
  return (
    <div className="ops-table-wrap">
      <table className="ops-table">
        <thead>
          <tr>
            <th scope="col">Incidente</th>
            <th scope="col">Luogo</th>
            <th scope="col">Stato</th>
            <th scope="col">Severità</th>
            <th scope="col">Missioni</th>
            <th scope="col">Report</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item, index) => {
            const id = item?.id;
            const area = item?.areaName || item?.area?.name;
            const date = item?.detectedAt || item?.startTime;
            const locationMeta = [area, date ? fmtDateTime(date) : null].filter(Boolean).join(' · ');

            return (
              <tr key={id ?? `incident-${index}`}>
                <td data-label="Incidente">{id !== null && id !== undefined ? `#${id}` : '—'}</td>
                <td data-label="Luogo">
                  <div>{item?.location || '—'}</div>
                  <div className="ops-help">{locationMeta || '—'}</div>
                </td>
                <td data-label="Stato">
                  <span className={`ops-badge ${badgeClass(item?.status)}`}>
                    {FIRE_STATUS_LABEL[item?.status] || item?.status || '—'}
                  </span>
                </td>
                <td data-label="Severità">
                  <span className={`ops-badge ${badgeClass(item?.severity)}`}>
                    {SEVERITY_LABEL[item?.severity] || item?.severity || '—'}
                  </span>
                </td>
                <td data-label="Missioni">{missionCountText(item?.missionCount)}</td>
                <td data-label="Report">
                  {id !== null && id !== undefined ? (
                    <Link to={`/ops/reports/incidents/${id}`}>Apri report</Link>
                  ) : (
                    '—'
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
