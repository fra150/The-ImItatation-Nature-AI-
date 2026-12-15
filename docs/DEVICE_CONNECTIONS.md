# Collegamenti e telemetria

## Simulazione senza hardware

Aprire **Centro operativo → Risorse → Connessioni**, scegliere **Simulatore**,
poi **Drone** o **Sensore IoT** e premere **Avvia simulazione**. Ogni 1,5 s
circa il browser propone una misura al server. Il monitor mostra le ultime sei
ricezioni. **Interrompi** ferma il flusso. Cambiare sezione chiude la sessione.

Questa anteprima usa solo `POST /api/ops/devices/preview` con JWT. Il server
convalida i valori e restituisce la misura senza salvarla o pubblicarla.
Funziona anche senza broker e senza dispositivi registrati. La lista sottostante
mostra separatamente i record della piattaforma. Un broker connesso è indicato
come **In ascolto** solo dopo la conferma di tutte le sottoscrizioni.

Per provare anche il trasporto da terminale, con Docker attivo, installare le
dipendenze nella radice e in frontend, quindi eseguire dalla radice

```sh
npm run drill:devices
```

La prova crea un broker Mosquitto temporaneo sulla sola interfaccia locale
e su porta casuale, SQLite in memoria e un server HTTP temporaneo. Simula
un drone, verifica lo storico e Socket.IO, riconnette il client MQTT e simula
un sensore. Controlla la lettura via API e l'assenza di incidenti, poi rimuove
il container. Non usa il broker configurato per l'applicazione.

## Ingressi disponibili

| Sorgente | Formato | Stato |
| --- | --- | --- |
| Simulatore nel browser | JSON di esempio via HTTP | Disponibile di default |
| MQTT | JSON UTF-8 tramite MQTT.js | Richiede broker configurato |
| BLE temperatura | Environmental Sensing 181A, caratteristica 2A6E | Prove con periferica simulata |
| BLE batteria | Battery Service 180F, caratteristica 2A19 | Prove con periferica simulata |
| BLE Nordic UART | TX 6e400003-b5a3-f393-e0a9-e50e24dcca9e | JSON intero o righe terminate da LF |
| USB seriale | 115200 baud, un JSON per riga con LF | Prove con porta simulata |
| USB MAVLink 1 e 2 | 57600 o 115200 baud e System ID da 1 a 255 | Lettura di GLOBAL_POSITION_INT e SYS_STATUS su frame sintetici |

La ricezione MAVLink controlla il CRC e separa i sistemi per ID. La quota è
relativa al punto di partenza e la velocità è orizzontale. I frame MAVLink 2
firmati sono esclusi. Non vengono inviati comandi alla porta o alla radio.
Il decoder presuppone che il dispositivo produca già il flusso. Riferimenti
di implementazione [formato MAVLink](https://mavlink.io/en/guide/serialization.html)
e [definizioni dei messaggi](https://github.com/mavlink/c_library_v2).

## Dati e autorizzazioni

- `GET /api/ops/devices` richiede un account autenticato. La schermata
  aggiorna l'inventario ogni 15 secondi e su richiesta. Il server conserva
  l'ultima lettura di un massimo di 2.048 sensori nella memoria del processo.
  Al riavvio il dato si perde. Lo stato amministrativo di un sensore e la
  ricezione di una lettura sono informazioni distinte.
- Il collegamento fisico via browser è opzionale. Lasciare
  `DEVICE_BRIDGE_ENABLED=false` durante le simulazioni. Solo con il valore
  `true`, un operatore o amministratore può scegliere una destinazione
  registrata e autorizzare il browser su HTTPS o localhost. Il browser deve
  supportare Web Serial o Web Bluetooth. Non sono previste scansioni automatiche.
- Il browser aggrega le misure dello stesso dispositivo fino all'invio successivo.
  Le richieste usano `POST /api/ops/devices/drones/{id}/telemetry` oppure
  `POST /api/ops/devices/sensors/{id}/telemetry` con JWT e ID numerico del
  database. I dati dei droni aggiornano lo stato della flotta. Per lo storico
  servono insieme latitude, longitude, altitude e speed. Le misure dei sensori
  via HTTP sono di solo monitoraggio e non avviano procedure antincendio.
- **MQTT operativo è distinto dall'anteprima**. `DEVICE_BRIDGE_ENABLED`
  controlla solo l'ingresso HTTP. I messaggi MQTT ordinari dei sensori
  possono attivare il flusso incendi esistente. Per le prove usare il comando
  isolato sopra. Il broker di sviluppo anonimo è pubblicato su 127.0.0.1.
  Per un impianto reale predisporre autenticazione, TLS e permessi per topic
  dedicati a ciascun dispositivo. Non esporre il broker anonimo su Internet.

## Formato comune

I topic sono `drones/{identifier}/telemetry` con ripiego sull'ID numerico e
`sensors/{id}/telemetry` con ID numerico. Evitare identificativi di droni
numerici coincidenti con gli ID di altri droni. Esempi di misure

```json
{"latitude":37.75,"longitude":14.994,"altitude":45,"speed":3,"batteryLevel":91,"linkQuality":82}
```

```json
{"temperature":23.5,"humidity":46,"batteryLevel":80}
```

Usare numeri JSON finiti, latitudine e longitudine sempre insieme, quote
in metri, velocità in m/s, direzione in gradi, temperatura in °C, umidità,
batteria, smokeLevel e linkQuality in percentuale. Sensori generici possono
inviare `value` con unità concordata, oppure `co2`, `pressure`, `light`,
`distance` o `motion` (0 o 1). Limiti in `src/services/deviceReadings.js`.
Il gateway scarta i campi estranei e rifiuta la lettura se manca una misura
riconosciuta o un valore riconosciuto è fuori intervallo. Limite per messaggio
MQTT 16 KiB, per riga seriale JSON 4 KiB. I messaggi retained consegnati al
momento della sottoscrizione non vengono trattati come telemetria nuova.

Prima di qualsiasi uso reale restano da verificare il modello specifico,
le unità, la qualità dei dati e la perdita di collegamento sul banco di prova.
Non è stato collaudato alcun drone reale né un collegamento proprietario DJI.
