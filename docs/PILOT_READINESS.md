# Pilot readiness — matrice onesta

> **Snapshot:** 2026-11-30. Questo documento descrive ciò che è dimostrabile nel
> repository **oggi**, non ciò che sarebbe utile avere. Il worktree è in
> evoluzione (PostgreSQL/Docker/migrazioni, auth cookie, osservabilità): se un
> file citato non è nel commit in uso, lo stato va abbassato, non alzato.
>
> **Giudizio sintetico:** demo tecnica convincente; **pilota operativo non
> pronto**; produzione mission-critical non discutibile. I P0 di backup e
> runbook sono stati migliorati e verificati per SQLite, ma non compensano
> hardware reale, validazione sul campo, DPA, pen test e staging.
>
> **Verifica di questa sessione:** suite backend completa `npm test` → **31
> suite, 220/220 verdi**; build frontend Vite → **136 moduli**; E2E Playwright
> `npx playwright test` → **8/8 verdi**; `tests/backup.test.js` → 6/6 e backup
> reale su copia del DB con `integrity_check=ok`. La CI cloud non è stata
> eseguita: i job sono configurati ma l'evidenza verde è locale.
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
| Gestione dei fallimenti (rete, drone, dato errato) | `in corso` | Watchdog offline, degraded mode MQTT e runbook (`docs/RUNBOOK.md` §9–10); manca validazione sul campo e command timeout/retry | SRE + Field Ops |
| Runbook operativi, formazione, limiti d'uso scritti | `in corso` | `docs/RUNBOOK.md` creato e backup verificato; nessuna formazione erogata, nessuna revisione con brigata | SRE + Field Ops |
| Modello di responsabilità, assicurazione, contratto con esclusione uso autonomo | `da fare` | Nessun contratto/assicurazione/DPA; README dice "supporto decisionale" ma non è un accordo legale | Legale + Product |
| Presentazione corretta come supporto decisionale | `fatto` | README e runbook lo dichiarano esplicitamente; il sistema non decide autonomamente | Product |

### Gap 2 — Hardware e video reali

| Requisito | Stato | Evidenza | Owner suggerito |
| --- | --- | --- | --- |
| Bridge DJI Cloud API o MAVLink/Pixhawk | `non fattibile senza hardware-cliente` | Nessun bridge; protocollo MQTT generico e drone virtuale (`scripts/virtualDrone.js`) | Hardware/Embedded + Backend |
| Video live RTSP → WebRTC nel browser | `non fattibile senza hardware-cliente` | Endpoint video placeholder; nessuna pipeline RTSP/WebRTC | Video/Backend + Frontend |
| Geofencing, no-fly zones, battery-aware routing | `da fare` | Nessuna implementazione; missioni solo waypoint | Backend/Drone |
| Failsafe, return-to-home, kill switch, verifica payload | `non fattibile senza hardware-cliente` | Comandi MQTT generici; nessun failsafe hardware certificato | Drone Ops + Hardware |
| Comandi con idempotenza, ACK, timeout, retry e audit | `in corso` | Handler ACK e audit log esistono; idempotenza/timeout/retry non implementati | Backend + Drone Ops |

### Gap 3 — Affidabilità in campo

| Requisito | Stato | Evidenza | Owner suggerito |
| --- | --- | --- | --- |
| Console offline-first/PWA con cache locale e sync | `da fare` | SPA React, nessun service worker/coda offline | Frontend |
| Riconciliazione conflitti e coda messaggi | `da fare` | Nessuna implementazione | Frontend + Backend |
| Riconnessione Socket.io robusta e stato degraded esplicito | `in corso` | JWT handshake e indicatore live; riconnessione di base, nessuna strategia di coda/replay | Frontend + Backend |
| Comandi non duplicati e non persi | `da fare` | `202 Accepted` può avere `published:false`; nessuna idempotenza o outbox | Backend |
| Telemetria storica con retention e partizionamento | `da fare` | `drone_data` cresce senza job di retention/partizione | SRE + Backend |
| Test di carico, caos e failure injection | `da fare` | Nessuna suite load/chaos; solo test unitari/integrazione | SRE + QA |

