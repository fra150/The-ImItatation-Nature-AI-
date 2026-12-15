import { Drone, Battery, Droplet, ArrowRight, X } from 'lucide-react';
import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api';
import { coordsText, DRONE_STATUS_LABEL, badgeClass, errorMessage } from '../format';
import { incidentCoords } from './geo';

function label(drone) {
  return drone?.identifier || drone?.model || `Drone #${drone?.id ?? '—'}`;
}

function defaultAmount(payload) {
  if (!Number.isFinite(payload) || payload <= 0) return 1;
  return Math.min(10, Math.max(1, Math.floor(payload)));
}

// Card di un drone assegnato all'incendio: telemetria essenziale, link al
// dettaglio flotta e comandi operativi (takeoff/land/return, sgancio agente).
// I comandi sono riservati ad admin/operator anche lato backend.
export default function IncidentDroneCard({ drone, incident, canMutate, onChanged }) {
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState(null);
  const [releaseOpen, setReleaseOpen] = useState(false);
  const [amount, setAmount] = useState('10');
  const [releaseError, setReleaseError] = useState('');

  const target = incidentCoords(incident, incident?.area);
  const battery = Number(drone?.batteryLevel);
  const batteryKnown = Number.isFinite(battery);
  const batteryValue = batteryKnown ? Math.max(0, Math.min(100, battery)) : 0;
  const batteryClass = !batteryKnown ? '' : battery < 20 ? 'is-danger' : battery < 30 ? 'is-warn' : '';
  const payload = Number(drone?.payloadCapacity);
  const payloadKnown = Number.isFinite(payload);
  const canRelease = canMutate && payloadKnown && payload > 0 && Boolean(target);
  const identifier = label(drone);

  useEffect(() => {
    if (!releaseOpen) return undefined;
    const onKeyDown = (event) => {
      if (event.key === 'Escape' && !busy) setReleaseOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [releaseOpen, busy]);

  async function sendCommand(type, successLabel) {
    setMessage(null);
    setBusy(type);
    try {
      const result = await api(`/drones/${drone.id}/command`, {
        method: 'POST',
        body: { type },
      });
      if (result?.published === false) {
        setMessage({
          kind: 'warn',
          text: `${successLabel} in coda: broker MQTT non connesso (modalità degradata).`,
        });
      } else {
        setMessage({ kind: 'ok', text: `${successLabel} inviato a ${identifier}.` });
      }
      onChanged?.();
    } catch (e) {
      setMessage({ kind: 'error', text: errorMessage(e) });
    } finally {
      setBusy('');
    }
  }

  function openRelease() {
    setReleaseError('');
    setAmount(String(defaultAmount(payload)));
    setReleaseOpen(true);
  }

  async function confirmRelease() {
    setReleaseError('');
    if (!target) {
      setReleaseError("Coordinate dell'incendio assenti: impossibile calcolare il punto di sgancio.");
      return;
    }
    const liters = Number(amount);
    if (!Number.isFinite(liters) || liters <= 0) {
      setReleaseError('Inserisci una quantità positiva in litri.');
      return;
    }
    if (payloadKnown && liters > payload) {
      setReleaseError(`Quantità superiore al carico disponibile (${payload} L).`);
      return;
    }

    setBusy('release');
    try {
      const result = await api(`/drones/${drone.id}/release-agent`, {
        method: 'POST',
        body: {
          amount: liters,
          target: { latitude: target.latitude, longitude: target.longitude },
        },
      });
      let text = `Agente sganciato da ${identifier}.`;
      const remaining = Number(result?.remainingPayload);
      if (Number.isFinite(remaining)) text += ` Residuo: ${remaining} L.`;
      if (result?.resolvedFireEventId) text += ' Incendio segnato come estinto.';
      setMessage({ kind: 'ok', text });
      setReleaseOpen(false);
      onChanged?.();
    } catch (e) {
      setReleaseError(errorMessage(e));
    } finally {
      setBusy('');
    }
  }

  return (
    <div className="ops-drone-card">
      <div className="incident-drone-card-head">
        <div>
          <div className="incident-drone-title"><Drone size={16} aria-hidden="true" /> {identifier}</div>
          {drone?.model && drone.model !== identifier && (
            <div className="incident-drone-sub">{drone.model}</div>
          )}
        </div>
        <span className={`ops-badge ${badgeClass(drone?.status)}`}>
          {DRONE_STATUS_LABEL[drone?.status] || drone?.status || 'stato n.d.'}
        </span>
      </div>

      <div className="incident-drone-meta">
        {batteryKnown && <span className="ops-badge is-muted"><Battery size={16} aria-hidden="true" /> {Math.round(batteryValue)}%</span>}
        {typeof drone?.online === 'boolean' && (
          <span className={`ops-badge ${drone.online ? 'is-ok' : 'is-danger'}`}>
            {drone.online ? 'Online' : 'Offline'}
          </span>
        )}
        {payloadKnown && <span className="ops-badge is-muted"><Droplet size={16} aria-hidden="true" /> {payload} L</span>}
      </div>

      {batteryKnown && (
        <div
          className={`ops-battery ${batteryClass}`}
          role="progressbar"
          aria-label={`Batteria ${identifier}`}
          aria-valuenow={Math.round(batteryValue)}
          aria-valuemin={0}
          aria-valuemax={100}
        >
          <span style={{ width: `${batteryValue}%` }} />
        </div>
      )}

      <div className="incident-drone-links">
        <Link className="ops-btn ops-btn-ghost" to={`/ops/fleet/${drone.id}`}>
          Dettaglio drone <ArrowRight size={16} aria-hidden="true" />
        </Link>
      </div>

      {canMutate ? (
        <div className="incident-drone-actions">
          <button
            type="button"
            className="ops-btn"
            onClick={() => sendCommand('takeoff', 'Decollo')}
            disabled={Boolean(busy)}
          >
            {busy === 'takeoff' ? 'Invio…' : 'Decollo'}
          </button>
          <button
            type="button"
            className="ops-btn"
            onClick={() => sendCommand('land', 'Atterraggio')}
            disabled={Boolean(busy)}
          >
            {busy === 'land' ? 'Invio…' : 'Atterra'}
          </button>
          <button
            type="button"
            className="ops-btn"
            onClick={() => sendCommand('return', 'Rientro RTH')}
            disabled={Boolean(busy)}
          >
            {busy === 'return' ? 'Invio…' : 'RTH'}
          </button>
          <button
            type="button"
            className="ops-btn ops-btn-danger"
            onClick={openRelease}
            disabled={Boolean(busy) || !canRelease}
            title={
              !target
                ? 'Coordinate incendio mancanti'
                : !payloadKnown
                  ? 'Carico non disponibile'
                  : payload <= 0
                    ? 'Nessun agente estinguente a bordo'
                    : 'Sgancia agente estinguente'
            }
          >
            Sgancia agente
          </button>
        </div>
      ) : (
        <p className="ops-help">Sola lettura: i comandi drone sono riservati ad admin/operator.</p>
      )}

      {canMutate && payloadKnown && payload <= 0 && (
        <p className="ops-help">Nessun agente estinguente a bordo: rifornisci il drone prima dello sgancio.</p>
      )}

      {message && (
        <div
          className={message.kind === 'error' ? 'ops-error' : `incident-notice${message.kind === 'warn' ? ' is-warn' : ''}`}
          role={message.kind === 'error' ? 'alert' : 'status'}
        >
          {message.text}
        </div>
      )}

      {releaseOpen && (
        <div
          className="ops-modal-backdrop"
          role="presentation"
          onMouseDown={(event) => {
            if (event.target === event.currentTarget && !busy) setReleaseOpen(false);
          }}
        >
          <div
            className="ops-modal"
            role="dialog"
            aria-modal="true"
            aria-labelledby={`release-agent-title-${drone.id}`}
          >
            <div className="ops-card-head">
              <h2 id={`release-agent-title-${drone.id}`}><Droplet size={16} aria-hidden="true" /> Sgancia agente</h2>
              <button
                type="button"
                className="ops-btn ops-btn-ghost"
                onClick={() => setReleaseOpen(false)}
                disabled={Boolean(busy)}
                aria-label="Chiudi"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>

            <p className="ops-help">
              Drone <strong>{identifier}</strong> sull&apos;incendio{' '}
              <strong>{incident?.location || `#${incident?.id ?? '—'}`}</strong>. L&apos;operazione scala il carico a
              bordo e, se il drone era assegnato al fuoco, chiude l&apos;incendio.
            </p>

            <div className="ops-field">
              <label className="ops-label" htmlFor={`release-amount-${drone.id}`}>Quantità da sganciare (litri)</label>
              <input
                id={`release-amount-${drone.id}`}
                className="ops-input"
                type="number"
                min="1"
                step="1"
                max={payloadKnown && payload > 0 ? payload : undefined}
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                disabled={Boolean(busy)}
                autoFocus
              />
              {payloadKnown && <span className="ops-help">Carico disponibile: {payload} L.</span>}
            </div>

            <p className="incident-release-target">
              Bersaglio: {target ? coordsText(target.latitude, target.longitude) : 'coordinate incendio assenti'}
            </p>

            {!target && (
              <div className="ops-error">Impossibile sganciare: coordinate dell&apos;incendio non disponibili.</div>
            )}
            {releaseError && <div className="ops-error" role="alert">{releaseError}</div>}

            <div className="incident-modal-actions">
              <button
                type="button"
                className="ops-btn ops-btn-ghost"
                onClick={() => setReleaseOpen(false)}
                disabled={Boolean(busy)}
              >
                Annulla
              </button>
              <button
                type="button"
                className="ops-btn ops-btn-danger"
                onClick={confirmRelease}
                disabled={Boolean(busy) || !target}
              >
                {busy === 'release' ? 'Sgancio…' : 'Conferma sgancio'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
