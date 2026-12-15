import { ScrollText, Flame, Route } from 'lucide-react';
import { fmtNumber } from '../format';

function countText(value) {
  if (value === null || value === undefined) return '—';
  const number = Number(value);
  return Number.isFinite(number) ? fmtNumber(number) : '—';
}

export default function ReportSummary({
  auditCount,
  incidentsCount,
  missionsCount,
  auditRestricted = false,
  auditLoading = false,
  incidentsLoading = false,
  missionsLoading = false,
  missionsUnavailable = false,
}) {
  let auditNote = 'Totale registro azioni';
  if (auditRestricted) auditNote = 'Visibile solo agli amministratori';
  else if (auditLoading) auditNote = 'Caricamento in corso…';

  let missionsNote = 'Totale missioni registrate';
  if (missionsUnavailable) missionsNote = 'Endpoint missioni non disponibile';
  else if (missionsLoading) missionsNote = 'Caricamento in corso…';

  return (
    <div className="ops-grid report-stats">
      <div className="ops-kpi">
        <ScrollText size={21} aria-hidden="true" />
        <span className="ops-kpi-value">
          {auditRestricted ? '—' : countText(auditCount)}
        </span>
        <span className="ops-kpi-label">Eventi audit</span>
        <span className="ops-report-note">{auditNote}</span>
      </div>
      <div className="ops-kpi">
        <Flame size={21} aria-hidden="true" />
        <span className="ops-kpi-value">{countText(incidentsCount)}</span>
        <span className="ops-kpi-label">Incendi</span>
        <span className="ops-report-note">
          {incidentsLoading ? 'Caricamento in corso…' : 'Totale incendi registrati'}
        </span>
      </div>
      <div className="ops-kpi">
        <Route size={21} aria-hidden="true" />
        <span className="ops-kpi-value">{countText(missionsCount)}</span>
        <span className="ops-kpi-label">Missioni</span>
        <span className="ops-report-note">{missionsNote}</span>
      </div>
    </div>
  );
}
