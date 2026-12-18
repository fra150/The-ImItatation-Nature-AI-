# Sicurezza HTTP: header, CORS, origin guard, HTTPS e CSRF

Questo documento descrive l'hardening HTTP implementato in
`src/middleware/security.js`, il redirect HTTPS (`src/middleware/httpsRedirect.js`),
il token CSRF double-submit (`src/middleware/csrf.js`) e il trasporto del
refresh token in cookie HttpOnly (`src/utils/authCookie.js`). Copre inoltre la
validazione fail-fast della configurazione di produzione
(`src/config/productionConfig.js`), header/CSP e PWA del frontend, l'integrità
del registro di audit e la supply chain (SBOM, audit policy, Dependabot).
L'autorizzazione (RBAC) resta nei middleware `auth`/`rbac`.

Stato: middleware e cookie montati in `src/app.js` e coperti da
`tests/security.test.js`, `tests/httpHardening.test.js`,
`tests/authCookie.test.js`, `tests/csrf.test.js` e
`tests/httpsRedirect.test.js`; fail-fast in `tests/productionConfig.test.js`;
catena audit in `tests/auditLog.test.js` e `tests/migrations.test.js`;
frontend PWA in `frontend/tests/pwa-*.test.mjs` e nella verifica di build
`frontend/scripts/verify-pwa-build.mjs`.

## Cosa è implementato

Il middleware `securityHeaders` usa Helmet 8 e applica a ogni risposta:

| Header | Valore / comportamento |
| --- | --- |
| `Content-Security-Policy` | `default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'` |
| `Cross-Origin-Resource-Policy` | `cross-origin` |
| `Referrer-Policy` | `no-referrer` |
| `X-Frame-Options` | `DENY` |
| `X-Content-Type-Options` | `nosniff` |
| `Strict-Transport-Security` | solo con `NODE_ENV=production` o `ENABLE_HSTS=true`: `max-age=15552000; includeSubDomains` (preload disabilitato) |
| `X-Powered-By` | rimosso |

Restano attivi anche gli altri default di Helmet non elencati sopra (per
esempio `X-DNS-Prefetch-Control: off`, `X-Download-Options: noopen`,
`X-Permitted-Cross-Domain-Policies: none`, `Cross-Origin-Opener-Policy:
same-origin`, `Origin-Agent-Cluster: ?1`, `X-XSS-Protection: 0`).

Note importanti:

- La CSP è intenzionalmente restrittiva perché l'API serve JSON, non HTML.
  `default-src 'none'` non blocca il frontend Vite, che è un'app separata e
  viene servita da un altro origin. Se in futuro l'API servirà HTML (Swagger
  UI, pagine statiche, upload visualizzati) la policy andrà rivista o limitata
  alle sole route JSON.
- `crossOriginResourcePolicy: cross-origin` è una scelta deliberata: consente
  al frontend e a eventuali widget di leggere risorse servite dall'API. Non è
  un controllo di riservatezza; l'accesso ai dati resta governato da CORS e
  autenticazione.
- HSTS viene emesso solo in produzione o forzato con `ENABLE_HSTS=true`. Su
  HTTP i browser lo ignorano; abilitarlo in sviluppo può causare redirect
  indesiderati a HTTPS su `localhost`.
- La rimozione di `X-Powered-By` evita di pubblicizzare il framework, ma non
  è una misura di sicurezza risolutiva (security by obscurity).

## CORS

`buildCorsOptions(env)` produce le opzioni per il pacchetto `cors`:

- **Allowlist**: legge `CORS_ORIGINS` (lista separata da virgole). Default:
  `http://localhost:5173,http://127.0.0.1:5173` (frontend Vite in sviluppo).
- **Richieste senza `Origin`**: permesse. Valgono per curl, health check,
  job server-to-server e client non-browser. In risposta non viene aggiunto
  `Access-Control-Allow-Origin`.
- **Origin in allowlist**: `Access-Control-Allow-Origin` riflette l'Origin
  esatto della richiesta; `Access-Control-Allow-Credentials: true`;
  `Vary: Origin`.
- **Origin non in allowlist**: nessun header ACAO. La richiesta GET può
  comunque raggiungere l'API (il browser ne bloccherà la lettura), mentre le
  mutazioni vengono fermate dall'origin guard.
- **Metodi**: `GET, HEAD, POST, PUT, PATCH, DELETE, OPTIONS`.
- **Header consentiti**: `Content-Type`, `Authorization`, `X-Request-Id`.
  Nuovi header custom vanno aggiunti in `CORS_ALLOWED_HEADERS`.
- **Preflight**: `Access-Control-Max-Age: 600` (10 minuti),
  `optionsSuccessStatus: 204`. Il preflight è gestito da `cors` e termina con
  204 senza raggiungere le route.
