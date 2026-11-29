# OPS Console — Specifica di costruzione

> Console operativa interna per i vigili del fuoco, integrata nella SPA React esistente.
> Obiettivo: gestire incendi, flotta droni, missioni, risorse e report da un'unica interfaccia.
> Lingua UI: italiano. Backend: CommonJS/Express/Sequelize. Frontend: React 18 + Vite.

## 1. Ruoli

| Ruolo | Console `/ops` | Mutazioni | Audit |
|---|---|---|---|
| `admin` | accesso completo | tutte | sì |
| `operator` | accesso completo | droni, missioni, incendi, risorse | sì |
| `viewer` | sola lettura | nessuna | no |

Regola backend: tutte le API `/api/ops`, `/api/incidents`, `/api/missions` richiedono JWT (anche in GET).
Le mutazioni richiedono `admin` o `operator`. `/api/audit` è solo `admin`.

## 2. Rotte frontend

| Rotta | Pagina | Contenuto |
|---|---|---|
| `/ops` | Overview | KPI, incendi attivi, stato flotta, alert |
| `/ops/incidents` | IncidentsPage | elenco, filtri, segnala incendio, export CSV |
| `/ops/incidents/:id` | IncidentDetailPage | dettaglio, timeline, droni, azioni, briefing AI, stampa |
| `/ops/fleet` | FleetPage | elenco droni, filtri, crea/modifica/elimina |
| `/ops/fleet/:id` | DroneDetailPage | telemetria, storico, missione attiva, comandi |
| `/ops/missions` | MissionsPage | elenco missioni, stato, annulla |
| `/ops/missions/new` | MissionPlannerPage | mappa waypoint, drone, incendio, salva/invia |
| `/ops/resources` | ResourcesPage | tab Aree / Sensori / Utenti |
| `/ops/reports` | ReportsPage | audit log, export CSV, report incidenti |
| `/ops/reports/incidents/:id` | IncidentReportPage | report stampabile |

## 3. Contratti API

Prefisso e auth:
- `/api/ops/*` → JWT richiesto.
- `/api/incidents/*` → JWT richiesto; `PATCH`/`POST` solo admin/operator.
- `/api/missions/*` → JWT richiesto; `POST`/`PATCH` solo admin/operator.
- `/api/audit` → JWT + admin.
- `/drones/:id` (dettaglio) → GET pubblica come `/drones`; `PATCH`/`DELETE` protette (delete solo admin).

Formato liste: `{ items: [...], count: N }`. Errori: `{ error: "..." }` oppure `{ errors: [{ msg }] }`.

### 3.1 `GET /api/ops/summary`

```json
{
  "generatedAt": "2026-11-29T21:00:00.000Z",
  "areas": { "total": 3 },
  "sensors": { "total": 4, "active": 3, "error": 1 },
  "drones": { "total": 3, "available": 2, "in_use": 1, "maintenance": 0, "online": 2, "offline": 1, "lowBattery": 0 },
  "incidents": { "active": 1, "detected": 0, "in_progress": 1, "extinguishedToday": 0 },
  "missions": { "planned": 0, "active": 1, "completedToday": 0 },
  "alerts": [
    { "id": "drone-1-offline", "type": "drone_offline", "severity": "high", "title": "Drone offline", "detail": "SKYDIO-01 non invia telemetria", "at": "...", "droneId": 1 }
  ]
}
```

Alert derivati (nessun model nuovo): drone offline, link < 30%, batteria < 20%, incendio attivo senza drone, missione attiva senza telemetria da > 5 min.

### 3.2 Incidents

`GET /api/incidents?status=&severity=&limit=&offset=`

```json
{
  "items": [
    {
      "id": 1, "areaId": 1, "location": "Cresta nord Etna", "latitude": 37.75, "longitude": 15.0,
      "startTime": "...", "endTime": null, "severity": "high", "status": "in_progress",
      "description": "...", "detectedAt": "...", "detectedBySensorId": null,
      "areaName": "Etna", "assignedDrones": [{ "id": 1, "identifier": "SKYDIO-01", "model": "Skydio X10", "status": "in_use", "batteryLevel": 72, "online": true }],
      "missionCount": 2
    }
  ],
  "count": 1
}
```

