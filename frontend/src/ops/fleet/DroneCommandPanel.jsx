import { useState } from 'react';
import { coordsText } from '../format';
import ConfirmDialog from './ConfirmDialog';
import {
  asNumber,
  droneErrorMessage,
  droneTitle,
  releaseDroneAgent,
  releaseTarget,
  sendDroneCommand,
} from './fleetApi';

const COMMANDS = [
  { type: 'takeoff', label: 'Decollo' },
  { type: 'land', label: 'Atterraggio' },
  { type: 'return', label: 'Rientro (RTH)' },
];

function amountText(value) {
  const n = asNumber(value);
  if (n === null) return '—';
  return n.toLocaleString('it-IT', { maximumFractionDigits: 2 });
}

export default function DroneCommandPanel({ drone, assignedFire, latest, canCommand, onChanged }) {
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState(null);
  const [amount, setAmount] = useState('10');
  const [releaseAmount, setReleaseAmount] = useState(0);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [confirmError, setConfirmError] = useState('');

  if (!canCommand) {
    return (
      <div className="ops-card">
        <div className="ops-card-head">
          <h2>Comandi drone</h2>
        </div>
        <p className="ops-help">
          Solo gli utenti con ruolo operator o admin possono inviare comandi ai droni.
        </p>
      </div>
    );
  }

  const remaining = asNumber(drone?.payloadCapacity);
  const target = releaseTarget(drone, assignedFire, latest);

  async function runCommand(type, label) {
    setBusy(type);
    setMessage(null);
    try {
      const result = await sendDroneCommand(drone.id, type);
      const degraded = result?.published === false;
      setMessage({
        tone: degraded ? 'warn' : 'ok',
        text: degraded
          ? `Comando "${label}" accodato in modalità degradata: nessun broker MQTT connesso.`
          : `Comando "${label}" inviato al drone.`,
      });
      onChanged?.();
    } catch (error) {
      setMessage({ tone: 'error', text: droneErrorMessage(error, `Comando "${label}" non riuscito.`) });
    } finally {
      setBusy('');
    }
  }

  function requestRelease() {
    setMessage(null);
    setConfirmError('');

    const value = asNumber(amount);
    if (value === null || value <= 0) {
      setMessage({ tone: 'error', text: 'Inserisci una quantità maggiore di zero.' });
      return;
    }
    if (remaining !== null && value > remaining) {
      setMessage({
        tone: 'error',
        text: `Quantità superiore al carico residuo (${amountText(remaining)} L).`,
      });
      return;
    }
    if (!target) {
      setMessage({
        tone: 'error',
        text: 'Posizione di sgancio non disponibile: nessuna coordinata del drone o dell’incendio.',
      });
      return;
    }

    setReleaseAmount(value);
    setConfirmOpen(true);
  }

  async function confirmRelease() {
    setBusy('release');
    setConfirmError('');
    try {
      const result = await releaseDroneAgent(drone.id, { amount: releaseAmount, target });
      setConfirmOpen(false);

      const parts = ['Sgancio eseguito.'];
      if (result?.remainingPayload !== undefined && result?.remainingPayload !== null) {
        parts.push(`Carico residuo: ${amountText(result.remainingPayload)} L.`);
      }
      if (result?.resolvedFireEventId !== undefined && result?.resolvedFireEventId !== null) {
        parts.push(`Incendio #${result.resolvedFireEventId} estinto.`);
      }
      setMessage({ tone: 'ok', text: parts.join(' ') });
      onChanged?.();
    } catch (error) {
      setConfirmError(droneErrorMessage(error, 'Sgancio non riuscito.'));
    } finally {
      setBusy('');
    }
  }

  return (
    <div className="ops-card">
      <div className="ops-card-head">
        <h2>Comandi drone</h2>
        <span className="ops-help">I comandi viaggiano via MQTT; senza broker il backend risponde in modalità degradata.</span>
      </div>

      <div className="fleet-command-actions">
        {COMMANDS.map((command) => (
          <button
            key={command.type}
            type="button"
            className="ops-btn"
            disabled={!!busy}
            onClick={() => runCommand(command.type, command.label)}
          >
            {busy === command.type ? 'Invio…' : command.label}
          </button>
        ))}
      </div>

      {message && (
        <div
          className={`fleet-notice ${
            message.tone === 'ok' ? 'is-ok' : message.tone === 'warn' ? 'is-warn' : 'is-error'
          }`}
          role="status"
        >
          {message.text}
        </div>
      )}

      <div className="fleet-release">
        <label className="ops-field fleet-amount">
          <span className="ops-label">Quantità da sganciare (L)</span>
          <input
            className="ops-input"
            type="number"
            min="0.1"
            step="any"
            max={remaining === null ? undefined : remaining}
            value={amount}
            onChange={(event) => setAmount(event.target.value)}
            disabled={!!busy}
          />
        </label>
        <button type="button" className="ops-btn ops-btn-danger" disabled={!!busy} onClick={requestRelease}>
          Sgancia agente
        </button>
      </div>

      <p className="ops-help">
        Carico residuo: <strong>{remaining === null ? '—' : `${amountText(remaining)} L`}</strong>
        {target
          ? ` · Punto di sgancio: ${coordsText(target.latitude, target.longitude)}`
          : ' · Posizione di sgancio non disponibile'}
      </p>

      {confirmOpen && (
        <ConfirmDialog
          title="Conferma sgancio agente"
          confirmLabel={`Sgancia ${amountText(releaseAmount)} L`}
          tone="danger"
          busy={busy === 'release'}
          error={confirmError}
          onCancel={() => {
            if (!busy) setConfirmOpen(false);
          }}
          onConfirm={confirmRelease}
        >
          <p>
            Stai per sganciare <strong>{amountText(releaseAmount)} litri</strong> dal drone{' '}
            <strong>{droneTitle(drone)}</strong>.
          </p>
          <p className="ops-help">
            Punto di sgancio: {coordsText(target?.latitude, target?.longitude)}.
          </p>
          {assignedFire?.id != null && (
            <p className="ops-help">
              Il drone è assegnato all’incendio #{assignedFire.id}
              {assignedFire.location ? ` (${assignedFire.location})` : ''}: lo sgancio potrebbe chiuderlo.
            </p>
          )}
          <p className="ops-help">L’operazione decrementa il carico residuo e non è reversibile.</p>
        </ConfirmDialog>
      )}
    </div>
  );
}