### Gap 4 — Sicurezza e compliance

| Requisito | Stato | Evidenza | Owner suggerito |
| --- | --- | --- | --- |
| Refresh token in cookie HttpOnly | `fatto` | Backend: `src/utils/authCookie.js`, `tests/authCookie.test.js`, rotazione atomica + reuse-detection. Frontend migrato (`frontend/src/api.js`): access token in memoria, restore via cookie, CSRF su refresh/logout. Resta la verifica in staging con HTTPS reale | Backend + Frontend |
| Helmet, CSP, CORS allowlist, origin guard, CSRF, HTTPS obbligatorio | `fatto` | `src/middleware/security.js` + `httpsRedirect.js` + `csrf.js` montati in `src/app.js`; test: `security.test.js`, `httpHardening.test.js`, `csrf.test.js`, `httpsRedirect.test.js`. TLS/certificati restano infrastrutturali; pen test ancora da fare | Security + DevOps |
| MFA e SSO (OIDC/SAML) per enti pubblici | `da fare` | Nessuna implementazione | Security + Backend |
| Isolamento multi-tenant vero | `da fare` | RBAC a ruoli, ma dati/flotta condivisi; nessuna organizzazione/tenant | Backend + Product |
| Audit tamper-evident (hash chain/WORM) | `da fare` | `audit_logs` append-only applicativo, non crittograficamente concatenato | Backend + Security |
| Pen test, SBOM, scansione dipendenze, gestione segreti e rotazione chiavi | `da fare` | Nessun pen test/SBOM/scan in CI; rotazione `JWT_SECRET` documentata ma manuale | Security |
| GDPR, DPA, retention, data residency, backup cifrati | `da fare` | `docs/RUNBOOK.md` §5.4 raccomanda cifratura, ma non è automatizzata; DPA/policy assenti | DPO + Legale + SRE |
| Accessibilità AgID, qualificazione cloud ACN, conservazione a norma | `da fare` | Fuori perimetro del MVP; richiede percorso amministrativo | Legale + Product |

### Gap 5 — Deployment e operations

| Requisito | Stato | Evidenza | Owner suggerito |
| --- | --- | --- | --- |
| Dockerfile, docker-compose, IaC, staging/produzione separati | `in corso` | `Dockerfile`, `frontend/Dockerfile`, `docker-compose.yml`, `docs/DEPLOYMENT.md` presenti; stack non eseguito in questa sessione; staging/prod separati non esistono ancora | DevOps/Infra |
| Migrazioni database (non `sequelize.sync`) | `in corso` | `scripts/migrate.js`, `migrations/20261130000000-initial-schema.js`, `migrations/README.md`, `tests/migrations.test.js`; compose esegue `migrate up` al boot; `src/app.js` sincronizza solo in dev SQLite (`DB_SYNC` override) | Backend + DevOps |
| PostgreSQL/MySQL gestito, backup automatici, DR, RPO/RTO | `in corso` | Backup SQLite verificato; codice PostgreSQL presente ma non eseguito (pg_dump assente); schedulazione non attiva; DR non provato | SRE + DevOps |
| Redis adapter Socket.io, broker MQTT TLS/ACL | `da fare` | Socket.io singola istanza; `redis` in dipendenze ma non adapter; Mosquitto demo anonimo senza TLS (vedi compose) | Backend + SRE |
| Logging strutturato, metriche, tracing, alerting, Sentry | `in corso` | `docs/OBSERVABILITY.md`, `tests/observability.test.js`, request-id/redazione/rotazione e `/health/ready` montati; metriche/tracing/Sentry/alerting assenti | SRE |
| CD con rollback, smoke test, E2E in CI, lint/typecheck | `in corso` | `.github/workflows/ci.yml` include backend, build frontend e job E2E Playwright (8/8 in locale); deploy con rollback e lint/typecheck non configurati | DevOps + QA |
| Supporto e on-call | `da fare` | Nessun SLA, rotation o canale on-call; runbook fornisce solo la procedura | Product + SRE |
| Backup/restore SQLite verificabili | `fatto` | `scripts/backup.js`, `tests/backup.test.js` (6 verdi), drill su copia: 114.688 B → 15.631 B gzip, integrity ok; hash originale invariato | SRE |
| Backup/restore PostgreSQL verificabili | `in corso` | Codice `pg_dump` custom presente; `pg_dump`/`pg_restore` assenti dal PATH, restore non provato | SRE |

