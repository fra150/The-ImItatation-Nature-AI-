# Osservabilità (P0 — pilot-ready)

Questo documento descrive l'osservabilità **minima e senza servizi esterni**
(niente Sentry, niente OpenTelemetry) disponibile nel backend:

- request id di correlazione per ogni richiesta HTTP;
- access log strutturato (una riga per risposta);
- logger Winston centralizzato con redazione dei segreti;
- health check di liveness e readiness con verifica DB/MQTT;
- file di log ruotati, con fallback su console.

La suite dedicata è `tests/observability.test.js`:

```powershell
npx jest tests/observability.test.js --forceExit --runInBand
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

## 7. Cosa manca (backlog observability)

Questo è il livello P0. Per un pilot più maturo:

1. **Metriche Prometheus** (`/metrics`): latenza HTTP per route/status,
   richieste in corso, error rate, durata query DB, riconnessioni MQTT,
   memoria/event loop lag. Oggi ci sono solo log e health snapshot.
2. **Tracing distribuito** (OpenTelemetry/OTLP): oggi la correlazione è solo
   `requestId`; manca un `traceId`/`spanId` e la propagazione verso MQTT o
   servizi esterni.
3. **Error tracking** (Sentry o equivalente): gli stack sono nei log, ma senza
   deduplica, grouping, release tracking e alert.
4. **Alerting**: nessuna notifica su `status=degraded`, error rate o log
   `error`. Serve un agente (Prometheus Alertmanager, CloudWatch, Loki ruler).
5. **Log aggregation/retention**: i file ruotano localmente per 30 giorni; in
   container il filesystem è effimero. Serve uno shipper centralizzato.
6. **Campionamento e costi**: oggi tutte le richieste sono loggate (tranne i
   probe); ad alto volume servirà sampling o log solo per errori/richieste lente.
7. **Redazione per contenuto**: la redazione è per chiave, non riconosce
   segreti dentro stringhe libere o URL. Va evitato il logging di payload grezzi.
8. **Metriche di business**: incendi rilevati, dispatch drone, comandi MQTT
   falliti — utili per la console operativa, non solo per l'infrastruttura.
