import { fmtDateTime } from '../format';

function actorLabel(actor) {
  if (!actor) return '';
  if (typeof actor === 'string') return actor;
  if (typeof actor === 'number') return String(actor);
  return actor.username || actor.name || actor.actorUsername || '';
}

function detailText(detail) {
  if (!detail) return '';
  if (typeof detail === 'string') return detail;
  if (typeof detail === 'number') return String(detail);
  try {
    return JSON.stringify(detail);
  } catch {
    return '';
  }
}

// Timeline eventi dell'incidente così come derivata dal backend
// (detectedAt/startTime/endTime + eventi missioni/audit). L'ordinamento è
// crescente per `at`; gli eventi senza data valida vanno in coda.
export default function IncidentTimeline({ items = [] }) {
  if (!items.length) {
    return <div className="ops-empty">Nessun evento registrato per questo incidente.</div>;
  }

  const sorted = [...items].sort((a, b) => {
    const ta = new Date(a?.at).getTime();
    const tb = new Date(b?.at).getTime();
    if (!Number.isFinite(ta) && !Number.isFinite(tb)) return 0;
    if (!Number.isFinite(ta)) return 1;
    if (!Number.isFinite(tb)) return -1;
    return ta - tb;
  });

  return (
    <div className="ops-timeline">
      {sorted.map((event, index) => {
        const actor = actorLabel(event?.actor);
        const detail = detailText(event?.detail);
        return (
          <div className="ops-timeline-item" key={event?.id || `${event?.type || 'event'}-${event?.at || index}-${index}`}>
            <span className="ops-timeline-dot" aria-hidden="true" />
            <div className="ops-timeline-body">
              <strong>{event?.title || 'Evento'}</strong>
              <div className="incident-timeline-meta">
                <span>{fmtDateTime(event?.at)}</span>
                {actor && <span>· {actor}</span>}
              </div>
              {detail && <p className="incident-timeline-detail">{detail}</p>}
            </div>
          </div>
        );
      })}
    </div>
  );
}
