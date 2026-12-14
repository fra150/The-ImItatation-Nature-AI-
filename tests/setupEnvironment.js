// Several suites rebuild tables. Ignore developer database settings before
// loading dotenv, models or app modules. Integration drills use separate processes.
Object.assign(process.env, {
  NODE_ENV: 'test',
  DB_DIALECT: '',
  DB_STORAGE: ':memory:',
  DATABASE_URL: '',
  MQTT_BROKER_URL: '',
});