- **Confronto**: case-insensitive su scheme/host e tollerante a spazi e slash
  finale nella configurazione. Non sono supportati wildcard, regex o path:
  con `credentials: true` un `*` sarebbe comunque incompatibile.

CORS **non è un controllo di accesso lato server**: un client non-browser può
ignorarlo, omettere `Origin` o falsificarlo. Serve a impedire che una pagina
web di un altro origin legga le risposte o invii mutazioni con credenziali.

## Origin guard

`buildOriginGuard(env)` è un middleware difensivo aggiuntivo:

- Considera unsafe solo `POST`, `PUT`, `PATCH`, `DELETE`.
- Se la richiesta **non ha `Origin`**, passa (necessario per curl e
  integrazioni server-to-server).
- Se `Origin` è in allowlist, passa.
- Se `Origin` non è in allowlist, risponde
  `403 {"message":"Origin not allowed"}`.
- `GET`, `HEAD` e `OPTIONS` non vengono mai bloccati: i preflight CORS
  funzionano anche se il middleware viene montato prima di `cors`.

**Origin guard e CSRF**: l'access token resta un bearer in `Authorization`, non
un cookie, quindi non è allegato automaticamente dalle richieste cross-site.
L'unico endpoint autenticato dal cookie è `/auth/*` (refresh/logout), protetto
da più livelli: `SameSite=Lax` (default), path `/auth`, origin guard e
rotazione single-use. In aggiunta c'è ora un **token CSRF double-submit
esplicito** (vedi sezione dedicata): ogni mutazione che porta il cookie di
refresh deve inviare `X-CSRF-Token` identico al cookie `csrf_token`, altrimenti
`403 {"message":"Invalid CSRF token"}`.

## HTTPS obbligatorio

`buildHttpsRedirect()` (`src/middleware/httpsRedirect.js`) chiude il buco del
"cookie `Secure` su HTTP": con `FORCE_HTTPS=true` ogni richiesta non TLS
riceve un **308** verso `https://<host><path>?<query>` (308 preserva metodo e
body, a differenza di 301/302 per i POST). Note operative:

- il flag è **esplicito** (non automatico su `NODE_ENV=production`) per
  evitare redirect loop se il reverse proxy non è configurato;
- dietro proxy impostare `TRUST_PROXY` (1 o numero di hop) così `req.secure`
  riflette `X-Forwarded-Proto` solo se Express considera attendibile il proxy.
  Il proxy deve sovrascrivere l'header ricevuto dal client. Se si usa un
  numero di hop, impedire l'accesso diretto al backend e verificare che
  non esistano percorsi più brevi. Senza proxy fidato l'header è ignorato.
- i probe `/health`, `/health/live`, `/health/ready` **restano in HTTP** di
  default (Kubernetes/Compose li chiamano direttamente sul pod e un 308 li
  farebbe fallire); `HTTPS_REDIRECT_INCLUDE_HEALTH=true` li include;
- il 308 viene emesso **dopo** `securityHeaders`, quindi porta con sé HSTS e
  gli altri header di sicurezza;
- TLS, certificati e rinnovo restano responsabilità dell'infrastruttura: qui
  non c'è terminazione TLS.

## Token CSRF double-submit

`src/middleware/csrf.js`:

1. **Emissione** — `issueCsrfToken(res)` genera 32 byte casuali (64 hex) e li
   imposta nel cookie `csrf_token` (`HttpOnly: false`, `SameSite` allineato al
   cookie di refresh, `Secure` in produzione/`SameSite=None`, `Path=/`) e li
   restituisce nel body. Avviene a **login**, a **refresh** (rotazione) e su
   `GET /auth/csrf` (bootstrap quando il cookie è scaduto ma il refresh token
   è ancora valido).
2. **Validazione** — `buildCsrfGuard()` agisce solo su
   `POST/PUT/PATCH/DELETE` e solo quando la richiesta porta il cookie
   `refresh_token`. Richiede che `X-CSRF-Token` coincida col cookie
   `csrf_token` con confronto timing-safe (`crypto.timingSafeEqual`). Senza
   corrispondenza: `403`.
3. **Perché double-submit** — un sito terzo non può leggere il cookie (CORS) né
   impostare un header custom senza preflight consentito: la mutazione
   cross-site fallisce anche con `SameSite=None`.
4. **Cosa NON è protetto** — le richieste senza cookie di refresh (curl, job,
   client bearer-only) passano: non hanno credenziali ambientali da sfruttare.
   Le mutazioni API normali usano `Authorization: Bearer` e non sono
   CSRF-able by design. `POST /auth/login` e `POST /auth/register` sono esenti
   dal guard: non consumano il cookie di sessione e devono restare possibili
   con un cookie ancora presente (re-login, cambio account, client API). La
   login-CSRF residua è un rischio accettato e documentato.
