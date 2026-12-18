import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App.jsx';
import { AuthProvider } from './auth.jsx';
import { registerServiceWorker } from './pwa/register.js';
import 'leaflet/dist/leaflet.css';
import './index.css';

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <App />
      </AuthProvider>
    </BrowserRouter>
  </React.StrictMode>,
);

// PWA: registrazione solo in produzione (in dev/E2E import.meta.env.PROD è
// false e il service worker non viene nemmeno richiesto). Fuori da React così
// StrictMode non registra due volte; errori sempre assorbiti.
function schedulePwaRegistration() {
  if (typeof window === 'undefined') return;
  const run = () => { registerServiceWorker(); };
  if (document.readyState === 'complete') run();
  else window.addEventListener('load', run, { once: true });
}

schedulePwaRegistration();
