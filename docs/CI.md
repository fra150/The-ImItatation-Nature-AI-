# CI, supply chain e deploy staging

Il workflow `.github/workflows/ci.yml` esegue quattro job indipendenti su push
verso `main` e su ogni pull request. Tutti usano **Node.js 22** (il progetto
richiede `>=22.9.0`), hanno timeout espliciti e permessi GitHub minimi
(`contents: read`); le run precedenti sullo stesso ref vengono annullate
(`concurrency`).

| Job | Cosa verifica |
| --- | --- |
| `backend` | `npm ci` + `npm run lint` su JavaScript/JSX dell'intero progetto + `npm test -- --runInBand --detectOpenHandles` (Jest/Supertest, SQLite in-memory). |
| `frontend` | `npm ci` in `frontend/` + `node --test tests/*.mjs` + build Vite di produzione con verifica PWA (`scripts/verify-pwa-build.mjs`). |
| `e2e` | `npm run drill:tls` (HTTPS/TLS e riconnessione WSS), poi Playwright su Chromium contro frontend e backend reali. |
| `supply-chain` | Audit dipendenze contro policy, SBOM CycloneDX, validazione Compose, build immagini, scansione Trivy report-only e upload artifact. |

## Isolamento dei test

Jest usa SQLite in memoria anche se la shell configura un altro database.
Playwright richiede le porte 3001 e 5173 libere e ricrea solo il database
SQLite in `frontend/e2e/.tmp/`. Le prove PostgreSQL si eseguono separatamente
con `npm run drill:restore` quando i client PostgreSQL sono disponibili.

## Job `supply-chain`

Il job installa le dipendenze root e frontend e poi esegue:

1. **Audit con policy versionata** — `npm run audit:policy` e
   `npm run audit:policy:frontend` confrontano `npm audit --omit=dev --json`
   con `security/audit-policy.json`. Ogni voce in allowlist deve avere motivo,
   tracking e scadenza; la valutazione fallisce (fail-closed) su voci scadute,
   advisory non elencati, severità superiore a `maxSeverity`, metadati
   incoerenti o scope mancante.
   - Stato attuale: root = 1 pacchetto in allowlist (`tar`, severity `high`,
     dipendenza transitiva della toolchain `node-gyp` di `sqlite3`, 22 advisory
     GHSA elencati, scadenza `2027-03-31`); frontend = 0 vulnerabilità.
   - `overrides.uuid = ^11.1.1` è applicato nel root; non si sovrascrive `tar`
     con `tar@8` perché richiede Node >=22 con API incompatibile con
     `node-gyp@12` usato da `sqlite3@6.0.1`.
   - I risultati JSON vengono salvati in `audit-report-root.json` e
     `audit-report-frontend.json` (ignorati da git).
2. **SBOM CycloneDX 1.5** — `npm run sbom -- --quiet` genera `sbom.cdx.json`
   dai lockfile root e frontend (componenti univoci per `name@version`,
   proprietà `nature:scope:<lockfile>`, purl, licenze, hash SRI/hex, URL
   risolti, serial UUID v5 deterministico). Lo script è senza dipendenze
   esterne ed è coperto da `tests/sbom.test.js`.
3. **Validazione Compose** — `docker compose config --quiet` su
   `docker-compose.yml`, sull'override di drill `docker/staging.yml` e
   sull'override di staging host `docker/staging-host.yml` (con variabili
   fittizie).
4. **Build immagini** — `docker build` per backend e frontend
   (`VITE_API_URL=https://api.example.invalid` solo per la verifica di build).
5. **Trivy (report-only)** — scansione delle immagini backend e frontend con
   `aquasecurity/trivy-action@0.28.0`, `format: table`, `exit-code: 0`,
   `ignore-unfixed: true`, `continue-on-error: true`. Gli output
   `trivy-backend.txt`/`trivy-frontend.txt` sono diagnostici e **non bloccano**
   la pipeline: la promozione a gate bloccante richiede una policy sulle
   severità e va decisa a parte.
6. **Artifact** — `supply-chain-reports` (audit JSON, SBOM, report Trivy,
   retention 14 giorni) viene caricato con `if: always()` anche se un passo
   precedente fallisce.

`docs/SECURITY.md` descrive il limite residuo: SBOM e scansioni non
sostituiscono un pen test indipendente né una revisione delle immagini base.

## Dependabot

`.github/dependabot.yml` (settimanale) copre:

- npm root `/` con gruppi `backend-production` e `backend-development`;
- npm `/frontend` con gruppi `frontend-production` e `frontend-development`;
- GitHub Actions `/`;
- Docker `/` e `/frontend`.

## Job `e2e`

Il job usa Node.js 22 e:

1. installa le dipendenze root e frontend ed esegue `npm run drill:tls` con
   OpenSSL e SQLite in memoria;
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
sono abortite dai test: nessuna dipendenza da Internet. Il service worker PWA
non viene registrato in dev/E2E (`import.meta.env.PROD` falso).

## Deploy staging (preparato, non eseguito)

`.github/workflows/deploy-staging.yml` è un workflow **manuale**
(`workflow_dispatch`) protetto da `vars.STAGING_DEPLOY_ENABLED == 'true'` e
dall'environment GitHub `staging`. Costruisce e pubblica immagini GHCR solo se
non viene fornito un `image_tag` esistente, le carica via SSH con
`StrictHostKeyChecking=yes`, esegue `scripts/staging-release.sh <tag>`, lancia
`scripts/smoke-test.js` dal runner e su smoke fallito esegue
`scripts/staging-rollback.sh`.

Configurazione richiesta, variabili, segreti e limiti sono in
[`docs/DEPLOYMENT.md` §10](./DEPLOYMENT.md#10-staging-release-automatica-preparata). Il workflow e gli script
sono verificati localmente (YAML valido, Compose valido, test con bash e finto
docker), ma **nessun deploy reale è stato eseguito**: servono host, credenziali
SSH, registry e un ambiente `staging` configurato.

## Esecuzione locale

```powershell
npm run lint
npm test -- --runInBand --detectOpenHandles
cd frontend
node --test tests/*.mjs
npm run build
$env:PW_CHANNEL = 'chrome'
npx playwright test
```

Senza `PW_CHANNEL` si usa Chromium (`npx playwright install chromium`).
Dettagli, troubleshooting e limiti (niente hardware/MQTT/AI esterni) in
`frontend/e2e/README.md`.

La CI cloud non è stata eseguita da questa macchina: le evidenze verdi sono
locali. I workflow sono stati validati come YAML e i file Compose con
`docker compose config --quiet`.