5. **Frontend** — `frontend/src/api.js` legge `csrf_token` da `document.cookie`
   (stesso sito/porta diversa), lo allega su refresh/logout e, se manca, lo
   richiede una volta a `GET /auth/csrf` (single-flight). Il token non è un
   segreto di sessione: da solo non autentica nulla.
6. `X-CSRF-Token` è stato aggiunto a `CORS_ALLOWED_HEADERS`, altrimenti il
   preflight del browser bloccherebbe le richieste.

Limite residuo dichiarato: il token è leggibile da JavaScript della stessa
origine; un XSS attivo può leggere cookie e memoria e agire come l'utente. Il
CSRF protegge dalle richieste cross-site, non dall'XSS.

## Refresh token in cookie HttpOnly

- Al login/refresh il backend imposta `refresh_token` con `HttpOnly`, `Path=/auth`,
  `SameSite=Lax` (configurabile) e `Secure` in produzione o con
  `AUTH_COOKIE_SECURE=true`.
- Il body espone il refresh token solo se `AUTH_REFRESH_IN_BODY=true` (default
  per client legacy). Il frontend del repo usa il solo cookie: in deployment
  hardened impostare `AUTH_REFRESH_IN_BODY=false` (valore già nel template).
- Il frontend tiene l'access token **solo in memoria** e lo ripristina al boot
  con `POST /auth/refresh` (`credentials: 'include'`); nessun token finisce in
  `localStorage`.
- Ogni refresh token è monouso: la rotazione è atomica e il riuso di un token
  già ruotato revoca tutte le sessioni dell'utente (reuse-detection).
- Con frontend e API su **siti diversi** servono
  `AUTH_COOKIE_SAMESITE=none` + HTTPS + CORS con credenziali; con lo stesso
  sito il default `Lax` è la scelta più sicura.
- Resta valida la nota: CORS e cookie non sostituiscono un WAF, un token CSRF
  esplicito o un pen test.

## Configurazione fail-fast in produzione

`src/config/productionConfig.js` viene invocato da
`src/config/environment.js` **solo quando `NODE_ENV=production`** (in sviluppo e
test resta invariato). Se la configurazione non è valida l'avvio fallisce con
un errore `INVALID_PRODUCTION_CONFIG` (con `details`) invece di partire con
segreti deboli o segnaposto. Controlli bloccanti:

- `JWT_SECRET` obbligatorio, almeno 32 caratteri, non riconducibile a
  segnaposto (`change-me...`, `test-secret`, `dev-secret`, `e2e-secret`, ...).
- Con dialetto PostgreSQL/MySQL: `DATABASE_URL` valido con password non
  segnaposto, oppure `DB_PASS` obbligatoria e non segnaposto (`change-me...`,
  `password`, `postgres`, `imitation`, ...). Anche `POSTGRES_PASSWORD`, se
  impostata, non può essere un segnaposto (in Compose è mappata su `DB_PASS`
  del backend).
- `AUTH_COOKIE_SECURE=false` è rifiutato: il refresh cookie deve viaggiare solo
  su HTTPS in produzione.
- `METRICS_TOKEN`, se impostata, deve avere almeno 16 caratteri.

