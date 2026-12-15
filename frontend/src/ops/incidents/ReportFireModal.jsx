import { Flame, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../../api';
import { SEVERITY_LABEL, errorMessage } from '../format';
import { areaCoords } from './geo';

const INITIAL_FORM = {
  areaId: '',
  latitude: '',
  longitude: '',
  severity: 'medium',
  description: '',
};

function validate(form) {
  if (!form.areaId) return "Seleziona l'area dell'incendio.";
  const latitude = Number(form.latitude);
  const longitude = Number(form.longitude);
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
    return 'Inserisci una latitudine valida (tra -90 e 90).';
  }
  if (!Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    return 'Inserisci una longitudine valida (tra -180 e 180).';
  }
  return '';
}

// Modal di segnalazione incendio: POST /api/fire-events/detect crea il
// FireEvent e, lato backend, prova ad assegnare il drone disponibile più
// vicino. Le coordinate vengono precompilate dal centro dell'area scelta ma
// restano modificabili.
export default function ReportFireModal({ onClose, onCreated }) {
  const [areas, setAreas] = useState([]);
  const [areasLoading, setAreasLoading] = useState(true);
  const [areasError, setAreasError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [form, setForm] = useState(INITIAL_FORM);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setAreasLoading(true);
    setAreasError('');
    api('/api/areas/areas')
      .then((data) => {
        if (cancelled) return;
        const list = Array.isArray(data) ? data : Array.isArray(data?.items) ? data.items : [];
        setAreas(list);
      })
      .catch((e) => {
        if (!cancelled) setAreasError(errorMessage(e));
      })
      .finally(() => {
        if (!cancelled) setAreasLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && !submitting) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, submitting]);

  function setField(name, value) {
    setForm((prev) => ({ ...prev, [name]: value }));
  }

  function selectArea(value) {
    const area = areas.find((a) => String(a.id) === String(value));
    const coords = areaCoords(area);
    setForm((prev) => ({
      ...prev,
      areaId: value,
      latitude: coords ? String(coords.latitude) : prev.latitude,
      longitude: coords ? String(coords.longitude) : prev.longitude,
    }));
  }

  async function handleSubmit(event) {
    event.preventDefault();
    setError('');
    const validationError = validate(form);
    if (validationError) {
      setError(validationError);
      return;
    }

    const area = areas.find((a) => String(a.id) === String(form.areaId));
    const latitude = Number(form.latitude);
    const longitude = Number(form.longitude);
    const areaName = area?.name || `Area #${form.areaId}`;

    setSubmitting(true);
    try {
      const result = await api('/api/fire-events/detect', {
        method: 'POST',
        body: {
          areaId: Number(form.areaId),
          location: `${areaName} · ${latitude.toFixed(5)}, ${longitude.toFixed(5)}`,
          latitude,
          longitude,
          severity: form.severity,
          description: form.description.trim() || null,
        },
      });
      onCreated?.(result);
      onClose();
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="ops-modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !submitting) onClose();
      }}
    >
      <div className="ops-modal" role="dialog" aria-modal="true" aria-labelledby="report-fire-title">
        <div className="ops-card-head">
          <h2 id="report-fire-title"><Flame size={20} aria-hidden="true" /> Segnala incendio</h2>
          <button
            type="button"
            className="ops-btn ops-btn-ghost"
            onClick={onClose}
            disabled={submitting}
            aria-label="Chiudi"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <p className="ops-help">
          Il backend crea l&apos;evento e invia automaticamente il drone disponibile più vicino, se presente.
        </p>

        <form onSubmit={handleSubmit} className="ops-modal-form">
          <div className="ops-field">
            <label className="ops-label" htmlFor="report-fire-area">Area</label>
            <select
              id="report-fire-area"
              className="ops-select"
              value={form.areaId}
              onChange={(e) => selectArea(e.target.value)}
              disabled={submitting || areasLoading}
              autoFocus
            >
              <option value="">{areasLoading ? 'Caricamento aree…' : '— Seleziona un’area —'}</option>
              {areas.map((area) => (
                <option key={area.id} value={area.id}>
                  {area.name}
                  {area.riskLevel ? ` · rischio ${SEVERITY_LABEL[area.riskLevel] || area.riskLevel}` : ''}
                </option>
              ))}
            </select>
            {areasError && (
              <div className="ops-error">
                Impossibile caricare le aree: {areasError}{' '}
                <button type="button" className="ops-btn ops-btn-ghost" onClick={() => setReloadKey((k) => k + 1)}>
                  Riprova
                </button>
              </div>
            )}
            {!areasLoading && !areasError && areas.length === 0 && (
              <span className="ops-help">Nessuna area configurata: creane una in Risorse prima di segnalare un incendio.</span>
            )}
          </div>

          <div className="ops-form-grid">
            <div className="ops-field">
              <label className="ops-label" htmlFor="report-fire-lat">Latitudine</label>
              <input
                id="report-fire-lat"
                className="ops-input"
                type="number"
                step="0.00001"
                min="-90"
                max="90"
                value={form.latitude}
                onChange={(e) => setField('latitude', e.target.value)}
                placeholder="es. 37.75100"
                disabled={submitting}
                required
              />
            </div>
            <div className="ops-field">
              <label className="ops-label" htmlFor="report-fire-lng">Longitudine</label>
              <input
                id="report-fire-lng"
                className="ops-input"
                type="number"
                step="0.00001"
                min="-180"
                max="180"
                value={form.longitude}
                onChange={(e) => setField('longitude', e.target.value)}
                placeholder="es. 15.00100"
                disabled={submitting}
                required
              />
            </div>
          </div>

          <div className="ops-field">
            <label className="ops-label" htmlFor="report-fire-severity">Severità</label>
            <select
              id="report-fire-severity"
              className="ops-select"
              value={form.severity}
              onChange={(e) => setField('severity', e.target.value)}
              disabled={submitting}
            >
              {Object.entries(SEVERITY_LABEL).map(([value, label]) => (
                <option key={value} value={value}>{label}</option>
              ))}
            </select>
          </div>

          <div className="ops-field">
            <label className="ops-label" htmlFor="report-fire-description">Descrizione</label>
            <textarea
              id="report-fire-description"
              className="ops-textarea"
              value={form.description}
              onChange={(e) => setField('description', e.target.value)}
              placeholder="Note operative: fronte del fuoco, accessi, vento…"
              disabled={submitting}
              rows={3}
            />
            <span className="ops-help">Le coordinate dell&apos;area sono precompilate; puoi correggerle sul punto esatto del focolaio.</span>
          </div>

          {error && <div className="ops-error" role="alert">{error}</div>}

          <div className="incident-modal-actions">
            <button type="button" className="ops-btn ops-btn-ghost" onClick={onClose} disabled={submitting}>
              Annulla
            </button>
            <button type="submit" className="ops-btn ops-btn-primary" disabled={submitting || areasLoading}>
              {submitting ? 'Segnalazione…' : 'Segnala incendio'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
