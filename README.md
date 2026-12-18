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

Everything below is backed by an automated suite (`npm test`: **40 suites, 399 tests**), a production build, and **16 Playwright E2E tests** that exercise the real UI + API + SQLite stack.

- **Backend (Node/Express + Sequelize)**: JWT access tokens, revocable refresh tokens in **HttpOnly cookies** with atomic rotation and reuse-detection, RBAC (`admin`, `operator`, `viewer`), append-only audit log, brute-force rate limiting on auth plus an API limiter, and full CRUD for areas, sensors, drones, fire events, missions, incidents, weather and forest data. SQLite by default; **PostgreSQL** for production.
- **HTTP hardening**: Helmet/CSP, CORS allowlist, Origin guard for mutations, body-size limit, request-id correlation, structured access logs, `/health`, `/health/live`, `/health/ready`, graceful shutdown.
- **Google Earth Engine — live**: 5 endpoints serve real satellite imagery from a service account: forest-change detection (Hansen dataset), ERA5 temperature, RTMA wind, and supervised/unsupervised land-cover classification.
- **Fire → drone dispatch pipeline**: detecting a fire (`POST /api/fire-events/detect`, or automatically from a sensor reading over threshold) creates a `FireEvent` and dispatches the nearest *available* drone by real GPS distance. Releasing the extinguishing agent closes the loop.
- **Real-time (Socket.io, JWT-protected)**: dashboard updates for drone telemetry, fires, dispatches and resolutions. Socket.io uses the same CORS allowlist as HTTP.
- **[Device connections](docs/DEVICE_CONNECTIONS.md)**: open Risorse → Connessioni for simulated drone and sensor readings. Run `npm run drill:devices` for an isolated MQTT round trip. BLE, USB serial and read-only MAVLink adapters are hardware-untested and disabled by default.
- **IoT / MQTT gateway**: hardware-agnostic devices (`drones/{id}/{telemetry,status,ack,commands}`, `sensors/{id}/telemetry`); the gateway degrades gracefully without a broker.
- **Connection health**: RSSI/link-quality/latency tracking, an offline watchdog, and weak-signal alerts.
- **A virtual drone (SITL)**: `scripts/virtualDrone.js` speaks the same MQTT protocol a physical drone will — simulated flight, GPS waypoints, battery drain, return-to-home and link physics.
- **Frontend (React + Vite)**: login-gated dashboard with a live Leaflet map, Earth Engine panel and real-time indicator. The access token lives **in memory only**; the session is restored from the HttpOnly refresh cookie.
- **Operations console (`/ops`)**: Situazione (KPIs/alerts), Incidenti (list, detail, timeline, dispatch, printable report), Flotta (CRUD, telemetry, commands, agent release), Missioni (list and map-based waypoint planner), Risorse (areas, sensors, users) and Report/Audit (admin-only audit log, incident reports, CSV export). Mutations are role-gated and audited.
- **AI incident briefing and fire-spread estimate**: Gemini-backed briefing (`POST /api/fire-events/:id/briefing`) and a wind-driven spread endpoint (`GET /api/fire-events/:id/spread`), degrading gracefully without an API key.
- **Operations tooling**: Dockerfile + Compose (PostgreSQL, Mosquitto, optional nginx frontend), forward-only migrations, backup CLI with SQLite integrity verification, and an operational runbook.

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

- Node.js **20.17+** (CI uses Node 20/22).
- Docker, **only** for the optional MQTT broker or the full Compose stack.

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
npm test       # 40 suites / 399 tests
npm start      # or `npm run dev` for auto-reload
```

`npm run seed` drops and recreates the application tables. It requires `ALLOW_SEED=1` in production and for any non-SQLite database, including one selected through `DATABASE_URL`. Check the target database before running it.

The server starts even without a reachable database or external API key — `/health` and the route surface stay up, and each integration degrades independently. In production set `DB_REQUIRED=true` so a missing database fails the boot instead of serving a broken API.

### Frontend

```bash
cd frontend
npm ci
npm run dev   # http://localhost:5173
```

Demo login (after `npm run seed`): `francesco` / `Password123!`. The operations console is at `http://localhost:5173/ops`.

| User | Role | Access |
|------|------|--------|
| `francesco` | `admin` | Everything, including users and audit log |
| `operatore1` | `operator` | Incidents, drones, missions, areas and sensors |
| `osservatore1` | `viewer` | Read-only console |

### Full IoT demo (backend + broker + virtual drone)

```bash
npm run broker                                              # Mosquitto via Docker, :1883
MQTT_BROKER_URL=mqtt://localhost:1883 npm start              # backend
MQTT_BROKER_URL=mqtt://localhost:1883 npm run drone:sim SKYDIO-01   # virtual drone
```

