import { API_BASE } from '../api';

// Export CSV degli incidenti (Fase G3). La GET è pubblica come le altre
// letture del progetto, quindi basta un link: il browser scarica il file
// grazie al Content-Disposition impostato dal backend.
export default function ExportIncidents({ count }) {
  return (
    <div className="card">
      <h3>⬇️ Export incidenti</h3>
      <p className="muted">
        Scarica l'elenco completo degli incendi in CSV (apribile con Excel/fogli di calcolo).
      </p>
      <a
        href={`${API_BASE}/api/fire-events/export.csv`}
        download="fire-events.csv"
        style={{
          display: 'inline-block',
          alignSelf: 'flex-start',
          marginTop: 4,
          padding: '8px 12px',
          borderRadius: 9,
          border: '1px solid var(--border)',
          background: 'var(--panel-2)',
          color: 'var(--text)',
          fontSize: 13,
          textDecoration: 'none',
        }}
      >
        Scarica CSV{count != null ? ` (${count})` : ''}
      </a>
    </div>
  );
}
