# Pilot readiness — matrice onesta

> **Snapshot:** 2026-12-18. Questo documento descrive ciò che è dimostrabile nel
> repository **oggi**, non ciò che sarebbe utile avere. Il worktree è in
> evoluzione: se un file citato non è nel commit in uso, lo stato va abbassato,
> non alzato.
>
> **Giudizio sintetico:** demo tecnica convincente; **pilota operativo non
> pronto**; produzione mission-critical non discutibile. Il lavoro recente
> aggiunge metriche/retention, catena hash audit, fail-fast di produzione,
> PWA app-shell, policy supply-chain e deploy staging preparato, ma non
> compensa hardware reale, validazione sul campo, DPA, pen test e staging
> realmente eseguito.
>
> **Verifica di questa sessione (2026-12-18):** backend
> `npm test -- --runInBand --detectOpenHandles` → **51 suite, 520/520 verdi**;
> frontend `node --test tests/*.mjs` → **60/60 verdi**; build frontend Vite
> **2359 moduli** con verifica PWA (`sw.js` versionato, 19 file in precache,
> 3 icone); E2E Playwright Chrome → **16/16 verdi**; `npm run lint` pulito;
> `npm run audit:policy` → root OK (1 allowlist `tar`, scadenza 2027-03-31),
> frontend 0 vulnerabilità; `npm run sbom -- --quiet` → SBOM CycloneDX con
> **922 componenti**; `npm run drill:tls`, `npm run drill:devices` e
> `npm run drill:backup` → **OK**. Compose base/staging/staging-host validato
> con Docker Compose locale; script release/rollback coperti da
> `tests/stagingRelease.test.js`. **Non eseguiti:** CI cloud, deploy staging
> reale, restore PostgreSQL reale. L'evidenza verde è locale.
>
> **Legenda stato**
>
> | Stato | Significato |
> | --- | --- |
> | `fatto` | Implementato e verificato con evidenza riproducibile nel repo |
> | `in corso` | Codice/documento presente ma integrazione o verifica incompleta |
> | `da fare` | Non implementato, oppure solo pianificato |
> | `non fattibile senza hardware-cliente` | Richiede device, campo, cliente o accordo che oggi non esistono |

## 1. I sette gap di `cosamancaonestamente.md`

### Gap 1 — Validazione sul campo e responsabilità

| Requisito | Stato | Evidenza | Owner suggerito |
| --- | --- | --- | --- |
| Pilota reale con una brigata, SOP e criteri di accettazione | `non fattibile senza hardware-cliente` | Nessun cliente, SOP firmata o criterio di accettazione nel repo; solo demo | Product/Field Ops + cliente |
| Test di usabilità con operatori veri sotto stress | `da fare` | Nessun test sul campo; E2E Playwright verifica UI, non usabilità operativa | Product/UX + Field Ops |
| Gestione dei fallimenti (rete, drone, dato errato) | `in corso` | Watchdog offline, degraded mode MQTT, runbook §9–10; comandi con `commandId` stabile, dedupe, ACK, timeout/retry e outbox in memoria coperti da test; restano outbox non durevole/process-local e nessuna validazione sul campo o su hardware | SRE + Field Ops |
| Runbook operativi, formazione, limiti d'uso scritti | `in corso` | `docs/RUNBOOK.md` e drill TLS/dispositivi/backup verdi in locale; nessuna formazione erogata, nessuna revisione con brigata | SRE + Field Ops |
| Modello di responsabilità, assicurazione, contratto con esclusione uso autonomo | `da fare` | Nessun contratto/assicurazione/DPA; README e runbook dicono "supporto decisionale" ma non è un accordo legale | Legale + Product |
| Presentazione corretta come supporto decisionale | `fatto` | README, runbook e console lo dichiarano esplicitamente; il sistema non decide autonomamente | Product |

### Gap 2 — Hardware e video reali

