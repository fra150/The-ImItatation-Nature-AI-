import { Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../../api';
import { errorMessage } from '../format';
import Field from './Field';
import ResourceModal, { ConfirmDialog, Notice } from './ResourceModal';
import { EmptyState, ErrorState, LoadingState } from './ResourceState';
import {
  SENSOR_FORM_DEFAULTS,
  SENSOR_STATUSES,
  SENSOR_STATUS_LABEL,
  SENSOR_TYPE_LABEL,
  SENSOR_TYPES,
} from './constants';
import { coordsFrom, isBlank, listFrom, recordCoordsText, toInputValue } from './resourceUtils';

const SENSORS_PATH = '/sensors';
const AREAS_PATH = '/api/areas/areas';

function emptySensorForm() {
  return {
    name: '',
    type: 'thermal',
    status: 'active',
    latitude: '',
    longitude: '',
    AreaId: '',
    manufacturer: '',
    model: '',
    serialNumber: '',
    softwareVersion: SENSOR_FORM_DEFAULTS.softwareVersion,
    firmwareVersion: SENSOR_FORM_DEFAULTS.firmwareVersion,
    hardwareVersion: SENSOR_FORM_DEFAULTS.hardwareVersion,
    description: '',
  };
}

function sensorToForm(sensor) {
  const { latitude, longitude } = coordsFrom(sensor);
  return {
    name: sensor.name || '',
    type: SENSOR_TYPES.includes(sensor.type) ? sensor.type : 'thermal',
    status: SENSOR_STATUSES.includes(sensor.status) ? sensor.status : 'active',
    latitude: toInputValue(latitude),
    longitude: toInputValue(longitude),
    AreaId: toInputValue(sensor.AreaId),
    manufacturer: sensor.manufacturer || '',
    model: sensor.model || '',
    serialNumber: sensor.serialNumber || '',
    softwareVersion: sensor.softwareVersion || '',
    firmwareVersion: sensor.firmwareVersion || '',
    hardwareVersion: sensor.hardwareVersion || '',
    description: sensor.description || '',
  };
}

function validateSensorForm(form, isEdit) {
  const errors = {};

  if (isBlank(form.name)) errors.name = 'Inserisci il nome del sensore.';
  if (!SENSOR_TYPES.includes(form.type)) errors.type = 'Seleziona un tipo valido.';
  if (!SENSOR_STATUSES.includes(form.status)) errors.status = 'Seleziona uno stato valido.';

  const latitude = Number(form.latitude);
  if (isBlank(form.latitude) || !Number.isFinite(latitude) || latitude < -90 || latitude > 90) {
    errors.latitude = 'Inserisci una latitudine tra -90 e 90.';
  }

  const longitude = Number(form.longitude);
  if (
    isBlank(form.longitude) ||
    !Number.isFinite(longitude) ||
    longitude < -180 ||
    longitude > 180
  ) {
    errors.longitude = 'Inserisci una longitudine tra -180 e 180.';
  }

  if (!isBlank(form.AreaId) && !Number.isInteger(Number(form.AreaId))) {
    errors.AreaId = 'Seleziona un’area valida.';
  }

  // Il POST /sensors richiede esplicitamente tutti questi campi.
  if (!isEdit) {
    const requiredText = [
      ['manufacturer', 'Inserisci la casa produttrice.'],
      ['model', 'Inserisci il modello.'],
      ['serialNumber', 'Inserisci il numero di serie.'],
      ['softwareVersion', 'Inserisci la versione software.'],
      ['firmwareVersion', 'Inserisci la versione firmware.'],
      ['hardwareVersion', 'Inserisci la versione hardware.'],
      ['description', 'Inserisci una descrizione.'],
    ];
    requiredText.forEach(([field, message]) => {
      if (isBlank(form[field])) errors[field] = message;
    });
  }

  return errors;
}

function sensorStatusClass(status) {
  if (status === 'active') return 'is-ok';
  if (status === 'error') return 'is-danger';
  return 'is-muted';
}

function sensorAreaName(sensor, areas) {
  if (sensor.Area?.name) return sensor.Area.name;
  const match = areas.find((area) => String(area.id) === String(sensor.AreaId));
  return match?.name || '—';
}

function SensorFormModal({ sensor, areas, onClose, onSaved }) {
  const [form, setForm] = useState(() => (sensor ? sensorToForm(sensor) : emptySensorForm()));
  const [fieldErrors, setFieldErrors] = useState({});
  const [formError, setFormError] = useState('');
  const [saving, setSaving] = useState(false);

  function update(field, value) {
    setForm((previous) => ({ ...previous, [field]: value }));
    setFieldErrors((previous) => {
      if (!previous[field]) return previous;
      const next = { ...previous };
      delete next[field];
      return next;
    });
  }

  async function handleSubmit(event) {
    event.preventDefault();
    const errors = validateSensorForm(form, Boolean(sensor));
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }

    setSaving(true);
    setFormError('');
    const body = {
      name: form.name.trim(),
      type: form.type,
      status: form.status,
      location: {
        latitude: Number(form.latitude),
        longitude: Number(form.longitude),
      },
      AreaId: isBlank(form.AreaId) ? null : Number(form.AreaId),
      manufacturer: form.manufacturer.trim(),
      model: form.model.trim(),
      serialNumber: form.serialNumber.trim(),
      softwareVersion: form.softwareVersion.trim(),
      firmwareVersion: form.firmwareVersion.trim(),
      hardwareVersion: form.hardwareVersion.trim(),
      description: form.description.trim(),
    };

    try {
      if (sensor) {
        await api(`${SENSORS_PATH}/${sensor.id}`, { method: 'PUT', body });
      } else {
        await api(SENSORS_PATH, { method: 'POST', body });
      }
      onSaved(sensor ? 'updated' : 'created');
    } catch (error) {
      setFormError(errorMessage(error));
      setSaving(false);
    }
  }

  return (
    <ResourceModal
      title={sensor ? 'Modifica sensore' : 'Nuovo sensore'}
      subtitle="La posizione è espressa in coordinate geografiche WGS84."
      wide
      onClose={saving ? () => {} : onClose}
    >
      <form className="ops-res-form" onSubmit={handleSubmit} noValidate>
        {formError ? <Notice kind="error">{formError}</Notice> : null}

        <section className="ops-res-form-section">
          <h3>Identificazione</h3>
          <div className="ops-form-grid">
            <Field label="Nome" required error={fieldErrors.name}>
              <input
                className="ops-input"
                value={form.name}
                onChange={(event) => update('name', event.target.value)}
                maxLength={255}
              />
            </Field>

            <Field label="Tipo" required error={fieldErrors.type}>
              <select
                className="ops-select"
                value={form.type}
                onChange={(event) => update('type', event.target.value)}
              >
                {SENSOR_TYPES.map((type) => (
                  <option key={type} value={type}>
                    {SENSOR_TYPE_LABEL[type]}
                  </option>
                ))}
              </select>
            </Field>

            <Field label="Stato" required error={fieldErrors.status}>
              <select
                className="ops-select"
                value={form.status}
                onChange={(event) => update('status', event.target.value)}
              >
                {SENSOR_STATUSES.map((status) => (
                  <option key={status} value={status}>
                    {SENSOR_STATUS_LABEL[status]}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        </section>

        <section className="ops-res-form-section">
          <h3>Posizione</h3>
          <div className="ops-form-grid">
            <Field label="Latitudine" required error={fieldErrors.latitude} help="-90 … 90">
              <input
                className="ops-input"
                type="number"
                step="any"
                value={form.latitude}
                onChange={(event) => update('latitude', event.target.value)}
              />
            </Field>

            <Field label="Longitudine" required error={fieldErrors.longitude} help="-180 … 180">
              <input
                className="ops-input"
                type="number"
                step="any"
                value={form.longitude}
                onChange={(event) => update('longitude', event.target.value)}
              />
            </Field>

            <Field
              label="Area"
              error={fieldErrors.AreaId}
              help={areas.length === 0 ? 'Nessuna area disponibile.' : 'Facoltativa.'}
            >
              <select
                className="ops-select"
                value={form.AreaId}
                onChange={(event) => update('AreaId', event.target.value)}
              >
                <option value="">Nessuna area</option>
                {areas.map((area) => (
                  <option key={area.id} value={area.id}>
                    {area.name}
                  </option>
                ))}
              </select>
            </Field>
          </div>
        </section>

        <section className="ops-res-form-section">
          <h3>Hardware e versioni</h3>
          <div className="ops-form-grid">
            <Field label="Produttore" required={!sensor} error={fieldErrors.manufacturer}>
              <input
                className="ops-input"
                value={form.manufacturer}
                onChange={(event) => update('manufacturer', event.target.value)}
                maxLength={255}
              />
            </Field>

            <Field label="Modello" required={!sensor} error={fieldErrors.model}>
              <input
                className="ops-input"
                value={form.model}
                onChange={(event) => update('model', event.target.value)}
                maxLength={255}
              />
            </Field>

            <Field label="Numero di serie" required={!sensor} error={fieldErrors.serialNumber}>
              <input
                className="ops-input"
                value={form.serialNumber}
                onChange={(event) => update('serialNumber', event.target.value)}
                maxLength={255}
              />
            </Field>

            <Field label="Versione software" required={!sensor} error={fieldErrors.softwareVersion}>
              <input
                className="ops-input"
                value={form.softwareVersion}
                onChange={(event) => update('softwareVersion', event.target.value)}
                maxLength={255}
              />
            </Field>

            <Field label="Versione firmware" required={!sensor} error={fieldErrors.firmwareVersion}>
              <input
                className="ops-input"
                value={form.firmwareVersion}
                onChange={(event) => update('firmwareVersion', event.target.value)}
                maxLength={255}
              />
            </Field>

            <Field label="Versione hardware" required={!sensor} error={fieldErrors.hardwareVersion}>
              <input
                className="ops-input"
                value={form.hardwareVersion}
                onChange={(event) => update('hardwareVersion', event.target.value)}
                maxLength={255}
              />
            </Field>
          </div>
        </section>

        <section className="ops-res-form-section">
          <h3>Note</h3>
          <Field label="Descrizione" required={!sensor} error={fieldErrors.description} wide>
            <textarea
              className="ops-textarea"
              value={form.description}
              onChange={(event) => update('description', event.target.value)}
              rows={3}
            />
          </Field>
        </section>

        <div className="ops-res-modal-actions">
          <button type="button" className="ops-btn" onClick={onClose} disabled={saving}>
            Annulla
          </button>
          <button type="submit" className="ops-btn ops-btn-primary" disabled={saving}>
            {saving ? 'Salvataggio…' : sensor ? 'Salva modifiche' : 'Crea sensore'}
          </button>
        </div>
      </form>
    </ResourceModal>
  );
}

function SensorDeleteDialog({ sensor, onClose, onDeleted }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function handleDelete() {
    setBusy(true);
    setError('');
    try {
      await api(`${SENSORS_PATH}/${sensor.id}`, { method: 'DELETE' });
      onDeleted();
    } catch (requestError) {
      setError(errorMessage(requestError));
      setBusy(false);
    }
  }

  return (
    <ConfirmDialog
      title="Elimina sensore"
      message={`Eliminare il sensore «${sensor.name}»? L’operazione non può essere annullata.`}
      busy={busy}
      error={error}
      onConfirm={handleDelete}
      onClose={busy ? () => {} : onClose}
    />
  );
}

export default function SensorsPanel({ canMutate = false, refreshKey = 0 }) {
  const [sensors, setSensors] = useState([]);
  const [areas, setAreas] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [reloadKey, setReloadKey] = useState(0);
  const [modal, setModal] = useState(null);
  const [deleting, setDeleting] = useState(null);
  const [feedback, setFeedback] = useState(null);

  useEffect(() => {
    let cancelled = false;

    async function load() {
      setLoading(true);
      setError('');
      try {
        const [sensorData, areaData] = await Promise.all([
          api(SENSORS_PATH),
          api(AREAS_PATH).catch(() => null),
        ]);
        if (!cancelled) {
          setSensors(listFrom(sensorData, 'sensors'));
          setAreas(areaData ? listFrom(areaData) : []);
        }
      } catch (requestError) {
        if (!cancelled) setError(errorMessage(requestError));
      } finally {
        if (!cancelled) setLoading(false);
      }
    }

    load();
    return () => {
      cancelled = true;
    };
  }, [refreshKey, reloadKey]);

  useEffect(() => {
    if (!feedback) return undefined;
    const timer = setTimeout(() => setFeedback(null), 6000);
    return () => clearTimeout(timer);
  }, [feedback]);

  function reload() {
    setReloadKey((value) => value + 1);
  }

  function handleSaved(action) {
    setModal(null);
    setFeedback({
      kind: 'ok',
      text:
        action === 'created'
          ? 'Sensore creato correttamente.'
          : 'Sensore aggiornato correttamente.',
    });
    reload();
  }

  function handleDeleted() {
    setDeleting(null);
    setFeedback({ kind: 'ok', text: 'Sensore eliminato correttamente.' });
    reload();
  }

  const showLoading = loading && sensors.length === 0;

  return (
    <div className="ops-card">
      <div className="ops-card-head">
        <div>
          <h2>Sensori sul campo</h2>
          <p className="ops-help">
            {loading
              ? 'Aggiornamento…'
              : `${sensors.length} ${sensors.length === 1 ? 'sensore' : 'sensori'}`}
          </p>
        </div>
        <div className="ops-actions">
          <button type="button" className="ops-btn ops-btn-ghost" onClick={reload} disabled={loading}>
            <RefreshCw size={15}/> Aggiorna
          </button>
          {canMutate ? (
            <button
              type="button"
              className="ops-btn ops-btn-primary"
              onClick={() => setModal({ sensor: null })}
            >
              <Plus size={16}/> Nuovo sensore
            </button>
          ) : null}
        </div>
      </div>

      {feedback ? (
        <Notice kind={feedback.kind} onClose={() => setFeedback(null)}>
          {feedback.text}
        </Notice>
      ) : null}

      {showLoading ? (
        <LoadingState label="Caricamento sensori…" />
      ) : error ? (
        <ErrorState message={error} onRetry={reload} />
      ) : sensors.length === 0 ? (
        <EmptyState
          action={
            canMutate ? (
              <button
                type="button"
                className="ops-btn ops-btn-primary"
                onClick={() => setModal({ sensor: null })}
              >
                Registra il primo sensore
              </button>
            ) : null
          }
        >
          Nessun sensore registrato.
        </EmptyState>
      ) : (
        <div className="ops-table-wrap">
          <table className="ops-table">
            <thead>
              <tr>
                <th>Nome</th>
                <th>Tipo</th>
                <th>Stato</th>
                <th>Area</th>
                <th>Coordinate</th>
                {canMutate ? <th className="ops-res-actions-col">Azioni</th> : null}
              </tr>
            </thead>
            <tbody>
              {sensors.map((sensor) => (
                <tr key={sensor.id}>
                  <td data-label="Nome">
                    <strong>{sensor.name || '—'}</strong>
                    {sensor.serialNumber ? (
                      <div className="ops-help">S/N {sensor.serialNumber}</div>
                    ) : null}
                  </td>
                  <td data-label="Tipo">{SENSOR_TYPE_LABEL[sensor.type] || sensor.type || '—'}</td>
                  <td data-label="Stato">
                    <span className={`ops-badge ${sensorStatusClass(sensor.status)}`}>
                      {SENSOR_STATUS_LABEL[sensor.status] || sensor.status || '—'}
                    </span>
                  </td>
                  <td data-label="Area">{sensorAreaName(sensor, areas)}</td>
                  <td data-label="Coordinate" className="ops-res-nowrap">{recordCoordsText(sensor)}</td>
                  {canMutate ? (
                    <td data-label="Azioni">
                      <div className="ops-res-row-actions">
                        <button
                          type="button"
                          className="ops-btn ops-btn-ghost"
                          onClick={() => setModal({ sensor })}
                        >
                          <Pencil size={14}/> Modifica
                        </button>
                        <button
                          type="button"
                          className="ops-btn ops-btn-danger"
                          onClick={() => setDeleting(sensor)}
                        >
                          <Trash2 size={14}/> Elimina
                        </button>
                      </div>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {modal ? (
        <SensorFormModal
          sensor={modal.sensor}
          areas={areas}
          onClose={() => setModal(null)}
          onSaved={handleSaved}
        />
      ) : null}

      {deleting ? (
        <SensorDeleteDialog
          sensor={deleting}
          onClose={() => setDeleting(null)}
          onDeleted={handleDeleted}
        />
      ) : null}
    </div>
  );
}
