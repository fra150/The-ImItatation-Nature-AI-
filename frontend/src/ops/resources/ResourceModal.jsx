import { X } from 'lucide-react';
import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';

export default function ResourceModal({ title, subtitle, wide = false, onClose, children }) {
  const titleId = useId();
  const dialog = useRef(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    const previousFocus = document.activeElement;
    const node = dialog.current;
    (node.querySelector('input:enabled, select:enabled, textarea:enabled') || node).focus();
    const onKeyDown = (event) => {
      if (event.key === 'Tab') {
        const items = node.querySelectorAll('button:enabled, input:enabled, select:enabled, textarea:enabled, a[href]');
        const first = items[0], last = items[items.length - 1];
        const focused = document.activeElement;
        if (event.shiftKey && (focused === node || focused === first)) {
          event.preventDefault();
          last?.focus();
        } else if (!event.shiftKey && focused === last) {
          event.preventDefault();
          first?.focus();
        }
      }
      if (event.key === 'Escape') closeRef.current?.();
    };
    document.addEventListener('keydown', onKeyDown);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = previousOverflow;
      previousFocus?.focus({ preventScroll: true });
    };
  }, []);

  return createPortal(
    <div
      className="ops-modal-backdrop"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) closeRef.current?.();
      }}
    >
      <div
        className={`ops-modal${wide ? ' ops-res-modal-wide' : ''}`}
        ref={dialog}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
      >
        <div className="ops-card-head">
          <div>
            <h2 id={titleId}>{title}</h2>
            {subtitle ? <p className="ops-res-modal-subtitle">{subtitle}</p> : null}
          </div>
          <button
            type="button"
            className="ops-btn ops-btn-ghost"
            onClick={() => closeRef.current?.()}
            aria-label="Chiudi finestra"
          >
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        {children}
      </div>
    </div>,
    document.body,
  );
}

export function ConfirmDialog({
  title = 'Conferma eliminazione',
  message,
  confirmLabel = 'Elimina',
  busy = false,
  error = '',
  onConfirm,
  onClose,
}) {
  return (
    <ResourceModal title={title} onClose={busy ? () => {} : onClose}>
      <p className="ops-res-confirm-text">{message}</p>
      {error ? <Notice kind="error">{error}</Notice> : null}
      <div className="ops-res-modal-actions">
        <button type="button" className="ops-btn" onClick={onClose} disabled={busy}>
          Annulla
        </button>
        <button
          type="button"
          className="ops-btn ops-btn-danger"
          onClick={onConfirm}
          disabled={busy}
        >
          {busy ? 'Eliminazione…' : confirmLabel}
        </button>
      </div>
    </ResourceModal>
  );
}

export function Notice({ kind = 'ok', children, onClose }) {
  return (
    <div
      className={`ops-res-notice ${kind === 'error' ? 'is-error' : 'is-ok'}`}
      role={kind === 'error' ? 'alert' : 'status'}
    >
      <span>{children}</span>
      {onClose ? (
        <button
          type="button"
          className="ops-res-notice-close"
          onClick={onClose}
          aria-label="Chiudi messaggio"
        >
          ×
        </button>
      ) : null}
    </div>
  );
}
