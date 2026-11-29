import { useEffect, useRef } from 'react';
import { socket } from '../socket';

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
    let timer = null;
    const onChange = () => {
      clearTimeout(timer);
      timer = setTimeout(() => cb.current?.(), 350);
    };
    events.forEach((event) => socket.on(event, onChange));
    return () => {
      clearTimeout(timer);
      events.forEach((event) => socket.off(event, onChange));
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);
}
