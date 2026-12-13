# Panoramica di Nature AI

Dopo l’accesso, la pagina `/` mostra gli incendi attivi, le aree, la flotta e i sensori.
La spia **In diretta** indica la connessione al canale degli eventi. Lo stato di ogni
drone è separato. Per un drone offline la posizione sulla mappa è l’ultima nota.
La data di aggiornamento si riferisce all’ultima lettura completa delle quattro liste.
Se una richiesta fallisce, il conteggio corrispondente resta indisponibile e si può
riprovare. Le liste vengono rilette alla riconnessione e al ritorno sulla scheda.

## Mappa

- Il selettore inquadra un’area. Il mirino mostra tutte le aree.
- Le linee di richiamo collegano i simboli ravvicinati ai punti geografici.
  Quando mancano le coordinate di un incendio, il popup segnala il centro area.
- Il menu **Livelli** permette di attivare lo storico e i centri delle aree.
  Il CSV include anche gli eventi estinti.
- La linea arancione è una proiezione indicativa basata sul vento.
  Aprirla per leggere l’intervallo e i limiti della stima. Il dato è destinato
  alla consultazione e richiede conferma sul campo.

## Rilievi e attribuzioni

I file WebP per Etna, Gennargentu e Aspromonte sono rappresentazioni altimetriche
locali. I colori sono convenzionali e non misurano la vegetazione. Le curve di
livello sono calcolate a intervalli di 100 m, con evidenza ogni 500 m.
Quando la vista non è coperta da un rilievo locale, la mappa usa le tessere
[© OpenStreetMap contributors](https://www.openstreetmap.org/copyright)
e richiede una connessione.

Dati [Terrain Tiles di Mapzen](https://registry.opendata.aws/terrain-tiles/),
consultati il 13 dicembre 2026 in formato Terrarium, zoom 12. Proiezione Web
Mercator. Elaborazione locale con ombreggiatura del rilievo e curve di livello.
[Attribuzioni delle fonti altimetriche](https://github.com/tilezen/joerd/blob/master/docs/attribution.md).

Europe terrain data produced using Copernicus data and information funded by the
European Union - EU-DEM layers. Global data sources include USGS (SRTM, GMTED2010)
and NOAA (ETOPO1). Per i riferimenti geografici dei versanti dell’Etna si veda
[Etna a piedi](https://www.sentierisiciliani.it/it/monti/etna).

## Controlli locali

Dalla radice del progetto, con le dipendenze installate nelle due cartelle,
eseguire `npm run lint`, `node --test frontend/tests/*.mjs` e
`npm --prefix frontend run build`. Per i test nel browser seguire
[la guida CI](CI.md). I casi della dashboard sono in
`frontend/e2e/panoramica.spec.js` e `frontend/e2e/dashboard-reports.spec.js`.
