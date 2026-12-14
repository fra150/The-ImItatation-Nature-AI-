import { useEffect, useRef } from 'react';
import { socket } from '../socket';
import { subscribeToRefresh } from './realtimeRefresh.js';

const DEFAULT_EVENTS = ['drone:update', 'fire:new', 'fire:dispatch', 'fire:resolved'];

/**
 * Richiama `callback` (debounced) quando arriva un evento realtime.
 * Il socket viene connesso da OpsLayout; qui ci si limita a sottoscrivere.
 */
export default function useRealtimeRefresh(callback, events = DEFAULT_EVENTS) {
  const cb = useRef(callback);
  cb.current = callback;
  const key = events.join('|');

  useEffect(() => {
    return subscribeToRefresh(socket, events, () => cb.current?.());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
}
