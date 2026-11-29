const express = require('express');
const http = require('http');
const cors = require('cors');
const { sequelize } = require('./config/database');
require('./models'); // registra tutti i modelli + associazioni prima del sync
const environment = require('./config/environment');
const { logger } = require('./utils/logger');
const { loadTrainAndSaveModel } = require('./services/trainingService');
const { initRealtime } = require('./services/realtimeService');

const app = express();
const port = environment.port;

// ============================================================
// Routes
// ============================================================
const authRoutes = require('./routes/authRoutes');
const fireEventRoutes = require('./routes/fireEventRoutes');
const areaRoutes = require('./routes/areaRoutes');
const sensorRoutes = require('./routes/sensorRoutes');
const droneRoutes = require('./routes/droneRoutes');
const geminiRoutes = require('./routes/geminiRoutes');
const forestRoutes = require('./routes/forestRoutes');
const weatherDataRoutes = require('./routes/weatherDataRoutes');
const userRoutes = require('./routes/userRoutes');
const auditRoutes = require('./routes/auditRoutes');
const opsRoutes = require('./routes/opsRoutes');
const missionRoutes = require('./routes/missionRoutes');
const incidentRoutes = require('./routes/incidentRoutes');

// ============================================================
// Middleware globali
// ============================================================
app.use(express.json());
app.use(cors());
const rateLimiter = require('./middleware/rateLimiter');
app.use(rateLimiter);

// ============================================================
// Health endpoint per readiness probe (K8s / Brainverse_AI)
// ============================================================
app.get('/health', (_req, res) => {
  res.json({
    status: 'ok',
    service: 'the-imitatation-nature-ai',
    timestamp: new Date().toISOString(),
    uptime: process.uptime(),
  });
});

// ============================================================
// Endpoint radice
// ============================================================
app.get('/', (_req, res) => {
  res.json({
    name: 'The ImItatation Nature AI',
    version: '1.0.0',
    description: 'AI-powered wildfire detection and prevention system',
    orchestrated_by: 'Brainverse AI OS v7.1',
    health: '/health',
  });
});

// ============================================================
// Routes API — autenticazione JWT + RBAC (API "SaaS-ready")
// /auth è pubblico (register/login/refresh/logout). Sulle altre route le
// operazioni di SCRITTURA (POST/PUT/PATCH/DELETE) richiedono un JWT valido E
// un ruolo 'admin' o 'operator' — un 'viewer' autenticato può leggere (le GET
// restano pubbliche) ma nessuna mutazione. /api/users è protetto su TUTTI i
// metodi (lista sensibile) e le sue mutazioni richiedono 'admin' (gestione
// account, più sensibile delle mutazioni operative).
// ============================================================
const auth = require('./middleware/auth');
const requireRole = require('./middleware/rbac');
const isMutation = (req) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(req.method);
const protectMutations = (req, res, next) =>
  isMutation(req) ? auth(req, res, () => requireRole('admin', 'operator')(req, res, next)) : next();
const requireAdminMutations = (req, res, next) =>
  isMutation(req) ? requireRole('admin')(req, res, next) : next(); // req.userRole già impostato da `auth` a monte
// Variante per router montati SEMPRE dietro `auth`: evita la doppia verifica
// del JWT che `protectMutations` farebbe sulle mutazioni.
const requireOperatorMutations = (req, res, next) =>
  isMutation(req) ? requireRole('admin', 'operator')(req, res, next) : next();

