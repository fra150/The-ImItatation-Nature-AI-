// Una raffica breve produce una sola lettura. Con telemetria continua
// assicuriamo almeno una richiesta ogni due secondi e recuperiamo anche
// gli eventi persi quando il socket si ricollega.
export function subscribeToRefresh(socket, events, refresh, clock = globalThis) {
  const names = new Set(['connect', ...events]);
  let quietTimer = null;
  let deadline = null;
  function cancel() {
    clock.clearTimeout(quietTimer);
    clock.clearTimeout(deadline);
    quietTimer = deadline = null;
  }
  function flush() {
    cancel();
    refresh();
  }
  function schedule() {
    clock.clearTimeout(quietTimer);
    quietTimer = clock.setTimeout(flush, 350);
    if (deadline === null) deadline = clock.setTimeout(flush, 2000);
  }
  for (const name of names) socket.on(name, schedule);
  return () => {
    cancel();
    for (const name of names) socket.off(name, schedule);
  };
}