| Requisito | Stato | Evidenza | Owner suggerito |
| --- | --- | --- | --- |
| Bridge DJI Cloud API o MAVLink/Pixhawk | `non fattibile senza hardware-cliente` | Nessun bridge; protocollo MQTT generico e drone virtuale (`scripts/virtualDrone.js`) | Hardware/Embedded + Backend |
| Video live RTSP → WebRTC nel browser | `non fattibile senza hardware-cliente` | `videoFeed` è `null` salvo `DRONE_VIDEO_FEED_URL_TEMPLATE` (solo `http/https` con `{id}`); nessuna pipeline RTSP/WebRTC | Video/Backend + Frontend |
| Geofencing, no-fly zones, battery-aware routing | `da fare` | Nessuna implementazione; missioni solo waypoint | Backend/Drone |
| Failsafe, return-to-home, kill switch, verifica payload | `non fattibile senza hardware-cliente` | Comandi MQTT generici; nessun failsafe hardware certificato | Drone Ops + Hardware |
| Comandi con idempotenza, ACK, timeout, retry e audit | `in corso` | Handler ACK/audit, `commandId` stabile, dedupe (default 10 min), timeout/retry con lo stesso ID, outbox in memoria (100) con flush dopo SUBACK, storico 1000 e metriche (test dedicati). Restano: persistenza solo in memoria (persa al riavvio), nessun lock multi-replica, `202` con `published:false` se il broker manca anche se il comando è accodato, nessuna validazione su drone reale | Backend + Drone Ops |

### Gap 3 — Affidabilità in campo

| Requisito | Stato | Evidenza | Owner suggerito |
| --- | --- | --- | --- |
| PWA installabile / app-shell offline | `fatto` | Manifest, icone, service worker versionato generato in build (`BUILD_ID`/precache, `verify-pwa-build.mjs`), registrazione solo in produzione/contesto sicuro, navigazione network-first con fallback `/index.html`, esclusioni API/auth/realtime/metrics, header/CSP nginx. Coperto da test frontend e build; resta app-shell-only | Frontend |
| Console offline-first con cache dati locale e sync | `da fare` | Nessuna cache di risposte API né coda offline di mutazioni; offline funziona solo l'app-shell | Frontend + Backend |
| Riconciliazione conflitti e coda messaggi | `da fare` | Nessuna implementazione | Frontend + Backend |
| Riconnessione Socket.io robusta e stato degraded esplicito | `in corso` | JWT handshake, WSS con riconnessione automatica coperta da `drill:tls`, indicatore live; nessuna strategia di replay/coda eventi | Frontend + Backend |
| Comandi non duplicati e non persi | `in corso` | `commandId` stabile, dedupe, ACK correlato, timeout/retry e outbox in memoria limitata a 100 con flush su SUBACK (test `iotCommandReliability.test.js`, `resilience.test.js`). Limiti: outbox process-local non durevole, scarta il comando più vecchio oltre il limite, nessuna garanzia tra riavvii/multi-replica | Backend |
| Telemetria storica con retention e partizionamento | `in corso` | Job retention (`TELEMETRY_RETENTION_*`, default attivo, 30 giorni per `drone_data` + refresh token scaduti, lotti 5000/100, intervallo 6 h), CLI `npm run retention -- --dry-run`, indice `drone_data.timestamp`, metriche e test. Mancano partitioning/archiviazione, PITR, lock multi-replica e alerting | SRE + Backend |
| Test di carico, caos e failure injection | `in corso` | `scripts/load-test.js` e `scripts/smoke-test.js` con soglie/percentili; `tests/resilience.test.js` copre 48 richieste concorrenti, degrado DB, fallimento rendering metriche, retention che sopravvive a errori, burst IoT/outbox e MQTT malformati. Mancano soak/chaos distribuiti e test su hardware reale | SRE + QA |

### Gap 4 — Sicurezza e compliance