app.use('/auth', rateLimiter.authLimiter, authRoutes);
app.use('/sensors', protectMutations, sensorRoutes);
app.use('/drones', protectMutations, droneRoutes);
app.use('/gemini', protectMutations, geminiRoutes);
app.use('/api/fire-events', protectMutations, fireEventRoutes);
app.use('/api/weather', protectMutations, weatherDataRoutes);
app.use('/api/users', auth, requireAdminMutations, userRoutes); // lista utenti sensibile -> auth su tutto, mutazioni -> admin
app.use('/api/audit', auth, requireRole('admin'), auditRoutes); // registro audit: sola lettura, admin-only
app.use('/api/ops', auth, opsRoutes); // aggregati console operativa: JWT su tutte le GET
app.use('/api/missions', auth, requireOperatorMutations, missionRoutes); // missioni: lettura autenticata, mutazioni operator+
app.use('/api/incidents', auth, requireOperatorMutations, incidentRoutes); // incidenti: lettura autenticata, mutazioni operator+
app.use('/api/areas', protectMutations, areaRoutes);
app.use('/api/classify', protectMutations, require('./routes/classificationRoutes'));
// forestRoutes è montato sul prefisso condiviso '/api': va registrato DOPO le
// route '/api/...' più specifiche, altrimenti le oscurerebbe.
app.use('/api', protectMutations, forestRoutes);

// ============================================================
// 404 Handler
// ============================================================
app.use((_req, res) => {
  res.status(404).json({ error: 'Route not found' });
});

// ============================================================
// Error handler — DEVE essere registrato DOPO le route.
// Express riconosce i gestori di errore dalla firma a 4 argomenti
// (err, req, res, next): se registrato prima delle route, gli errori
// lanciati dai controller non lo raggiungerebbero mai.
// ============================================================
app.use(require('./middleware/errorHandler'));

// ============================================================
// Servizi in background (ML training + MQTT) — avviati solo quando
// il server parte davvero, non al semplice require() del modulo,
// così i test possono importare l'app senza effetti collaterali.
// ============================================================
function initBackgroundServices() {
  loadTrainAndSaveModel()
    .then(() => logger.info('Model training completed'))
    .catch((error) => logger.error(`Error during model training: ${error.message}`));

  if (process.env.MQTT_BROKER_URL) {
    try {
      const mqtt = require('mqtt');
      const iotGateway = require('./services/iotGateway');
      const client = mqtt.connect(process.env.MQTT_BROKER_URL, {
        reconnectPeriod: 10000,
        connectTimeout: 30000,
      });
      iotGateway.init(client); // sottoscrive telemetria droni/sensori + comandi
      app.locals.mqttClient = client;
      app.locals.iotGateway = iotGateway;
      logger.info('IoT gateway (MQTT) initialized and attached to app.locals');
    } catch (mqttError) {
      logger.warn(`IoT gateway not available (non-blocking): ${mqttError.message}`);
    }
  } else {
    // Degradazione con grazia: il gateway resta in modalità "no broker" (i
    // publish dei comandi sono no-op che ritornano false). L'app gira lo stesso.
    require('./services/iotGateway').init(null);
    logger.info('MQTT broker not configured — IoT gateway in degraded mode');
  }
}

// ============================================================
// Avvio del server. La connessione al DB è "best effort": se il
// database non è raggiungibile, il server parte comunque per
// esporre /health e la superficie API (utile in demo/dev).
// ============================================================
async function startServer() {
  try {
    await sequelize.authenticate();
    logger.info('Database connection established successfully.');
    await sequelize.sync();
    logger.info('Database synchronized successfully.');
  } catch (error) {
    logger.error(`Database unavailable — continuing without DB: ${error.message}`);
  }

  initBackgroundServices();

  // Server HTTP esplicito così Socket.io può agganciarsi sopra Express e
  // condividere la stessa porta (telemetria droni/incendi in tempo reale).
  const server = http.createServer(app);
  initRealtime(server, { corsOrigin: process.env.CORS_ORIGIN });

  return server.listen(port, () => {
    logger.info(`Server (HTTP + Socket.io) is listening on port ${port}`);
  });
}

// Avvia il server solo se il file è eseguito direttamente
// (node src/app.js), non quando viene importato (es. dai test).
if (require.main === module) {
  startServer();
}

module.exports = app;
module.exports.startServer = startServer;
