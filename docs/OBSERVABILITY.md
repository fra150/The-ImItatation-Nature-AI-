# Osservabilità (P0 — pilot-ready)

Questo documento descrive l'osservabilità **senza servizi esterni obbligatori**
(niente Sentry, niente OpenTelemetry) disponibile nel backend:

- request id di correlazione per ogni richiesta HTTP;
- access log strutturato (una riga per risposta);
- logger Winston centralizzato con redazione dei segreti;
- health check di liveness e readiness con verifica DB/MQTT;
- file di log ruotati, con fallback su console;
- metriche Prometheus in memoria esposte su `GET /metrics` (token opzionale);
- job di retention per telemetria `drone_data` e refresh token scaduti, con CLI;
- metriche e verifica della catena hash del registro di audit (dettagli in
  [`docs/SECURITY.md`](./SECURITY.md));
- script operativi `npm run smoke` e `npm run load` per verifiche post-deploy.

Le suite dedicate sono `tests/observability.test.js`, `tests/metrics.test.js`,
`tests/retention.test.js`, `tests/resilience.test.js`, `tests/smokeTest.test.js`
e `tests/loadTest.test.js`:

```powershell
npx jest tests/observability.test.js tests/metrics.test.js tests/retention.test.js `
  tests/resilience.test.js tests/smokeTest.test.js tests/loadTest.test.js `
  --forceExit --runInBand
```

---

## 1. Formato dei log

Il logger è `src/utils/logger.js` ed è retrocompatibile con entrambi gli stili
storici:

```js
const logger = require('../utils/logger');          // logger diretto
const { logger, loggerMqtt } = require('../utils/logger');
```

### Produzione (`NODE_ENV=production`)

Output **JSON, una riga per evento**, timestamp ISO 8601. È il formato da
inoltrare a un log shipper (Loki/CloudWatch/ELK) quando ci sarà.

```json
{
  "level": "info",
  "message": "GET /api/fires 200 12.4ms",
  "timestamp": "2026-11-30T21:43:39.927Z",
  "requestId": "0f8c2f0e-6b7a-4f4f-9f4c-6a4f6b6f2a11",
  "method": "GET",
  "path": "/api/fires",
  "status": 200,
  "durationMs": 12.4,
  "ip": "10.0.0.12",
  "userAgent": "Mozilla/5.0 ...",
  "userId": 42
}
```

### Development / test

Formato leggibile a riga singola, timestamp locale:

```text
2026-11-30 22:43:39.927 INFO GET /api/fires 200 12.4ms { requestId: '...', ... }
```

### Campi dell'access log

| Campo        | Tipo             | Note |
|--------------|------------------|------|
| `requestId`  | string \| null   | id di correlazione della richiesta |
| `method`     | string           | metodo HTTP |
| `path`       | string           | **senza query string** (troncato a 512 char) |
| `status`     | number           | status code della risposta |
| `durationMs` | number           | durata della risposta, in millisecondi |
| `ip`         | string \| null   | `req.ip` o remote address |
| `userAgent`  | string \| null   | header `User-Agent`, troncato |
| `userId`     | number \| string \| null | valorizzato da `auth` se presente |

La query string **non viene loggata**: può contenere token, email, coordinate
o altri dati sensibili. Se serve correlare una ricerca, si logghi un id
applicativo, non la query grezza.

Livello in base allo status:

- `< 400` → `info`
- `400–499` → `warn`
- `>= 500` → `error`

I probe (`/health`, `/health/live`, `/health/ready`, `/healthz`, `/livez`,
`/readyz`) sono esclusi di default (`skipHealth: true`) per non riempire i log
ogni pochi secondi.

---

## 2. Correlazione con `X-Request-Id`

Middleware: `src/middleware/requestContext.js`.

```js
const { requestId, accessLog } = require('./middleware/requestContext');
```

`requestId()`:

1. legge `X-Request-Id` in ingresso;
2. lo riusa **solo** se rispetta `^[A-Za-z0-9._-]{8,128}$`;
3. altrimenti genera `crypto.randomUUID()` (fallback `randomBytes(16)`);
4. imposta `req.id`, `req.requestId` e
   `req.log = logger.child({ requestId: req.id })`;
5. restituisce l'id al client nell'header di risposta `X-Request-Id`.