### Gap 6 — Livello commerciale e multi-tenant

| Requisito | Stato | Evidenza | Owner suggerito |
| --- | --- | --- | --- |
| Organizzazioni/tenant, inviti, ruoli personalizzabili | `da fare` | Un solo set di dati e ruoli fissi admin/operator/viewer | Backend + Product |
| Piani, quote, billing, console amministratore | `da fare` | Nessuna implementazione commerciale | Product + Backend |
| Onboarding, import dati, ambienti demo | `in corso` | Demo/seed e README; import dati e ambienti separati assenti | Product + SRE |
| SLA, supporto, documentazione, formazione | `in corso` | README/runbook/documenti tecnici; SLA, formazione e supporto operativo assenti | Product + SRE |
| Licenza e termini (Apache 2.0 fork/revendita) | `da fare` | `LICENSE` Apache 2.0; nessuna decisione di dual licensing/termini | Legale + Product |

### Gap 7 — Profondità di prodotto e UX

| Requisito | Stato | Evidenza | Owner suggerito |
| --- | --- | --- | --- |
| Mobile/tablet per uso in campo | `da fare` | UI web responsive, nessuna app mobile/tablet dedicata o test sul campo | Frontend/Mobile |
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
| 1. Docker compose + PostgreSQL + migrazioni | `in corso` | `docker-compose.yml`, Dockerfile, `docs/DEPLOYMENT.md`, migrations runner/schema iniziale e test presenti; stack non eseguito in questa sessione; sync solo in dev SQLite (`DB_SYNC=false` nel Compose) | DevOps + Backend |
| 2. Auth cookie HttpOnly, Helmet/CSP, CORS allowlist, HTTPS | `fatto` | Cookie HttpOnly + rotazione/reuse-detection, Helmet/CSP, CORS allowlist, origin guard, token CSRF double-submit e redirect HTTPS (`FORCE_HTTPS`) montati e testati; frontend aggiornato. Restano pen test e verifica in staging con TLS reale | Security + Frontend |
| 3. Logging/metriche/Sentry + backup automatici | `in corso` | Logging strutturato, `X-Request-Id`, redazione e `/health/ready` presenti con test dedicati; backup SQLite verificato in questa sessione; metriche/Sentry/alerting e schedulazione non attivi | SRE |
| 4. E2E in CI, lint, rimozione/fix TensorFlow | `in corso` | CI con job E2E Playwright (8/8 in locale); TensorFlow/training rimosso da codice e dipendenze; CI cloud e lint/typecheck non eseguiti/configurati | DevOps + QA |
| 5. Staging pubblico + demo script | `da fare` | Nessuno staging pubblico; demo in README, non uno script/ambiente isolato | DevOps + Product |
| 6. DPA, termini d'uso, limiti scritti | `da fare` | Limiti tecnici nel runbook/README; DPA, termini e contratto assenti | Legale + DPO |

## 3. Ciò che NON si può fare ora (da non dichiarare fatto)

