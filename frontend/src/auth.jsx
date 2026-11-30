import { createContext, useContext, useEffect, useState } from 'react';
import { api, getAccessToken, readUser, restoreSession, setAccessToken } from './api';

const AuthCtx = createContext(null);

export function AuthProvider({ children }) {
  // Access token in memoria: a ogni reload si riparte dal cookie HttpOnly.
  const [token, setToken] = useState(() => getAccessToken());
  const [user, setUser] = useState(() => readUser());
  const [initializing, setInitializing] = useState(() => !getAccessToken());

  useEffect(() => {
    let active = true;

    // Sessione scaduta/revocata durante una chiamata API: torna al login.
    const onLogout = () => {
      if (!active) return;
      setToken(null);
      setUser(null);
    };
    window.addEventListener('auth:logout', onLogout);

    if (!getAccessToken()) {
      restoreSession().then((session) => {
        if (!active) return;
        if (session) {
          setToken(session.token);
          setUser(session.user);
        } else {
          setToken(null);
          setUser(null);
        }
        setInitializing(false);
      });
    } else {
      setInitializing(false);
    }

    return () => {
      active = false;
      window.removeEventListener('auth:logout', onLogout);
    };
  }, []);

  async function login(username, password) {
    const data = await api('/auth/login', {
      method: 'POST',
      auth: false,
      body: { username, password },
    });
    if (!data?.token) {
      throw new Error('Risposta di login non valida (token mancante)');
    }
    setAccessToken(data.token);
    const u = data?.user && data.user.username
      ? { id: data.user.id, username: data.user.username, role: data.user.role }
      : { username };
    localStorage.setItem('user', JSON.stringify(u));
    setToken(data.token);
    setUser(u);
  }

  async function register(username, password, role) {
    await api('/auth/register', { method: 'POST', auth: false, body: { username, password, role } });
    return login(username, password);
  }

  async function logout() {
    // Il backend revoca il refresh token letto dal cookie e cancella il cookie.
    // Best-effort: il logout locale avviene comunque (es. rete assente).
    try {
      await api('/auth/logout', { method: 'POST', auth: false });
    } catch {
      // ignorato: la sessione locale va comunque chiusa
    }
    setAccessToken(null);
    localStorage.removeItem('user');
    setToken(null);
    setUser(null);
  }

  return (
    <AuthCtx.Provider value={{ token, user, initializing, login, register, logout }}>
      {children}
    </AuthCtx.Provider>
  );
}

export const useAuth = () => useContext(AuthCtx);
