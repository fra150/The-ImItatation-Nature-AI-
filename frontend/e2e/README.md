# E2E Playwright — console operativa

Test end-to-end sulle pagine reali (Vite + Express + SQLite): login, gating
dei ruoli e tour delle rotte `/ops`. Playwright avvia da solo backend e
frontend tramite `webServer`; non serve preparare nulla a mano.

## Esecuzione locale

```powershell
cd frontend
$env:PW_CHANNEL = 'chrome'   # usa il Chrome di sistema (opzionale ma più veloce)
npx playwright test
```

Senza `PW_CHANNEL` Playwright usa il Chromium installato con
`npx playwright install chromium`. In CI il workflow installa Chromium e non
imposta `PW_CHANNEL`.

Comandi utili:

```powershell
npx playwright test e2e/auth.spec.js       # solo autenticazione/gating
npx playwright test --ui                   # modalità interattiva
npx playwright test --headed               # browser visibile
npx playwright show-report                  # report HTML dell'ultima run
```

## Ambiente e database

- Backend: `http://127.0.0.1:3001`, frontend: `http://127.0.0.1:5173`.
- `playwright.config.js` passa al backend `JWT_SECRET=e2e-secret`,
  `DB_DIALECT=sqlite`, `DB_STORAGE=<frontend>/e2e/.tmp/e2e.sqlite`,
  `MQTT_BROKER_URL` vuoto.
- `e2e/backend-server.js` crea `e2e/.tmp/`, esegue `scripts/seed.js` e poi
  avvia `src/app.js`. Il seed fa `sync({ force: true })` **solo** sul DB E2E:
  il database di sviluppo non viene toccato.
- Il DB viene ricreato a ogni avvio dei webServer. La directory `.tmp` e il
  file `.sqlite` sono ignorati da git.
- Le richieste esterne (tile OpenStreetMap, CDN) sono abortite: i test non
  richiedono Internet.

## Troubleshooting

- **"port is already used"**: fermare eventuali `npm run dev` / `node src/app.js`
  locali. Fuori dalla CI Playwright riusa server già attivi solo se rispondono
  su 3001/5173; per un run pulito conviene non averne.
- **Chrome di sistema non parte**: togliere `PW_CHANNEL` e usare Chromium
  (`npx playwright install chromium`).
- **Schermata bianca / errori console**: controllare i log dei webServer nel
  terminale; il backend stampa seed e avvio. Il report HTML contiene trace,
  screenshot e video dei retry.
- **Test lenti la prima volta**: Vite fa il pre-bundling delle dipendenze; le
  run successive sono più rapide. Timeout webServer: 120 s.
- **Artefatti**: `frontend/playwright-report/` e `frontend/test-results/` sono
  generati e vanno ignorati in git; la CI li carica come artifact.

## Cosa NON testare qui

- Hardware reale (droni, sensori, radio): niente MQTT/broker nei test.
- Comandi che richiedono il gateway o un drone fisico.
- Servizi AI esterni (Gemini) e API a pagamento.
- Tile/risorse da Internet: la mappa è volutamente non verificata a livello
  visivo.
- Id o conteggi hardcodati del seed: gli id reali si ricavano cliccando la
  prima riga/card disponibile, così i test restano stabili se il seed cambia.