| Requisito | Stato | Evidenza | Owner suggerito |
| --- | --- | --- | --- |
| Refresh token in cookie HttpOnly | `fatto` | Backend: `src/utils/authCookie.js`, `tests/authCookie.test.js`, rotazione atomica + reuse-detection. Frontend migrato (`frontend/src/api.js`): access token in memoria, restore via cookie, CSRF su refresh/logout. `drill:tls` verifica login, Secure/HttpOnly, CSRF, rotazione, logout e revoca; manca verifica su staging pubblico con TLS reale | Backend + Frontend |
| Helmet, CSP, CORS allowlist, origin guard, CSRF, HTTPS obbligatorio | `fatto` | `src/middleware/security.js` + `httpsRedirect.js` + `csrf.js` montati in `src/app.js`; test: `security.test.js`, `httpHardening.test.js`, `csrf.test.js`, `httpsRedirect.test.js`; Socket.io allineato alla allowlist; `drill:tls` OK. TLS/certificati restano infrastrutturali; pen test ancora da fare | Security + DevOps |
| Fail-fast configurazione di produzione | `fatto` | `src/config/productionConfig.js` + `tests/productionConfig.test.js`: rifiuta JWT <32/segnaposto, password DB segnaposto (`DATABASE_URL`/`DB_PASS`/`POSTGRES_PASSWORD`), `AUTH_COOKIE_SECURE=false`, `METRICS_TOKEN` <16; warning per SQLite e CORS HTTP/localhost. Template `.env.production.example`. Boot reale in staging con segreti veri non ancora eseguito | Backend + Security |
| Header/CSP frontend e PWA app-shell | `fatto` | `frontend/nginx.conf` + `frontend/nginx-security-headers.conf` (CSP, HSTS, XFO, nosniff, Referrer-Policy, Permissions-Policy, COOP), `/sw.js` no-cache con `Service-Worker-Allowed`, manifest MIME corretto; `verify-pwa-build.mjs`; test PWA. Restano `style-src 'unsafe-inline'`, `connect-src` ampio da restringere, header da replicare se non si usa nginx e verifica in staging | Frontend + Security |
| MFA e SSO (OIDC/SAML) per enti pubblici | `da fare` | Nessuna implementazione | Security + Backend |
| Isolamento multi-tenant vero | `da fare` | RBAC a ruoli, ma dati/flotta condivisi; nessuna organizzazione/tenant | Backend + Product |
| Audit tamper-evident (hash chain/WORM) | `in corso` | Catena SHA-256 `prevHash`/`entryHash`, migrazione con backfill, scritture serializzate in-process e transazionali, verifica admin `GET /api/audit/verify`, test (`auditLog.test.js`, `migrations.test.js`). Restano: WORM/ancoraggio esterno firmato, export SIEM, retention, verifica schedulata/alert, lock DB multi-replica; un admin del DB può riscrivere la catena o troncarne la coda; `record()` resta best-effort e non blocca l'operazione | Backend + Security |
| Pen test, SBOM, scansione dipendenze, gestione segreti e rotazione chiavi | `in corso` | Locale: `audit:policy` root OK con 1 allowlist (`tar`, high, 22 GHSA, scadenza 2027-03-31) e frontend 0; SBOM CycloneDX 922 componenti; `.github/dependabot.yml`; job CI `supply-chain` con Trivy eseguito in modalità report-only (non bloccante). Restano pen test indipendente, policy Trivy bloccante/revisione immagini, secret manager/KMS e rotazione con owner/data, esecuzione CI cloud | Security |
| GDPR, DPA, retention, data residency, backup cifrati | `in corso` | Retention telemetria/refresh token implementata (30 giorni default, configurabile) e `drill:backup` verifica backup cifrato GPG/ripristino/alert simulati su SQLite sintetico. Restano DPA/policy, data residency, pianificazione off-site reale con monitoraggio e alerting | DPO + Legale + SRE |
| Accessibilità AgID, qualificazione cloud ACN, conservazione a norma | `da fare` | Fuori perimetro del MVP; richiede percorso amministrativo | Legale + Product |

### Gap 5 — Deployment e operations