Then send it a mission (`POST /drones/:id/mission` with a JWT and a list of waypoints) and watch it fly, drain battery, and report signal strength live.

### Tests, build and backup

```bash
npm test
cd frontend && npm run build && npm run test:e2e
npm run backup -- --out backups --retention-days 7
```

## Docker & PostgreSQL

```powershell
Copy-Item .env.example .env
# Set JWT_SECRET and POSTGRES_PASSWORD, then:
docker compose config -q
docker compose up -d --build
curl http://localhost:3001/health/ready
```

The backend container runs `node scripts/migrate.js up` before starting; in production `sequelize.sync()` is skipped (`DB_SYNC=false`) and migrations are the source of truth. The frontend is optional: `docker compose --profile ui up -d --build`.

Full instructions: [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md), [`docs/RUNBOOK.md`](docs/RUNBOOK.md), [`migrations/README.md`](migrations/README.md).

## Limitations & Honest Status

- **Demo-ready, pilot-ready only after field validation.** The repo now has the P0 engineering pieces (Postgres/migrations, cookie auth, security headers, observability, backups, E2E), but a real pilot still needs hardware, a client, legal agreements, a pen test and staging. The full gap matrix is in [`docs/PILOT_READINESS.md`](docs/PILOT_READINESS.md).
- **No physical drone hardware is wired up.** MQTT, telemetry, dispatch and ACK handling are generic; the read-only MAVLink adapter has only been exercised with simulated frames. DJI Cloud API integration and hardware validation remain open. No geofencing/failsafe hardware integration.
- **Video feed is not live.** The endpoint returns a placeholder URL; RTSP-to-WebRTC is not implemented.
- **Fire lifecycle is intentionally simplified**: any successful extinguishing-agent release on an assigned drone closes the fire. It is not a fire-physics simulation.
- **Single-tenant.** RBAC exists, but there is no organization/tenant isolation, billing, SSO/MFA or admin console.
- **Availability is single-instance.** SQLite or one PostgreSQL instance, in-memory rate limiting and in-memory Socket.io (no Redis adapter); no HA/PITR.
- **Security checks.** Run `npm run drill:tls` and `npm run drill:staging` for local session and proxy checks. Run `npm audit` at the root and in `frontend/` for current dependency findings. The backend still has transitive advisories, including `tar` via SQLite. Public TLS configuration and independent security review remain open.
- **Recovery.** `npm run drill:restore -- --encrypted` exercises PostgreSQL recovery and rollback using synthetic data and a local GPG archive. Actual off-site storage and alerts require [separate configuration and testing](docs/BACKUP_OFFSITE.md).
- **TensorFlow was removed.** The previous "AI model" trained on random data at every boot and was deleted along with `@tensorflow/tfjs-node`; the AI surface is Gemini-based and optional.

## Pilot Readiness

- [`docs/PILOT_READINESS.md`](docs/PILOT_READINESS.md) — honest matrix of the seven gaps and Phase A, with evidence and owners.
- [`docs/RUNBOOK.md`](docs/RUNBOOK.md) — start/stop, migrations, backup/restore drills, JWT rotation, MQTT degraded mode, 429, disk/log incidents, incident response, handover checklists.
- [`docs/DEPLOYMENT.md`](docs/DEPLOYMENT.md) — dev SQLite, PostgreSQL, Docker Compose, reverse proxy/TLS, pre-deploy checklist.
- [`docs/SECURITY.md`](docs/SECURITY.md) — headers, CORS, origin guard, HTTPS redirect, cookie refresh, CSRF double-submit.
- [`docs/OBSERVABILITY.md`](docs/OBSERVABILITY.md) — request id, structured logs, health probes.
- [`docs/CI.md`](docs/CI.md) — backend/frontend/E2E pipeline.

## Roadmap

1. **Physical drone hardware** — choose DJI Cloud API (MQTT-native, DJI Dock) or MAVLink (Pixhawk/PX4 + companion-computer bridge); wire real telemetry/commands, ACK/idempotency/timeouts and failsafe.
2. **Pilot hardening** — HTTPS everywhere, CSRF token, staging environment, pen test, secret rotation, dependency upgrades, PostgreSQL restore drill, encrypted off-site backups.
3. **Field depth** — offline-first/PWA console, live RTSP→WebRTC video, geofences/no-fly zones, battery-aware routing, load/chaos tests.
4. **Product depth** — multi-tenancy, SSO/MFA, richer handover workflow, i18n/WCAG, branded reports, AI evaluation with citations and human approval.

## Contacts

150francescobulla@gmail.com — [demo video](https://youtu.be/lezQ6c0ONto)

## License

[Apache License 2.0](LICENSE)

### Acknowledgments

Thanks to [Google](https://about.google/) for Earth Engine and Gemini, and to firefighters everywhere for their work protecting our communities. Contributions, ideas, and collaboration are welcome.