Warning non bloccanti (stampati su console all'avvio): `DB_DIALECT=sqlite` in
produzione e `CORS_ORIGINS` contenente origin HTTP/localhost. Il template di
riferimento è [`.env.production.example`](../.env.production.example), che
contiene apposta valori segnaposto: l'avvio fallisce finché non vengono
sostituiti con segreti reali.

La validazione copre solo la configurazione applicativa: non verifica
certificati TLS, storage segreti/KMS, permessi dei file né raggiungibilità del
DB (per quello impostare `DB_REQUIRED=true`, che fa fallire il boot se il DB non
risponde). La rotazione dei segreti resta un processo operativo manuale da
pianificare.

## Variabili d'ambiente

| Variabile | Default | Significato |
| --- | --- | --- |
| `CORS_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173` | Allowlist CORS e origin guard, separata da virgole. Esempio produzione: `https://app.example.com,https://admin.example.com`. |
| `ENABLE_HSTS` | non impostata | `true` forza HSTS anche fuori da `NODE_ENV=production`. Usare solo dietro HTTPS. |
| `NODE_ENV` | non impostata | `production` abilita HSTS automaticamente. |
| `FORCE_HTTPS` | `false` | `true` → 308 http→https su tutto tranne i probe `/health*`. Attivare in staging/prod con `TRUST_PROXY` corretto. |
| `HTTPS_REDIRECT_INCLUDE_HEALTH` | `false` | `true` → redirect anche `/health*` (solo se i probe seguono i redirect). |
| `CSRF_COOKIE_NAME` | `csrf_token` | Nome del cookie double-submit (leggibile da JS). |
| `CSRF_HEADER_NAME` | `X-CSRF-Token` | Header richiesto sulle mutazioni cookie-authenticated. |
| `METRICS_ENABLED` | `true` | `false` disabilita `/metrics` (404). |
| `METRICS_TOKEN` | non impostata | Se impostata (minimo 16 caratteri in produzione) `/metrics` richiede `Authorization: Bearer <token>` o `X-Metrics-Token`; tenere l'endpoint su rete interna/VPN. |

Queste variabili sono già presenti in `.env.example`:

```dotenv
# --- Sicurezza HTTP (CORS / HSTS) -----------------------------------------
# Origin browser autorizzati, separati da virgola. Nessun wildcard.
# Default in sviluppo: http://localhost:5173,http://127.0.0.1:5173
CORS_ORIGINS=http://localhost:5173,http://127.0.0.1:5173
# Forza HSTS fuori da NODE_ENV=production. Solo se il servizio è raggiungibile
# in HTTPS; su HTTP il browser ignora l'header.
ENABLE_HSTS=false
# Cookie refresh: in produzione HTTPS + AUTH_COOKIE_SECURE=true.
# AUTH_REFRESH_IN_BODY=false disabilita il token nel body (solo cookie).
```

Socket.io usa la stessa allowlist: `realtimeService.initRealtime` chiama
`buildCorsOptions()` (niente più default `'*'`). L'handshake JWT resta
obbligatorio e indipendente dal CORS.

## Header di sicurezza, CSP e PWA del frontend

Il container frontend (`frontend/nginx.conf` +
`frontend/nginx-security-headers.conf`, copiato nell'immagine come
`/etc/nginx/snippets/security-headers.conf`) serve la SPA con:

| Header | Valore |
| --- | --- |
| `X-Content-Type-Options` | `nosniff` |
| `X-Frame-Options` | `DENY` |
| `Referrer-Policy` | `strict-origin-when-cross-origin` |
| `Permissions-Policy` | `camera=(), microphone=(), geolocation=(), payment=()` |
| `Cross-Origin-Opener-Policy` | `same-origin` |
| `Strict-Transport-Security` | `max-age=15552000; includeSubDomains` (emesso dal container; in staging può essere terminato dal gateway) |
| `Content-Security-Policy` | `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob: https://tile.openstreetmap.org https://*.tile.openstreetmap.org https://earthengine.googleapis.com; font-src 'self' data:; connect-src 'self' https: wss: http://localhost:3001 http://127.0.0.1:3001 ws://localhost:3001 ws://127.0.0.1:3001; worker-src 'self'; manifest-src 'self'; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'` |

Note operative:

- Gli header sono ripetuti nei blocchi `location` che definiscono
  `add_header`, perché nginx non eredita gli header del server quando un blocco
  figlio aggiunge header propri.
- `/sw.js` è servito con `Cache-Control: no-cache, no-store, must-revalidate` e
  `Service-Worker-Allowed: /`; `/manifest.webmanifest` con MIME
  `application/manifest+json` e cache breve; `/assets/` con cache immutabile a
  1 anno; `/icons/` con cache 1 giorno; `/index.html` e il fallback SPA con
  `Cache-Control: no-cache`.
- `style-src` concede `'unsafe-inline'` per gli stili inline usati da
  React/Leaflet: la CSP non è quindi una garanzia contro XSS basato su stili
  inline, anche se `script-src 'self'` blocca script inline/esterni.
  `connect-src` consente `https:`/`wss:` e i default locali del compose: per
  produzione conviene restringerlo alle sole origini API (aggiornare sia
  `VITE_API_URL` sia la CSP).
- Un deployment che non usi il container `frontend` (es. altro reverse proxy)
  deve replicare header, CSP, MIME e cache policy: senza di essi il frontend
  perde le protezioni descritte.

### PWA: app-shell offline, non offline-first dei dati

- La build di produzione genera `frontend/dist/manifest.webmanifest`,
  `icons/*` e `dist/sw.js` con `BUILD_ID` versione e lista `PRECACHE` iniettati
  da Vite (`frontend/vite.config.js`). `frontend/scripts/verify-pwa-build.mjs`
  fallisce la build se il service worker o gli asset PWA non sono coerenti.
- La registrazione (`frontend/src/pwa/register.js`) avviene **solo** con
  `import.meta.env.PROD`, in contesto sicuro (HTTPS o localhost), con
  `updateViaCache: 'none'` e single-flight; ogni errore è assorbito. In
  sviluppo/E2E il service worker non viene registrato.
- Il service worker (`frontend/src/pwa/sw.js`) gestisce solo richieste `GET`
  same-origin e **esclude** `/api`, `/auth`, `/sensors`, `/drones`, `/gemini`,
  `/health`, `/socket.io`, `/metrics` e `/sw.js`; ignora richieste con
  `Authorization` o `Range`. Le richieste non-GET vanno direttamente alla rete.
- Navigazione: network-first con timeout 4 s; la risposta viene messa in cache
  solo se `ok`, same-origin (`basic`), non redirect e senza `no-store`; in caso
  di rete assente usa la shell `/index.html` già in cache. Asset shell
  (`/assets/`, `/icons/`, `/manifest.webmanifest`) in cache-first.
- `install` non chiama `skipWaiting()` (un tab aperto non deve ricevere chunk
  nuovi con un index vecchio); `activate` elimina le cache `nature-shell-*`
  vecchie. Non esistono cache di risposte API/auth né code offline di mutazioni
  o di sessione: **offline funziona solo l'app-shell, non i dati**.
- Il refresh token resta nel cookie HttpOnly e l'access token in memoria; il
  service worker non li intercetta né li memorizza. Limite residuo: la cache
  contiene solo asset pubblici, ma va protetta da eventuali XSS della stessa
  origine; su HTTP (senza TLS) il service worker non viene registrato.

## Integrità del registro di audit

Implementazione: `src/utils/auditChain.js`, `src/services/auditService.js`,
`src/models/auditLog.js`, migrazione
`migrations/20261218000000-audit-chain.js`, endpoint
`GET /api/audit/verify` (`src/routes/auditRoutes.js` +
`src/controllers/auditController.js`, montato in `src/app.js` sotto
`/api/audit` con `auth` + `requireRole('admin')`).

- Ogni riga di `audit_logs` ha `prevHash` ed `entryHash` (`STRING(64)`,
  nullable per compatibilità con righe legacy). `GENESIS_HASH` è composto da 64
  zeri. `entryHash` è lo SHA-256 esadecimale del JSON canonico (chiavi ordinate
  ricorsivamente) di `{ prevHash, actorId, actorUsername, actorRole, action,
  entity, entityId, detail, ip, userAgent }`, con normalizzazione dei tipi
  (interi, stringhe, `detail` JSON canonico). `createdAt` non entra nell'hash.
- `auditService.record()` resta **best-effort**: non lancia mai, logga un
  warning e incrementa `nature_audit_writes_total{result="error"}` se il DB
  fallisce; l'operazione principale prosegue. In caso di successo la scrittura
  avviene in una transazione (`writeTransaction`) e incrementa
  `nature_audit_writes_total{result="ok"}`.
- Le scritture sono serializzate **in-process** da una promise queue
  (`enqueueChainWrite`), poi leggono l'ultimo `entryHash` e creano la riga nella
  stessa transazione: record concorrenti nello stesso processo non creano fork
  (coperto da `tests/auditLog.test.js`).
- La migrazione aggiunge le colonne e calcola gli hash delle righe esistenti in
  ordine di `id` crescente, in transazione; le righe legacy senza hash restano
  possibili dove la migrazione non è ancora stata eseguita.
- `verifyChain()` percorre le righe in ordine di `id` a lotti: accetta righe
  legacy (`prevHash`/`entryHash` entrambi null) solo **prima** dell'inizio della
  catena; rifiuta hash mancante dopo l'inizio (`missing_hash`), hash incompleto
  (`incomplete_hash`), `prevHash` diverso dall'hash precedente
  (`previous_hash_mismatch`) o contenuto alterato (`entry_hash_mismatch`).
  Restituisce `{ valid, checked, legacyRows, headHash, brokenAtId, reason,
  algorithm: "sha256", checkedAt }` e aggiorna le metriche
  `nature_audit_chain_valid`, `nature_audit_chain_entries` e
  `nature_audit_chain_failures_total`.
- `GET /api/audit/verify` è accessibile solo agli admin; `GET /api/audit` resta
  la lettura paginata. I test coprono catena, concorrenza, alterazioni,
  cancellazioni intermedie, righe legacy ed endpoint.

Limiti dichiarati: la catena è una difesa **applicativa** contro modifiche
accidentali o parziali, non una garanzia WORM. Un amministratore del DB può
riscrivere l'intera catena, cancellare la coda (l'ultima riga non ha successori
che la referenzino) o alterare `entryHash`/`prevHash` e ricalcolare gli hash;
mancano ancoraggio esterno (export firmato, storage immutabile, SIEM), firma
HMAC con chiave esterna, retention/policy di conservazione, verifica schedulata
e alerting. La serializzazione è solo in-process: con più repliche/processi
serve un lock o vincolo a livello DB. Inoltre `record()` non blocca l'operazione
principale, quindi un errore DB può lasciare un buco di audit (visibile nei log
e nella metrica `result="error"`).

