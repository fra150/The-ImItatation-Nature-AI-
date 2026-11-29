import { cloneElement, isValidElement } from 'react';

/**
 * Campo form con label, aiuto ed errore. Il controllo riceve `aria-invalid`
 * quando la validazione client segnala un problema.
 */
export default function Field({ label, required = false, error, help, wide = false, children }) {
  const control = isValidElement(children)
    ? cloneElement(children, { 'aria-invalid': error ? 'true' : undefined })
    : children;

  return (
    <label className={`ops-field${wide ? ' ops-res-field-wide' : ''}`}>
      <span className="ops-label">
        {label}
        {required ? ' *' : ''}
      </span>
      {control}
      {help && !error ? <span className="ops-help">{help}</span> : null}
      {error ? (
        <span className="ops-res-field-error" role="alert">
          {error}
        </span>
      ) : null}
    </label>
  );
}
