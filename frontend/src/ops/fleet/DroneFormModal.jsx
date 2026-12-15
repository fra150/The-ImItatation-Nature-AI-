import { Drone, TriangleAlert, X } from 'lucide-react';
import { useEffect, useId, useState } from 'react';
import {
  DRONE_STATUS_OPTIONS,
  createDrone,
  droneAreaId,
  droneErrorMessage,
  fetchAreas,
  updateDrone,
} from './fleetApi';

const EMPTY_FORM = {
  model: '',
  identifier: '',
  areaId: '',
  payloadCapacity: '0',
  status: 'available',
};

// Il componente viene montato solo quando il form è aperto: lo stato iniziale
// cattura il drone da modificare senza essere ripristinato a ogni refresh live.
export default function DroneFormModal({ mode = 'create', drone = null, onClose, onSaved }) {
  const isEdit = mode === 'edit' && drone;
  const uid = useId();
  const fieldId = (name) => `${uid}-${name}`;

  const [form, setForm] = useState(() => {
    if (!drone) return { ...EMPTY_FORM };
    return {
      model: drone.model || '',
      identifier: drone.identifier || '',
      areaId: droneAreaId(drone),
      payloadCapacity: drone.payloadCapacity === null || drone.payloadCapacity === undefined
        ? '0'
        : String(drone.payloadCapacity),
      status: drone.status || 'available',
    };
  });
  const [areas, setAreas] = useState([]);
  const [areasLoading, setAreasLoading] = useState(true);
  const [areasError, setAreasError] = useState('');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setAreasLoading(true);
    setAreasError('');
    fetchAreas()
      .then((items) => {
        if (!cancelled) setAreas(items);
      })
      .catch((loadError) => {
        if (!cancelled) setAreasError(loadError.message || 'Aree non disponibili.');
      })
      .finally(() => {
        if (!cancelled) setAreasLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && !saving) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, saving]);

  const update = (key) => (event) => setForm((current) => ({ ...current, [key]: event.target.value }));

  async function handleSubmit(event) {
    event.preventDefault();
    setError('');

    const model = form.model.trim();
    if (!model) {
      setError('Il modello del drone è obbligatorio.');
      return;
    }

    const capacityText = String(form.payloadCapacity).trim().replace(',', '.');
    const payloadCapacity = capacityText === '' ? 0 : Number(capacityText);
    if (!Number.isFinite(payloadCapacity) || payloadCapacity < 0) {
      setError('La capacità di carico deve essere un numero maggiore o uguale a zero.');
      return;
    }

    const areaId = form.areaId ? Number(form.areaId) : null;
    if (form.areaId && !Number.isFinite(areaId)) {
      setError("L'area selezionata non è valida.");
      return;
    }

    const body = {
      model,
      identifier: form.identifier.trim() || null,
      status: form.status,
      areaId,
      payloadCapacity,
    };

    setSaving(true);
    try {
      const payload = isEdit ? await updateDrone(drone.id, body) : await createDrone(body);
      onSaved?.(payload?.drone || payload);
    } catch (saveError) {
      setError(droneErrorMessage(saveError, 'Salvataggio del drone non riuscito.'));
    } finally {
      setSaving(false);
    }
  }

  const currentAreaMissing =
    form.areaId && !areas.some((area) => String(area.id) === String(form.areaId));

  return (
    <div
      className="ops-modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !saving) onClose();
      }}
    >
      <div className="ops-modal fleet-form-modal" role="dialog" aria-modal="true" aria-labelledby={fieldId('title')}>
        <div className="ops-card-head">
          <div>
            <h2 className="flight-heading" id={fieldId('title')}><Drone size={20} aria-hidden="true" /> {isEdit ? 'Modifica drone' : 'Aggiungi drone'}</h2>
            <p className="ops-help">
              {isEdit
                ? 'Aggiorna anagrafica, stato e area. La batteria arriva solo dalla telemetria.'
                : 'Registra un nuovo mezzo nella flotta operativa.'}
            </p>
          </div>
          <button type="button" className="ops-btn ops-btn-ghost" aria-label="Chiudi modulo" onClick={onClose} disabled={saving}>
            <X size={18} aria-hidden="true" />
          </button>
        </div>

        {error && <div className="ops-error">{error}</div>}

        <form onSubmit={handleSubmit}>
          <div className="ops-form-grid">
            <label className="ops-field" htmlFor={fieldId('model')}>
              <span className="ops-label">Modello *</span>
              <input
                id={fieldId('model')}
                className="ops-input"
                value={form.model}
                onChange={update('model')}
                placeholder="Es. Skydio X10"
                autoFocus
                disabled={saving}
                required
              />
            </label>

            <label className="ops-field" htmlFor={fieldId('identifier')}>
              <span className="ops-label">Identificativo</span>
              <input
                id={fieldId('identifier')}
                className="ops-input"
                value={form.identifier}
                onChange={update('identifier')}
                placeholder="Es. SKYDIO-01"
                disabled={saving}
              />
              <span className="ops-help">Usato nei topic MQTT; deve essere univoco.</span>
            </label>

            <label className="ops-field" htmlFor={fieldId('status')}>
              <span className="ops-label">Stato</span>
              <select
                id={fieldId('status')}
                className="ops-select"
                value={form.status}
                onChange={update('status')}
                disabled={saving}
              >
                {DRONE_STATUS_OPTIONS.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="ops-field" htmlFor={fieldId('area')}>
              <span className="ops-label">Area operativa</span>
              <select
                id={fieldId('area')}
                className="ops-select"
                value={form.areaId}
                onChange={update('areaId')}
                disabled={saving || areasLoading}
              >
                <option value="">Nessuna area</option>
                {currentAreaMissing && <option value={form.areaId}>Area #{form.areaId}</option>}
                {areas.map((area) => (
                  <option key={area.id} value={String(area.id)}>
                    {area.name || `Area ${area.id}`}
                  </option>
                ))}
              </select>
              {areasLoading && <span className="ops-help">Caricamento aree…</span>}
              {!areasLoading && areasError && <span className="ops-help"><TriangleAlert size={15} aria-hidden="true" /> {areasError}</span>}
            </label>

            <label className="ops-field" htmlFor={fieldId('payload')}>
              <span className="ops-label">Capacità di carico (L)</span>
              <input
                id={fieldId('payload')}
                className="ops-input"
                type="number"
                min="0"
                step="any"
                value={form.payloadCapacity}
                onChange={update('payloadCapacity')}
                disabled={saving}
              />
              <span className="ops-help">Litri di agente estinguente disponibili a bordo.</span>
            </label>
          </div>

          <div className="fleet-modal-actions">
            <button type="button" className="ops-btn" onClick={onClose} disabled={saving}>
              Annulla
            </button>
            <button type="submit" className="ops-btn ops-btn-primary" disabled={saving}>
              {saving ? 'Salvataggio…' : isEdit ? 'Salva modifiche' : 'Crea drone'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
