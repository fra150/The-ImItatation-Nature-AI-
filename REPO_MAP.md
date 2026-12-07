# 🗺️ Repository Map — The ImItatation Nature AI
> Aggiornata: 2026-11-30 · Fase 6: pilot hardening (Postgres/Docker, cookie auth, osservabilità, backup, E2E) · Scopo: orientare Aider/agenti sui path reali.

## Root
```
The-ImItatation-Nature-AI--main/
├── src/                    # Backend Express (API, auth, RBAC, MQTT, socket)
│   ├── app.js              # Wiring: request-id → security → CORS/origin guard → json/cookie → rate limit → route; health live/ready; sync solo dev; graceful shutdown
│   ├── config/
│   │   ├── environment.js  # PORT default 3001, JWT_SECRET fail-fast
│   │   └── database.js     # SQLite default, PostgreSQL/MySQL, DATABASE_URL, pool, SSL
│   ├── controllers/
│   │   ├── authController.js       # register viewer, login+refresh (cookie rotazione atomica, reuse-detection), logout
│   │   ├── incidentController.js   # lista/dettaglio/PATCH/dispatch incidenti
│   │   ├── missionController.js    # CRUD missioni + dispatch
│   │   ├── opsController.js        # KPI e alert della Situazione
│   │   └── auditController.js      # lettura audit log (admin-only)
│   ├── middleware/
│   │   ├── auth.js         # JWT verify + role check + requireOperatorMutations
│   │   ├── rbac.js         # requireRole(admin/operator/viewer), dopo auth
│   │   ├── security.js     # Helmet/CSP, CORS allowlist, Origin guard
│   │   ├── httpsRedirect.js # 308 http->https se FORCE_HTTPS=true
│   │   ├── csrf.js         # token double-submit (cookie + X-CSRF-Token)
│   │   ├── requestContext.js # X-Request-Id, req.log, access log
│   │   ├── validator.js + rateLimiter.js  # 400 {errors[]}; globale 2000/15min, auth 50/15min
│   │   └── errorHandler.js # 500 generico + requestId, log con stack
│   ├── models/
│   │   ├── user.js + refreshToken.js  # ruoli admin/operator/viewer, tokenHash sha256
│   │   ├── mission.js      # missioni: stato, waypoint JSON, drone/incendio
│   │   ├── auditLog.js     # registro append-only delle azioni
│   │   └── index.js        # associazioni + CASCADE
│   ├── routes/
│   │   ├── authRoutes.js   # /register pubblico solo viewer, /login, /refresh, /logout, GET /csrf
│   │   ├── userRoutes.js   # admin-only mutazioni, validazione, sanitize password
│   │   ├── incidentRoutes.js + missionRoutes.js  # montati con auth + RBAC operatore
│   │   ├── opsRoutes.js    # GET /summary
│   │   ├── auditRoutes.js  # GET / (admin-only al mount)
│   │   └── …               # sensors, drones, areas, fire-events, forest, weather, classification
│   ├── services/
│   │   ├── incidentService.js + missionService.js  # query, timeline, dispatch
│   │   ├── opsService.js   # aggregati KPI/alert
│   │   ├── auditService.js # hook audit best-effort condiviso
│   │   ├── healthService.js # liveness + readiness (DB/MQTT, timeout)
│   │   ├── iotGateway.js + realtimeService.js  # MQTT degraded senza broker, socket JWT/CORS
│   │   └── …               # fireSpread, briefing, classificazione
│   └── utils/
│       ├── logger.js       # Winston JSON/text, redazione, rotazione, API storica
│       └── authCookie.js   # cookie HttpOnly refresh (SameSite/Secure/path)
├── frontend/               # SaaS React+Vite (porta 5173, API :3001)
│   ├── src/api.js          # access token in memoria, restore via cookie, single-flight refresh, credentials include
│   ├── src/auth.jsx        # bootstrap sessione, login/logout, event auth:logout
│   ├── src/App.jsx         # attesa restore + Protected route /ops annidata
│   ├── src/socket.js       # Socket.io con getAccessToken()
│   ├── src/pages/Ops.jsx   # routing annidato /ops/* (10 rotte)
│   ├── src/ops/            # OpsLayout, Situazione, Incidenti, Flotta, Missioni, Risorse, Report/audit
│   ├── src/components/     # DroneCommander, DroneHistory, ExportIncidents, mappe
│   ├── e2e/                # Playwright: auth/gating ruoli + tour console; backend-server.js isola DB E2E
│   ├── playwright.config.js# webServer backend+frontend, Chromium, report HTML
│   ├── Dockerfile + nginx.conf # build Vite multi-stage + SPA fallback
│   └── vite.config.js      # host:true, port 5173
├── migrations/
│   ├── 20261130000000-initial-schema.js  # schema completo + ENUM/FK/indici
│   └── README.md           # convenzioni, rollback, baseline
├── scripts/
│   ├── seed.js             # force:true + blocco prod, 3 utenti/ruoli, dati demo
│   ├── migrate.js          # CLI up/down/status [--to], una transazione per migrazione
│   ├── backup.js           # SQLite VACUUM INTO + integrity + gzip; PostgreSQL pg_dump; retention/dry-run
│   └── virtualDrone.js     # SITL: waypoint, batteria, RSSI, RTH
├── tests/                  # 31 suite, 220 test (auth, security, observability, migrations, backup, ops…)
├── docs/
│   ├── DEPLOYMENT.md       # SQLite/Postgres/Docker/reverse proxy/checklist
│   ├── RUNBOOK.md          # avvio, migrazioni, backup/restore, JWT, MQTT, 429, incidenti, checklist
│   ├── PILOT_READINESS.md  # matrice onesta dei gap e criteri di accettazione
│   ├── SECURITY.md         # header, CORS, origin guard, HTTPS redirect, cookie refresh, CSRF double-submit
│   ├── OBSERVABILITY.md    # request-id, log, health probe
│   └── CI.md               # pipeline backend/frontend/E2E
├── Dockerfile + .dockerignore + docker-compose.yml  # backend non-root, Postgres, Mosquitto, profilo ui
├── docker/mosquitto/mosquitto.conf
├── .github/workflows/ci.yml  # backend npm test + frontend build + E2E Playwright
├── OPS_CONSOLE_SPEC.md     # contratti API, ruoli e ownership della console
├── README.md + REPO_MAP.md
├── .env.example            # template (PORT, DB, CORS/cookie/log, MQTT, EE, Gemini)
└── .aider.conf.yml / .aiderignore
```