`GET /api/incidents/:id`

```json
{
  "incident": { "...FireEvent", "area": { "id": 1, "name": "Etna", "riskLevel": "high" }, "detectedBySensor": null },
  "assignedDrones": [ "...Drone" ],
  "missions": [ "...Mission" ],
  "weather": { "...WeatherData" },
  "timeline": [
    { "id": "fire-1-detected", "type": "detected", "at": "...", "title": "Incendio rilevato", "detail": "Cresta nord Etna", "actor": null }
  ]
}
```

Timeline: eventi derivati da `detectedAt`, `startTime`, `endTime`, missioni (created/started/completed), audit log se disponibile. Ordinamento crescente per `at`.

`PATCH /api/incidents/:id` body `{ status?, severity?, description? }`:
- valida `status` in `detected|in_progress|extinguished`, `severity` in `low|medium|high`;
- se `extinguished` imposta `endTime = new Date()`, se riaperto `endTime = null`;
- emette `fire:resolved` / `fire:new` via `realtimeService`;
- restituisce `{ incident }`.

`POST /api/incidents/:id/dispatch` body `{ droneId? }`:
- se `droneId` assente sceglie il drone `available` più vicino;
- usa `fireWorkflow.assignDroneToFireEvent`;
- restituisce `{ incident, assignedDrone, dispatched: true }`; 409 se nessun drone disponibile.

### 3.3 Missions

Model `Mission`:
`id, name, droneId, fireEventId, waypoints(JSON), status, notes, createdBy, startedAt, completedAt, createdAt, updatedAt`
Status: `planned|active|completed|aborted|failed`.

`GET /api/missions?droneId=&fireEventId=&status=&limit=&offset=` → `{ items, count }` con `drone` e `fireEvent` minimali.

`POST /api/missions` body:

```json
{
  "name": "Ricognizione versante nord",
  "droneId": 1,
  "fireEventId": 2,
  "waypoints": [{ "latitude": 37.76, "longitude": 15.0, "altitude": 100 }],
  "notes": "...",
  "dispatch": false
}
```

- valida drone esistente, waypoints non vuoto, coordinate finite, altitude opzionale;
- crea `planned`;
- se `dispatch: true` invia via `iotGateway.sendMission`; se pubblicato → `active` + `startedAt`, altrimenti resta `planned` con `published:false`.

`GET /api/missions/:id` → `{ mission, drone, fireEvent }`.

`PATCH /api/missions/:id` body `{ status?, notes? }`:
- transizioni: `planned→active|aborted`, `active→completed|aborted|failed`;
- timestamps coerenti (`startedAt`/`completedAt`).

`POST /api/missions/:id/dispatch` → reinvia; `{ mission, published }`.

### 3.4 Drones

`GET /drones/:id` → `{ drone, telemetry: [...ultime 20 DroneData], activeMission, assignedFire }`.

`PATCH /drones/:id` body `{ model?, identifier?, status?, areaId?, payloadCapacity? }`:
- `status` in `available|in_use|maintenance`; `batteryLevel` NON modificabile da qui (solo telemetria);
- `identifier` unico; 409 se duplicato.

`DELETE /drones/:id` solo admin:
- 409 se `fireEventId` valorizzato o missione `active`;
- altrimenti elimina e restituisce `{ message }`.

`POST /drones` (esistente) va corretto: il model non ha `name`; validare `model` e accettare `identifier`, `status`, `areaId`, `payloadCapacity`.

### 3.5 Audit

Model `AuditLog`:
`id, actorId, actorUsername, actorRole, action, entity, entityId, detail(JSON), ip, userAgent, createdAt`.

Azioni previste: `auth.login`, `auth.logout`, `drone.create`, `drone.update`, `drone.delete`, `drone.command`, `drone.mission`, `drone.release`, `fire.detect`, `fire.update`, `fire.briefing`, `mission.create`, `mission.dispatch`, `mission.update`, `user.create`, `user.update`, `user.delete`.

