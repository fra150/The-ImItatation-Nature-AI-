export function LoadingState({ label = 'Caricamento…' }) {
  return (
    <div className="ops-loading" role="status">
      {label}
    </div>
  );
}

export function ErrorState({ message, onRetry }) {
  return (
    <div className="ops-error" role="alert">
      <div>{message}</div>
      {onRetry ? (
        <div className="ops-res-state-action">
          <button type="button" className="ops-btn ops-btn-ghost" onClick={onRetry}>
            Riprova
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function EmptyState({ children, action }) {
  return (
    <div className="ops-empty">
      <div>{children}</div>
      {action ? <div className="ops-res-empty-action">{action}</div> : null}
    </div>
  );
}
