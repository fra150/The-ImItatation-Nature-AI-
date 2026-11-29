# 🗺️ Repository Map — The ImItatation Nature AI
> Aggiornata: 2026-11-29 · Fase 5: console `/ops` completa · Scopo: orientare Aider/agenti sui path reali.

## Root
```
The-ImItatation-Nature-AI--main/
├── src/                    # Backend Express (API, auth, RBAC, MQTT, socket)
│   ├── app.js              # Wiring: /auth pubblico, /ops+/incidents+/missions+/audit, mutazioni protette
│   ├── config/environment.js  # PORT default 3001, JWT_SECRET fail-fast
│   ├── controllers/
│   │   ├── authController.js       # register forza viewer, login+refresh rotazione, logout revoca
│   │   ├── incidentController.js   # lista/dettaglio/PATCH/dispatch incidenti
│   │   ├── missionController.js    # CRUD missioni + dispatch
│   │   ├── opsController.js        # KPI e alert della Situazione
│   │   └── auditController.js      # lettura audit log (admin-only)
│   ├── middleware/auth.js  # JWT verify + role check + requireOperatorMutations
│   ├── middleware/rbac.js  # requireRole(admin/operator/viewer), dopo auth
│   ├── middleware/validator.js + rateLimiter.js  # 400 {errors[]}; globale 2000/15min, auth 50/15min
│   ├── models/
│   │   ├── user.js + refreshToken.js  # ruoli admin/operator/viewer, tokenHash sha256
│   │   ├── mission.js      # missioni: stato, waypoint JSON, drone/incendio
│   │   ├── auditLog.js     # registro append-only delle azioni
│   │   └── index.js        # associazioni + CASCADE
│   ├── routes/
│   │   ├── authRoutes.js   # /register pubblico solo viewer, /login, /refresh, /logout
│   │   ├── userRoutes.js   # admin-only mutazioni, validazione, sanitize password
│   │   ├── incidentRoutes.js + missionRoutes.js  # montati con auth + RBAC operatore
│   │   ├── opsRoutes.js    # GET /summary
│   │   ├── auditRoutes.js  # GET / (admin-only al mount)
│   │   └── …               # sensors, drones, areas, fire-events, forest, weather, classification
│   └── services/
│       ├── incidentService.js + missionService.js  # query, timeline, dispatch
│       ├── opsService.js   # aggregati KPI/alert
│       ├── auditService.js # hook audit best-effort condiviso
│       ├── iotGateway.js + realtimeService.js  # MQTT degraded senza broker, socket JWT
│       └── …               # fireSpread, briefing, classificazione
├── frontend/               # SaaS React+Vite (porta 5173, API :3001)
│   ├── src/api.js          # BASE :3001, single-flight refresh, parse errors[].msg, 429 no-logout
│   ├── src/auth.jsx        # login valida token, logout revoca reale best-effort
│   ├── src/App.jsx         # Protected valida forma JWT + route /ops annidata
│   ├── src/pages/Ops.jsx   # routing annidato /ops/* (10 rotte)
│   ├── src/ops/
│   │   ├── OpsLayout.jsx   # shell, sidebar, topbar, socket live
│   │   ├── ops.css         # tema console, responsive, stampa, focus-visible
│   │   ├── OverviewPage.jsx + overview/    # Situazione: KPI, alert, incendi attivi, flotta
│   │   ├── IncidentsPage.jsx + IncidentDetailPage.jsx + incidents/  # lista, mappa, timeline, dispatch, briefing
│   │   ├── FleetPage.jsx + DroneDetailPage.jsx + fleet/  # CRUD, telemetria, comandi, sgancio agente
│   │   ├── MissionsPage.jsx + MissionPlannerPage.jsx + missions/  # tabella, planner waypoint su mappa
│   │   ├── ResourcesPage.jsx + resources/  # aree, sensori, utenti
│   │   ├── ReportsPage.jsx + IncidentReportPage.jsx + reports/  # audit admin-only, report stampabile
│   │   └── useRealtimeRefresh.js + format.js
│   ├── src/components/DroneCommander.jsx + DroneHistory.jsx + ExportIncidents.jsx
│   └── vite.config.js      # host:true, port 5173
├── scripts/seed.js         # force:true + blocco prod, 3 utenti/ruoli, dati demo
├── tests/                  # 25 suite, 159 test (rbac, authRefresh, incidents, missions, auditLog, opsSummary…)
├── .github/workflows/ci.yml  # backend npm test + frontend npm run build
├── OPS_CONSOLE_SPEC.md     # contratti API, ruoli e ownership della console
├── filemd/                 # diario.md, cosa fare.md (locale!), REFACTORING_PLAN.md
├── .aider.conf.yml         # config Aider (model, repo-map, read-only)
├── .aiderignore            # esclusioni secrets/DB/build
└── .env.example            # template (PORT=3001, JWT, MQTT, EE, Gemini)
```

## Flussi chiave
- **Auth:** `POST /auth/register (viewer)` → `POST /auth/login {token,refreshToken}` → `GET` pubbliche / mutazioni `Bearer` → `POST /auth/refresh` single-use → `POST /auth/logout` revoca.
- **RBAC:** `auth` → `requireRole`: viewer mai muta, operator muta operativo, admin anche `/api/users` e `/api/audit`.
- **Console ops:** `GET /api/ops/summary` → KPI aree/sensori/droni/incidenti/missioni + alert; tutte le GET ops richiedono JWT.
- **Incidenti:** `GET /api/incidents` (filtri stato/severità, paginazione) → `GET /:id` con timeline, droni, missioni, meteo → `PATCH /:id` stato/severità → `POST /:id/dispatch`. Report stampabile `/ops/reports/incidents/:id`; export CSV `/api/fire-events/export.csv`.
- **Missioni:** `GET/POST /api/missions` → `GET/PATCH /:id` → `POST /:id/dispatch` (pubblica sul drone via MQTT). Waypoint in JSON, planner su mappa Leaflet.
- **Audit:** hook best-effort su login/logout, utenti, droni, missioni, incendi e incidenti; `GET /api/audit` admin-only con filtri entità/attore/data.
- **Realtime:** Socket.io JWT handshake, eventi `drone:update/fire:new/fire:dispatch`; la console si aggiorna con `useRealtimeRefresh`.
- **IoT:** `drones/{id}/telemetry` → DB → `drone:update`; comandi via `sendCommand/sendMission/release-agent`.
- **Storico:** `GET /drones/:id/history?limit=N` → ultime N righe `DroneData` (DESC) → sparkline in dashboard/dettaglio.
- **Export:** `GET /api/fire-events/export.csv` → CSV RFC 4180 con BOM UTF-8 (pubblico, come le altre letture).

## Porte & env
- Backend `:3001` (`PORT`), frontend `:5173` (`vite`), `:3000` = Grafana (mai usare).
- `frontend/.env.local` → `VITE_API_URL=http://localhost:3001` (gitignored, ricreare ogni sessione).
- Mai committare: `.env`, `secrets/`, `*.sqlite`, `frontend/.env.local`, `*.log`, `.claude/`, `diario02.md`, `cosa fare.md`, `filemd/`.

## Test & build
- `npm test` → 25 suite, 159/159 · `cd frontend; npm run build` → 136 moduli, verde (warning chunk > 500 kB).
- CI GitHub Actions: backend `npm ci && npm test`; frontend `npm ci && npm run build` (`frontend/package-lock.json` deve restare tracciato).
- Push token effimero: `git -c credential.helper= push "https://<token>@github.com/..." HEAD:main` → `ls-remote` → pulisci.
