# Deployment

Guida operativa per portare The ImItatation Nature AI da demo locale (SQLite) a
pilot su PostgreSQL. Il default del repository resta SQLite: i test e lo
sviluppo non richiedono Docker né un database esterno.

Vedi anche: [`migrations/README.md`](../migrations/README.md) per le convenzioni
delle migrazioni e `docs/RUNBOOK.md` (a cura dell'agente runbook) per backup,
restore e incident response.

---

## 1. Prerequisiti

- Node.js 22 LTS (il Dockerfile usa `node:22-bookworm-slim`).
- npm (dipendenze già presenti in `package.json`; `pg`/`pg-hstore` inclusi).
- Docker 24+ e Docker Compose v2 per lo stack containerizzato.
- In produzione: PostgreSQL 16, un reverse proxy TLS e un broker MQTT con
  TLS/ACL (non il Mosquitto di sviluppo).

---

## 2. Sviluppo locale con SQLite (default)

```powershell
# PowerShell (Windows)
Copy-Item .env.example .env
# compila JWT_SECRET in .env, poi:
npm install
npm run seed        # opzionale: dati demo (DISTRUTTIVO, fa sync force)
npm start           # http://localhost:3001
```

```bash
# Linux/macOS
cp .env.example .env
npm install
npm run seed
npm start
```

Con `DB_DIALECT=sqlite` (o variabile assente) il DB è `./database.sqlite`.
Con `NODE_ENV=test` il default è `:memory:` (i test non toccano il file reale).
`DB_STORAGE` permette di scegliere un altro path SQLite.

Nota: in sviluppo SQLite `src/app.js` esegue `sequelize.sync()` non distruttivo
all'avvio (comodo per la demo). In `NODE_ENV=production` con un dialect di rete
il sync viene saltato: la fonte di verità dello schema è `migrations/` e le
migrazioni vanno eseguite prima dell'app (il container backend lo fa già nel
`command`). Override espliciti: `DB_SYNC=true|false`. Con `DB_REQUIRED=true`
l'avvio fallisce se il database non è raggiungibile (in dev il default resta
best-effort).

---

## 3. PostgreSQL locale (senza Docker Compose)

### 3.1 Database e utente

```powershell
# Se hai psql nel PATH (adatta utente admin/password alla tua installazione)
psql -U postgres -c "CREATE USER imitation WITH PASSWORD 'cambia-questa-password';"
psql -U postgres -c "CREATE DATABASE imitation_nature_ai OWNER imitation;"
```

In alternativa un PostgreSQL usa-e-getta in Docker:

```powershell
docker run --name imitation-postgres `
  -e POSTGRES_DB=imitation_nature_ai `
  -e POSTGRES_USER=imitation `
  -e POSTGRES_PASSWORD=cambia-questa-password `
  -p 127.0.0.1:5432:5432 `
  -d postgres:16-alpine
```

Se la porta 5432 è già occupata (es. un PostgreSQL locale), pubblica
`127.0.0.1:5433:5432` e imposta `DB_PORT=5433` in `.env`.

### 3.2 Configurazione `.env`

```dotenv
DB_DIALECT=postgres
DB_HOST=127.0.0.1
DB_PORT=5432
DB_NAME=imitation_nature_ai
DB_USER=imitation
DB_PASS=cambia-questa-password
# In alternativa, una sola URL (password URL-encoded):
# DATABASE_URL=postgres://imitation:cambia-questa-password@127.0.0.1:5432/imitation_nature_ai
# DB_SSL=true
# DB_SSL_REJECT_UNAUTHORIZED=true
```

`DATABASE_URL` ha precedenza sulle variabili `DB_*` quando `DB_DIALECT` non è
`sqlite`. Nei test (`NODE_ENV=test`) il default resta SQLite `:memory:` anche se
`DATABASE_URL` è presente, salvo `DB_DIALECT` esplicito.

### 3.3 Migrazioni e avvio

```powershell
node scripts/migrate.js status
node scripts/migrate.js up
npm start
```

`up` è idempotente: le migrazioni già applicate vengono saltate. Ogni
migrazione gira in una transazione e viene registrata in `SequelizeMeta`.

---

## 4. Docker Compose (stack completo)

Servizi default: `postgres`, `mosquitto`, `backend`. Il frontend è opzionale e
usa il profilo `ui`.

```powershell
# 1. Configura i segreti (JWT_SECRET e POSTGRES_PASSWORD almeno)
Copy-Item .env.example .env
#    Aggiungi/modifica in .env:
#    JWT_SECRET=<stringa lunga e casuale>
#    POSTGRES_PASSWORD=<password robusta>
#    POSTGRES_DB=imitation_nature_ai
#    POSTGRES_USER=imitation

