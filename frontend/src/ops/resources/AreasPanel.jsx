import { useEffect, useState } from 'react';
import { api } from '../../api';
import { SEVERITY_LABEL, badgeClass, errorMessage } from '../format';
import Field from './Field';
import ResourceModal, { ConfirmDialog, Notice } from './ResourceModal';
import { EmptyState, ErrorState, LoadingState } from './ResourceState';
import { AREA_RISK_OPTIONS } from './constants';
import { coordsFrom, isBlank, listFrom, recordCoordsText, toInputValue } from './resourceUtils';

const AREAS_PATH = '/api/areas/areas';

function emptyAreaForm() {
  return {
    name: '',
    latitude: '',
    longitude: '',
    description: '',
    riskLevel: 'low',
  };
}

function areaToForm(area) {
  const { latitude, longitude } = coordsFrom(area);
  return {
    name: area.name || '',
    latitude: toInputValue(latitude),
    longitude: toInputValue(longitude),
    description: area.description || '',
    riskLevel: area.riskLevel || 'low',
  };
}

function validateAreaForm(form) {
  const errors = {};
  if (isBlank(form.name)) errors.name = 'Inserisci il nome dell’area.';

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

  if (!AREA_RISK_OPTIONS.some((option) => option.value === form.riskLevel)) {
    errors.riskLevel = 'Seleziona un livello di rischio.';
  }

  return errors;
}

function AreaFormModal({ area, onClose, onSaved }) {
  const [form, setForm] = useState(() => (area ? areaToForm(area) : emptyAreaForm()));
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
    const errors = validateAreaForm(form);
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }

    setSaving(true);
    setFormError('');
    const body = {
      name: form.name.trim(),
      location: {
        latitude: Number(form.latitude),
        longitude: Number(form.longitude),
      },
      description: form.description.trim(),
      riskLevel: form.riskLevel,
    };

    try {
      if (area) {
        await api(`${AREAS_PATH}/${area.id}`, { method: 'PUT', body });
      } else {
        await api(AREAS_PATH, { method: 'POST', body });
      }
      onSaved(area ? 'updated' : 'created');
    } catch (error) {
      setFormError(errorMessage(error));
      setSaving(false);
    }
  }

  return (
    <ResourceModal
      title={area ? 'Modifica area' : 'Nuova area'}
      subtitle="Le coordinate identificano il centro operativo dell’area."
      onClose={saving ? () => {} : onClose}
    >
      <form className="ops-res-form" onSubmit={handleSubmit} noValidate>
        {formError ? <Notice kind="error">{formError}</Notice> : null}

        <div className="ops-form-grid">
          <Field label="Nome" required error={fieldErrors.name}>
            <input
              className="ops-input"
              value={form.name}
              onChange={(event) => update('name', event.target.value)}
              maxLength={255}
              autoFocus
            />
          </Field>

          <Field label="Livello di rischio" required error={fieldErrors.riskLevel}>
            <select
              className="ops-select"
              value={form.riskLevel}
              onChange={(event) => update('riskLevel', event.target.value)}
            >
              {AREA_RISK_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </Field>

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

          <Field label="Descrizione" wide>
            <textarea
              className="ops-textarea"
              value={form.description}
              onChange={(event) => update('description', event.target.value)}
              rows={3}
            />
          </Field>
        </div>

        <div className="ops-res-modal-actions">
          <button type="button" className="ops-btn" onClick={onClose} disabled={saving}>
            Annulla
          </button>
          <button type="submit" className="ops-btn ops-btn-primary" disabled={saving}>
            {saving ? 'Salvataggio…' : area ? 'Salva modifiche' : 'Crea area'}
          </button>
        </div>
      </form>
    </ResourceModal>
  );
}

function AreaDeleteDialog({ area, onClose, onDeleted }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function handleDelete() {
    setBusy(true);
    setError('');
    try {
      await api(`${AREAS_PATH}/${area.id}`, { method: 'DELETE' });
      onDeleted();
    } catch (requestError) {
      setError(errorMessage(requestError));
      setBusy(false);
    }
  }

  return (
    <ConfirmDialog
      title="Elimina area"
      message={`Eliminare l’area «${area.name}»? L’operazione non può essere annullata.`}
      busy={busy}
      error={error}
      onConfirm={handleDelete}
      onClose={busy ? () => {} : onClose}
    />
  );
}

export default function AreasPanel({ canMutate = false, refreshKey = 0 }) {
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
        const data = await api(AREAS_PATH);
        if (!cancelled) setAreas(listFrom(data));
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
      text: action === 'created' ? 'Area creata correttamente.' : 'Area aggiornata correttamente.',
    });
    reload();
  }

  function handleDeleted() {
    setDeleting(null);
    setFeedback({ kind: 'ok', text: 'Area eliminata correttamente.' });
    reload();
  }

  const showLoading = loading && areas.length === 0;

  return (
    <div className="ops-card">
      <div className="ops-card-head">
        <div>
          <h2>Aree operative</h2>
          <p className="ops-help">
            {loading ? 'Aggiornamento…' : `${areas.length} ${areas.length === 1 ? 'area' : 'aree'}`}
          </p>
        </div>
        <div className="ops-actions">
          <button type="button" className="ops-btn ops-btn-ghost" onClick={reload} disabled={loading}>
            Aggiorna
          </button>
          {canMutate ? (
            <button
              type="button"
              className="ops-btn ops-btn-primary"
              onClick={() => setModal({ area: null })}
            >
              Nuova area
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
        <LoadingState label="Caricamento aree…" />
      ) : error ? (
        <ErrorState message={error} onRetry={reload} />
      ) : areas.length === 0 ? (
        <EmptyState
          action={
            canMutate ? (
              <button
                type="button"
                className="ops-btn ops-btn-primary"
                onClick={() => setModal({ area: null })}
              >
                Crea la prima area
              </button>
            ) : null
          }
        >
          Nessuna area registrata.
        </EmptyState>
      ) : (
        <div className="ops-table-wrap">
          <table className="ops-table">
            <thead>
              <tr>
                <th>Nome</th>
                <th>Rischio</th>
                <th>Coordinate</th>
                <th>Descrizione</th>
                {canMutate ? <th className="ops-res-actions-col">Azioni</th> : null}
              </tr>
            </thead>
            <tbody>
              {areas.map((area) => (
                <tr key={area.id}>
                  <td>
                    <strong>{area.name || '—'}</strong>
                    <div className="ops-help">ID {area.id}</div>
                  </td>
                  <td>
                    {area.riskLevel ? (
                      <span className={`ops-badge ${badgeClass(area.riskLevel)}`}>
                        {SEVERITY_LABEL[area.riskLevel] || area.riskLevel}
                      </span>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td className="ops-res-nowrap">{recordCoordsText(area)}</td>
                  <td>
                    <div className="ops-res-description">{area.description || '—'}</div>
                  </td>
                  {canMutate ? (
                    <td>
                      <div className="ops-res-row-actions">
                        <button
                          type="button"
                          className="ops-btn ops-btn-ghost"
                          onClick={() => setModal({ area })}
                        >
                          Modifica
                        </button>
                        <button
                          type="button"
                          className="ops-btn ops-btn-danger"
                          onClick={() => setDeleting(area)}
                        >
                          Elimina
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
        <AreaFormModal
          area={modal.area}
          onClose={() => setModal(null)}
          onSaved={handleSaved}
        />
      ) : null}

      {deleting ? (
        <AreaDeleteDialog
          area={deleting}
          onClose={() => setDeleting(null)}
          onDeleted={handleDeleted}
        />
      ) : null}
    </div>
  );
}