## Supply chain e dipendenze

- **Audit policy versionata** — `security/audit-policy.json` +
  `scripts/audit-policy.js`, eseguiti da `npm run audit:policy` (root) e
  `npm run audit:policy:frontend`. Confrontano `npm audit --omit=dev --json`
  con la allowlist e falliscono (fail-closed) su voci scadute, advisory non
  elencati, severità superiore a `maxSeverity`, metadati incoerenti o scope
  mancante.
  - Root: 1 pacchetto in allowlist, `tar` (`high`, 22 advisory GHSA elencati),
    dipendenza transitiva della toolchain `node-gyp` di `sqlite3@6.0.1`; non è
    usato a runtime dall'app. L'override `tar@8` richiede Node >=22 con API
    incompatibile con `node-gyp@12` usato da `sqlite3@6.0.1`, quindi non è
    applicato; scadenza allowlist **2027-03-31**, da rivalutare quando
    `sqlite3`/`node-gyp` supporteranno `tar@8` o si migrerà il driver SQLite.
    `overrides.uuid = ^11.1.1` è applicato; non usare `npm audit fix --force`.
  - Frontend: 0 pacchetti vulnerabili, allowlist vuota.
  - Limite: `npm audit --omit=dev` copre le dipendenze di produzione, non tutta
    la toolchain di sviluppo; la allowlist è temporanea e ha una scadenza.