# 2. Verifica la configurazione Compose
docker compose config -q

# 3. Build + avvio (il backend applica le migrazioni prima di avviarsi)
docker compose up -d --build

# 4. Stato
docker compose ps
docker compose logs -f backend

# 5. Health
curl http://localhost:3001/health
```

Il comando del container backend è:

```sh
node scripts/migrate.js up && node src/app.js
```

quindi un restart applica in modo idempotente le migrazioni mancanti.

### 4.1 Frontend opzionale (nginx + build Vite)

```powershell
docker compose --profile ui up -d --build
# UI: http://localhost:5173  (nginx in ascolto sulla 80 del container)
```

Per un backend non raggiungibile su `localhost:3001`:

```powershell
$env:VITE_API_URL = "https://api.example.com"
docker compose --profile ui build --no-cache frontend
docker compose --profile ui up -d
```

`VITE_API_URL` viene "cotto" nel bundle al build: cambiarlo richiede rebuild.
Il frontend parla direttamente con il backend (CORS Express); in produzione
terminare TLS sul reverse proxy e usare un URL `https://`.

### 4.2 Migrazioni e seed dentro i container

```powershell
docker compose exec backend node scripts/migrate.js status
docker compose exec backend node scripts/migrate.js up
docker compose exec backend node scripts/migrate.js down      # ultima
docker compose exec backend node scripts/migrate.js down --to 20261130000000-initial-schema.js
```

Seed demo (DISTRUTTIVO: `sequelize.sync({ force: true })` ricrea le tabelle):

```powershell
docker compose exec -e ALLOW_SEED=1 backend npm run seed
```

Usarlo solo su database demo isolati. Serve `ALLOW_SEED=1` per ogni motore
diverso da SQLite, anche quando il motore è dedotto da `DATABASE_URL`, e in
`NODE_ENV=production`. In produzione usare migrazioni e import controllati.
La migrazione iniziale si interrompe se trova tabelle applicative già presenti
senza il corrispondente stato in `SequelizeMeta`.

### 4.3 Reset

```powershell
# Dev SQLite: fermare il server, poi rimuovere DB ed eventuali sidecar
foreach ($file in 'database.sqlite','database.sqlite-wal','database.sqlite-shm','database.sqlite-journal') {
  Remove-Item -LiteralPath $file -Force -ErrorAction SilentlyContinue
}
node scripts/migrate.js up
npm run seed   # opzionale

# Docker/Postgres: elimina ANCHE il volume dati
docker compose down -v
docker compose up -d --build
```

`docker compose down -v` cancella definitivamente il database PostgreSQL.

---

## 5. Variabili d'ambiente rilevanti

| Variabile | Default | Note |
|---|---|---|
| `NODE_ENV` | `development` | `production` disabilita seed non autorizzato; `test` forza SQLite `:memory:` (se `DB_DIALECT` assente). |
| `PG_DUMP_BIN`, `PG_RESTORE_BIN` | Client PostgreSQL nel PATH | Per `npm run backup`. Con un percorso esplicito di `pg_dump`, lo script cerca `pg_restore` nella stessa directory salvo override. |
| `PORT` | `3001` | Porta HTTP backend. |
| `DB_DIALECT` | `sqlite` | `sqlite`, `mysql`, `mariadb`, `postgres` (alias `postgresql`). |
| `DB_STORAGE` | `./database.sqlite` | Solo SQLite. Nei test default `:memory:`. |
| `DATABASE_URL` | — | URL di connessione (`postgres://...`). Precedenza sulle `DB_*`; ignorata dal default test SQLite. |
| `DB_HOST` / `DB_PORT` | — / `5432` (pg) o `3306` | Host/porta DB. |
| `DB_NAME` / `DB_USER` / `DB_PASS` | — | Credenziali DB. |
| `DB_SSL` | `false` | `true` abilita TLS verso il DB. |
| `DB_SSL_REJECT_UNAUTHORIZED` | `true` | `false` solo se il provider usa una CA non nel trust store. |
| `DB_POOL_MAX` | `10` | Max connessioni pool (dialect di rete). |
| `DB_POOL_MIN` | `0` | Min connessioni pool. |
| `DB_TIMEZONE` | `+00:00` | Timezone Sequelize. |
| `JWT_SECRET` | — (obbligatorio) | `src/config/environment.js` fallisce se manca. |
| `CORS_ORIGINS` | `http://localhost:5173,http://127.0.0.1:5173` | Allowlist CORS (lista separata da virgole). In prod solo origin HTTPS reali. |
| `DB_SYNC` | — | `true`/`false` forza o disabilita `sequelize.sync()` all'avvio; default: on solo in dev SQLite. |
| `DB_REQUIRED` | `false` | `true` fa fallire l'avvio se il DB non è raggiungibile (consigliato in prod). |
| `MQTT_BROKER_URL` | — | Es. `mqtt://mosquitto:1883` in Compose; in prod `mqtts://...` con CA. |
| `POSTGRES_DB/USER/PASSWORD` | `imitation_nature_ai` / `imitation` / `change-me-in-production` | Usate solo da Docker Compose per inizializzare Postgres. |