| Requisito | Stato | Evidenza | Owner suggerito |
| --- | --- | --- | --- |
| Dockerfile, docker-compose, IaC, staging/produzione separati | `in corso` | `Dockerfile`, `frontend/Dockerfile`, `docker-compose.yml`, `docker/staging-host.yml` (override immagini con `!reset`, profilo `ui`), `.env.production.example`, `docs/DEPLOYMENT.md`. Compose base/staging/staging-host validati con Docker Compose locale; stack non eseguito in questa sessione; staging reale non deployato | DevOps/Infra |
| Migrazioni database (non `sequelize.sync`) | `in corso` | `scripts/migrate.js`, migrazione iniziale + `20261218000000-audit-chain.js` + `20261218000001-telemetry-retention-index.js`, `tests/migrations.test.js`; compose esegue `migrate up` al boot; `src/app.js` sincronizza solo in dev SQLite (`DB_SYNC` override). Non eseguite su PostgreSQL reale in questa sessione | Backend + DevOps |
| PostgreSQL/MySQL gestito, backup automatici, DR, RPO/RTO | `in corso` | Backup SQLite e offsite cifrato verificati con drill; codice PostgreSQL e `drill:restore` presenti ma non eseguiti in questa sessione (`pg_dump`/`pg_restore` non verificati qui); schedulazione/DR/RPO/RTO non provati | SRE + DevOps |
| Redis adapter Socket.io, broker MQTT TLS/ACL | `da fare` | Socket.io singola istanza; Mosquitto demo anonimo senza TLS (vedi compose); lo staging preparato non è stato eseguito | Backend + SRE |
| Logging strutturato, metriche, tracing, alerting, Sentry | `in corso` | `docs/OBSERVABILITY.md`, `tests/observability.test.js`, request-id/redazione/rotazione e `/health/ready`; `GET /metrics` Prometheus senza dipendenze (token opzionale, `no-store`) con metriche HTTP/runtime/retention/audit/IoT; retention job/CLI. Mancano tracing, Sentry, alerting, log shipper/dashboard, metriche DB/business e partizionamento | SRE |
| CD con rollback, smoke test, E2E in CI, lint/typecheck | `in corso` | CI a 4 job in `.github/workflows/ci.yml` (backend lint+Jest, frontend node test+build con verifica PWA, E2E `drill:tls`+Playwright, supply-chain audit/SBOM/Compose/build/Trivy report-only); Dependabot; workflow manuale `.github/workflows/deploy-staging.yml` con release/rollback e smoke/load testati in locale (finto docker). CI cloud e deploy reale non eseguiti; nessun typecheck TypeScript (solo ESLint JS/JSX) | DevOps + QA |
| Supporto e on-call | `da fare` | Nessun SLA, rotation o canale on-call; runbook fornisce solo la procedura | Product + SRE |
| Backup/restore SQLite verificabili | `fatto` | `scripts/backup.js`, `tests/backup.test.js` (6 verdi), drill su copia con `integrity_check=ok`; `npm run drill:backup` OK su SQLite sintetico (cifratura, ripristino, chiave errata, target assente/sostituito, errore GPG, avvisi simulati). Manca la configurazione reale di un volume off-site e la schedulazione monitorata | SRE |
| Backup/restore PostgreSQL verificabili | `in corso` | Codice `pg_dump`/`pg_restore` e `drill:restore` presenti; non eseguiti in questa sessione; restore reale non provato | SRE |

### Gap 6 — Livello commerciale e multi-tenant

| Requisito | Stato | Evidenza | Owner suggerito |
| --- | --- | --- | --- |
| Organizzazioni/tenant, inviti, ruoli personalizzabili | `da fare` | Un solo set di dati e ruoli fissi admin/operator/viewer | Backend + Product |
| Piani, quote, billing, console amministratore | `da fare` | Nessuna implementazione commerciale | Product + Backend |
| Onboarding, import dati, ambienti demo | `in corso` | Seed/demo, README, smoke/load e template env; import dati e ambienti separati assenti | Product + SRE |
| SLA, supporto, documentazione, formazione | `in corso` | README/runbook/documenti tecnici; SLA, formazione e supporto operativo assenti | Product + SRE |
| Licenza e termini (Apache 2.0 fork/revendita) | `da fare` | `LICENSE` Apache 2.0; nessuna decisione di dual licensing/termini | Legale + Product |

### Gap 7 — Profondità di prodotto e UX

