import etna from '../assets/etna.webp';
import aspromonte from '../assets/aspromonte.webp';
import gennargentu from '../assets/gennargentu.webp';


// Dati altimetrici Mapzen / Copernicus, renderizzati in Web Mercator.
export const reliefs = [
  { image:etna, bounds:[[37.57941251343839,14.677734375],[37.92686760148134,15.380859375]],
    labels:[[37.7982,15.0289,'Piano Provenzana'],[37.7006,14.9984,'Rifugio Sapienza'],
      [37.736,15.062,'Valle del Bove'],[37.785,14.918,'Parco dell’Etna'],[37.693,15.105,'Zafferana Etnea'],
      [37.788,14.834,'Bronte'],[37.843,15.14,'Linguaglossa']] },
  { image:gennargentu, bounds:[[39.842286020743394,9.052734375],[40.17887331434696,9.580078125]] },
  { image:aspromonte, bounds:[[37.99616267972812,15.64453125],[38.34165619279593,16.171875]] },
];
