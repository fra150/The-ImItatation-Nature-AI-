import { useEffect, useId } from 'react';

export default function ConfirmDialog({
  title,
  children,
  confirmLabel = 'Conferma',
  cancelLabel = 'Annulla',
  tone = 'primary',
  busy = false,
  error = '',
  onConfirm,
  onCancel,
}) {
  const titleId = useId();

  useEffect(() => {
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && !busy) onCancel();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [busy, onCancel]);

  return (
    <div
      className="ops-modal-backdrop"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !busy) onCancel();
      }}
    >
      <div className="ops-modal" role="dialog" aria-modal="true" aria-labelledby={titleId}>
        <div className="ops-card-head">
          <h2 id={titleId}>{title}</h2>
        </div>

        <div className="fleet-confirm-body">{children}</div>

        {error && <div className="ops-error">{error}</div>}

        <div className="fleet-modal-actions">
          <button type="button" className="ops-btn" onClick={onCancel} disabled={busy}>
            {cancelLabel}
          </button>
          <button
            type="button"
            className={`ops-btn ${tone === 'danger' ? 'ops-btn-danger' : 'ops-btn-primary'}`}
            onClick={onConfirm}
            disabled={busy}
          >
            {busy ? 'Attendere…' : confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