| Requisito | Stato | Evidenza | Owner suggerito |
| --- | --- | --- | --- |
| Mobile/tablet per uso in campo | `in corso` | UI responsive, E2E mobile e PWA installabile/app-shell offline; nessuna app mobile dedicata, nessun dato offline e nessun test sul campo | Frontend/Mobile |
| Notifiche push/email/SMS/Telegram | `in corso` | `notificationService` email/MQTT di base; push/SMS/Telegram e preferenze assenti | Backend + Frontend |
| Passaggio di consegne tra turni | `in corso` | Checklist di handover nel runbook; nessuna funzione dedicata in console | Product + Frontend |
| Workflow incidente ricco e personalizzabile | `in corso` | Console `/ops` con incidenti, timeline, dispatch, report; personalizzazione per ente assente | Product + Frontend |
| Layer mappa (satellite, catasto, rischio idrogeologico) | `in corso` | Leaflet con layer di base; layer catastali/rischio non integrati | Frontend/GIS |
| Accessibilità WCAG, i18n, report brandizzabili | `da fare` | Nessuna certificazione WCAG/i18n; report incidente base | Frontend + Accessibility |
| Gestione errori, stati vuoti, undo, azioni massive | `in corso` | Diversi stati loading/error/empty nella console; undo/azioni massive non sistematici | Frontend |
| AI come assistente con citazioni, confidenza, log e approvazione umana | `in corso` | Briefing/spread opzionali via Gemini; mancano evaluation harness, citazioni, confidenza e approvazione tracciata | AI + Backend + Product |

## 2. Fase A — “Pilot-ready”

| Requisito Fase A | Stato | Evidenza | Owner suggerito |
| --- | --- | --- | --- |
| 1. Docker compose + PostgreSQL + migrazioni | `in corso` | Compose base/staging/staging-host validati localmente; migrazioni (iniziale, audit-chain, indice retention) testate; stack/PostgreSQL non eseguiti in questa sessione e restore PostgreSQL non verificato | DevOps + Backend |
| 2. Auth cookie HttpOnly, Helmet/CSP, CORS allowlist, HTTPS | `fatto` | Cookie HttpOnly + rotazione/reuse-detection, Helmet/CSP, CORS allowlist, origin guard, token CSRF double-submit, redirect HTTPS (`FORCE_HTTPS`) e fail-fast produzione montati/testati; header/CSP nginx frontend; `drill:tls` OK. Restano pen test, secret manager/rotazione e verifica in staging con TLS reale | Security + Frontend |
| 3. Logging/metriche/Sentry + backup automatici | `in corso` | Logging strutturato, `X-Request-Id`, redazione, `/health/ready`, `/metrics` Prometheus, retention job/CLI e backup SQLite/offsite verdi con drill; mancano Sentry, alerting, log shipper, schedulazione in produzione, restore PostgreSQL e partizionamento | SRE |
| 4. E2E in CI, lint, rimozione/fix TensorFlow | `in corso` | CI a 4 job con lint, Jest, node test, build+verifica PWA, `drill:tls` e Playwright; in locale lint pulito, 51/520 backend, 60/60 frontend, 16/16 E2E; TensorFlow rimosso. CI cloud non eseguita; nessun typecheck TS | DevOps + QA |
| 5. Staging pubblico + demo script | `in corso` | Workflow manuale `deploy-staging` + script release/rollback/smoke/load preparati e testati in locale; nessuno staging pubblico né deploy reale (servono host, credenziali, registry, DNS/TLS e budget) | DevOps + Product |
| 6. DPA, termini d'uso, limiti scritti | `da fare` | Limiti tecnici nel runbook/README; DPA, termini e contratto assenti | Legale + DPO |

## 3. Ciò che NON si può fare ora (da non dichiarare fatto)

| Attività | Perché non è possibile ora | Stato |
| --- | --- | --- |
| Pilota reale con una brigata | Serve un cliente, SOP, formazione, assicurazione, dati e hardware; non è un task di codice | `non fattibile senza hardware-cliente` |
| Hardware DJI/MAVLink reale | Nessun drone/Pixhawk/DJI Dock disponibile; il bridge non è implementato | `non fattibile senza hardware-cliente` |
| Video live RTSP → WebRTC | Nessuna sorgente RTSP/hardware e nessuna pipeline media nel repo | `non fattibile senza hardware-cliente` |
| Penetration test | Richiede società esterna, scope e staging; non si autocertifica | `da fare` |
| Certificazioni (ISO 27001, SOC 2, AgID/ACN, ecc.) | Richiedono audit, tempo e organizzazione, non solo codice | `da fare` |
| DPA, termini legali, assicurazione, modello di responsabilità | Richiedono legale/DPO/cliente e negoziazione | `da fare` |
| Staging pubblico reale | Workflow e script sono preparati e testati in locale, ma servono host, credenziali SSH/GHCR, DNS/TLS, security review e budget; nessun deploy è stato eseguito | `da fare` |
| Esecuzione CI cloud e deploy con rollback reale | Configurati ma non eseguiti: servono GitHub Actions, host staging e credenziali; l'evidenza disponibile è locale (incluso rollback con finto docker) | `da fare` |