## Flussi chiave
- **Auth:** `POST /auth/login {token,user}` + `Set-Cookie refresh_token (HttpOnly)` → access token in memoria → mutazioni `Bearer` → `POST /auth/refresh` (solo cookie, single-use) → `POST /auth/logout` revoca + clear cookie. Riuso di un refresh ruotato → revoca famiglia.
- **RBAC:** `auth` → `requireRole`: viewer mai muta, operator muta operativo, admin anche `/api/users` e `/api/audit`.
- **Console ops:** `GET /api/ops/summary` → KPI aree/sensori/droni/incidenti/missioni + alert; tutte le GET ops richiedono JWT.
- **Incidenti:** `GET /api/incidents` (filtri stato/severità, paginazione) → `GET /:id` con timeline, droni, missioni, meteo → `PATCH /:id` stato/severità → `POST /:id/dispatch`. Report stampabile `/ops/reports/incidents/:id`; export CSV `/api/fire-events/export.csv`.
- **Missioni:** `GET/POST /api/missions` → `GET/PATCH /:id` → `POST /:id/dispatch` (pubblica sul drone via MQTT). Waypoint in JSON, planner su mappa Leaflet.
- **Audit:** hook best-effort su login/logout, utenti, droni, missioni, incendi e incidenti; `GET /api/audit` admin-only con filtri entità/attore/data.
- **Realtime:** Socket.io JWT handshake + stessa CORS allowlist, eventi `drone:update/fire:new/fire:dispatch`; la console si aggiorna con `useRealtimeRefresh`.
- **IoT:** `drones/{id}/telemetry` → DB → `drone:update`; comandi via `sendCommand/sendMission/release-agent`.
- **Storico:** `GET /drones/:id/history?limit=N` → ultime N righe `DroneData` (DESC) → sparkline in dashboard/dettaglio.

## Porte & env
- Backend `:3001` (`PORT`), frontend `:5173` (`vite`), Postgres Compose `127.0.0.1:5432` (`POSTGRES_PORT`), MQTT `:1883`; `:3000` = Grafana (mai usare).
- `frontend/.env.local` → `VITE_API_URL=http://localhost:3001` (gitignored, ricreare ogni sessione).
- Cookie refresh: `AUTH_COOKIE_*`, `AUTH_REFRESH_IN_BODY=false`; dietro proxy `TRUST_PROXY`; in prod `DB_SYNC=false`, `DB_REQUIRED=true`, `DB_SSL=true` se remoto.
- Mai committare: `.env`, `secrets/`, `*.sqlite`, `frontend/.env.local`, `*.log`, `.claude/`, `diario02.md`, `diario03.md` (locale finché non deciso), `cosa fare.md`, `filemd/`, `backups/`, artefatti E2E.

## Test & build
- `npm test` → 31 suite, 220/220 verdi · `cd frontend; npm run build` → 136 moduli (warning chunk > 500 kB).
- `cd frontend; npx playwright test` → 8/8 verdi (backend E2E su SQLite isolato + Vite).
- CI GitHub Actions: backend `npm ci && npm test`; frontend `npm ci && npm run build`; E2E con Chromium e artifact.
- Push token effimero: `git -c credential.helper= push "https://<token>@github.com/..." HEAD:main` → `ls-remote` → pulisci.
