# CI — pipeline e test E2E

Il workflow `.github/workflows/ci.yml` esegue tre job indipendenti su push verso
`main` e su ogni pull request.

| Job | Cosa verifica |
| --- | --- |
| `backend` | `npm ci` + `npm run lint` su JavaScript e JSX dell’intero progetto + suite Jest/Supertest (SQLite in-memory). |
| `frontend` | `npm ci` in `frontend/` + `node --test tests/*.mjs` + build Vite di produzione. |
| `e2e` | TLS e riconnessione WSS, poi Playwright su Chromium contro frontend e backend reali. |

## Isolamento dei test

Jest usa SQLite in memoria anche se la shell configura un altro database. Playwright richiede le porte 3001 e 5173 libere e ricrea solo il database SQLite in `frontend/e2e/.tmp/`. Le prove PostgreSQL si eseguono separatamente con `npm run drill:restore`.

## Job `e2e`

Il job usa Node.js 22 e:

1. installa le dipendenze root e frontend ed esegue `npm run drill:tls` con OpenSSL e SQLite in memoria;
2. installa Chromium con `npx playwright install --with-deps chromium`;
3. esegue `npx playwright test` da `frontend/` con `CI=true`;
4. carica sempre `frontend/playwright-report` e `frontend/test-results`
   (trace, screenshot e video dei retry) come artifact, anche in caso di
   fallimento.

`playwright.config.js` avvia automaticamente i due webServer:

- backend `http://127.0.0.1:3001/health` con seed e DB SQLite isolato in
  `frontend/e2e/.tmp/e2e.sqlite` (`JWT_SECRET=e2e-secret`, MQTT disabilitato);
- frontend Vite `http://127.0.0.1:5173` con `VITE_API_URL` verso il backend E2E.

In CI `reuseExistingServer` è disabilitato, quindi la run parte sempre da
processi e database puliti. Le richieste esterne (tile OpenStreetMap, CDN)
sono abortite dai test: nessuna dipendenza da Internet.

## Esecuzione locale

```powershell
cd frontend
$env:PW_CHANNEL = 'chrome'
npx playwright test
```

Senza `PW_CHANNEL` si usa Chromium (`npx playwright install chromium`).
Dettagli, troubleshooting e limiti (niente hardware/MQTT/AI esterni) in
`frontend/e2e/README.md`.