Pool: `acquire=30000 ms`, `idle=10000 ms` (fissi in `src/config/database.js`).

---

## 6. Differenze dev vs produzione

| Aspetto | Dev/Demo | Produzione |
|---|---|---|
| Database | SQLite file (zero setup) | PostgreSQL 16 gestito, backup e monitoring |
| Schema | `sequelize.sync()` + migrazioni | Solo migrazioni (`node scripts/migrate.js up`) |
| Seed | `npm run seed` | Mai; import controllato e idempotente |
| Segreti | `.env` locale | Secret manager / env del orchestrator, mai nel repo |
| TLS DB | Disabilitato | `DB_SSL=true` + CA valida |
| MQTT | Mosquitto anonimo 1883 | TLS 8883 + password/ACL, anonimo disabilitato |
| Frontend | Vite dev server 5173 | Build statica nginx dietro reverse proxy HTTPS |
| Processo | `nodemon`/utente locale | Container non-root, restart policy, healthcheck |
| Log | file `logs/` + console | stdout/stderr + log rotation dell'host |
| Backup | copia `database.sqlite` | `pg_dump` schedulato + restore testato |

---

## 7. Backup e restore (sintesi)

Per i backup automatici usare `npm run backup` da un host con accesso al
database e con entrambi i client PostgreSQL. Lo script legge l'archivio con
`pg_restore` senza collegarsi a un database prima di pubblicarlo e applicare
la retention. Per SQLite lo stesso comando crea e verifica un file gzip.
Vedere [RUNBOOK §§5–7](./RUNBOOK.md) per configurazione e procedure complete.

Con PostgreSQL nello stack Compose si può eseguire un backup manuale nel
container. Questi esempi usano l'utente e il database predefiniti dello stack.

```powershell
$id = [guid]::NewGuid().ToString('N')
$file = "/tmp/backup-$id.dump"
New-Item -ItemType Directory .\backups -Force -ErrorAction Stop | Out-Null
$archive = ".\backups\manual-$id.dump"
docker compose exec -T postgres pg_dump -U imitation -d imitation_nature_ai -Fc -f $file
if ($LASTEXITCODE) { throw 'Backup fallito' }
docker compose exec -T postgres pg_restore --exit-on-error --file=/dev/null $file
if ($LASTEXITCODE) { throw 'Archivio non leggibile' }
docker compose cp "postgres:$file" $archive
if ($LASTEXITCODE) { throw 'Copia del backup fallita' }
docker compose exec -T postgres rm -- $file
if ($LASTEXITCODE) { throw 'Rimuovere il temporaneo nel container' }
```

Per provare il ripristino selezionare il file verificato in `$archive` e
creare un database separato. Interrompere la procedura a ogni errore.

```powershell
$id = [guid]::NewGuid().ToString('N')
$target = "imitation_restore_$id"
$file = "/tmp/restore-$id.dump"
docker compose cp $archive "postgres:$file"
if ($LASTEXITCODE) { throw 'Copia del dump fallita' }
docker compose exec -T postgres createdb -U imitation $target
if ($LASTEXITCODE) { throw 'Creazione del database di prova fallita' }
docker compose exec -T postgres pg_restore --exit-on-error --single-transaction --no-owner --no-acl -U imitation -d $target $file
if ($LASTEXITCODE) { throw 'Ripristino fallito' }
docker compose exec -T postgres rm -- $file
if ($LASTEXITCODE) { throw 'Rimuovere il temporaneo nel container' }
Write-Output "Verificare il database di prova $target come descritto nel RUNBOOK §7"
```

Conservare i backup fuori dall'host e verificare periodicamente il restore.
Per PostgreSQL usare anche `pg_dumpall`/snapshot del volume gestito dal provider.

---

## 8. Reverse proxy e HTTPS

Per un solo reverse proxy TLS sull'host Docker, configura il file `.env`
come segue. Nell'esempio la UI usa lo stesso hostname dell'API e una porta
HTTPS dedicata (8443), da configurare separatamente sul proxy.

