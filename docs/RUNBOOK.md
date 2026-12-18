# Runbook operativo — The ImItatation Nature AI

> **Perimetro:** MVP/pilota tecnico. Il sistema è un **supporto decisionale**, non un
> sistema safety-critical e non decide né spegne incendi in autonomia. Per il
> pilota valgono i limiti scritti in [`PILOT_READINESS.md`](./PILOT_READINESS.md)
> e le istruzioni del committente (SOP, formazione, assicurazione, DPA).
>
> **Ultimo aggiornamento:** 2026-12-18. Il repository è in evoluzione: prima di
> un turno verificare che questo runbook e [`DEPLOYMENT.md`](./DEPLOYMENT.md)
> corrispondano al commit in uso (il documento di deployment è mantenuto
> dall'agente infrastruttura; se manca nel worktree, chiederlo prima del deploy).
>
> **Riferimenti:** [`README.md`](../README.md), [`docs/DEPLOYMENT.md`](./DEPLOYMENT.md),
> [`docs/SECURITY.md`](./SECURITY.md), [`docs/PILOT_READINESS.md`](./PILOT_READINESS.md),
> [`migrations/README.md`](../migrations/README.md).

## 0. Convenzioni e prerequisiti

Tutti i comandi partono dalla root del repository, salvo diversa indicazione.

```powershell
$Repo = (Get-Location).Path          # eseguire dalla root del repo
$Api  = 'http://localhost:3001'
```

| Elemento | Valore / nota |
| --- | --- |
| Backend | Node.js **>=22.9.0**, Express, Sequelize; default SQLite `database.sqlite` |
| Frontend | React + Vite, default `http://localhost:5173` (PWA app-shell solo in build di produzione) |
| Console operativa | `http://localhost:5173/ops` |
| Health semplice | `GET /health` (non verifica il DB) |
| Readiness | `GET /health/ready` (DB + MQTT; `503` se non pronto) |
| Metriche | `GET /metrics` (interno; `METRICS_TOKEN` opzionale, `no-store`; `METRICS_ENABLED=false` → 404) |
| Retention telemetria | Job backend (default 30 giorni ogni 6 h) + `npm run retention -- --dry-run` |
| Broker MQTT | opzionale; senza broker il gateway va in **degraded mode** |
| Utenti demo | `francesco` (admin), `operatore1` (operator), `osservatore1` (viewer), password `Password123!` **solo dopo seed** |
| Dati sensibili | `.env`, `database.sqlite`, `backups/`, `secrets/`, log e audit **non vanno committati** |

> **Non eseguire `npm install`/`npm ci` su una macchina di pilota senza finestra
> di manutenzione:** può cambiare dipendenze native (SQLite/bcrypt/sharp).
> Le dipendenze di questo ambiente sono già installate. Su una macchina nuova
> usare `npm ci` e validare prima in staging.

### Stato di validazione di questo runbook

| Area | Stato |
| --- | --- |
| Backup SQLite, verifica integrity, retention, dry-run, restore su copia | **verificato il 2026-11-30** (test + prova reale su copia) |
| CLI `node scripts/backup.js` e `npm run backup` | **verificato** |
| Drill TLS/sessioni, dispositivi MQTT, backup offsite cifrato | **verificati il 2026-12-18** (`npm run drill:tls`, `drill:devices`, `drill:backup`) |
| Metriche `/metrics`, retention job/CLI, catena audit, PWA app-shell | **testati localmente il 2026-12-18**; staging reale e deploy non eseguiti |
| Avvio server, Docker/Postgres, migrazioni su PostgreSQL reale, restore Postgres, MQTT reale, Task Scheduler/cron | **documentato ma non eseguito in questa sessione** (vincolo: nessun server, `pg_dump`/`pg_restore` non verificati, nessun hardware) |

---

## 1. Avvio in sviluppo

### 1.1 Preparazione una tantum

1. Verificare di essere nella root e che `.env` esista (non committarlo):

   ```powershell
   Test-Path .env
   Test-Path node_modules
   ```

2. In `.env` devono esserci almeno `JWT_SECRET` (lungo e casuale), `DB_DIALECT`
   e, per SQLite, eventualmente `DB_STORAGE`. Non stampare il contenuto del file
   nei log o nelle chat.
3. Se il database è nuovo/vuoto, popolare i dati demo **solo in sviluppo**:

   ```powershell
   npm run seed       # DISTRUTTIVO: sync({ force: true })
   ```

   Non usare `seed` su un DB di pilota. Vedi §3.

### 1.2 Backend

```powershell
npm start            # esecuzione normale
# oppure, solo in sviluppo:
npm run dev          # nodemon, riavvio automatico
```

Atteso nei log: connessione DB e, in sviluppo SQLite, `Database synchronized`;
in produzione/DB di rete `Database sync skipped: schema gestito da
scripts/migrate.js`; server su `:3001`. Se il DB non è raggiungibile il processo
può restare su e servire `/health`: **non significa che il DB sia sano**.

Verifica:

```powershell
Invoke-RestMethod "$Api/health" | ConvertTo-Json -Compress
curl.exe -s -w "`nHTTP %{http_code}`n" "$Api/health/ready"
```

Atteso: `/health` `status = ok`, `uptime` crescente; `/health/ready` `200` con
`status=ok`. Un `503`/`degraded` significa DB o MQTT non pronti: investigare
prima di dichiarare il turno aperto. `/health/live` serve a distinguere un
processo vivo da un servizio pronto. I log stanno in `LOG_DIR` (default
`logs/` sotto la CWD), con eventuali file storici nella root; controllare
`error-*.log` e `combined-*.log` nella directory effettiva.

### 1.3 Frontend

```powershell
Set-Location .\frontend
npm run dev
```

Aprire `http://localhost:5173`, fare login e aprire `/ops`. Se il backend non è
su `:3001`, impostare `VITE_API_URL` in `frontend/.env.local`.

### 1.4 Stop

- In foreground: `Ctrl+C` nel terminale del backend/frontend.
- Processo rimasto in background su Windows:

  ```powershell
  Get-NetTCPConnection -LocalPort 3001 -State Listen |
    Select-Object LocalAddress,LocalPort,OwningProcess
  # Verificare che il PID sia node/nodemon del progetto, poi:
  Stop-Process -Id <PID>
  ```

  Non terminare processi per porta senza aver verificato il PID.

---

## 2. Docker: start/stop

> Dettagli completi (immagini, volumi, variabili, reverse proxy, TLS, staging)
> sono in [`docs/DEPLOYMENT.md`](./DEPLOYMENT.md). Questa sezione è il promemoria
> operativo. Il repository include `docker-compose.yml` (PostgreSQL, Mosquitto,
> backend; frontend opzionale col profilo `ui`) e Docker Desktop deve essere
> avviato.

```powershell
docker compose config -q             # valida sintassi/env prima di toccare i dati
docker compose ps
docker compose up -d --build         # avvio; il backend applica `migrate up` al boot
docker compose logs -f --tail=100 backend
docker compose stop                  # ferma senza rimuovere container/volumi
docker compose down                  # rimuove container/rete, MANTIENE i volumi
```

**Non usare `docker compose down -v` in pilota**: elimina i volumi, quindi anche
i dati PostgreSQL/Mosquitto. Usarlo solo se si vuole distruggere deliberatamente
l'ambiente e dopo un backup verificato.

Controlli minimi:

```powershell
docker compose ps
docker compose exec postgres pg_isready -U <db_user> -d <db_name>
Test-NetConnection localhost -Port 1883   # broker MQTT, se previsto
```

Per la sola demo MQTT senza lo stack completo si può usare `npm run broker`; per
PostgreSQL usare `docker compose` o un'istanza esterna configurata in `.env`.
Seguire `docs/DEPLOYMENT.md` per il setup supportato e per il profilo frontend.

---

## 3. Migrazioni database

### 3.1 Regola d'oro

- **Produzione/pilota:** lo schema nasce dalle migrazioni, non da
  `sequelize.sync()` e mai da `npm run seed`.
- **Sviluppo:** la migrazione iniziale si interrompe se trova tabelle
  applicative preesistenti senza il corrispondente stato in `SequelizeMeta`.
  Per un database creato con `sync()` continuare a usare `sync()` in locale
  oppure creare un database separato per le migrazioni.
- Prima di ogni migrazione: **backup verificato** (§5) e applicazione ferma.
  Su SQLite le modifiche di schema richiedono il lock del file; su PostgreSQL
  fermare comunque le scritture per evitare errori applicativi a metà deploy.
- **Stato al 2026-11-30:** `src/app.js` esegue `sequelize.sync()` **solo** in
  sviluppo SQLite (o con `DB_SYNC=true` esplicito). Con `NODE_ENV=production` o
  un dialect di rete il sync viene saltato e lo schema è gestito **solo** dalle
  migrazioni. In pilota verificare che `DB_SYNC` non sia `true` (il Compose lo
  imposta a `false`): altrimenti lo schema può essere creato/modificato fuori
  dalle migrazioni. Owner: backend/infra.

### 3.2 Procedura

```powershell
npm run migrate -- status
npm run migrate -- up
# applicazione mirata (solo se serve):
npm run migrate -- up --to 20261130000000-initial-schema.js

# Stack Docker: il comando di boot del backend esegue già `migrate up`;
# per controllare/applicare a mano:
docker compose exec backend node scripts/migrate.js status
docker compose exec backend node scripts/migrate.js up
```

Dopo `up`:

```powershell
npm run migrate -- status            # tutte applied, 0 pending
Invoke-RestMethod "$Api/health" | ConvertTo-Json -Compress
# smoke test: login, /api/ops/summary, una lettura e una mutazione controllata
```

La tabella di stato è `SequelizeMeta`; ogni migrazione gira in una transazione
(su PostgreSQL e SQLite il rollback è reale; su MySQL il DDL è auto-commit).
Exit code del runner: `0` ok, `1` errore di esecuzione, `2` uso errato.

### 3.3 Rollback

```powershell
npm run migrate -- down             # annulla l'ultima applicata
npm run migrate -- down --to <nome> # annulla fino a lasciare <nome> applicata
```

Preferire il ripristino del backup se la migrazione ha corrotto dati o se il
`down` non è affidabile. Se `status` segnala migrazioni applicate senza file
corrispondente, **non cancellare righe a mano**: ripristinare i file o il DB e
fermare il deploy. Dettagli: [`migrations/README.md`](../migrations/README.md).

### 3.4 Se una migrazione fallisce

1. Non rilanciare `up` alla cieca.
2. Salvare output/stack e `npm run migrate -- status`.
3. Se la transazione ha fatto rollback, correggere la migrazione e riprovare in
   staging; se il DB è in stato ambiguo, ripristinare il backup pre-migrazione.
4. Registrare l'incidente e non riavviare l'app su schema incompleto.

---

## 4. Seed e reset (solo sviluppo)

`npm run seed` esegue `sequelize.sync({ force: true })`: **cancella e ricrea le
tabelle**. Richiede `ALLOW_SEED=1` in `NODE_ENV=production` e per ogni motore
diverso da SQLite, anche quando il motore è dedotto da `DATABASE_URL`.
Riservare il seed ai database demo isolati.

Reset SQLite sicuro (backend fermo):

```powershell
$ts = Get-Date -Format 'yyyyMMdd-HHmmss'
Copy-Item .\database.sqlite ".\database.sqlite.pre-seed-$ts"
# Se presenti, spostare anche WAL/SHM/journal insieme al DB:
Move-Item .\database.sqlite-wal ".\database.sqlite-wal.pre-seed-$ts" -ErrorAction SilentlyContinue
Move-Item .\database.sqlite-shm ".\database.sqlite-shm.pre-seed-$ts" -ErrorAction SilentlyContinue
Move-Item .\database.sqlite-journal ".\database.sqlite-journal.pre-seed-$ts" -ErrorAction SilentlyContinue
Remove-Item .\database.sqlite -ErrorAction SilentlyContinue
npm run seed
```

Per PostgreSQL, non eseguire `seed` sul database condiviso: creare un database
demo separato e puntare lì `DATABASE_URL`/`DB_NAME`, poi popolare. Non esiste
un reset "sicuro" dei dati di pilota: si ripristina un backup.

---

## 5. Backup

### 5.1 Comando rapido

```powershell
npm run backup
# equivalente:
node scripts/backup.js --out backups --retention-days 7
```

Opzioni:

| Opzione | Default | Note |
| --- | --- | --- |
| `--out <dir>` | `backups/` nella root | La directory viene creata; relativa alla CWD |
| `--retention-days <n>` | `7` | `0` disabilita la retention |
| `--dry-run` | off | Mostra file creato/rimossi senza scrivere nulla |

Esempi:

```powershell
node scripts/backup.js --out D:\backup\inai --retention-days 30
node scripts/backup.js --out backups --retention-days 7 --dry-run
```

Selezione motore:

- SQLite: `DB_DIALECT=sqlite` (default) e `DB_STORAGE` (default
  `./database.sqlite`). Il file viene letto con `VACUUM INTO` su una connessione
  **read-only**, quindi il DB sorgente non viene modificato. È possibile farlo a
  caldo, ma evitare di eseguirlo durante una migrazione di schema.
- PostgreSQL: `DATABASE_URL` (con `DB_DIALECT` non impostato o `postgres`) oppure
  `DB_DIALECT=postgres` + `DB_HOST/DB_PORT/DB_NAME/DB_USER/DB_PASS`.
  Servono `pg_dump` e `pg_restore` nel PATH oppure i percorsi completi in
  `PG_DUMP_BIN` e `PG_RESTORE_BIN`. Se si indica solo il percorso di
  `pg_dump`, lo script cerca `pg_restore` nella stessa cartella, anche su
  Windows con gli eseguibili `.exe`. Solo `pg_dump` riceve `PGPASSWORD`.
  Con `DB_SSL=true` viene
  impostato `PGSSLMODE` (`verify-full`, oppure `require` se
  `DB_SSL_REJECT_UNAUTHORIZED=false`); un `sslmode` nell'URL ha precedenza.
- MySQL/MariaDB: **non supportato** da questo script; usare `mysqldump` con una
  procedura dedicata.

Nello stack Compose entrambi i client sono nel container `postgres`.
Per il backup manuale nel container seguire [DEPLOYMENT §7](./DEPLOYMENT.md).
Lo script automatico richiede un host con entrambi i client e accesso al DB.
Verificare il file copiato (§5.3) e conservarlo secondo §5.4. Per il
pilota preferire il backup schedulato con verifica.

Cosa fa prima di dichiarare il successo:

1. SQLite: valida header e integrità del DB sorgente (magic, page size,
   dimensione allineata, page count coerente, `PRAGMA integrity_check`), poi crea
   `backup-sqlite-<timestamp>.sqlite.tmp` nella directory temporanea nascosta
   `.backup-sqlite-<timestamp>.work` dentro la `--out`, esegue
   `PRAGMA integrity_check`, comprime in gzip, **riapre il contenuto decompresso**
   e ripete `integrity_check`, poi elimina la directory temporanea.
2. PostgreSQL: esegue `pg_dump --format=custom --no-owner --no-acl`, controlla
   l'header `PGDMP` e usa `pg_restore` senza connessione per leggere catalogo
   e dati, scartando l'SQL generato. Pubblica il file solo dopo la verifica.
   La prova su un database nuovo (§7) resta necessaria per verificare che
   l'SQL si applichi e che i dati attesi siano presenti.
3. Dopo la verifica applica la retention solo al motore appena salvato. Elimina i file
   `backup-(sqlite|postgres)-...` più vecchi di N giorni nella `--out`. File
   estranei e backup nuovi restano intatti. Usare una cartella separata per ogni database dello stesso motore.

Output atteso (esempio reale su copia temporanea del DB di sviluppo):

```text
✅ Backup sqlite completato e verificato
   Sorgente: ...\database-copy.sqlite
   File: ...\backups\backup-sqlite-20261130-224223-874.sqlite.gz
   Dimensione: 15631 byte (15,3 KB)
   Verifica: PRAGMA integrity_check ok (anche dopo gunzip)
   Retention (7 giorni): 0 file rimossi
```

Exit code: `0` ok; `1` backup/verifica fallita (oppure backup riuscito ma
retention non completata); `2` argomenti/config non validi; `3` `pg_dump` o
`pg_restore` mancante. In caso di errore non viene applicata la retention e i file parziali
vengono rimossi. Se l'errore riguarda solo la retention, il file di backup resta
valido e viene indicato esplicitamente nell'output.

### 5.2 Verifica manuale del backup SQLite

```powershell
$latest = Get-ChildItem .\backups\backup-sqlite-*.sqlite.gz |
  Sort-Object LastWriteTime -Descending | Select-Object -First 1
$check = Join-Path $env:TEMP 'inai-restore-check.sqlite'
node -e "const z=require('zlib'),f=require('fs');f.writeFileSync(process.argv[2],z.gunzipSync(f.readFileSync(process.argv[1])))" $latest.FullName $check
node -e "const s=require('sqlite3');const d=new s.Database(process.argv[1],s.OPEN_READONLY);d.get('PRAGMA integrity_check',(e,r)=>{if(e){console.error(e.message);process.exit(1)};console.log(r);d.close()})" $check
```

Atteso: `{ integrity_check: 'ok' }`. Se `sqlite3` è installato, in alternativa:

```powershell
sqlite3 $check "PRAGMA integrity_check;"
```

Poi rimuovere il file temporaneo:

```powershell
Remove-Item $check -ErrorAction SilentlyContinue
```

### 5.3 Verifica manuale del backup PostgreSQL

Selezionare il percorso del dump in `$archive`. Leggere l'archivio completo
senza aprire connessioni e senza salvare il contenuto SQL.

```powershell
$nullDevice = node -p "require('node:os').devNull"
if ($LASTEXITCODE) { throw 'Dispositivo nullo non disponibile' }
pg_restore --exit-on-error --file $nullDevice $archive
if ($LASTEXITCODE) { throw 'Archivio non leggibile' }
```

Poi provare un restore su un database **nuovo** (§7), non sopra quello di
pilota. Se `pg_dump`/`pg_restore` non sono installati, il backup PostgreSQL non
è operativo: exit code `3` e messaggio dedicato.

### 5.4 Protezione dei backup

I backup contengono password hash, hash dei refresh token, audit log, utenti e
dati operativi. Quindi:

- non committare `backups/` (già in `.gitignore`);
- cifrare a riposo (BitLocker/FileVault, 7-Zip AES-256, age/KMS) e limitare
  l'accesso NTFS/`chmod 600`;
- copiare off-site con canale cifrato, conservando la stessa policy di
  retention;
- non inviare backup via chat/email non cifrate;
- verificare periodicamente un restore, non solo l'esistenza del file.

### 5.5 Backup schedulato

#### Windows Task Scheduler

Creare un task giornaliero (esempio 02:00) con:

- **Program/script:** percorso completo di `node.exe` (es. `C:\Program Files\nodejs\node.exe`);
- **Add arguments:** `scripts\backup.js --out backups --retention-days 7`;
- **Start in:** root del repository;
- **Run whether user is logged on or not**, account dedicato con accesso a DB e
  cartella backup (non usare un account personale);
- **Run task as soon as possible after a scheduled start is missed**;
- **Last Run Result = 0x0** e log di esecuzione da monitorare.

Esempio PowerShell (adattare percorsi; eseguire in una console amministratore):

```powershell
$repo = 'C:\path\al\repo'
$node = (Get-Command node).Source
$action = New-ScheduledTaskAction -Execute $node `
  -Argument 'scripts\backup.js --out backups --retention-days 7' `
  -WorkingDirectory $repo
$trigger = New-ScheduledTaskTrigger -Daily -At '02:00'
Register-ScheduledTask -TaskName 'INAI - Backup DB' `
  -Action $action -Trigger $trigger `
  -Description 'Backup verificato The ImItatation Nature AI' -RunLevel Highest
```

Per catturare l'output, usare un wrapper `cmd.exe /c` che redirige in
`logs\backup.log` (creare prima la cartella) e controllare che il task non
parta due volte in parallelo. Il task deve caricare lo stesso `.env` del
servizio (Working Directory corretta) e usare le stesse variabili DB.

#### Linux cron

```cron
# /etc/cron.d/imitation-nature-backup
SHELL=/bin/sh
PATH=/usr/local/bin:/usr/bin:/bin
MAILTO=ops@example.org

15 2 * * * inai cd /opt/imitation-nature && flock -n /tmp/inai-backup.lock /usr/bin/node scripts/backup.js --out /var/backups/imitation-nature --retention-days 7 >> /var/log/imitation-nature-backup.log 2>&1
```

`flock -n` evita esecuzioni sovrapposte. Impostare permessi della cartella
backup solo all'utente di servizio, monitorare l'exit code e l'età dell'ultimo
file. In alternativa, un timer systemd con `OnCalendar=daily` e
`Persistent=true`.

Controllo di salute del backup (eseguire ogni giorno):

```powershell
Get-ChildItem .\backups\backup-* | Sort-Object LastWriteTime -Descending |
  Select-Object -First 3 Name,Length,LastWriteTime
```

Allarme se l'ultimo backup ha più di 24 h, se la dimensione è 0 o se non passa
la verifica §5.2. **Un backup non verificato non è un backup.**

RPO/RTO suggeriti per il pilota (non un SLA contrattuale): RPO ≤ 24 h con
backup giornaliero; RTO ≤ 1 h con restore provato. Il RPO reale peggiora se il
DB è su una singola macchina e il backup è nella stessa macchina: conservarne
una copia off-site.

---

## 6. Restore SQLite

> Procedura distruttiva sul file DB. Eseguirla solo con backend fermo e dopo
> aver messo al sicuro il DB corrente. Drill verificato su **copia temporanea**
> (mai sul DB di sviluppo).

1. **Fermare l'app** e verificare che nessun processo usi il DB (§1.4).
2. **Mettere da parte il DB corrente** (anche se sospetto/corrotto): serve per
   l'analisi.

   ```powershell
   $ErrorActionPreference = 'Stop'
   $ts = [guid]::NewGuid().ToString('N')
   $db = (Resolve-Path -LiteralPath '.\database.sqlite').Path # adeguare a DB_STORAGE
   Copy-Item -LiteralPath $db -Destination "$db.pre-restore-$ts"
   ```

3. **Scegliere e verificare il backup**:

   ```powershell
   $latest = Get-ChildItem .\backups\backup-sqlite-*.sqlite.gz -File |
     Sort-Object LastWriteTime -Descending | Select-Object -First 1
   if (!$latest) { throw 'Backup SQLite assente' }
   $restore = "$db.restore-$ts"
   $verified = $false
   node -e "const z=require('zlib'),f=require('fs');const raw=z.gunzipSync(f.readFileSync(process.argv[1]));if (!raw.length) throw Error('Backup vuoto');f.writeFileSync(process.argv[2],raw,{flag:'wx',mode:0o600})" $latest.FullName $restore
   if ($LASTEXITCODE) { throw 'Decompressione fallita' }
   node -e "require('./scripts/backup').assertSqliteIntegrity(process.argv[1]).then(()=>console.log('integrity_check ok')).catch(e=>{console.error(e.message);process.exitCode=1})" $restore
   if ($LASTEXITCODE) { throw 'Verifica SQLite fallita' }
   $verified = $true
   ```

   Atteso: `integrity_check = ok`. Se no, provare il backup precedente; non
   sovrascrivere il DB con un backup non valido.

4. **Sostituire il DB** (backend ancora fermo). Spostare anche `-wal`/`-shm`:
   un WAL vecchio applicato al nuovo file può annullare/alterare il restore.

   ```powershell
   if (!$verified -or !(Test-Path -LiteralPath $restore -PathType Leaf)) { throw 'Verificare il backup' }
   $verified = $false
   foreach ($suffix in @('-wal','-shm','-journal','')) {
     if (Test-Path -LiteralPath "$db$suffix") {
       Move-Item -LiteralPath "$db$suffix" -Destination "$db.bad-$ts$suffix" -ErrorAction Stop
     }
   }
   Move-Item -LiteralPath $restore -Destination $db -ErrorAction Stop
   ```

   In caso di errore lasciare fermo il backend e ricomporre i file originali
   dal gruppo `.bad-` prima di riprovare.

5. **Riavviare e verificare**:

   ```powershell
   npm start
   Invoke-RestMethod "$Api/health" | ConvertTo-Json -Compress
   ```

   Poi: login admin, `/api/ops/summary`, lista incidenti/droni, conteggi noti
   (es. utenti/aree/droni/incendi), audit e un comando di lettura. Non inviare
   comandi reali finché non è chiaro lo stato della flotta.

6. **Se il restore è peggiore**: fermare l'app, spostare il file appena
   ripristinato e rimettere `database.sqlite.bad-<ts>` (e i relativi WAL/SHM),
   poi riavviare. Conservare entrambi i file fino alla chiusura dell'incidente.

Drill eseguito il 2026-11-30 su copia temporanea: backup gzip 15.631 byte,
decompresso 114.688 byte, `integrity_check=ok`, conteggi `users=3`, `Areas=3`,
`Drones=3`, `FireEvents=2`, `drone_data=294`; hash del DB originale invariato.

---

## 7. Restore PostgreSQL

> Eseguire il ripristino in un database nuovo, verificare i dati e conservare
> la sorgente fino al completamento delle prove e della finestra di rollback.

1. Fermare l'app e ogni scrittura. Avvisare gli operatori.
2. Fare un backup del DB attuale (se ancora raggiungibile) con §5; se non lo è,
   conservare snapshot/volume del provider.
3. Creare un database **nuovo** per il restore (non sovrascrivere il live):

   ```powershell
   # Impostare $dbHost e $dbUser e usare il file $archive verificato al §5.3
   $target = 'imitation_restore_' + [guid]::NewGuid().ToString('N')
   createdb -h $dbHost -p 5432 -U $dbUser $target
   if ($LASTEXITCODE) { throw 'Creazione del database di prova fallita' }
   pg_restore --exit-on-error --single-transaction --no-owner --no-acl `
     -h $dbHost -p 5432 -U $dbUser -d $target $archive
   if ($LASTEXITCODE) { throw 'Ripristino fallito' }
   Write-Output "Verificare il database di prova $target"
   ```

   `pg_restore --clean` non è la scelta predefinita: su un DB live può eliminare
   oggetti prima di fallire. Ripristinare su un DB nuovo e validare.

4. Verificare sul DB nuovo:
   - `SELECT 1`, tabelle e conteggi attesi, `SequelizeMeta` coerente;
   - login/smoke test puntando temporaneamente l'app al DB nuovo;
   - nessun errore nei log.
5. Switch: fermare l'app, aggiornare `DATABASE_URL`/`DB_NAME` al DB ripristinato
   (o rinominare i DB con l'app ferma), riavviare, rifare lo smoke test.
6. Conservare il DB precedente per il rollback finché il pilota non è stabile.
   Se il backup è più vecchio del codice, applicare le migrazioni pending dopo
   il restore, con un nuovo backup pre-migrazione.
7. Ruotare le credenziali DB se il ripristino segue un incidente di sicurezza.

Con lo stack Compose seguire la procedura nel container in
[DEPLOYMENT §7](./DEPLOYMENT.md), poi verificare i dati come indicato sopra.

Usare la stessa major version di PostgreSQL per dump/restore; versioni troppo
distanti possono fallire. I dettagli di connessione/TLS sono in
[`docs/DEPLOYMENT.md`](./DEPLOYMENT.md).

---

## 8. Rotazione di `JWT_SECRET`

Effetti reali con l'implementazione attuale:

- tutti gli **access token JWT** firmati con il vecchio segreto diventano
  invalidi immediatamente (401 su HTTP e handshake Socket.io);
- i **refresh token** sono valori opachi salvati come hash in
  `refresh_tokens`, **non** firmati con `JWT_SECRET`: restano validi finché non
  scadono/revocati. Per invalidare davvero **tutte le sessioni** bisogna anche
  revocare i refresh token (sotto).

Procedura:

1. Generare un nuovo segreto (non riusare quello vecchio, non salvarlo in git):

   ```powershell
   node -e "console.log(require('crypto').randomBytes(48).toString('base64url'))"
   ```

2. In finestra di manutenzione, aggiornare il segreto nel gestore segreti e in
   `.env` **su tutte le istanze** (backend, worker, eventuali processi che
   verificano JWT). Non aggiornare solo una replica.
3. Revocare tutti i refresh token sul DB:

   SQLite:

   ```powershell
   sqlite3 .\database.sqlite 'UPDATE refresh_tokens SET "revokedAt" = CURRENT_TIMESTAMP WHERE "revokedAt" IS NULL;'
   ```

   PostgreSQL:

   ```powershell
   psql "$env:DATABASE_URL" -c 'UPDATE refresh_tokens SET "revokedAt" = CURRENT_TIMESTAMP WHERE "revokedAt" IS NULL;'
   ```

   La tabella è `refresh_tokens`, la colonna è `"revokedAt"` (camelCase: su
   PostgreSQL va tra doppi apici). Se il DB non è raggiungibile, fermare il
   servizio: non emettere nuovi token finché la revoca non è possibile.

4. Riavviare tutte le istanze. Svuotare i cookie `refresh_token` lato client
   (logout o pagina di login); i browser con vecchio cookie riceveranno 401 al
   refresh.
5. Verificare:
   - vecchio access token → `401`;
   - vecchio refresh token → `401`;
   - login nuovo → `200` e access token valido;
   - `/health/ready` ok, console `/ops` raggiungibile.

Se la rotazione è stata accidentale, non "tornare" a un segreto compromesso:
ruotare di nuovo e rifare la revoca. Aggiornare anche CI/staging e ogni
integrazione server-to-server. Senza rotazione un access token resta valido fino
a `ACCESS_TOKEN_TTL` (default 15m); la rotazione lo invalida subito, mentre la
revoca dei refresh token chiude la sessione rinnovabile.

---

## 9. Broker MQTT giù / degraded mode

### 9.1 Sintomi

- Backend, REST e console funzionano; il realtime può restare connesso.
- Log: `MQTT broker not configured — IoT gateway in degraded mode`, errori di
  connessione/riconnessione, oppure nessun messaggio in arrivo.
- Telemetria assente; dopo `DRONE_OFFLINE_TIMEOUT_MS` (default 30 s) il watchdog
  marca i droni offline.
- I comandi rispondono `202` con `published: false` se il broker manca; il
  comando può restare nell'outbox in memoria (limite 100) finché non arriva il
  SUBACK, ma nessun ACK arriva dal drone. **`202` non significa che il drone
  abbia eseguito il comando.** L'outbox e lo storico comandi sono process-local
  e si perdono al riavvio.

### 9.2 Triage

```powershell
Test-NetConnection localhost -Port 1883
curl.exe -s -w "`nHTTP %{http_code}`n" "$Api/health/ready"   # checks.mqtt / 503
docker compose ps
docker compose logs --tail=100 mosquitto
# se il broker è avviato con npm run broker:
docker ps --filter "ancestor=eclipse-mosquitto"
```

Controllare anche `MQTT_BROKER_URL`, firewall, credenziali/TLS, ACL e topic
(`drones/<identifier>/...`, `sensors/<id>/telemetry`).

### 9.3 Ripristino

1. Dichiarare la modalità degradata agli operatori: niente comandi reali via
   console finché il broker non è sano.
2. Riavviare il broker (`docker compose up -d mosquitto` o `npm run broker` in
   sviluppo). Il backend riconnette ogni ~10 s; riavviare il backend solo se è
   cambiata la configurazione.
3. Verificare: broker connesso, log di subscribe, telemetria che riprende,
   `lastSeenAt` aggiornato, drone `online`, comando di prova con
   `published: true` e ACK. I comandi accodati nell'outbox vengono pubblicati
   dopo il SUBACK; se il backend viene riavviato l'outbox in memoria si perde.
4. Se il broker è compromesso o il TLS non è verificabile, isolare la rete e
   seguire l'incident response (§13); non disabilitare TLS/ACL per "far
   funzionare" la demo.

In degraded mode il sistema resta utile per consultazione, incidenti e dati
storici, ma **non** per il controllo flotta. È un limite dichiarato.

---

## 10. Watchdog droni offline

Il backend, indipendentemente dal broker, controlla i droni con `online=true`:
se `lastSeenAt` è più vecchio di `DRONE_OFFLINE_TIMEOUT_MS` (default 30000 ms)
li marca offline; il controllo gira ogni `OFFLINE_WATCHDOG_INTERVAL_MS`
(default 10000 ms). Questo evita di fidarsi di un last-will che un link radio
può non inviare.

### 10.1 Diagnosi

| Ipotesi | Verifica | Azione |
| --- | --- | --- |
| Broker/backend giù | §9, log, `/health/ready` | ripristinare broker/backend |
| Drone fuori portata/radio | ultima telemetria, RSSI/link, stato fisico | RTH/pilota secondo SOP; non forzare online |
| Identificativo/topic errato | identifier del drone vs topic MQTT | correggere configurazione, non il DB a mano |
| Backend appena riavviato | `lastSeenAt` vecchio, nessuna telemetria nuova | attendere il primo messaggio; verificare watchdog |
| Drone in manutenzione/batteria | stato e batteria in console | seguire SOP flotta |
| Clock skew | orari host/drone | sincronizzare NTP |

Il watchdog può essere un **falso positivo** se il drone è acceso ma il broker
è irraggiungibile: controllare prima il broker. Non modificare `online` o
`lastSeenAt` direttamente in DB: la console e l'audit devono riflettere la
realtà. Il drone torna online al primo messaggio di telemetria/stato valido.

### 10.2 Escalation

Se un drone è offline durante un incendio: attivare il pilota/la squadra
secondo SOP, usare sensori e altre fonti, registrare orari e comandi inviati,
e non assumere che un comando senza ACK sia stato eseguito. Conservare i log e
aprire un incidente.

---

## 11. Rate limit HTTP 429

Configurazione attuale (in memoria, per processo):

- limite globale: **2000 richieste / 15 minuti per IP**;
- limite auth: **50 tentativi falliti / 15 minuti per IP** (i login riusciti non
  contano);
- risposta `429` con `Retry-After` (60 s globale, 900 s auth) e log
  `Rate limit exceeded...` / `Auth rate limit exceeded...`.

Cause tipiche: NAT/rete condivisa che fa sembrare molti utenti lo stesso IP,
frontend che va in loop di polling, brute force, più istanze dietro un proxy
senza `TRUST_PROXY` corretto.

Azioni:

1. Leggere `Retry-After` e attendere; non aggirare disabilitando il limitatore.
2. Controllare i log e il traffico del client (Network del browser/API gateway).
3. Dietro reverse proxy fidato, impostare `TRUST_PROXY` in modo restrittivo
   (numero di hop), mai `true` globale su Internet. Senza proxy, lasciare
   disattivato.
4. Se il 429 è causato da un deploy/loop applicativo, correggere la causa; il
   riavvio azzera i contatori in memoria ma è una mitigazione temporanea e
   interrompe il servizio.
5. Un picco di 401/429 da IP sconosciuto è un possibile attacco: conservare i
   log, bloccare a monte (WAF/reverse proxy) se disponibile, avvisare security.

Limite noto: il contatore è per processo e in memoria; con più repliche il
limite effettivo è per replica e si azzera al riavvio. Per il pilota a istanza
singola va bene, per la produzione serve uno store condiviso (Redis) o un
limite al reverse proxy.

---

## 12. Disco o log pieni

### 12.1 Rilevazione

```powershell
Get-PSDrive C | Select-Object Used,Free
Get-ChildItem . -Recurse -File -Include *.log |
  Sort-Object Length -Descending | Select-Object -First 10 FullName,Length
Get-ChildItem .\backups -File | Measure-Object Length -Sum
docker system df
```

Winston ruota i log (`combined-*.log`, `error-*.log`, retention default 30
giorni, archivio zippato) in `LOG_DIR` (default `logs/` sotto la CWD); i file
storici possono essere nella root se il servizio è stato avviato da lì.
Verificare entrambe le directory. I backup hanno retention; Docker può
accumulare immagini/container fermi.

### 12.2 Emergenza

1. Fermare le scritture/app se il disco è quasi pieno (SQLite/Postgres possono
   fallire a metà transazione).
2. Liberare spazio in ordine: log vecchi già ruotati, backup oltre retention
   (dopo aver verificato l'ultimo), cache temporanee, immagini Docker dangling
   (`docker image prune`, **non** `docker system prune --volumes`).
3. Non cancellare il DB, l'audit log o i backup utili all'incidente. Se serve
   spazio, spostarli su un volume esterno, non eliminarli.
4. Verificare l'integrità del DB (`integrity_check` SQLite / query Postgres) e
   fare un backup nuovo appena c'è spazio.
5. Se il DB è corrotto o il backup è incompleto, seguire §6/§7 e l'incident
   response.
6. Prevenzione: alert a >85% disco, log su volume separato, retention backup
   dimensionata, monitoraggio dimensione DB.

---

## 13. Incident response

### 13.1 Ruoli (possono coincidere in un team piccolo, ma vanno scritti)

| Ruolo | Responsabilità |
| --- | --- |
| Incident Commander | dichiara severità, coordina, decide rollback, comunica |
| Operatore console | stato incidenti/flotta, comandi, verifiche funzionali |
| SRE/backend | log, DB, deploy, backup/restore, infrastruttura |
| Sicurezza/DPO | se coinvolti dati personali o sospetto accesso illecito |
| Comunicazione/legale | clienti, autorità, stampa; non improvvisare dichiarazioni |

Severità suggerite: **SEV1** perdita dati/sicurezza/safety o servizio
inutilizzabile; **SEV2** funzionalità critica degradata (es. comandi drone,
DB lento); **SEV3** problema minore con workaround.

### 13.2 Primi 15 minuti

1. Dichiarare l'incidente e aprire un canale/ticket con timestamp e owner.
2. **Preservare le evidenze prima di modificare**: non cancellare log, DB,
   backup, audit, screenshot; annotare chi ha fatto cosa e quando.
3. Stabilizzare: fermare scritture/comandi se c'è rischio di peggiorare; non
   riavviare in loop.
4. Classificare: deploy? migrazione? DB? broker? disco? sicurezza? errore
   operativo?
5. Scegliere l'azione: rollback applicativo, restore DB, ripristino broker,
   rotazione segreti, escalation fornitore.
6. Comunicare stato e prossimo aggiornamento (es. ogni 30 min) senza
   speculazioni.

### 13.3 Raccolta evidenze

```powershell
$case = "incident-$(Get-Date -Format 'yyyyMMdd-HHmmss')"
New-Item -ItemType Directory "$env:TEMP\$case" | Out-Null
Copy-Item .\combined-*.log,.\error-*.log "$env:TEMP\$case\" -ErrorAction SilentlyContinue
Copy-Item .\database.sqlite "$env:TEMP\$case\database-at-incident.sqlite" -ErrorAction SilentlyContinue
Get-FileHash .\database.sqlite -Algorithm SHA256 |
  Out-File "$env:TEMP\$case\database.sha256.txt"
# Esportare audit/report dalla console se raggiungibile; screenshot con timestamp.
```

La copia a caldo di un DB SQLite mentre l'app scrive può essere incoerente:
fermare l'app o usare un backup verificato §5. Non includere segreti/`.env` nei
pacchetti di evidenza condivisi; se servono, cifrarli e limitarne l'accesso.
Conservare l'hash e la catena di custodia.

### 13.4 Rollback

| Scenario | Azione | Attenzione |
| --- | --- | --- |
| Deploy applicativo difettoso | tornare all'immagine/commit precedente, smoke test | non fare `git reset --hard` con lavoro non committato; usare il deploy precedente |
| Migrazione fallita/parziale | ripristinare il backup pre-migrazione; solo se sicuro `migrate down` | il `down` può perdere dati; su MySQL il DDL non è transazionale |
| DB corrotto | restore §6/§7 su DB nuovo, poi switch | perdita dati fino all'ultimo backup (RPO) |
| Broker/MQTT | riavvio broker, verifica TLS/ACL | non disabilitare sicurezza per tornare su |
| Segreto compromesso | rotazione `JWT_SECRET` + revoca refresh token + rotazione credenziali DB | preservare evidenze, notificare security/DPO |
| Disco pieno | liberare spazio, verificare DB, riprendere | non cancellare audit/backup utili |

Dopo il ripristino: verificare login, `/api/ops/summary`, incidenti, flotta,
telemetria e un comando controllato. Registrare l'esito e i dati mancanti.

### 13.5 Post-incidente

Entro 48–72 h: timeline, impatto, causa root, cosa ha funzionato, azioni con
owner e scadenza, aggiornamento runbook/test. Se ci sono dati personali
coinvolti, coinvolgere DPO/legale: il GDPR prevede valutazioni e notifiche entro
72 h ove applicabili; non è una decisione dell'SRE. Conservare il report e le
evidenze secondo la policy.

---

## 14. Checklist pre-turno

Da compilare e conservare (nome, data/ora, commit):

- [ ] Commit/versione in uso annotato (`git rev-parse --short HEAD`), nessun
      deploy in corso.
- [ ] Backend attivo e log recenti senza errori critici.
- [ ] DB raggiungibile; se possibile `/health`/readiness e query di prova.
- [ ] Ultimo backup < 24 h, dimensione > 0, verifica §5.2 ok; copia off-site
      presente.
- [ ] Disco libero sufficiente (>15%, meglio >20%); log/backup non in crescita
      anomala.
- [ ] Broker MQTT connesso (se previsto), telemetria recente, nessun drone
      inatteso offline.
- [ ] Flotta: batterie, link, droni in manutenzione, missioni aperte.
- [ ] Incidenti aperti e passaggio di consegne letto.
- [ ] Rate limit/401/429 anomali assenti.
- [ ] Frontend e console `/ops` raggiungibili; ruoli demo corretti.
- [ ] Credenziali/segreti non esposti; `.env` non committato; backup cifrati.
- [ ] Limiti del sistema ricordati: supporto decisionale, niente comandi senza
      ACK, nessun hardware reale certificato.

## 15. Checklist fine turno

- [ ] Backup eseguito o schedulazione verificata; exit code 0 e file presente.
- [ ] Eventuali restore/esercitazioni annotati.
- [ ] Incidenti aggiornati/chiusi con report esportato.
- [ ] Note di turno: eventi, comandi inviati, anomalie, ipotesi, prossimi passi.
- [ ] Log/errori raccolti se c'è un sospetto incidente; nessuna cancellazione.
- [ ] Broker/droni virtuali di demo fermati se non servono; servizi di pilota
      lasciati attivi secondo procedura.
- [ ] Credenziali/token non lasciati in file temporanei o chat.
- [ ] Prossimo on-call e escalation noti.
- [ ] Se il turno termina un pilota: congelare dati/evidenze, non fare reset o
      seed, consegnare il DB e i backup al responsabile.

---

## 16. Limiti noti (non nasconderli)

- Nessun hardware DJI/MAVLink reale, nessun video live (`videoFeed` è `null`
  salvo `DRONE_VIDEO_FEED_URL_TEMPLATE`; nessuna pipeline RTSP/WebRTC): la
  flotta è simulata o gestita via MQTT generico. I comandi hanno idempotenza
  applicativa (`commandId`, dedupe, ACK, timeout/retry, outbox in memoria) ma
  non sono durevoli tra riavvii/multi-replica né validati su hardware
  certificato.
- Nessuna alta disponibilità: SQLite a istanza singola, rate limit in memoria,
  Socket.io senza adapter distribuito, outbox/metriche process-local; un riavvio
  interrompe il servizio.
- Backup PostgreSQL implementato ma **non verificato in questo ambiente** per
  assenza di `pg_dump`/`pg_restore` (non eseguito nel 2026-12-18); testare il
  restore in staging prima del pilota.
- Retention telemetria/refresh token, backup e schedulazione non sono
  monitorate da alerting: job e task/cron vanno controllati; nessun
  partizionamento né PITR/WAL archiving. La retention telemetria è
  process-local (nessun lock multi-replica).
- Osservabilità: `/metrics` Prometheus e retention sono attivi, ma mancano
  tracing, Sentry/error tracking, alerting, dashboard e log shipper. La catena
  audit è verificabile con `GET /api/audit/verify` (admin) ma non è ancorata
  WORM/esternamente; la serializzazione delle scritture è solo in-process e
  `record()` resta best-effort.
- PWA: solo app-shell offline; nessuna cache dati/API, coda mutazioni o
  sincronizzazione offline.
- I backup non sono cifrati dallo script base: `scripts/backup-offsite.js`
  gestisce cifratura GPG e verifica, ma volume remoto, scheduler e monitoraggio
  vanno configurati e provati a parte.
- Nessun pen test, certificazione, DPA o staging pubblico: vedere
  [`PILOT_READINESS.md`](./PILOT_READINESS.md). Questo runbook non rende il
  sistema idoneo all'uso safety-critical.

## Prove isolate di servizio e ripristino · 14 dicembre 2026

Eseguire dalla radice con Node >=22.9.0 e dipendenze installate. Per le prove Docker
serve Compose con supporto a `!reset`. Annotare il progetto casuale stampato
all'avvio. Gli script eliminano i propri volumi al termine. Dopo un'interruzione
forzata verificare eventuali residui usando il nome esatto del progetto.

### HTTPS e sessioni

Installare anche le dipendenze in `frontend/`. Usare OpenSSL nel PATH, quello
di Git per Windows oppure impostare `OPENSSL_BIN`. Il certificato temporaneo
viene considerato attendibile solo dai client della prova.

- `npm run drill:tls` usa un proxy Node e SQLite in memoria. Controlla redirect,
  HSTS, cookie, CSRF, rinnovo, riconnessione WSS con JWT e revoca dopo logout.
- `npm run drill:staging` avvia le immagini applicative, PostgreSQL, Mosquitto
  e Nginx. Riservare le porte locali 18080 e 18443. Verifica anche la pagina
  della console, l'indirizzo API nella build e le sonde di disponibilità.
  La prova usa client HTTP e Socket.IO e non esegue JavaScript nel browser.

Sul dominio di staging ripetere il flusso con un account di prova nel browser.
Registrare URL, versione, catena del certificato, esito di login e rinnovo,
riconnessione dopo perdita di rete, logout e risposte delle sonde. Omettere
token e cookie dal verbale.

### PostgreSQL e rollback

`npm run drill:restore` crea 1.000 utenti sintetici e un'area. Dopo il dump
modifica solo l'area originale. Ripristina in un secondo database, confronta
tabelle, numero di utenti e checksum dei nomi ordinati per ID. Ricrea il
backend sul database recuperato e poi su quello originale. A ogni passaggio
controlla `/health/ready` e il nome dell'area tramite `/api/areas/areas`.

Con GnuPG, `npm run drill:restore -- --encrypted` usa lo stesso processo di
cifratura del [backup fuori sede](BACKUP_OFFSITE.md) su una cartella locale,
con monitor simulato. Il dump viene creato nel container PostgreSQL. Il
ripristino usa la copia decifrata dall'archivio pubblicato.

Il tempo di ripresa parte dalla creazione del database e termina alla lettura
API. Dump, eventuale decifratura e trasferimento sono esclusi. Il rollback
misura la ricreazione del backend e la verifica sul database originale.
Per provare separatamente errori di cifratura e notifica usare `npm run drill:backup`.