- **SBOM CycloneDX 1.5** — `scripts/sbom.js` (`npm run sbom -- --quiet`) legge i
  lockfile root e frontend, produce componenti univoci per `name@version` con
  proprietà `nature:scope:<lockfile>`, `purl`, licenze, hash SRI/hex, URL
  risolti e serial UUID v5 deterministico. Genera `sbom.cdx.json` (gitignored;
  in CI è caricato come artifact). È un inventario dei lockfile, non
  un'attestazione di build/provenance firmata né una verifica runtime.
- **Dependabot** — `.github/dependabot.yml` (settimanale) copre npm root
  (gruppi produzione/sviluppo), npm frontend (gruppi produzione/sviluppo),
  GitHub Actions e Docker root/frontend.
- **CI `supply-chain`** — `.github/workflows/ci.yml` esegue audit policy
  root/frontend, SBOM, validazione Compose (base, staging, staging-host), build
  immagini backend/frontend e scansione Trivy delle immagini con
  `aquasecurity/trivy-action@0.28.0`, `format: table`, `exit-code: 0`,
  `ignore-unfixed: true`, `continue-on-error: true`. Gli output
  `trivy-backend.txt`/`trivy-frontend.txt` insieme a report audit e SBOM sono
  caricati come artifact `supply-chain-reports` (14 giorni) anche in caso di
  fallimento. Trivy è **report-only**: non blocca la pipeline finché non viene
  definita una policy sulle severità.
- Limiti: nessun pen test indipendente, nessuna firma/attestazione delle
  immagini, nessuna verifica di licenze automatica né secret scanning
  configurato; la CI cloud non è stata eseguita da questa macchina (evidenza
  locale). Dettagli in [`docs/CI.md`](./CI.md).

## Integrazione in `src/app.js` (fatta)

Ordine effettivo nel codice:

```js
app.use(requestId());
app.use(accessLog());
app.use(securityHeaders);
app.use(buildHttpsRedirect());     // 308 http→https se FORCE_HTTPS=true
app.use(cors(buildCorsOptions()));
app.use(buildOriginGuard());
app.use(express.json({ limit: process.env.JSON_BODY_LIMIT || '1mb' }));
app.use(cookieParser());
app.use(buildCsrfGuard());         // X-CSRF-Token su mutazioni cookie-auth
app.use(rateLimiter);
// ... route, 404 handler, error handler (ultimo)
```

Punti operativi:

- Un solo middleware CORS (quello con allowlist): non aggiungerne altri.
- Il body parser sta dopo l'origin guard, così una richiesta cross-origin non
  consentita viene rifiutata prima di parsare il body.
- `securityHeaders` è montato presto, quindi copre anche `/health`, `/` e le
  risposte 404/500.
- L'error handler a 4 argomenti resta l'ultimo middleware e logga con il
  request id, senza esporre lo stack al client.
- Se in futuro si serve HTML statico o Swagger dallo stesso processo,
  verificare la CSP e, se necessario, applicarla solo alle route API.

## Test

```powershell
npx jest tests/security.test.js tests/httpHardening.test.js `
  tests/authCookie.test.js tests/csrf.test.js tests/httpsRedirect.test.js `
  tests/productionConfig.test.js tests/auditLog.test.js tests/migrations.test.js `
  --forceExit --runInBand
