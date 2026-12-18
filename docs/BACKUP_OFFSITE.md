# Backup cifrato su volume remoto

La prova locale si avvia dalla radice con Node >=22.9.0, dipendenze installate e GnuPG.

```sh
node scripts/backup-offsite-drill.js
```

Usa un database SQLite temporaneo e un destinatario simulato, senza connessioni esterne. Verifica lettura dei dati ripristinati, chiave errata, marcatore mancante o diverso, errore GPG e indisponibilità del webhook dopo la pubblicazione. Questa prova non attiva alcuna pianificazione.

## Configurazione del servizio

Usare un account dedicato e un volume remoto montato dal sistema. Il gestore dello storage deve configurare spazio, versioni, conservazione e protezione dalla cancellazione. Lo script non elimina gli archivi pubblicati.

1. Sul volume remoto già montato creare il file `.nature-backup-target` con il solo identificativo concordato. Lasciare vuoto e non scrivibile il punto di mount locale quando il volume è assente. Il marcatore da solo non certifica la posizione fisica dei dati.
2. Generare una passphrase casuale con un gestore di segreti, ad esempio 32 byte in esadecimale. Conservare una copia recuperabile separatamente e mantenere le chiavi precedenti per tutta la durata dei rispettivi archivi. Salvare passphrase e URL HTTPS del monitor in due file separati fuori dal repository, leggibili solo dall'account del servizio.
3. Preparare una directory temporanea locale privata su disco cifrato. Qui restano copie in chiaro durante la verifica. Prevedere spazio per almeno quattro copie e controllare i residui in caso di interruzione forzata.
4. Impostare le variabili del processo. Esempio per un file `/etc/nature/backup.env` protetto, su Linux con PostgreSQL e autenticazione tramite file libpq.

```dotenv
DB_DIALECT=postgres
DB_HOST=db.example.invalid
DB_PORT=5432
DB_NAME=nature
DB_USER=nature_backup
PGPASSFILE=/etc/nature/pgpass
PGSSLMODE=verify-full
PGSSLROOTCERT=/etc/nature/db-ca.pem
GPG_BIN=/usr/bin/gpg
PG_DUMP_BIN=/usr/bin/pg_dump
OFFSITE_DIR=/mnt/nature-backups
OFFSITE_ID=nature-staging
OFFSITE_KEY_FILE=/etc/nature/backup-key
OFFSITE_WEBHOOK_FILE=/etc/nature/monitor-url
TMPDIR=/var/lib/nature-backup/tmp
```

Verificare che `pg_dump` supporti il database sorgente. In alternativa usare `DB_DIALECT=sqlite` e `DB_STORAGE` con il percorso assoluto del database. Controllare anche il file `.env` della directory di lavoro, perché un eventuale `DATABASE_URL` ha precedenza su host e nome PostgreSQL. Su Windows si può indicare il percorso completo di GPG in `GPG_BIN`.

## Pianificazione e allarmi

Prima dell'attivazione eseguire il servizio manualmente in un ambiente di prova. Esempio di unità systemd `nature-backup.service` da adattare ai percorsi locali.

```ini
[Unit]
Description=Backup di Nature
After=network-online.target
RequiresMountsFor=/mnt/nature-backups

[Service]
Type=oneshot
User=nature-backup
WorkingDirectory=/opt/nature
EnvironmentFile=/etc/nature/backup.env
ExecStart=/usr/bin/node scripts/backup-offsite.js
UMask=0077
TimeoutStartSec=2h
```

Esempio di `nature-backup.timer` giornaliero. Scegliere frequenza e soglia di allarme in base alla perdita di dati accettabile.

```ini
[Timer]
OnCalendar=*-*-* 02:15:00 UTC
Persistent=true
Unit=nature-backup.service

[Install]
WantedBy=timers.target
```

Dopo aver verificato il ripristino e gli avvisi, installare le due unità in `/etc/systemd/system`, ricaricare con `systemctl daemon-reload` e attivare con `systemctl enable --now nature-backup.timer`. Controllare la prossima esecuzione con `systemctl list-timers nature-backup.timer`.

Il monitor riceve POST HTTPS con `{"job":"nature-db","status":"ok"}` oppure `{"job":"nature-db","status":"failed"}`. Deve rispondere con HTTP 2xx e avvisare sia su errore sia in assenza del segnale atteso, per esempio entro 27 ore dall'ultimo successo giornaliero. L'assenza del segnale copre anche host spento, mount fallito prima dell'avvio e monitor irraggiungibile. Verificare che l'avviso arrivi al reperibile simulando un identificativo errato in staging.

L'uscita è 0 solo dopo il riscontro del monitor. Con uscita 1 esaminare la fase registrata da `journalctl -u nature-backup.service`. Se fallisce `heartbeat`, l'archivio è già pubblicato. Il trasferimento usa un nome temporaneo con suffisso `.part`. Prima del cambio di nome lo script rilegge la copia, la decifra e confronta SHA-256 con l'originale.

## Prova di recupero

Copiare un archivio finale `.gpg` in una cartella privata isolata. Eseguire i comandi da quella cartella con la chiave corrispondente. Proseguire solo se ogni comando termina con successo.

```sh
umask 077
gpg --batch --no-symkey-cache --pinentry-mode loopback --passphrase-file /etc/nature/backup-key --output recovered.dump --decrypt archive.gpg
pg_restore --list recovered.dump
```

Per PostgreSQL ripristinare con `pg_restore --exit-on-error --no-owner --no-acl` in un database di prova vuoto specificato con `-d`. Per SQLite cambiare il nome di uscita in `recovered.sqlite.gz`, decomprimere con `gzip -d recovered.sqlite.gz` e controllare con `sqlite3 -readonly recovered.sqlite 'PRAGMA integrity_check;'`. Verificare dati campione e lettura tramite API prima di considerare conclusa la prova. Registrare tempi, data dell'archivio e risultato, poi rimuovere le copie in chiaro di prova.
