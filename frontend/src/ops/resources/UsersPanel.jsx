import { Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import { api } from '../../api';
import { useAuth } from '../../auth';
import { ROLE_LABEL, errorMessage } from '../format';
import Field from './Field';
import ResourceModal, { ConfirmDialog, Notice } from './ResourceModal';
import { EmptyState, ErrorState, LoadingState } from './ResourceState';
import { USER_ROLES, USER_ROLE_OPTIONS } from './constants';
import { listFrom } from './resourceUtils';

const USERS_PATH = '/api/users';

function emptyUserForm() {
  return { username: '', password: '', role: 'viewer' };
}

function userToForm(user) {
  return {
    username: user.username || '',
    password: '',
    role: USER_ROLES.includes(user.role) ? user.role : 'viewer',
  };
}

function validateUserForm(form, isEdit) {
  const errors = {};
  const username = form.username.trim();

  if (!username) {
    errors.username = 'Inserisci lo username.';
  } else if (username.length < 3 || username.length > 20) {
    errors.username = 'Lo username deve avere da 3 a 20 caratteri.';
  } else if (!/^[a-zA-Z0-9_]+$/.test(username)) {
    errors.username = 'Usa solo lettere, numeri e underscore.';
  }

  if (!isEdit && !form.password) {
    errors.password = 'Inserisci la password.';
  } else if (form.password && form.password.length < 8) {
    errors.password = 'La password deve avere almeno 8 caratteri.';
  }

  if (!USER_ROLES.includes(form.role)) {
    errors.role = 'Seleziona un ruolo valido.';
  }

  return errors;
}

function UserFormModal({ user, onClose, onSaved }) {
  const [form, setForm] = useState(() => (user ? userToForm(user) : emptyUserForm()));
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
    const errors = validateUserForm(form, Boolean(user));
    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      return;
    }

    setSaving(true);
    setFormError('');
    const body = {
      username: form.username.trim(),
      role: form.role,
    };
    if (form.password) body.password = form.password;

    try {
      if (user) {
        await api(`${USERS_PATH}/${user.id}`, { method: 'PUT', body });
      } else {
        await api(USERS_PATH, { method: 'POST', body });
      }
      onSaved(user ? 'updated' : 'created');
    } catch (error) {
      setFormError(errorMessage(error));
      setSaving(false);
    }
  }

  return (
    <ResourceModal
      title={user ? 'Modifica utente' : 'Nuovo utente'}
      subtitle="Gli utenti accedono alla console con ruolo e permessi dedicati."
      onClose={saving ? () => {} : onClose}
    >
      <form className="ops-res-form" onSubmit={handleSubmit} noValidate>
        {formError ? <Notice kind="error">{formError}</Notice> : null}

        <div className="ops-form-grid">
          <Field
            label="Username"
            required
            error={fieldErrors.username}
            help="Da 3 a 20 caratteri: lettere, numeri e underscore."
          >
            <input
              className="ops-input"
              value={form.username}
              onChange={(event) => update('username', event.target.value)}
              maxLength={20}
              autoComplete="username"
            />
          </Field>

          <Field
            label="Password"
            required={!user}
            error={fieldErrors.password}
            help={user ? 'Lascia vuoto per non modificare la password.' : 'Almeno 8 caratteri.'}
          >
            <input
              className="ops-input"
              type="password"
              value={form.password}
              onChange={(event) => update('password', event.target.value)}
              autoComplete="new-password"
            />
          </Field>

          <Field label="Ruolo" required error={fieldErrors.role}>
            <select
              className="ops-select"
              value={form.role}
              onChange={(event) => update('role', event.target.value)}
            >
              {USER_ROLE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {option.label}
                </option>
              ))}
            </select>
          </Field>
        </div>

        <div className="ops-res-modal-actions">
          <button type="button" className="ops-btn" onClick={onClose} disabled={saving}>
            Annulla
          </button>
          <button type="submit" className="ops-btn ops-btn-primary" disabled={saving}>
            {saving ? 'Salvataggio…' : user ? 'Salva modifiche' : 'Crea utente'}
          </button>
        </div>
      </form>
    </ResourceModal>
  );
}