`GET /api/audit?limit=&offset=&action=&entity=&actorId=` → `{ items, count }`, solo admin.

Service: `auditService.record({ req, action, entity, entityId, detail })` — non deve mai far fallire l'operazione principale (try/catch interno + logger.warn).

## 4. Frontend — struttura e ownership

File scaffold (già creati, gli agenti NON li modificano):
- `frontend/src/pages/Ops.jsx` — routing annidato.
- `frontend/src/ops/OpsLayout.jsx` — shell, nav, topbar, socket.
- `frontend/src/ops/format.js` — helper etichette/formattazione.
- `frontend/src/ops/useRealtimeRefresh.js` — refresh debounced su eventi socket.
- `frontend/src/ops/ops.css` — foglio stile console.
- `frontend/src/App.jsx`, `frontend/src/main.jsx` — wiring.

Ogni pagina usa:
- `api` da `../api` (da `ops/`), `useAuth` da `../auth`, `API_BASE` da `../api`;
- `useRealtimeRefresh(callback)` per aggiornare i dati;
- classi CSS comuni (sotto), evitando CSS inline salvo layout minimo.

### Classi CSS comuni

Shell: `.ops-app`, `.ops-sidebar`, `.ops-brand`, `.ops-nav`, `.ops-nav a`, `.ops-nav a.active`, `.ops-main`, `.ops-topbar`, `.ops-content`, `.ops-live`, `.ops-user`.

Contenuto: `.ops-page`, `.ops-page-head`, `.ops-title`, `.ops-subtitle`, `.ops-actions`, `.ops-card`, `.ops-card-head`, `.ops-grid`, `.ops-grid-2`, `.ops-grid-3`, `.ops-kpi`, `.ops-kpi-value`, `.ops-kpi-label`, `.ops-badge` + `.is-ok|.is-warn|.is-danger|.is-muted`, `.ops-btn` + `.ops-btn-primary|.ops-btn-danger|.ops-btn-ghost`, `.ops-input`, `.ops-select`, `.ops-textarea`, `.ops-field`, `.ops-label`, `.ops-help`, `.ops-table-wrap`, `.ops-table`, `.ops-empty`, `.ops-error`, `.ops-loading`, `.ops-tabs`, `.ops-tab`, `.ops-timeline`, `.ops-timeline-item`, `.ops-split`, `.ops-list`, `.ops-list-item`, `.ops-modal-backdrop`, `.ops-modal`.

Dominio (usare con moderazione): `.ops-alert`, `.ops-filters`, `.ops-mini-map`, `.ops-drone-card`, `.ops-battery`, `.ops-planner`, `.ops-planner-map`, `.ops-waypoint`, `.ops-report`, `.ops-print-only`.

## 5. Convenzioni

- Backend CommonJS (`require/module.exports`), controller async con `try/catch` e `next(error)`.
- Non aggiungere dipendenze npm per questa fase.
- Non modificare `package.json`, `src/app.js`, `src/models/index.js`, `frontend/src/App.jsx`, `frontend/src/main.jsx`, `frontend/src/index.css`, `frontend/src/pages/Dashboard.jsx`.
- Non committare, non pushare, non toccare file fuori dalla propria ownership.
- UTF-8; UI in italiano; date con `toLocaleString('it-IT')`.
- Test backend con Jest + Supertest; DB SQLite `:memory:`.
- Eseguire i propri test: `npx jest tests/<file>.test.js --forceExit`. Non lanciare l'intera suite se altri agenti stanno scrivendo.
- Build frontend: `npm run build` può fallire per file di altri agenti ancora assenti; verificare il proprio file con esbuild se necessario.
- Riportare: file creati/modificati, test eseguiti, dubbi, snippet di wiring per `src/app.js` / `src/models/index.js`.

## 6. Definition of Done

- API: endpoint implementati, validazione, auth/RBAC, test dedicati verdi.
- UI: pagina raggiungibile, loading/error/empty, ruoli rispettati, responsive, nessun crash su dati mancanti.
- Integrazione: `npm test` verde, `npm run build` verde, E2E browser su `/ops`.
- Audit: azioni operative registrate (integrazione orchestratore).