```dotenv
BACKEND_PORT=127.0.0.1:3001
TRUST_PROXY=1
FORCE_HTTPS=true
HTTPS_REDIRECT_INCLUDE_HEALTH=false
AUTH_COOKIE_SECURE=true
AUTH_COOKIE_SAMESITE=lax
AUTH_REFRESH_IN_BODY=false
CORS_ORIGINS=https://api.example.com:8443
VITE_API_URL=https://api.example.com
```

Il binding su loopback limita l'accesso diretto dall'esterno. Il proxy deve
sovrascrivere `X-Forwarded-Proto` e accettare solo gli host previsti. Adatta
`TRUST_PROXY` alla topologia effettiva. Express riconosce HTTPS attraverso
`req.secure` solo se la connessione usa TLS o il proxy è fidato e indica
HTTPS. Compose lascia disattivati proxy e
redirect per default. Mantieni `HTTPS_REDIRECT_INCLUDE_HEALTH=false` per le
probe HTTP interne su `/health`, `/health/live` e `/health/ready`. Attivare
anche il redirect delle probe senza adattare l'healthcheck rende il backend
non sano per Compose e impedisce l'avvio del profilo UI.

Compose passa anche `AUTH_COOKIE_NAME=refresh_token`, `AUTH_COOKIE_PATH=/auth`
e `AUTH_COOKIE_DOMAIN` (vuoto per default, cookie limitati all'host). Quando
il cookie CSRF è leggibile, la UI lo usa anche dopo la rotazione in un'altra
scheda. Con host distinti può usare il token in memoria o `GET /auth/csrf`.
Impostare un dominio comune estende anche il cookie di refresh ai sottodomini.

I nomi predefiniti sono `CSRF_COOKIE_NAME=csrf_token` e
`CSRF_HEADER_NAME=X-CSRF-Token`. Scegli un cookie distinto da quello di
refresh e un header dedicato. Compose usa gli stessi valori per il backend
(inclusa la lista CORS) e la build frontend. Dopo una modifica esegui
`docker compose --profile ui up -d --build` per riallineare i servizi.
Fuori da Compose, imposta anche `VITE_CSRF_COOKIE_NAME` e
`VITE_CSRF_HEADER_NAME` in `frontend/.env.local` con i medesimi nomi prima
della build o del riavvio di Vite.

Esempio nginx per l'API e le WebSocket di Socket.io:

```nginx
server {
    listen 443 ssl http2;
    server_name api.example.com;

    ssl_certificate     /etc/letsencrypt/live/api.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/api.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:3001;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 65s;
    }
}

server {
    listen 80;
    server_name api.example.com;
    return 308 https://api.example.com$request_uri;
}
```

Il frontend statico può essere servito dallo stesso proxy o dal container
`frontend` (nginx, porta 80 interna). In Compose PostgreSQL non pubblica porte
sull'host (accesso solo dalla rete interna o con
`docker compose exec postgres psql -U imitation -d imitation_nature_ai`); non
esporre pubblicamente 5432 né MQTT 1883/8883 se non necessario. I client IoT
raggiungono Mosquitto sulla porta pubblicata (1883 in dev).

---

## 9. Checklist pre-deploy

- [ ] `JWT_SECRET` lungo e casuale; nessun default di sviluppo.
- [ ] `POSTGRES_PASSWORD` robusta e diversa da quella di esempio.
- [ ] `DB_DIALECT=postgres` + host/DB/credenziali corretti; `DATABASE_URL`
      eventualmente URL-encoded.
- [ ] `DB_SSL=true` (e CA valida) se il DB è gestito/remoto.
- [ ] `node scripts/migrate.js status` pulito e `up` applicato (o lasciato al
      comando di boot del container).
- [ ] Backup recente e restore provato su ambiente di staging.
- [ ] `npm run seed` NON eseguito in produzione.
- [ ] MQTT con TLS/ACL e `allow_anonymous false`; certificati validi.
- [ ] Reverse proxy HTTPS, WebSocket inoltrate, CORS ristretto all'origine UI.
- [ ] HTTP restituisce 308 verso HTTPS e l'URL HTTPS risponde senza loop.
- [ ] Dal browser della UI, login, refresh e logout funzionano con cookie
      Secure e header CSRF. Dopo il logout il refresh viene rifiutato.
- [ ] `/health` raggiungibile, `/health/ready` risponde `200` e healthcheck del container verde.
- [ ] Log su stdout/stderr e rotazione configurata sull'host.
- [ ] Container non-root (`docker compose exec backend id` → uid 1001).
- [ ] Firewall: esposte solo le porte del proxy (80/443 e, se usata, 8443)
      e quella MQTT TLS se richiesta dai device remoti.
- [ ] Frontend ricostruito con `VITE_API_URL` HTTPS definitivo.
