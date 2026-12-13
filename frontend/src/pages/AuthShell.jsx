import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ArrowRight, CircleAlert, Eye, EyeOff, LockKeyhole, MapPin, UserRound } from 'lucide-react';
import Brand from '../components/Brand';
import etna from '../assets/etna.webp';
import './auth.css';

function errorMessage(error) {
  if (/invalid credentials/i.test(error.message)) return 'Nome utente o password errati.';
  if (/username already exists/i.test(error.message)) return 'Username già in uso. Scegline un altro.';
  if (/too many|429/i.test(error.message)) return 'Troppi tentativi. Riprova tra qualche minuto.';
  if (/password must be at least/i.test(error.message)) return 'Usa almeno 8 caratteri per la password.';
  if (error instanceof TypeError) return 'Connessione non riuscita. Controlla la rete e riprova.';
  return 'Operazione non riuscita. Riprova tra poco.';
}

export default function AuthShell({ registration = false, onSubmit }) {
  const navigate = useNavigate();
  const [visible, setVisible] = useState(false);
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const ToggleIcon = visible ? EyeOff : Eye;
  const action = registration ? 'Registrati' : 'Login';
  const progress = registration ? 'Creazione…' : 'Accesso…';

  async function submit(event) {
    event.preventDefault();
    if (loading) return;
    const data = new FormData(event.currentTarget);
    setError('');
    setLoading(true);
    try {
      await onSubmit(data.get('username'), data.get('password'));
      navigate('/', { replace: true });
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setLoading(false);
    }
  }

  return (
    <main className="na-auth">
      <section className="na-auth-panel" aria-labelledby="auth-title">
        <header><Brand /></header>
        <div className="na-auth-content">
          <h1 id="auth-title">{registration ? 'Crea account' : 'Fire Prevention'}</h1>
          <p>{registration
            ? 'Il nuovo account ha accesso in sola lettura.'
            : 'Accedi alla console di prevenzione incendi.'}</p>
          <form onSubmit={submit} aria-busy={loading}>
            <div className="na-auth-field">
              <label htmlFor="auth-username">Nome utente</label>
              <div className="na-auth-input">
                <UserRound aria-hidden="true" size={18} />
                <input
                  id="auth-username" name="username" placeholder="Username" autoComplete="username"
                  required autoCapitalize="none" spellCheck={false}
                  pattern={registration ? '[a-zA-Z0-9_]{3,20}' : undefined}
                  title={registration ? 'Da 3 a 20 lettere, numeri o trattini bassi' : undefined}
                  aria-describedby={registration ? 'auth-name-help' : undefined}
                />
              </div>
              {registration && <small id="auth-name-help">Da 3 a 20 caratteri. Usa lettere senza accenti, numeri o _.</small>}
            </div>
            <div className="na-auth-field">
              <label htmlFor="auth-password">Password</label>
              <div className="na-auth-input">
                <LockKeyhole aria-hidden="true" size={18} />
                <input
                  id="auth-password" name="password" placeholder="Password" required
                  type={visible ? 'text' : 'password'}
                  minLength={registration ? 8 : undefined}
                  autoComplete={registration ? 'new-password' : 'current-password'}
                  aria-describedby={registration ? 'auth-password-help' : undefined}
                />
                <button
                  className="na-auth-visibility" type="button"
                  aria-label={visible ? 'Nascondi password' : 'Mostra password'}
                  onClick={() => setVisible(value => !value)}
                >
                  <ToggleIcon aria-hidden="true" size={19} />
                </button>
              </div>
              {registration && <small id="auth-password-help">Almeno 8 caratteri.</small>}
            </div>
            {error && <p className="error" role="alert"><CircleAlert aria-hidden="true" size={17} />{error}</p>}
            <button type="submit" className="na-auth-submit" disabled={loading}>
              {loading ? progress : action}
              <ArrowRight aria-hidden="true" size={18} />
            </button>
          </form>
          <div className="na-auth-switch">
            {registration ? 'Hai già un account?' : 'Non hai un account?'}{' '}
            <Link to={registration ? '/login' : '/register'}>
              {registration ? 'Accedi' : 'Crea un account'}
            </Link>
          </div>
        </div>
      </section>
      <figure className="na-auth-terrain">
        <img src={etna} alt="Rilievo topografico dell’Etna" />
        <figcaption>
          <MapPin aria-hidden="true" size={19} />
          <strong>Etna</strong>
          <span>Sicilia, Italia</span>
        </figcaption>
      </figure>
    </main>
  );
}
