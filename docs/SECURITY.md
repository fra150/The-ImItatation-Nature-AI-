# Sicurezza HTTP: header, CORS, origin guard, HTTPS e CSRF

Questo documento descrive l'hardening HTTP implementato in
`src/middleware/security.js`, il redirect HTTPS (`src/middleware/httpsRedirect.js`),
il token CSRF double-submit (`src/middleware/csrf.js`) e il trasporto del
refresh token in cookie HttpOnly (`src/utils/authCookie.js`). L'autorizzazione
(RBAC) resta nei middleware `auth`/`rbac`.

Stato: middleware e cookie montati in `src/app.js` e coperti da
`tests/security.test.js`, `tests/httpHardening.test.js`,
`tests/authCookie.test.js`, `tests/csrf.test.js` e
`tests/httpsRedirect.test.js`.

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
  --forceExit --runInBand
```

I test costruiscono mini-app Express indipendenti da `src/app.js` (nessun DB,
nessun servizio in background) e verificano:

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
  timing-safe, esenzione login/register, montaggio reale in `src/app.js`.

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
   refresh in cookie HttpOnly. Resta da fare un pen test su XSS/sessione.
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

### P1 — necessari per un pilot multi-utente serio

5. **Multi-tenancy e autorizzazione per riga.** Il RBAC attuale è globale
   (`admin`, `operator`, `viewer`) e non esiste un `tenant_id`: un operatore
   può mutare tutte le risorse dell'istanza. Aggiungere tenant, query scoped e
   test anti-IDOR; verificare che gli export CSV non mescolino tenant.
6. **Audit tamper-evident.** `auditService` è best-effort e scrive su DB senza
   hash chain, firma o WORM; un amministratore del DB può modificare o
   cancellare le righe, e un errore di scrittura non blocca l'operazione. Aggiungere
   catena di hash/append-only, export verso SIEM/WORM, retention e alert.
7. **CORS di Socket.io disallineato.** `initRealtime` usa `CORS_ORIGIN`
   (default `'*'`) mentre le route HTTP useranno `CORS_ORIGINS`. Allineare le
   due allowlist; l'handshake JWT mitiga ma non sostituisce il controllo
   dell'Origin.
8. **Segreti.** `.env` è gitignored e il template usa un placeholder per
   `JWT_SECRET`. In produzione: segreto casuale lungo e distinto per ambiente,
   storage in secret manager/KMS, rotazione pianificata, secret scanning e
   nessuna chiave in immagini o log. Verificare anche le chiavi Earth Engine in
   `secrets/` (già gitignorato).

### P2 — hardening continuo

9. **Supply chain.** CI usa `npm ci`, ma non risultano SBOM, Dependabot o
   scansione vulnerabilità configurati. Aggiungere generazione SBOM
   (CycloneDX), `npm audit`/Dependabot, scansione dell'immagine container e
   policy di aggiornamento; mantenere il lockfile.
10. **Rate limiting in memoria.** `express-rate-limit` usa lo store di default
    per processo: con più repliche il limite è per-pod e aggirabile. Per il
    pilot va bene un'istanza; in scala usare uno store condiviso (Redis).
11. **HSTS e TLS.** HSTS non è preload e vale 180 giorni; abilitarlo solo se
    tutto il dominio e i sottodomini sono HTTPS stabili. Con `FORCE_HTTPS=true`
    l'app redirige già HTTP→HTTPS; terminazione TLS e certificati restano a
    carico dell'infrastruttura.
12. **CSP del frontend.** La CSP di questo modulo protegge solo le risposte
    dell'API. Il frontend Vite ha bisogno di header/CSP propri al layer di
    hosting; aggiungerli insieme alla migrazione cookie.
13. **Configurazione e osservabilità CORS.** In produzione `CORS_ORIGINS` deve
    essere esplicito: il default localhost è solo per sviluppo. I 403
    dell'origin guard oggi non vengono loggati come eventi di sicurezza;
    valutarne log/metrica per rilevare tentativi cross-origin.
14. **Header custom.** L'allowlist preflight è chiusa: nuovi header client
    (`X-*`) richiedono un aggiornamento di `CORS_ALLOWED_HEADERS`, altrimenti
    il browser blocca la richiesta.

## Checklist minima per il pilot

- [x] `src/app.js` monta i middleware nell'ordine indicato e non usa più
      `cors()` senza opzioni.
- [ ] `CORS_ORIGINS` impostata sugli origin reali (HTTPS) in staging/prod.
- [ ] `NODE_ENV=production` e TLS attivo; `FORCE_HTTPS=true` con `TRUST_PROXY`
      verificato; `ENABLE_HSTS` non forzato su HTTP.
- [x] Migrazione JWT da `localStorage` a cookie HttpOnly + token CSRF
      double-submit montato e testato.
- [ ] MFA per admin/operator e tenant isolation decisi prima dell'onboarding.
- [ ] Pen test, SBOM e piano di rotazione segreti pianificati con owner e data.
- [ ] Socket.io allineato alla stessa allowlist CORS.
