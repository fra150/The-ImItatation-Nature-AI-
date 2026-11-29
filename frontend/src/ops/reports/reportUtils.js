// Utility locali alle pagine Report & audit. Nessuna dipendenza esterna.

// Azioni previste dal registro audit (usate come suggerimenti nel filtro).
export const AUDIT_ACTIONS = [
  'auth.login',
  'auth.logout',
  'drone.create',
  'drone.update',
  'drone.delete',
  'drone.command',
  'drone.mission',
  'drone.release',
  'fire.detect',
  'fire.update',
  'fire.briefing',
  'mission.create',
  'mission.dispatch',
  'mission.update',
  'user.create',
  'user.update',
  'user.delete',
];

const AUDIT_ACTION_LABEL = {
  'auth.login': 'Accesso effettuato',
  'auth.logout': 'Disconnessione',
  'drone.create': 'Drone creato',
  'drone.update': 'Drone aggiornato',
  'drone.delete': 'Drone eliminato',
  'drone.command': 'Comando drone',
  'drone.mission': 'Missione inviata al drone',
  'drone.release': 'Sgancio estinguente',
  'fire.detect': 'Incendio rilevato',
  'fire.update': 'Incendio aggiornato',
  'fire.briefing': 'Briefing incendio',
  'mission.create': 'Missione creata',
  'mission.dispatch': 'Missione inviata',
  'mission.update': 'Missione aggiornata',
  'user.create': 'Utente creato',
  'user.update': 'Utente aggiornato',
  'user.delete': 'Utente eliminato',
};

export function auditActionLabel(action) {
  if (!action) return '';
  return AUDIT_ACTION_LABEL[action] || action;
}

// JSON compatto per la cella "dettaglio": il testo completo resta nel title.
export function jsonPreview(value, maxLength = 140) {
  if (value === null || value === undefined) return { text: '—', title: '' };

  let full;
  if (typeof value === 'string') {
    full = value;
  } else {
    try {
      full = JSON.stringify(value);
    } catch {
      full = String(value);
    }
  }
  if (!full) return { text: '—', title: '' };

  const text = full.length > maxLength ? `${full.slice(0, maxLength)}…` : full;
  return { text, title: text === full ? '' : full };
}

export function isForbiddenError(error) {
  const message = String(error?.message || error || '').toLowerCase();
  return (
    message.includes('403') ||
    message.includes('forbidden') ||
    message.includes('admin') ||
    message.includes('riservat')
  );
}

export function isNotFoundError(error) {
  const message = String(error?.message || error || '').toLowerCase();
  return (
    message.includes('404') ||
    message.includes('not found') ||
    message.includes('non trovat') ||
    message.includes('inesistent')
  );
}