cd frontend
node --test tests/pwa-assets.test.mjs tests/pwa-registration.test.mjs `
  tests/pwa-service-worker.test.mjs
npm run build   # esegue anche scripts/verify-pwa-build.mjs
```

I test backend costruiscono mini-app Express indipendenti da `src/app.js`
(nessun DB, nessun servizio in background) e verificano:

- header Helmet e CSP restrittiva;
- assenza di `X-Powered-By`;
- HSTS assente in test, presente con `ENABLE_HSTS=true` e con
  `NODE_ENV=production`;
- ACAO corretto per Origin consentita, assente per Origin non consentita;
- POST cross-origin consentito, POST cross-origin bloccato con 403, POST senza
  Origin permesso;
- preflight OPTIONS con 204 e header CORS (incluso `X-CSRF-Token`);
- normalizzazione dell'allowlist e opzioni CORS (`credentials`, metodi,
  `maxAge`, `optionsSuccessStatus`);
- 308 http→https, probe esclusi/inclusi, `X-Forwarded-Proto`;
- CSRF: emissione cookie/token, 403 senza token o con token errato, confronto
  timing-safe, esenzione login/register, montaggio reale in `src/app.js`;
- fail-fast produzione: JWT corto/segnaposto, DB senza password o segnaposto,
  `AUTH_COOKIE_SECURE=false`, `METRICS_TOKEN` corta, warning SQLite/CORS;
- audit: catena hash, scritture concorrenti senza fork, alterazioni/cancellazioni
  intermedie, righe legacy, endpoint `/api/audit/verify`;
- migrazioni: colonne hash, backfill, indice retention e rollback.

I test frontend verificano manifest/icone, registrazione solo in produzione e
comportamento del service worker (esclusioni, navigazione offline, cache);
la build di produzione verifica `dist/sw.js` con `BUILD_ID` e precache.

## Minacce coperte

| Minaccia | Copertura |
| --- | --- |
| MIME sniffing / esecuzione di contenuti con tipo errato | `X-Content-Type-Options: nosniff` |
| Clickjacking | `frame-ancestors 'none'` + `X-Frame-Options: DENY` |
| Leakage del Referer verso servizi esterni | `Referrer-Policy: no-referrer` |
| Downgrade a HTTP in produzione | HSTS (solo produzione o flag esplicita) |
| Information disclosure del framework | `X-Powered-By` rimosso |
| Lettura cross-origin non autorizzata da browser | CORS allowlist: nessun ACAO per origin non elencati |
| Mutazioni cross-origin da browser | Origin guard: 403 su POST/PUT/PATCH/DELETE con Origin non elencato |
| Abuso della cache dei preflight | `Access-Control-Max-Age: 600` |
| XSS in contenuti serviti come HTML dall'API | CSP `default-src 'none'` (difesa in profondità; l'API non rende HTML) |

## Rischi residui e priorità

### P0 — da chiudere prima di un pilot con utenti reali

1. **JWT in localStorage.** Già migrato: access token solo in memoria,
   refresh in cookie HttpOnly. Resta da fare un pen test su XSS/sessione e la
   verifica in staging con TLS reale.
2. **CSRF.** Coperto da token double-submit (`src/middleware/csrf.js`,
   `tests/csrf.test.js`) oltre a `SameSite`, origin guard e rotazione. Resta
   da verificare in staging con `SameSite=None` se frontend e API sono su siti
   diversi. Non sostituisce il pen test.
3. **Nessuna MFA/SSO.** Restano solo password (hash bcrypt) e JWT. Per
   admin/operator servono MFA (TOTP/WebAuthn) e, se il contesto lo richiede,
   SSO OIDC/SAML con gestione sessioni e revoca centralizzata.
4. **Pen test e threat model formali.** Non risultano nel repository. Prima
   del pilot: test indipendente su auth/sessioni, API REST, WebSocket, MQTT/
   IoT, upload file e isolamento dei dati; correzione e retest dei finding.
5. **Segreti e rotazione.** `.env` e `.env.production` sono gitignored e il
   template `.env.production.example` contiene segnaposto intenzionali; il
   fail-fast di produzione rifiuta JWT/DB/token/cookie deboli. Mancano però
   storage in secret manager/KMS, rotazione pianificata con owner e data,
   secret scanning e verifica reale del boot con segreti veri in staging.
   Verificare anche le chiavi Earth Engine in `secrets/` (già gitignorato).

### P1 — necessari per un pilot multi-utente serio

6. **Multi-tenancy e autorizzazione per riga.** Il RBAC attuale è globale
   (`admin`, `operator`, `viewer`) e non esiste un `tenant_id`: un operatore
   può mutare tutte le risorse dell'istanza. Aggiungere tenant, query scoped e
   test anti-IDOR; verificare che gli export CSV non mescolino tenant.
