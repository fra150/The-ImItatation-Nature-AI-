# Migrazioni database

Le migrazioni sono file JavaScript CommonJS applicati in ordine lessicografico
dal runner `scripts/migrate.js` (nessuna dipendenza extra). Lo stato è tracciato
nella tabella `SequelizeMeta` (una riga per file applicato).

## Comandi

```bash
# Applica tutte le migrazioni mancanti
node scripts/migrate.js up

# Applica fino a una migrazione inclusa (nome file o prefisso timestamp)
node scripts/migrate.js up --to 20261130000000-initial-schema.js

# Annulla l'ultima migrazione applicata
node scripts/migrate.js down

# Annulla fino a lasciare applicata la migrazione indicata (esclusa)
node scripts/migrate.js down --to 20261130000000-initial-schema.js

# Stato applied/pending
node scripts/migrate.js status

# Aiuto
node scripts/migrate.js --help
```

Exit code: `0` successo, `1` errore di esecuzione/migrazione, `2` uso errato.

Il comando `status` legge lo schema senza creare `SequelizeMeta`. Se la tabella manca,
tutte le migrazioni risultano in attesa. Anche `down` senza destinazione lascia
intatto un database vuoto. Con `down --to` la destinazione deve essere già applicata.

## Convenzioni

- **Nome file**: `YYYYMMDDHHmmss-descrizione-breve.js` (timestamp UTC). L'ordine
  di esecuzione è quello alfabetico, quindi non rinominare file già applicati.
- **Export**: ogni file esporta `{ up, down }`:

  ```js
  'use strict';

  async function up(queryInterface, Sequelize, { transaction } = {}) {
    await queryInterface.createTable('Esempio', { /* ... */ }, { transaction });
  }

  async function down(queryInterface, Sequelize, { transaction } = {}) {
    await queryInterface.dropTable('Esempio', { transaction });
  }

  module.exports = { up, down };
  ```

- **Una transazione per migrazione**: `up`/`down` ricevono `{ transaction }` come
  terzo argomento e devono passarlo a ogni operazione (`createTable`,
  `addIndex`, `bulkInsert`, ...). Su PostgreSQL e SQLite il rollback è reale;
  su MySQL il DDL è auto-commit e non può essere annullato (limite del motore).
- **Non importare i modelli** (`src/models/*`): la migrazione descrive lo schema
  con `queryInterface`/`Sequelize`, così resta stabile anche se i modelli
  cambiano in futuro.
- **`down` obbligatorio e reversibile**: droppare nello stesso ordine inverso
  alle foreign key. Rimuovere indici/constraint creati esplicitamente.
- **PostgreSQL ENUM**: ogni colonna ENUM deve avere un `enumName` univoco
  (es. `enum_Areas_riskLevel`). Nel `down`, dopo il drop delle tabelle, chiamare
  `queryInterface.dropEnum(enumName, { transaction })` solo su Postgres,
  altrimenti un nuovo `up` fallisce con "type already exists". Su SQLite/MySQL
  l'ENUM è un TEXT/VARCHAR e `dropEnum` non serve.
- **Compatibilità SQLite + PostgreSQL**: usare i tipi Sequelize (`Sequelize.JSON`,
  `Sequelize.DATE`, `Sequelize.BOOLEAN`, ...) e evitare SQL specifico del motore.
  I nomi tabella/colonna con maiuscole (es. `Sensors.AreaId`) vanno mantenuti
  esattamente come nei modelli.
- **Test**: aggiungere/aggiornare i test in `tests/migrations.test.js` (SQLite
  `:memory:` dedicato; mai il database reale).

## Prima migrazione

`20261130000000-initial-schema.js` rispecchia lo schema dei modelli esistenti:
`Areas`, `Sensors`, `Drones`, `FireEvents`, `WeatherData`, `users`,
`refresh_tokens`, `audit_logs`, `drone_data`, `missions`, `ForestData`.

Per un database di sviluppo già creato con `sequelize.sync()` le tabelle
esistono già: non lanciare `up` su quel file, oppure ricrea il DB da zero
(`npm run seed` è distruttivo: fa `sync({ force: true })`). In produzione il
database deve nascere dalle migrazioni, non da `sync()`.
