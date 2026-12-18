![The Imitatation Nature AI in Action](assets/fire_prevention.gif)

# The Imitatation Nature AI: Fire Protection for Our Forests

A future where forest fires are stopped in their tracks.

The Imitatation Nature AI (inspired by Alan Turing) is a wildfire-prevention system: satellite data, ground sensors, and a drone fleet talk to a single backend ("Bot Padre") that detects fires and dispatches the nearest available drone — in real time. It is a **decision-support demo**, not a certified safety-critical system: see [Limitations & Honest Status](#limitations--honest-status).

## Table of Contents

1. [The Problem](#the-problem-a-growing-global-threat)
2. [What Actually Works Today](#what-actually-works-today)
3. [Architecture](#architecture)
4. [Running It](#running-it)
5. [Docker & PostgreSQL](#docker--postgresql)
6. [Limitations & Honest Status](#limitations--honest-status)
7. [Pilot Readiness](#pilot-readiness)
8. [Roadmap](#roadmap)
9. [Contacts](#contacts)
10. [License](#license)

## The Problem: A Growing Global Threat

Forest fires cause irreparable environmental damage, endanger lives, and release massive amounts of CO2. Traditional response is reactive — it intervenes only after a fire is already visible. This project focuses on catching it earlier and coordinating the response.

## What Actually Works Today

Everything below is backed by automated suites (`npm test -- --runInBand --detectOpenHandles`: **51 suites, 520 tests**), **60 frontend `node:test` tests**, a production build with PWA verification, and **16 Playwright E2E tests** that exercise the real UI + API + SQLite stack. The green evidence is local: cloud CI is configured but has not been executed from this machine.

- **Backend (Node/Express + Sequelize)**: JWT access tokens, revocable refresh tokens in **HttpOnly cookies** with atomic rotation and reuse-detection, RBAC (`admin`, `operator`, `viewer`), hash-chained audit log with admin `GET /api/audit/verify`, brute-force rate limiting on auth plus an API limiter, and full CRUD for areas, sensors, drones, fire events, missions, incidents, weather and forest data. SQLite by default; **PostgreSQL** for production.
- **Production fail-fast config**: with `NODE_ENV=production` the backend refuses to boot with weak/placeholder `JWT_SECRET`, placeholder DB passwords, `AUTH_COOKIE_SECURE=false` or a too-short `METRICS_TOKEN` (`INVALID_PRODUCTION_CONFIG`). Start from [`.env.production.example`](.env.production.example).
- **HTTP hardening and observability**: Helmet/CSP, CORS allowlist (shared with Socket.io), Origin guard for mutations, body-size limit, request-id correlation, structured access logs, `/health`, `/health/live`, `/health/ready`, graceful shutdown. Dependency-free Prometheus metrics on `GET /metrics` (optional `METRICS_TOKEN`, `no-store`, `METRICS_ENABLED=false` → 404) cover HTTP, runtime, retention, audit and IoT; a retention job/CLI (`npm run retention`) prunes `drone_data` older than 30 days by default and expired refresh tokens.
- **Audit integrity**: each `audit_logs` row is chained with SHA-256 (`prevHash`/`entryHash`) in a serialized transactional write; migration backfills existing rows. Admins can verify the chain with `GET /api/audit/verify` (returns `valid`, `checked`, `legacyRows`, `headHash`, `brokenAtId`, `reason`). This is application-level tamper evidence, not WORM/external anchoring.
- **Google Earth Engine — live**: 5 endpoints serve real satellite imagery from a service account: forest-change detection (Hansen dataset), ERA5 temperature, RTMA wind, and supervised/unsupervised land-cover classification.
- **Fire → drone dispatch pipeline**: detecting a fire (`POST /api/fire-events/detect`, or automatically from a sensor reading over threshold) creates a `FireEvent` and dispatches the nearest *available* drone by real GPS distance. Releasing the extinguishing agent closes the loop.
- **Real-time (Socket.io, JWT-protected)**: dashboard updates for drone telemetry, fires, dispatches and resolutions. Socket.io uses the same CORS allowlist as HTTP.
- **[Device connections](docs/DEVICE_CONNECTIONS.md)**: open Risorse → Connessioni for simulated drone and sensor readings. Run `npm run drill:devices` for an isolated MQTT round trip. BLE, USB serial and read-only MAVLink adapters are hardware-untested and disabled by default.
- **IoT / MQTT gateway**: hardware-agnostic devices (`drones/{id}/{telemetry,status,ack,commands}`, `sensors/{id}/telemetry`); the gateway degrades gracefully without a broker. Commands carry a stable `commandId`, dedupe window (default 10 min), ACK correlation, timeout/retry with the same ID and a bounded in-memory outbox (100, flushed after SUBACK) plus 1000-entry history. The outbox/history are process-local and non-durable, not a replacement for hardware acknowledgement guarantees.
- **Connection health**: RSSI/link-quality/latency tracking, an offline watchdog, and weak-signal alerts.
- **A virtual drone (SITL)**: `scripts/virtualDrone.js` speaks the same MQTT protocol a physical drone will — simulated flight, GPS waypoints, battery drain, return-to-home and link physics.
- **Frontend (React + Vite)**: login-gated dashboard with a live Leaflet map, Earth Engine panel and real-time indicator. The access token lives **in memory only**; the session is restored from the HttpOnly refresh cookie. The production build is an installable **PWA app-shell** (manifest, icons, versioned service worker, offline `/index.html` fallback) with nginx CSP/security headers; it does **not** cache API data or queue offline mutations. Playwright E2E covers the responsive/mobile console.
- **Operations console (`/ops`)**: Situazione (KPIs/alerts), Incidenti (list, detail, timeline, dispatch, printable report), Flotta (CRUD, telemetry, commands, agent release), Missioni (list and map-based waypoint planner), Risorse (areas, sensors, users) and Report/Audit (admin-only audit log and chain verification, incident reports, CSV export). Mutations are role-gated and audited.
- **AI incident briefing and fire-spread estimate**: Gemini-backed briefing (`POST /api/fire-events/:id/briefing`) and a wind-driven spread endpoint (`GET /api/fire-events/:id/spread`), degrading gracefully without an API key.
- **Operations and supply-chain tooling**: Dockerfile + Compose (PostgreSQL, Mosquitto, optional nginx frontend), forward-only migrations (including audit chain and retention index), backup CLI with SQLite integrity verification and encrypted off-site drill, smoke/load scripts (`npm run smoke`, `npm run load`), audit policy (`npm run audit:policy` / `audit:policy:frontend`), CycloneDX SBOM (`npm run sbom`), Dependabot, a 4-job CI workflow and an operational runbook. A manual staging deploy workflow with release/rollback scripts is prepared and tested locally but **not executed** against a real host.

## Architecture

```
Physical/virtual drones & IoT sensors
        │  MQTT (telemetry / commands)
        ▼
   IoT Gateway  ──────────────►  Fire Workflow Service
        │                              │
        ▼                              ▼
   PostgreSQL/SQLite  ◄───────  Socket.io (real-time)
        │                              │
        ▼                              ▼
   REST API (Express, JWT)      React Dashboard (live map)
        ▲
        │
  Google Earth Engine / Gemini (external services)
```

## Running It

### Prerequisites

- Node.js **>=22.9.0** (declared in `package.json`; CI uses Node 22).
- Docker, **only** for the optional MQTT broker or the full Compose stack. The staging overrides use Compose `!reset` and require Docker Compose **>=2.24.4**.

### Setup

```bash
git clone https://github.com/fra150/The-ImItatation-Nature-AI-.git
cd The-ImItatation-Nature-AI-
npm ci

cp .env.example .env
# At minimum set JWT_SECRET. Everything else has a working default or degrades
# gracefully (SQLite, no Earth Engine, no Gemini, no MQTT).

# Destructive reset. Only use a disposable demo database.
npm run seed   # demo users, areas, sensors, drones and fire events
npm test -- --runInBand --detectOpenHandles   # 51 suites / 520 tests
npm start      # or `npm run dev` for auto-reload
```

`npm run seed` drops and recreates the application tables. It requires `ALLOW_SEED=1` in production and for any non-SQLite database, including one selected through `DATABASE_URL`. Check the target database before running it.

The server starts even without a reachable database or external API key — `/health` and the route surface stay up, and each integration degrades independently. In production set `DB_REQUIRED=true` so a missing database fails the boot instead of serving a broken API.

Staging/production must start from [`.env.production.example`](.env.production.example): its placeholders are intentionally rejected by the production fail-fast check until replaced with real secrets. On SQLite/HTTP-localhost setups production logs warnings; use PostgreSQL and HTTPS origins. `/metrics` is meant for an internal network or token-protected scraping (`METRICS_TOKEN`), and telemetry retention is controlled by `TELEMETRY_RETENTION_*`.

### Frontend

```bash
cd frontend
npm ci
npm run dev   # http://localhost:5173
```

`npm run build` creates the production bundle and runs `scripts/verify-pwa-build.mjs` (checks `dist/sw.js`, build ID, precache, icons and manifest). The service worker is registered only in production builds and serves only the app shell offline.

Demo login (after `npm run seed`): `francesco` / `Password123!`. The operations console is at `http://localhost:5173/ops`.

| User | Role | Access |
|------|------|--------|
| `francesco` | `admin` | Everything, including users, audit log and `/api/audit/verify` |
| `operatore1` | `operator` | Incidents, drones, missions, areas and sensors |
| `osservatore1` | `viewer` | Read-only console |

### Full IoT demo (backend + broker + virtual drone)

```bash
npm run broker                                              # Mosquitto via Docker, :1883
MQTT_BROKER_URL=mqtt://localhost:1883 npm start              # backend
MQTT_BROKER_URL=mqtt://localhost:1883 npm run drone:sim SKYDIO-01   # virtual drone
```

Then send it a mission (`POST /drones/:id/mission` with a JWT and a list of waypoints) and watch it fly, drain battery, and report signal strength live.

### Tests, build, supply chain and drills

```bash
npm run lint
npm test -- --runInBand --detectOpenHandles
cd frontend
node --test tests/*.mjs
npm run build
PW_CHANNEL=chrome npx playwright test   # or run without PW_CHANNEL using Chromium
cd ..
npm run audit:policy
npm run audit:policy:frontend
npm run sbom -- --quiet
npm run backup -- --out backups --retention-days 7
npm run retention -- --dry-run
npm run smoke -- --help
npm run load -- --help
npm run drill:tls
npm run drill:devices
npm run drill:backup
```

The smoke test refuses plain HTTP unless `--allow-http`; the load test enforces error-rate/p95 thresholds. See [`docs/CI.md`](docs/CI.md) for the four-job CI and supply-chain policy, and [`docs/OBSERVABILITY.md`](docs/OBSERVABILITY.md) for `/metrics`, retention and smoke/load details.

## Docker & PostgreSQL

```powershell
Copy-Item .env.production.example .env
# Replace JWT_SECRET and POSTGRES_PASSWORD with real secrets (placeholders fail in production).
# For local demo you may use .env.example instead.
docker compose config -q
docker compose up -d --build
curl http://localhost:3001/health/ready
```

In Compose `POSTGRES_PASSWORD` initializes PostgreSQL and is mapped to the backend's `DB_PASS`; the backend runs with `NODE_ENV=production` and refuses placeholder secrets. The backend container runs `node scripts/migrate.js up` before starting; in production `sequelize.sync()` is skipped (`DB_SYNC=false`) and migrations are the source of truth. The frontend is optional: `docker compose --profile ui up -d --build` (nginx serves the PWA with security headers/CSP). Keep `/metrics` internal or protect it with `METRICS_TOKEN`.

Full instructions: [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) (including §10 manual staging release, **prepared but not executed**), [`docs/CI.md`](docs/CI.md), [`docs/RUNBOOK.md`](docs/RUNBOOK.md), [`migrations/README.md`](migrations/README.md).

## Limitations & Honest Status

- **Demo-ready, pilot-ready only after field validation.** The repo now has the P0 engineering pieces (Postgres/migrations, cookie auth, security headers, observability/metrics/retention, audit hash chain, production fail-fast, app-shell PWA, backups, E2E, local supply-chain checks) and a prepared staging workflow, but a real pilot still needs hardware, a client, legal agreements, a pen test and an actual staging deploy. The full gap matrix is in [`docs/PILOT_READINESS.md`](docs/PILOT_READINESS.md).
- **No physical drone hardware is wired up.** MQTT, telemetry, dispatch and ACK handling are generic; the read-only MAVLink adapter has only been exercised with simulated frames. Command `commandId`/dedupe/ACK/timeout/retry/outbox are application-level and **in-memory/process-local** (lost on restart, no multi-replica lock), not validated against a physical drone. DJI Cloud API integration, geofencing and failsafe hardware remain open.
- **Video feed is not live.** `videoFeed` is `null` unless `DRONE_VIDEO_FEED_URL_TEMPLATE` is configured (http/https with `{id}`); RTSP-to-WebRTC is not implemented.
- **PWA is app-shell only.** Offline navigation serves the cached `/index.html` shell; there is no API data cache, offline mutation queue, auth offline flow or conflict synchronization.
- **Audit chain is application-level.** SHA-256 hash chaining and `GET /api/audit/verify` detect accidental/partial changes, but there is no WORM storage, signed external anchor or scheduled verification; a DB administrator can rewrite the chain or truncate the tail, and multi-replica serialization needs a DB lock. Audit writes remain best-effort and do not block the main operation.
- **Fire lifecycle is intentionally simplified**: any successful extinguishing-agent release on an assigned drone closes the fire. It is not a fire-physics simulation.
- **Single-tenant.** RBAC exists, but there is no organization/tenant isolation, billing, SSO/MFA or admin console.
- **Availability is single-instance.** SQLite or one PostgreSQL instance, in-memory rate limiting, in-memory Socket.io (no Redis adapter), process-local command outbox/history and metrics; no HA/PITR. The retention job has no partitioning or distributed lock.
- **Observability gaps.** Prometheus `/metrics`, structured logs, health probes and retention exist; tracing, Sentry/error tracking, alerting, dashboards and a central log shipper are still missing.
- **Security and supply chain.** Local checks pass: root `audit:policy` OK with one allowlisted high advisory (`tar`, 22 GHSA, transitive build tooling `node-gyp` via `sqlite3`, expires **2027-03-31**; `overrides.uuid` applied, no `tar@8` override), frontend 0 vulnerabilities, SBOM CycloneDX with 922 components. CI includes Trivy in **report-only** mode and Dependabot, but cloud CI has not run here, Trivy is not a blocking gate, there is no signed-image/provenance verification or secret scanning, and independent pen test/public TLS configuration remain open. Run `npm run drill:tls` for local HTTPS/session checks.
- **Recovery.** SQLite backup and encrypted off-site drill (`npm run drill:backup`) pass on synthetic data; PostgreSQL backup/restore code and `npm run drill:restore -- --encrypted` exist, but a real PostgreSQL restore was not verified in this session. Actual off-site storage, scheduling and alerts require [separate configuration and testing](docs/BACKUP_OFFSITE.md).
- **Staging deploy is prepared, not executed.** The manual `deploy-staging` workflow and release/rollback scripts are tested locally with a fake Docker; they require a real host, SSH/GHCR credentials, GitHub `staging` environment and a host `.env`. See [`docs/DEPLOYMENT.md` §10](docs/DEPLOYMENT.md#10-staging-release-automatica-preparata).
- **TensorFlow was removed.** The previous "AI model" trained on random data at every boot and was deleted along with `@tensorflow/tfjs-node`; the AI surface is Gemini-based and optional.

## Pilot Readiness

- [`docs/PILOT_READINESS.md`](docs/PILOT_READINESS.md) — honest matrix of the seven gaps and Phase A, with evidence and owners.
- [`docs/RUNBOOK.md`](docs/RUNBOOK.md) — start/stop, migrations, backup/restore drills, JWT rotation, MQTT degraded mode, 429, disk/log incidents, incident response, handover checklists.
- [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) — dev SQLite, PostgreSQL, Docker Compose, reverse proxy/TLS, pre-deploy checklist, staging release prepared (§10).
- [`docs/SECURITY.md`](docs/SECURITY.md) — headers, CORS, origin guard, HTTPS redirect, cookie refresh, CSRF double-submit, production fail-fast, frontend CSP/PWA, audit hash chain, supply chain.
- [`docs/OBSERVABILITY.md`](docs/OBSERVABILITY.md) — request id, structured logs, health probes, Prometheus `/metrics`, retention, audit verification, smoke/load.
- [`docs/CI.md`](docs/CI.md) — 4-job CI (backend, frontend, E2E, supply chain), audit policy, SBOM, Dependabot, Trivy report-only, manual staging deploy.
- [`docs/BACKUP_OFFSITE.md`](docs/BACKUP_OFFSITE.md) — encrypted off-site backup setup and drills.

## Roadmap

1. **Physical drone hardware** — choose DJI Cloud API (MQTT-native, DJI Dock) or MAVLink (Pixhawk/PX4 + companion-computer bridge); wire real telemetry/commands, validate ACK/idempotency/timeouts/outbox durability and failsafe on hardware.
2. **Pilot hardening** — real staging deploy with rollback evidence, cloud CI run, pen test, secret manager/rotation, PostgreSQL restore drill, encrypted off-site backups with monitoring, alerting/dashboards, tracing/error tracking.
3. **Field depth** — offline-first data cache/sync with conflict resolution (the app-shell PWA exists), live RTSP→WebRTC video, geofences/no-fly zones, battery-aware routing, soak/chaos/load tests.
4. **Product depth** — multi-tenancy, SSO/MFA, richer handover workflow, i18n/WCAG, branded reports, AI evaluation with citations and human approval.

## Contacts

150francescobulla@gmail.com — [demo video](https://youtu.be/lezQ6c0ONto)

## License

[Apache License 2.0](LICENSE)

### Acknowledgments

Thanks to [Google](https://about.google/) for Earth Engine and Gemini, and to firefighters everywhere for their work protecting our communities. Contributions, ideas, and collaboration are welcome.
