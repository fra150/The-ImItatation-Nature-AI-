import { useEffect, useMemo, useState } from 'react';
import { DRONE_STATUS_LABEL } from '../ops/format';
import { api } from '../api';

// Metriche degli sparkline: etichetta, unità, precisione e colore del tema.
const METRICS = [
  { key: 'batteryLevel', label: 'Batteria', icon: '🔋', unit: '%', digits: 0, color: '#22c55e' },
  { key: 'linkQuality', label: 'Segnale link', icon: '📶', unit: '%', digits: 0, color: '#60a5fa' },
  { key: 'altitude', label: 'Quota', icon: '⛰️', unit: 'm', digits: 1, color: '#f59e0b' },
  { key: 'speed', label: 'Velocità', icon: '💨', unit: 'm/s', digits: 1, color: '#e2581f' },
];

const LIMITS = [50, 100, 250];
const VIEW_W = 100;
const VIEW_H = 40;
const PAD_Y = 3;

// Le API possono restituire i decimali come stringhe: normalizza a numero o null.
function toNum(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function fmt(value, digits) {
  return Number(value).toLocaleString('it-IT', {
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}

function fmtDateTime(ts) {
  if (ts === null || ts === undefined) return '—';
  return new Date(ts).toLocaleString('it-IT', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

// Spezza i punti in segmenti continui: un valore null interrompe la linea
// invece di essere disegnato come zero.
function buildSparkline(points, min, max, t0, t1) {
  const span = t1 - t0;
  const xOf = (t) => (span > 0 ? ((t - t0) / span) * VIEW_W : VIEW_W / 2);
  const yOf = (v) => (max === min ? VIEW_H / 2 : PAD_Y + ((max - v) / (max - min)) * (VIEW_H - PAD_Y * 2));

  const segments = [];
  let current = [];
  points.forEach((p) => {
    if (p.v === null) {
      if (current.length) segments.push(current);
      current = [];
      return;
    }
    current.push({ x: xOf(p.t), y: yOf(p.v), v: p.v });
  });
  if (current.length) segments.push(current);

  const lastSegment = segments[segments.length - 1];
  const latest = lastSegment ? lastSegment[lastSegment.length - 1] : null;
  return { segments, latest };
}

function pathOf(segment) {
  return segment.map((p, i) => `${i ? 'L' : 'M'}${p.x.toFixed(2)} ${p.y.toFixed(2)}`).join(' ');
}

export default function DroneHistory({ drones = [] }) {
  const [droneId, setDroneId] = useState(() => (drones[0] ? String(drones[0].id) : ''));
  const [limit, setLimit] = useState(100);
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  // La lista droni si aggiorna anche via socket: mantieni sempre una selezione valida.
  useEffect(() => {
    if (!drones.length) {
      if (droneId) setDroneId('');
      return;
    }
    if (!drones.some((d) => String(d.id) === droneId)) {
      setDroneId(String(drones[0].id));
    }
  }, [drones, droneId]);

  // Se il drone selezionato non è più in lista, non effettuare richieste.
  const activeDroneId = drones.some((d) => String(d.id) === droneId) ? droneId : '';

  useEffect(() => {
    if (!activeDroneId) {
      setData(null);
      setError('');
      setLoading(false);
      return undefined;
    }

    let cancelled = false;
    setLoading(true);
    setError('');
    setData(null);

    api(`/drones/${encodeURIComponent(activeDroneId)}/history?limit=${limit}`)
      .then((res) => {
        if (!cancelled) setData(res);
      })
      .catch((e) => {
        if (!cancelled) setError(e.message || 'Errore nel caricamento dello storico.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    // Ignora risposte di richieste superate (drone o limite cambiati nel frattempo).
    return () => {
      cancelled = true;
    };
  }, [activeDroneId, limit]);

  // Lo storico arriva DESC: riordina in modo crescente per disegnare da sinistra a destra.
  const rows = useMemo(() => {
    const history = Array.isArray(data?.history) ? data.history : [];
    return history
      .map((row) => {
        const ts = new Date(row?.timestamp).getTime();
        return { ...row, _ts: Number.isFinite(ts) ? ts : null };
      })
      .filter((row) => row._ts !== null)
      .sort((a, b) => a._ts - b._ts);
  }, [data]);

  const chartData = useMemo(() => {
    if (!rows.length) return { t0: null, t1: null, series: [] };
    const t0 = rows[0]._ts;
    const t1 = rows[rows.length - 1]._ts;
    const series = METRICS.map((metric) => {
      const points = rows.map((row) => ({ t: row._ts, v: toNum(row[metric.key]) }));
      const values = points.map((p) => p.v).filter((v) => v !== null);
      return {
        ...metric,
        points,
        min: values.length ? Math.min(...values) : null,
        max: values.length ? Math.max(...values) : null,
      };
    });
    return { t0, t1, series };
  }, [rows]);

  const lastPosition = useMemo(() => {
    for (let i = rows.length - 1; i >= 0; i -= 1) {
      const latitude = toNum(rows[i].latitude);
      const longitude = toNum(rows[i].longitude);
      if (latitude !== null && longitude !== null) return { latitude, longitude };
    }
    return null;
  }, [rows]);

  const count = data?.count ?? rows.length;
  const hasData = !loading && !error && rows.length > 0;

  return (
    <div className="card dh-card">
      <div className="dh-head">
        <h2>Storico telemetria</h2>
        <div className="dh-controls">
          <label className="dh-field">
            <span>Drone</span>
            <select value={droneId} onChange={(e) => setDroneId(e.target.value)} disabled={!drones.length}>
              {drones.length ? (
                drones.map((d) => (
                  <option key={d.id} value={String(d.id)}>
                    {[d.identifier || d.model || `Drone ${d.id}`, DRONE_STATUS_LABEL[d.status]].filter(Boolean).join(' · ')}
                  </option>
                ))
              ) : (
                <option value="">— nessun drone —</option>
              )}
            </select>
          </label>
          <label className="dh-field">
            <span>Letture</span>
            <select value={limit} onChange={(e) => setLimit(Number(e.target.value))} disabled={!drones.length}>
              {LIMITS.map((n) => (
                <option key={n} value={n}>
                  {n}
                </option>
              ))}
            </select>
          </label>
        </div>
      </div>

      {!drones.length && (
        <p className="muted">Nessun drone disponibile: lo storico apparirà quando un drone sarà registrato.</p>
      )}

      {droneId && loading && <p className="muted">⏳ Caricamento dello storico…</p>}
      {droneId && error && <p className="error">⚠️ {error}</p>}

      {droneId && !loading && !error && data && rows.length === 0 && (
        <div className="dh-empty">
          <p>
            <strong>Nessuna telemetria storica per questo drone.</strong>
          </p>
          <p className="muted">Lo storico si popola automaticamente quando il drone pubblica telemetria via MQTT.</p>
        </div>
      )}

      {hasData && (
        <>
          <div className="dh-summary">
            <span className="dh-chip">
              Letture: <strong>{count}</strong>
            </span>
            {lastPosition && (
              <span className="dh-chip">
                📍 Ultima posizione:{' '}
                <strong>
                  {lastPosition.latitude.toFixed(5)}, {lastPosition.longitude.toFixed(5)}
                </strong>
              </span>
            )}
          </div>

          <div className="dh-grid">
            {chartData.series.map((series) => (
              <Sparkline key={series.key} series={series} t0={chartData.t0} t1={chartData.t1} />
            ))}
          </div>

          <div className="dh-window muted">
            {chartData.t0 === chartData.t1 ? (
              <span>Lettura del {fmtDateTime(chartData.t0)}</span>
            ) : (
              <>
                <span>dal {fmtDateTime(chartData.t0)}</span>
                <span aria-hidden="true">→</span>
                <span>al {fmtDateTime(chartData.t1)}</span>
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function Sparkline({ series, t0, t1 }) {
  const hasValue = series.min !== null && series.max !== null;
  const { segments, latest } = hasValue
    ? buildSparkline(series.points, series.min, series.max, t0, t1)
    : { segments: [], latest: null };

  return (
    <div className="dh-chart">
      <div className="dh-chart-head">
        <span className="dh-chart-title">
          <span className="dh-swatch" style={{ background: series.color }} aria-hidden="true" />
          {series.icon} {series.label}
        </span>
        <span className="dh-chart-latest" style={{ color: series.color }}>
          {latest ? fmt(latest.v, series.digits) : '—'}
          {latest && <span className="dh-unit">{series.unit}</span>}
        </span>
      </div>

      <div className="dh-chart-main">
        <div className="dh-axis" aria-hidden="true">
          {hasValue ? (
            <>
              <span>{fmt(series.max, series.digits)}</span>
              <span>{fmt(series.min, series.digits)}</span>
            </>
          ) : (
            <span>—</span>
          )}
        </div>
        <div className="dh-plot">
          {hasValue ? (
            <svg
              viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
              preserveAspectRatio="none"
              role="img"
              aria-label={`Andamento ${series.label} in ${series.unit}`}
            >
              <line
                className="dh-gridline"
                x1="0"
                y1={VIEW_H / 2}
                x2={VIEW_W}
                y2={VIEW_H / 2}
                vectorEffect="non-scaling-stroke"
              />
              {segments.map((segment, i) =>
                segment.length > 1 ? (
                  <path
                    key={i}
                    d={pathOf(segment)}
                    fill="none"
                    stroke={series.color}
                    strokeWidth="2"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    vectorEffect="non-scaling-stroke"
                  />
                ) : (
                  <circle key={i} cx={segment[0].x} cy={segment[0].y} r="1.6" fill={series.color} />
                ),
              )}
              {latest && (
                <circle
                  cx={latest.x}
                  cy={latest.y}
                  r="2.4"
                  fill={series.color}
                  stroke="var(--panel-2)"
                  strokeWidth="1"
                  vectorEffect="non-scaling-stroke"
                />
              )}
            </svg>
          ) : (
            <div className="dh-chart-empty">Dati non disponibili</div>
          )}
        </div>
      </div>
    </div>
  );
}
