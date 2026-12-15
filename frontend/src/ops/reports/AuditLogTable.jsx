import { ROLE_LABEL, fmtDateTime } from '../format';
import { auditActionLabel, jsonPreview } from './reportUtils';

export default function AuditLogTable({ items }) {
  return (
    <div className="ops-table-wrap">
      <table className="ops-table">
        <thead>
          <tr>
            <th scope="col">Data e ora</th>
            <th scope="col">Attore</th>
            <th scope="col">Azione</th>
            <th scope="col">Entità</th>
            <th scope="col">Dettaglio</th>
            <th scope="col">IP</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item, index) => {
            const action = item?.action || '';
            const actionLabel = auditActionLabel(action);
            const detail = jsonPreview(item?.detail);
            const actor =
              item?.actorUsername ||
              (item?.actorId !== null && item?.actorId !== undefined
                ? `Utente #${item.actorId}`
                : '—');
            const role = ROLE_LABEL[item?.actorRole] || item?.actorRole || '';
            const entity = item?.entity ? String(item.entity) : '';
            const entityId = item?.entityId;
            const entityBase = entity || (entityId !== null && entityId !== undefined ? 'Entità' : '');
            const entityFull = entityBase
              ? `${entityBase}${entityId !== null && entityId !== undefined ? ` #${entityId}` : ''}`
              : '—';

            return (
              <tr key={item?.id ?? `${item?.createdAt || 'audit'}-${index}`}>
                <td data-label="Data e ora">{fmtDateTime(item?.createdAt)}</td>
                <td data-label="Attore">
                  <div>{actor}</div>
                  {role ? <div className="ops-help">{role}</div> : null}
                </td>
                <td data-label="Azione">
                  <span className="ops-audit-action">{actionLabel || '—'}</span>
                  {action && actionLabel !== action ? (
                    <div className="ops-help">{action}</div>
                  ) : null}
                </td>
                <td data-label="Entità">{entityFull}</td>
                <td data-label="Dettaglio">
                  {detail.text === '—' ? (
                    '—'
                  ) : (
                    <code className="ops-audit-detail" title={detail.title || undefined}>
                      {detail.text}
                    </code>
                  )}
                </td>
                <td data-label="IP">
                  <span title={item?.userAgent || undefined}>{item?.ip || '—'}</span>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
