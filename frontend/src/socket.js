// Client Socket.io singleton verso il backend (stessa origin dell'API).
// autoConnect:false → la connessione parte solo quando la dashboard monta
// (post-login), e si chiude allo smontaggio.
import { io } from 'socket.io-client';
import { API_BASE, getAccessToken } from './api';

export const socket = io(API_BASE, {
  autoConnect: false,
  transports: ['websocket', 'polling'],
  // Il backend richiede un JWT valido nell'handshake (telemetria non pubblica).
  // Funzione → il token più recente viene letto a ogni (ri)connessione.
  auth: (cb) => cb({ token: getAccessToken() }),
});
