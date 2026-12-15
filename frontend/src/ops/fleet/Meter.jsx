import { BatteryMedium, Signal } from 'lucide-react';
import { fmtNumber } from '../format';

// Barra percentuale riusata per batteria e qualità del link.
export default function Meter({ label, value, unit = '%', tone = '', hint = '' }) {
  const numeric = value === null || value === undefined || value === '' ? null : Number(value);
  const valid = numeric !== null && Number.isFinite(numeric);
  const width = valid ? Math.max(0, Math.min(100, numeric)) : 0;

  return (
    <div className="fleet-meter">
      <div className="fleet-meter-row">
        <span className="fleet-meter-label">
          {label === 'Batteria' && <BatteryMedium size={16} aria-hidden="true" />}
          {label === 'Qualità link' && <Signal size={15} aria-hidden="true" />}
          {label}</span>
        <strong className="fleet-meter-value">{valid ? `${fmtNumber(numeric)}${unit}` : '—'}</strong>
      </div>
      <div
        className={`ops-battery ${tone ? `is-${tone}` : ''}`}
        role="progressbar"
        aria-label={label}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={valid ? Math.round(numeric) : undefined}
      >
        <span style={{ width: `${width}%` }} />
      </div>
      {hint && <span className="ops-help">{hint}</span>}
    </div>
  );
}