7. **Audit tamper-evident (in corso).** Catena hash SHA-256 `prevHash`/
   `entryHash`, backfill migrazione, serializzazione transazionale in-process e
   verifica admin `GET /api/audit/verify` sono implementati e testati. Restano
   WORM/ancoraggio esterno firmato, export SIEM, retention, verifica schedulata
   con alert e serializzazione DB per più repliche; un admin del DB può ancora
   riscrivere la catena o troncarne la coda; `record()` resta best-effort e non
   blocca l'operazione principale.
8. **Supply chain (in corso).** Audit policy root/frontend, SBOM CycloneDX,
   Dependabot e job CI `supply-chain` con Trivy report-only sono presenti.
   Restano: risoluzione dell'allowlist `tar` (high) entro il **2027-03-31**,
   policy Trivy bloccante e revisione immagini base, firma/attestazione
   immagini e licenze, secret scanning, esecuzione della CI cloud e pen test
   indipendente.
9. **Frontend CSP/PWA (in corso).** Header nginx, CSP e build PWA verificate
   sono nel repo; la PWA copre solo l'app-shell (nessun dato offline). Restano
   `style-src 'unsafe-inline'` (React/Leaflet) e `connect-src` ampio da
   restringere in produzione, configurazione equivalente obbligatoria per
   deployment non-nginx e verifica reale in staging.

### P2 — hardening continuo

10. **Rate limiting in memoria.** `express-rate-limit` usa lo store di default
    per processo: con più repliche il limite è per-pod e aggirabile. Per il
    pilot va bene un'istanza; in scala usare uno store condiviso (Redis).
11. **HSTS e TLS.** HSTS non è preload e vale 180 giorni; abilitarlo solo se
    tutto il dominio e i sottodomini sono HTTPS stabili. Con `FORCE_HTTPS=true`
    l'app redirige già HTTP→HTTPS; terminazione TLS e certificati restano a
    carico dell'infrastruttura.
12. **Configurazione e osservabilità CORS.** In produzione `CORS_ORIGINS` deve
    essere esplicito: il fail-fast emette solo un warning per HTTP/localhost.
    I 403 dell'origin guard oggi non vengono loggati come eventi di sicurezza;
    valutarne log/metrica per rilevare tentativi cross-origin. `/metrics` va
    tenuto interno o protetto con `METRICS_TOKEN` (min 16 caratteri in
    produzione).
13. **Header custom.** L'allowlist preflight è chiusa: nuovi header client
    (`X-*`) richiedono un aggiornamento di `CORS_ALLOWED_HEADERS`, altrimenti
    il browser blocca la richiesta.

## Checklist minima per il pilot

- [x] `src/app.js` monta i middleware nell'ordine indicato e non usa più
      `cors()` senza opzioni; Socket.io usa la stessa allowlist CORS.
- [x] Migrazione JWT da `localStorage` a cookie HttpOnly + token CSRF
      double-submit montato e testato.
- [x] Fail-fast configurazione produzione (`productionConfig.js`) e template
      `.env.production.example`, con test dedicati.
- [x] Header/CSP nginx del frontend e PWA app-shell-only versionata, con test
      e verifica di build (`verify-pwa-build.mjs`).
- [x] Audit hash chain, migrazione di backfill e `GET /api/audit/verify`
      admin-only con test.
- [x] Supply chain locale: `audit:policy` root/frontend, SBOM, Dependabot e job
      CI `supply-chain` (Trivy report-only). Evidenza locale: CI cloud non
      eseguita.
- [ ] `CORS_ORIGINS` impostata sugli origin reali (HTTPS) in staging/prod.
- [ ] `NODE_ENV=production` e TLS attivo; `FORCE_HTTPS=true` con `TRUST_PROXY`
      verificato; `ENABLE_HSTS` non forzato su HTTP.
- [ ] Segreti reali in secret manager/KMS con rotazione, owner e data; secret
      scanning; in staging verificare `AUTH_COOKIE_SECURE=true`,
      `AUTH_REFRESH_IN_BODY=false`, `METRICS_TOKEN` coerente e `/metrics`
      interno.
- [ ] WORM/ancoraggio esterno audit, verifica schedulata con alert e lock DB
      per multi-replica.
- [ ] MFA per admin/operator e tenant isolation decisi prima dell'onboarding.
- [ ] Pen test indipendente su auth/sessioni, API, WebSocket, MQTT/IoT, upload
      e isolamento dati, con correzione e retest.
- [ ] Trivy con policy bloccante, risoluzione/allowlist `tar` entro scadenza,
      piano aggiornamenti immagini base, esecuzione CI cloud.
- [ ] Verifica in staging reale: `SameSite=None` se frontend/API su siti
      diversi, header/CSP/PWA, deploy con rollback.
