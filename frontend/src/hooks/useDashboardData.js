import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../api';
import { socket } from '../socket';
import { dashboardRequest, initialDashboard, startDashboardSync } from './dashboardSync.js';

export function useDashboardData() {
  const [state, setState] = useState(initialDashboard);
  const [spreadByFireId, setSpreadByFireId] = useState({});
  const sync = useRef(null);
  const refresh = useCallback(() => sync.current?.refresh(), []);

  useEffect(() => {
    const session = startDashboardSync(api, socket, setState);
    sync.current = session;
    return () => {
      sync.current = null;
      session.stop();
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    const active = state.fires.filter((fire) => fire.status !== 'extinguished');
    // Le stime sono opzionali: una risposta lenta non blocca le altre.
    setSpreadByFireId({});
    for (const fire of active) {
      dashboardRequest(api, `/api/fire-events/${encodeURIComponent(fire.id)}/spread`)
        .then((estimate) => {
          if (!cancelled) setSpreadByFireId((prev) => ({ ...prev, [fire.id]: estimate }));
        })
        .catch(() => { /* Stima non disponibile. */ });
    }
    return () => { cancelled = true; };
  }, [state.fires]);

  return { ...state, refresh, spreadByFireId };
}