Tutti i log emessi con `req.log` ereditano automaticamente `requestId`, quindi
una richiesta HTTP e le sue righe applicative sono correlabili anche senza
passare l'id a mano:

```js
router.post('/fires', async (req, res) => {
  req.log.info('fire creation started');
  // ...
  req.log.error('fire creation failed', { error });
});
```

Se `logger.child` non è disponibile, `req.log` punta al logger base: il
middleware non lancia mai.

Se il frontend deve leggere l'header, va esposto via CORS:

```js
app.use(cors({ exposedHeaders: ['X-Request-Id'] }));
```

Dietro un reverse proxy, per avere l'IP reale nei log:

```js
app.set('trust proxy', 1); // solo se il proxy è fidato
```

---

## 3. Redazione dei segreti

La redazione è **ricorsiva** e avviene nel formato Winston, prima di qualunque
transport (console, file, child logger). Le chiavi sensibili diventano
`"[REDACTED]"`:

`authorization`, `cookie`, `password`, `token`, `refreshToken`, `secret`,
`apiKey` e varianti comuni (`access_token`, `refresh-token`, `set-cookie`,
`x-api-key`, `clientSecret`, `userPassword`, ...).

Esempio:

```js
logger.info('login', {
  user: { email: 'a@b.c', password: 'hunter2' },
  authorization: 'Bearer eyJ...',
  metadata: { safe: 'ok' },
});
```

```json
{
  "level": "info",
  "message": "login",
  "user": { "email": "a@b.c", "password": "[REDACTED]" },
  "authorization": "[REDACTED]",
  "metadata": { "safe": "ok" }
}
```

Regole pratiche:

