// Enum e etichette allineati ai model Sequelize del backend.
export const SENSOR_TYPES = [
  'thermal',
  'smoke',
  'gas',
  'lidar',
  'motion',
  'light',
  'proximity',
  'vibration',
  'position',
  'biometric',
  'level',
  'seismic',
  'magnetic',
];

export const SENSOR_TYPE_LABEL = {
  thermal: 'Termico',
  smoke: 'Fumo',
  gas: 'Gas',
  lidar: 'LiDAR',
  motion: 'Movimento',
  light: 'Luce',
  proximity: 'Prossimità',
  vibration: 'Vibrazione',
  position: 'Posizione',
  biometric: 'Biometrico',
  level: 'Livello',
  seismic: 'Sismico',
  magnetic: 'Magnetico',
};

export const SENSOR_STATUSES = ['active', 'inactive', 'error'];

export const SENSOR_STATUS_LABEL = {
  active: 'Attivo',
  inactive: 'Inattivo',
  error: 'Errore',
};

export const AREA_RISK_OPTIONS = [
  { value: 'low', label: 'Bassa' },
  { value: 'medium', label: 'Media' },
  { value: 'high', label: 'Alta' },
];

export const USER_ROLES = ['admin', 'operator', 'viewer'];

export const USER_ROLE_OPTIONS = [
  { value: 'admin', label: 'Amministratore' },
  { value: 'operator', label: 'Operatore' },
  { value: 'viewer', label: 'Osservatore' },
];

// Il POST /sensors richiede tutti i campi: le versioni partono da valori
// plausibili, modificabili dall'operatore prima dell'invio.
export const SENSOR_FORM_DEFAULTS = {
  softwareVersion: '1.0.0',
  firmwareVersion: '1.0.0',
  hardwareVersion: '1.0',
};