| Attività | Perché non è possibile ora | Stato |
| --- | --- | --- |
| Pilota reale con una brigata | Serve un cliente, SOP, formazione, assicurazione, dati e hardware; non è un task di codice | `non fattibile senza hardware-cliente` |
| Hardware DJI/MAVLink reale | Nessun drone/Pixhawk/DJI Dock disponibile; il bridge non è implementato | `non fattibile senza hardware-cliente` |
| Video live RTSP → WebRTC | Nessuna sorgente RTSP/hardware e nessuna pipeline media nel repo | `non fattibile senza hardware-cliente` |
| Penetration test | Richiede società esterna, scope e staging; non si autocertifica; fuori perimetro P0 corrente | `da fare` |
| Certificazioni (ISO 27001, SOC 2, AgID/ACN, ecc.) | Richiedono audit, tempo e organizzazione, non solo codice | `da fare` |
| DPA, termini legali, assicurazione, modello di responsabilità | Richiedono legale/DPO/cliente e negoziazione | `da fare` |
| Staging pubblico | Richiede cloud, TLS, separazione dati, security review e budget; esporre ora sarebbe imprudente; deliberatamente non esposto | `da fare` |

Queste voci non vanno presentate come "pronte" in una demo commerciale. Se il
cliente chiede una data, va data come dipendenza esterna con owner e
accettazione, non come promessa implicita.

## 4. P0 backup/runbook: cosa è stato consegnato

| Elemento | Evidenza | Limite |
| --- | --- | --- |
| Backup SQLite consistente | `scripts/backup.js`; `VACUUM INTO` + `PRAGMA integrity_check` + gzip + riapertura del decompresso | Nessuna cifratura integrata; nessun PITR |
| Retention sicura | Solo file `backup-(sqlite\|postgres)-...`, solo dopo successo, `--retention-days 0` disabilita | Retention non monitorata da alerting |
| Dry-run | `--dry-run` non crea cartelle/file e mostra i candidati alla rimozione | Non verifica la raggiungibilità del DB |
| PostgreSQL | `pg_dump --format=custom` via spawn, header `PGDMP`, exit code 3 se manca `pg_dump` | Non eseguito in questo ambiente: `pg_dump` assente dal PATH |
| Test | `npx jest tests/backup.test.js --forceExit --runInBand` → **6/6 verdi** | Non è la suite completa (per scelta); nessun test con Postgres reale |
| Drill reale | Copia temporanea di `database.sqlite`: 114.688 B → gzip 15.631 B; restore integrity ok; `users=3`, `Areas=3`, `Drones=3`, `FireEvents=2`, `drone_data=294`; hash originale invariato | Il DB di sviluppo non è stato toccato |
| Runbook | `docs/RUNBOOK.md`: avvio, Docker, migrazioni, seed/reset, backup schedulato, restore SQLite/Postgres, rotazione JWT, MQTT degraded, watchdog, 429, disco/log, incident response, checklist | Comandi server/Docker/Postgres non testati in questa sessione per vincolo; revisione operativa con la brigata ancora da fare |

## 5. Criteri di accettazione per un pilota (non ancora soddisfatti)

Un pilota può dirsi pronto solo quando, con evidenza datata:

1. Un restore SQLite e uno PostgreSQL sono stati provati **su staging** da una
   persona diversa da chi ha scritto il backup, con RTO misurato.
2. `npm test` completo, E2E e lint sono verdi sulla CI del commit di pilota;
   esiste un deploy con rollback provato.
3. Auth hardened (cookie HttpOnly, HTTPS, CSRF, CORS stretto), segreti ruotati
   e penetration test chiuso senza critical/high aperti.
4. DPA, termini, limiti d'uso, assicurazione e SOP sono firmati; il personale è
   formato e ha eseguito un'esercitazione.
5. Hardware reale (DJI/MAVLink) e video live hanno superato i test di
   accettazione concordati; comandi con ACK/idempotenza/timeout e failsafe.
6. Esiste un presidio di supporto/on-call e un piano di comunicazione per gli
   incidenti; i backup sono cifrati, off-site e monitorati.

Nessuno di questi punti è completamente soddisfatto oggi. Il lavoro fatto su
backup/runbook riduce il rischio operativo, ma non cambia il verdetto: **la demo
è pronta, il pilota no**.