Queste voci non vanno presentate come "pronte" in una demo commerciale. Se il
cliente chiede una data, va data come dipendenza esterna con owner e
accettazione, non come promessa implicita.

## 4. P0 backup/runbook: cosa è stato consegnato

| Elemento | Evidenza | Limite |
| --- | --- | --- |
| Backup SQLite consistente | `scripts/backup.js`; `VACUUM INTO` + `PRAGMA integrity_check` + gzip + riapertura del decompresso | Nessuna cifratura integrata nello script base; nessun PITR |
| Retention sicura backup | Solo file `backup-(sqlite\|postgres)-...`, solo dopo successo, `--retention-days 0` disabilita | Retention backup non monitorata da alerting |
| Dry-run | `--dry-run` non crea cartelle/file e mostra i candidati alla rimozione | Non verifica la raggiungibilità del DB |
| PostgreSQL | `pg_dump --format=custom` via spawn, header `PGDMP`, exit code 3 se manca `pg_dump` | Non eseguito in questa sessione: restore PostgreSQL non verificato |
| Backup offsite cifrato | `scripts/backup-offsite.js`; `npm run drill:backup` (2026-12-18) → OK: SQLite sintetico, cifratura, ripristino, chiave errata, target assente/sostituito, errore GPG, avvisi simulati | Volume remoto reale, scheduler e monitoraggio non configurati qui |
| Test backup | `tests/backup.test.js` → 6/6 verdi (suite completa 51/520) | Nessun test con PostgreSQL reale |
| Runbook | `docs/RUNBOOK.md`: avvio, Docker, migrazioni, seed/reset, backup schedulato, restore SQLite/Postgres, rotazione JWT, MQTT degraded, watchdog, 429, disco/log, incident response, checklist | Comandi server/Docker/Postgres non tutti eseguiti in questa sessione; revisione operativa con la brigata ancora da fare |
| Verifiche isolate | `drill:tls` OK (TLS/HSTS/308, cookie/CSRF/rotazione, WSS+JWT, logout/revoca); `drill:devices` OK (MQTT→drone→storico→Socket.IO e riconnessione sensore); `drill:backup` OK | Sono prove locali/sintetiche, non validazione su staging o hardware reale |

## 5. Criteri di accettazione per un pilota (non ancora soddisfatti)

Un pilota può dirsi pronto solo quando, con evidenza datata:

1. Un restore SQLite e uno PostgreSQL sono stati provati **su staging** da una
   persona diversa da chi ha scritto il backup, con RTO misurato.
2. `npm test` completo, test frontend, build, lint, E2E e job supply-chain sono
   verdi sulla CI del commit di pilota; esiste un deploy staging reale con
   rollback provato.
3. Auth hardened (cookie HttpOnly, HTTPS, CSRF, CORS stretto), fail-fast di
   produzione attivo con segreti reali, segreti ruotati e penetration test
   chiuso senza critical/high aperti.
4. DPA, termini, limiti d'uso, assicurazione e SOP sono firmati; il personale è
   formato e ha eseguito un'esercitazione.
5. Hardware reale (DJI/MAVLink) e video live hanno superato i test di
   accettazione concordati; comandi con ACK/idempotenza/timeout durevoli e
   failsafe.
6. Esiste un presidio di supporto/on-call e un piano di comunicazione per gli
   incidenti; i backup sono cifrati, off-site e monitorati.

Nessuno di questi punti è completamente soddisfatto oggi. Le modifiche recenti
riducono il rischio operativo e tecnico, ma non cambiano il verdetto: **la demo
è pronta, il pilota no**.