- non loggare mai il body completo di login/refresh;
- non loggare header `Authorization`/`Cookie` (l'access log non li include);
- la redazione è per **chiave**, non per contenuto: una stringa tipo
  `"Bearer abc"` dentro un campo non sensibile non viene riconosciuta. Usare
  chiavi corrette o `logger.redactSensitive(payload)` prima di loggare.

Helper esportati (aggiuntivi, non sostituiscono l'API storica):

```js
const { redactSensitive, isSensitiveKey, REDACTED } = require('../utils/logger');
```

---

## 4. Variabili d'ambiente

| Variabile      | Default | Comportamento |
|----------------|---------|---------------|
| `LOG_LEVEL`    | `info`  | `error`, `warn`, `info`, `http`, `verbose`, `debug`, `silly` |
| `LOG_DIR`      | `logs`  | directory dei file; creata se manca (`recursive`) |
| `LOG_TO_FILES` | `true`  | `false`/`0`/`no`/`off` disabilita i file; **sempre disabilitati in `NODE_ENV=test`** |
| `LOG_SILENT`   | `false` | `true` silenzia completamente il logger (utile nei test) |

In produzione, oltre ai file, resta attivo il transport console (stdout):
serve come fallback se il disco/file non sono scrivibili e come sorgente
naturale per un container log collector.

File generati in `LOG_DIR`:

- `combined-YYYY-MM-DD.log` — da `LOG_LEVEL` in su;
- `error-YYYY-MM-DD.log` — solo `error`;
- rotazione giornaliera, `maxFiles: 30d`, archivi compressi.

Errori di scrittura/rotazione non fermano l'app: il logger emette l'errore su
console e continua. Se `LOG_DIR` non è creabile, si continua solo su console.

### Gestione errori di processo

- `unhandledRejection`: **solo log**, in tutti gli ambienti. In test non
  termina Jest; in produzione la decisione (restart, alert, drain) spetta al
  process manager / health probe.
- `uncaughtException`: log sempre; `process.exit(1)` **solo in produzione**
  (PM2/K8s/systemd riavvia). In dev/test il processo resta vivo per non uccidere
  la suite a metà.

---

## 5. Contratto health check

Servizio: `src/services/healthService.js`.

### `liveness()`

Non tocca DB o servizi esterni. Se il processo risponde, è vivo.

```json
{
  "status": "ok",
  "service": "the-imitatation-nature-ai",
  "version": "1.0.0",
  "timestamp": "2026-11-30T21:43:39.927Z",
  "uptime": 123.456,
  "pid": 4242
}
```

### `healthSnapshot({ sequelize, mqttClient, startedAt })`

Non lancia mai: ogni check cattura i propri errori.

```json
{
  "status": "ok",
  "service": "the-imitatation-nature-ai",
  "version": "1.0.0",
  "timestamp": "2026-11-30T21:43:39.927Z",
  "uptime": 123.456,
  "startedAt": "2026-11-30T21:41:36.000Z",
  "memory": {
    "rss": 73400320,
    "heapTotal": 28311552,
    "heapUsed": 19398656,
    "external": 1048576,
    "rssMb": 70,
    "heapTotalMb": 27,
    "heapUsedMb": 18.5
  },
  "checks": {
    "database": { "status": "ok", "latencyMs": 3.12 },
    "mqtt": { "status": "disabled" }
  },
  "database": { "status": "ok", "latencyMs": 3.12 },
  "mqtt": { "status": "disabled" }
}
```

- `checks` è la forma canonica; `database` e `mqtt` in cima sono alias comodi
  per console/test e contengono gli stessi oggetti.
- **DB**: `sequelize.query('SELECT 1')` con timeout di default **2 s**
  (`timeoutMs` opzionale per override, utile nei test).
  - ok: `{ status: 'ok', latencyMs }`
  - errore/timeout: `{ status: 'error', latencyMs, error }`
- **MQTT**: `null`/`undefined` → `disabled` (feature opzionale, non degrada);
  `client.connected === true` → `connected`; altrimenti `disconnected`.
- **Memoria**: byte (`rss`, `heapTotal`, `heapUsed`, `external`) e MB
  (`rssMb`, `heapTotalMb`, `heapUsedMb`).
- **Uptime**: secondi da `startedAt` se fornito, altrimenti
  `process.uptime()`; `startedAt` non valido viene ignorato.
- **Versione**: da `package.json`.

Status complessivo:

| DB      | MQTT                         | `status`   |
|---------|------------------------------|------------|
| `ok`    | `connected` / `disabled`     | `ok`       |
| `error` | qualsiasi                    | `degraded` |
| `ok`    | `disconnected`               | `degraded` |

Convenzione HTTP consigliata per `/health/ready`: **200** se `ok`, **503** se
`degraded`. `/health/live` risponde sempre **200** finché il processo è vivo
(il 503 di readiness non deve causare un restart loop).

---

## 6. Integrazione in `src/app.js` (fatta)

Il codice è montato in `src/app.js` nel seguente ordine (prima di
`express.json`, rate limiter e route). Qui sotto resta come riferimento del
contratto:

```js
const { requestId, accessLog } = require('./middleware/requestContext');
const { liveness, healthSnapshot } = require('./services/healthService');

// 1) request id il prima possibile: assegna req.id, req.log e header response.
app.use(requestId());

// 2) access log dopo il request id e prima delle route, così copre anche
//    404/429/errori. skipHealth evita lo spam dei probe.
app.use(accessLog({ skipHealth: true }));

// 3) gli endpoint health devono stare PRIMA del 404 handler e dell'error handler.
app.get('/health/live', async (_req, res) => {
  res.json(await liveness());
});

app.get('/health/ready', async (_req, res) => {
  const snapshot = await healthSnapshot({
    sequelize,
    mqttClient: app.locals.mqttClient || null, // impostato da initBackgroundServices()
    startedAt: app.locals.startedAt,           // opzionale
  });
  res.status(snapshot.status === 'ok' ? 200 : 503).json(snapshot);
});
```

Note operative:

- `app.locals.startedAt = new Date()` va impostato all'avvio (es. in
  `startServer`) se si vuole l'uptime dall'avvio del server; senza, si usa
  `process.uptime()`.
- L'endpoint esistente `/health` può restare com'è per compatibilità con
  Brainverse_AI; i nuovi probe usano `/health/live` e `/health/ready`.
- `requestId()` va **prima** di `express.json()`: così anche gli errori di body
  parsing hanno un id nei log.
- L'access log va **prima** del rate limiter per registrare anche i 429.
- L'`errorHandler` esistente logga ancora con il logger globale. Per correlare
  gli errori alla richiesta, può usare `req.log.error(...)` (modifica futura,
  file non toccato qui).

---

## 7. Metriche Prometheus (`/metrics`)

Implementazione senza dipendenze esterne:

- `src/services/metricsService.js` — registry in memoria di counter, gauge e
  istogrammi, serializzato nel formato testuale Prometheus `0.0.4`. Le metriche
  sono **per processo**: con più repliche ogni istanza espone le proprie e
  Prometheus deve scrapare ciascuna. Non c'è persistenza tra riavvii.
- `src/middleware/metrics.js` — `metricsMiddleware()` montato globalmente in
  `src/app.js` (prima delle route) e `metricsHandler()` montato su
  `GET /metrics` prima del 404 handler. La richiesta a `/metrics` è esclusa dal
  conteggio HTTP per non auto-incrementarsi.
- Il middleware registra metodo, route abbinata (`req.baseUrl + req.route.path`,
  oppure `unmatched` per 404/rotte non riconosciute) e status; usa `finish` e
  `close` con guardia per contare una sola volta. Le etichette sono limitate e
  a bassa cardinalità.
- `GET /metrics` risponde `200` con
  `Content-Type: text/plain; version=0.0.4; charset=utf-8` e
  `Cache-Control: no-store`. Se `METRICS_ENABLED=false` risponde `404` JSON.
  Se `METRICS_TOKEN` è impostata richiede `Authorization: Bearer <token>`
  oppure l'header `X-Metrics-Token` (confronto timing-safe) e altrimenti
  risponde `401` con `WWW-Authenticate: Bearer realm="metrics"`. Un errore di
  rendering risponde `500` senza far cadere il processo.
- In `NODE_ENV=production` il fail-fast (`src/config/productionConfig.js`)
  rifiuta una `METRICS_TOKEN` impostata ma più corta di 16 caratteri
  (`INVALID_PRODUCTION_CONFIG`).
- L'endpoint è pensato per la rete interna/VPN o dietro reverse proxy; non
  esporlo pubblicamente senza token. In staging `docker/staging.conf` inoltra
  `/metrics` al backend per lo smoke test.

Esempio di scrape autenticato:

```powershell
curl.exe -H "Authorization: Bearer $env:METRICS_TOKEN" http://localhost:3001/metrics
```

### Metriche esposte

| Nome | Tipo | Etichette / note |
| --- | --- | --- |
| `nature_http_requests_total` | counter | `method`, `route`, `status` |
| `nature_http_request_duration_seconds` | histogram | `method`, `route`; bucket di default `0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10` secondi; espone `_bucket`, `_sum`, `_count` |
| `nature_http_requests_in_flight` | gauge | richieste HTTP in corso, senza etichette |
| `nature_build_info` | gauge | `version` dal `package.json`, valore `1` |
| `nature_process_resident_memory_bytes` | gauge | RSS del processo |
| `nature_process_heap_total_bytes` | gauge | heap V8 totale |
| `nature_process_heap_used_bytes` | gauge | heap V8 usato |
| `nature_process_external_memory_bytes` | gauge | memoria esterna (buffer/addon) |
| `nature_process_start_time_seconds` | gauge | timestamp Unix di avvio del modulo metriche |
| `nature_process_uptime_seconds` | gauge | `process.uptime()` |
| `nature_retention_runs_total` | counter | `result`: `ok` / `error` |
| `nature_telemetry_retention_deleted_rows_total` | counter | righe `drone_data` eliminate (solo cicli reali, non dry-run) |
| `nature_telemetry_retention_last_success_timestamp_seconds` | gauge | timestamp Unix dell'ultimo purge telemetria non dry-run |
| `nature_refresh_tokens_pruned_total` | counter | refresh token scaduti eliminati (solo cicli reali) |
| `nature_audit_writes_total` | counter | `result`: `ok` / `error` |
| `nature_audit_chain_valid` | gauge | `1` / `0`, aggiornato da `verifyChain()` |
| `nature_audit_chain_entries` | gauge | righe con hash verificate correttamente |
| `nature_audit_chain_failures_total` | counter | `reason` (`missing_hash`, `incomplete_hash`, `previous_hash_mismatch`, `entry_hash_mismatch`, `unknown`) |
| `nature_iot_commands_total` | counter | `type`, `result` (`published`, `retried`, `queued`, `dropped`, `acked`, `timeout`, `failed`) |
| `nature_iot_command_acks_total` | counter | `type` |
| `nature_iot_command_retries_total` | counter | `type` |
| `nature_iot_command_deduped_total` | counter | `type` |
| `nature_iot_command_publish_errors_total` | counter | `type` |

Nota: `nature_audit_chain_valid`, `nature_audit_chain_entries` e
`nature_audit_chain_failures_total` vengono popolati quando viene eseguita la
verifica (`GET /api/audit/verify` o `auditService.verifyChain()`); non esiste
ancora una verifica schedulata.

## 8. Retention telemetria e refresh token

Servizio: `src/services/retentionService.js`.

- **Cosa elimina**: righe `drone_data` con `timestamp` più vecchio di
  `TELEMETRY_RETENTION_DAYS` giorni (default 30) e refresh token con
  `expiresAt` nel passato.
- **Modalità**: cancellazione a lotti tramite `SELECT id ... ORDER BY id ASC
  LIMIT batchSize` seguito da `DELETE ... WHERE id IN (...)`; default 5000 righe
  per lotto e massimo 100 lotti per ciclo (al più 500.000 righe per tabella per
  ciclo). Un ciclo oltre il limite riprende al tick successivo.
- **Job di background**: registrato da `startServer()` (non nei test, dove
  `app` viene importato senza avviare il server), timer `unref()` così non tiene
  vivo il processo, fermato dallo shutdown (`stopRetentionJob()`). Default:
  attivo, ogni 6 ore (`TELEMETRY_RETENTION_INTERVAL_MS=21600000`).
- **Errori**: un ciclo fallito incrementa
  `nature_retention_runs_total{result="error"}`, logga l'errore e il job
  continua al tick successivo (coperto da `tests/resilience.test.js`).
- **CLI una tantum** (cron/systemd timer):

```powershell
npm run retention -- --dry-run
npm run retention -- --days 30
npm run retention -- --help
```

  `--dry-run` conta le righe `wouldDelete` senza cancellare; `--days N` (1-3650)
  sovrascrive `TELEMETRY_RETENTION_DAYS` per quel ciclo; utile per cron. La CLI
  apre la connessione, esegue un ciclo, stampa il risultato JSON e chiude.

| Variabile | Default | Vincoli / comportamento |
| --- | --- | --- |
| `TELEMETRY_RETENTION_ENABLED` | `true` | `false` disabilita job e CLI |
| `TELEMETRY_RETENTION_DAYS` | `30` | intero 1-3650 |
| `TELEMETRY_RETENTION_INTERVAL_MS` | `21600000` (6 h) | 1000 ms - 7 giorni |
| `TELEMETRY_RETENTION_BATCH_SIZE` | `5000` | 1-50000 |
| `TELEMETRY_RETENTION_MAX_BATCHES` | `100` | 1-10000 |

La migrazione `migrations/20261218000001-telemetry-retention-index.js` aggiunge
l'indice `drone_data_timestamp` su `drone_data(timestamp)`. Limiti residui: non
ci sono partizionamento/archiviazione storica né PITR; il job è process-local
(con più repliche possono girare cicli concorrenti, anche se le delete per id
sono idempotenti) e non è monitorato da alerting. La retention dei backup è
separata (`scripts/backup.js` e [`docs/BACKUP_OFFSITE.md`](./BACKUP_OFFSITE.md)).

## 9. Catena audit: metriche e verifica

Il registro di audit è concatenato con SHA-256 (`prevHash`/`entryHash`); formato
e limiti sono in [`docs/SECURITY.md`](./SECURITY.md#integrità-del-registro-di-audit).

- `GET /api/audit/verify` (admin-only, montato su `/api/audit` con `auth` +
  `requireRole('admin')`) esegue `auditService.verifyChain()` e risponde con
  `{ valid, checked, legacyRows, headHash, brokenAtId, reason, algorithm:
  "sha256", checkedAt }`. La verifica legge a lotti (`batchSize` interno 500,
  massimo 2000) e si ferma alla prima riga sospetta.
- Le righe legacy senza hash sono ammesse solo prima dell'inizio della catena;
  un hash mancante dopo l'inizio, un `prevHash` errato o un contenuto alterato
  invalidano la verifica.
- Le scritture incrementano `nature_audit_writes_total{result="ok"|"error"}`;
  la verifica aggiorna `nature_audit_chain_valid`, `nature_audit_chain_entries`
  e, se invalida, `nature_audit_chain_failures_total{reason}`.

```powershell
curl.exe -H "Authorization: Bearer $token" http://localhost:3001/api/audit/verify
```

Limiti: nessuna verifica schedulata/alert, nessun ancoraggio WORM o esterno,
serializzazione delle scritture solo in-process (multi-replica da coprire con
lock DB). Dettagli in `docs/SECURITY.md`.

## 10. Verifiche operative post-deploy: smoke e load

Due script senza dipendenze esterne, utilizzabili in locale o da staging/CI.

### `npm run smoke` (`scripts/smoke-test.js`)

Verifica endpoint pubblici reali (frontend + API + PWA + metriche) con exit code
`0` se tutti i check passano, `1` se fallisce un check, `2` per errori di
argomenti/configurazione.

```powershell
npm run smoke -- --base-url https://staging.example.com `
  --api-url https://api.example.com `
  --http-url http://staging.example.com `
  --metrics-token $env:METRICS_TOKEN `
  --username $env:SMOKE_USER --password $env:SMOKE_PASS `
  --json
```

- Rifiuta URL `http://` salvo `--allow-http` (solo collaudo locale); per HTTPS
  richiede HSTS e header di sicurezza.
- Controlla `/health/live`, `/health/ready`, header API, shell SPA e fallback
  `/ops`, header/CSP della SPA, `manifest.webmanifest`, `sw.js` buildato
  (`BUILD_ID` esadecimale, `PRECACHE`, `Service-Worker-Allowed`, cache non
  lunga), icona PNG 192, `/metrics` (`200` o `401` se protetto, `no-store`).
- Opzionale: redirect `308` da `--http-url`; flusso auth completo
  (login → cookie HttpOnly → refresh senza/con CSRF → rotazione → logout →
  revoca) solo se `--username`/`--password` sono fornite (non registra utenti).
- Supporta `--ca-file`, `--insecure` (solo collaudo locale, avvisa su stderr),
  `--timeout-ms`, `--json`; variabili equivalenti `SMOKE_*` (vedi `--help`).

### `npm run load` (`scripts/load-test.js`)

Load test HTTP leggero con pool a concorrenza limitata, percentili e soglie
(`--max-error-rate` default `0.01`, `--max-p95-ms` default `2000`); exit code
`0` se le soglie sono rispettate, `1` se violate, `2` per input non valido.

```powershell
npm run load -- --url https://staging.example.com --path /health/ready `
  --requests 200 --concurrency 20 --max-error-rate 0.01 --max-p95-ms 2000
```

Stampa riepilogo con status, error rate, latenza min/p50/p90/p95/p99/max/media e
req/s; `--json` restituisce anche `thresholds`. È uno strumento di smoke/load
leggero, non un sostituto di test di carico/soak/chaos completi.

## 11. Cosa manca (backlog observability)

Questo è il livello attuale: metriche HTTP/runtime/retention/audit/IoT, log
strutturati, health, retention e verifica audit sono presenti e testati. Per un
pilot più maturo restano:

1. **Metriche applicative e DB**: durata query DB, riconnessioni MQTT, event
   loop lag, error rate aggregato per dashboard e metriche di business (incendi
   rilevati, dispatch drone, risoluzioni) oltre ai contatori IoT/audit già
   esposti. Oggi le metriche sono in memoria, per processo, senza persistenza.
2. **Tracing distribuito** (OpenTelemetry/OTLP): la correlazione è solo
   `requestId`; manca un `traceId`/`spanId` e la propagazione verso MQTT o
   servizi esterni.
3. **Error tracking** (Sentry o equivalente): gli stack sono nei log, ma senza
   deduplica, grouping, release tracking e alert.
4. **Alerting e dashboard**: nessuna notifica su `status=degraded`, error rate,
   retention fallita, catena audit invalida o log `error`. Servono scraping
   Prometheus, Alertmanager/CloudWatch/Loki ruler e dashboard. La verifica
   della catena audit non è schedulata.
5. **Log aggregation**: i file ruotano localmente per 30 giorni; in container il
   filesystem è effimero. Serve uno shipper centralizzato.
6. **Campionamento e costi**: oggi tutte le richieste sono loggate (tranne i
   probe); ad alto volume servirà sampling o log solo per errori/richieste lente.
7. **Redazione per contenuto**: la redazione è per chiave, non riconosce
   segreti dentro stringhe libere o URL. Va evitato il logging di payload grezzi.
8. **Retention storica**: il job elimina i dati oltre N giorni a lotti, ma non
   c'è partizionamento/archiviazione né un lock distribuito per più repliche.
9. **Metriche e verifica audit**: mancano ancoraggio WORM/esterno e una verifica
   periodica con allarme; la serializzazione è in-process.