function UserDeleteDialog({ user, isSelf, onClose, onDeleted }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function handleDelete() {
    setBusy(true);
    setError('');
    try {
      await api(`${USERS_PATH}/${user.id}`, { method: 'DELETE' });
      onDeleted();
    } catch (requestError) {
      setError(errorMessage(requestError));
      setBusy(false);
    }
  }

  return (
    <ConfirmDialog
      title="Elimina utente"
      message={`Eliminare l’utente «${user.username}»?${
        isSelf ? ' Stai eliminando l’account con cui sei collegato.' : ''
      } L’operazione non può essere annullata.`}
      busy={busy}
      error={error}
      onConfirm={handleDelete}
      onClose={busy ? () => {} : onClose}
    />
  );
}

export default function UsersPanel({ canMutate = false, refreshKey = 0 }) {
  const { user: currentUser } = useAuth();
  const [users, setUsers] = useState([]);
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
        const data = await api(USERS_PATH);
        if (!cancelled) setUsers(listFrom(data));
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
          ? 'Utente creato correttamente.'
          : 'Utente aggiornato correttamente.',
    });
    reload();
  }

  function handleDeleted() {
    setDeleting(null);
    setFeedback({ kind: 'ok', text: 'Utente eliminato correttamente.' });
    reload();
  }

  const showLoading = loading && users.length === 0;

  return (
    <div className="ops-card">
      <div className="ops-card-head">
        <div>
          <h2>Utenti della console</h2>
          <p className="ops-help">
            {loading ? 'Aggiornamento…' : `${users.length} ${users.length === 1 ? 'utente' : 'utenti'}`}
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
              onClick={() => setModal({ user: null })}
            >
              <Plus size={16}/> Nuovo utente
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
        <LoadingState label="Caricamento utenti…" />
      ) : error ? (
        <ErrorState message={error} onRetry={reload} />
      ) : users.length === 0 ? (
        <EmptyState
          action={
            canMutate ? (
              <button
                type="button"
                className="ops-btn ops-btn-primary"
                onClick={() => setModal({ user: null })}
              >
                Crea il primo utente
              </button>
            ) : null
          }
        >
          Nessun utente registrato.
        </EmptyState>
      ) : (
        <div className="ops-table-wrap">
          <table className="ops-table">
            <thead>
              <tr>
                <th>Utente</th>
                <th>Ruolo</th>
                {canMutate ? <th className="ops-res-actions-col">Azioni</th> : null}
              </tr>
            </thead>
            <tbody>
              {users.map((user) => {
                const isSelf = String(currentUser?.id) === String(user.id);
                return (
                  <tr key={user.id}>
                    <td data-label="Utente">
                      <strong>{user.username || '—'}</strong>
                      {isSelf ? <span className="ops-badge is-muted ops-res-self">tu</span> : null}
                      <div className="ops-help">ID {user.id}</div>
                    </td>
                    <td data-label="Ruolo">
                      <span className="ops-badge">{ROLE_LABEL[user.role] || user.role || '—'}</span>
                    </td>
                    {canMutate ? (
                      <td data-label="Azioni">
                        <div className="ops-res-row-actions">
                          <button
                            type="button"
                            className="ops-btn ops-btn-ghost"
                            onClick={() => setModal({ user })}
                          >
                            <Pencil size={14}/> Modifica
                          </button>
                          <button
                            type="button"
                            className="ops-btn ops-btn-danger"
                            onClick={() => setDeleting(user)}
                          >
                            <Trash2 size={14}/> Elimina
                          </button>
                        </div>
                      </td>
                    ) : null}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {modal ? (
        <UserFormModal
          user={modal.user}
          onClose={() => setModal(null)}
          onSaved={handleSaved}
        />
      ) : null}

      {deleting ? (
        <UserDeleteDialog
          user={deleting}
          isSelf={String(currentUser?.id) === String(deleting.id)}
          onClose={() => setDeleting(null)}
          onDeleted={handleDeleted}
        />
      ) : null}
    </div>
  );
}
