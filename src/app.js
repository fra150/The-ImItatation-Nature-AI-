const express = require('express');
const http = require('http');
const cors = require('cors');
const cookieParser = require('cookie-parser');
const { sequelize } = require('./config/database');
require('./models'); // registra tutti i modelli + associazioni prima del sync
const environment = require('./config/environment');
const { logger } = require('./utils/logger');
const { initRealtime } = require('./services/realtimeService');
const { securityHeaders, buildCorsOptions, buildOriginGuard } = require('./middleware/security');
const { requestId, accessLog } = require('./middleware/requestContext');
const { metricsMiddleware, metricsHandler } = require('./middleware/metrics');
const { buildHttpsRedirect } = require('./middleware/httpsRedirect');
const { buildCsrfGuard } = require('./middleware/csrf');
const { liveness, healthSnapshot } = require('./services/healthService');

const app = express();
const port = environment.port;
app.locals.startedAt = new Date();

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
app.disable('x-powered-by');
// Dietro reverse proxy (nginx/Traefik/cloud LB) serve per IP e rate limit
// corretti. Default: disattivato (non fidarsi di X-Forwarded-For in locale).
if (process.env.TRUST_PROXY) {
  const value = process.env.TRUST_PROXY;
  app.set('trust proxy', value === 'true' ? 1 : value === 'false' ? false : Number(value) || value);
}

// Ordine: request id → access log → header di sicurezza → redirect HTTPS
// (se FORCE_HTTPS=true) → CORS → blocco Origin non consentite → body parsing →
// cookie → guard CSRF → rate limit → route. Il redirect sta DOPO gli header
// così anche la risposta 308 porta HSTS e gli altri header di sicurezza.
app.use(requestId());
app.use(metricsMiddleware());
app.use(accessLog());
app.use(securityHeaders);
app.use(buildHttpsRedirect());
app.use(cors(buildCorsOptions()));
app.use(buildOriginGuard());
app.use(express.json({ limit: process.env.JSON_BODY_LIMIT || '1mb' }));
// Necessario per leggere il refresh token dal cookie HttpOnly (/auth/refresh).
app.use(cookieParser());
// CSRF double-submit: sulle mutazioni che portano il cookie di refresh deve
// arrivare anche X-CSRF-Token identico al cookie csrf_token. Le richieste
// bearer-only / senza cookie (curl, job, test legacy) non sono toccate.
app.use(buildCsrfGuard());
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

// Liveness: il processo risponde. Non tocca DB/MQTT (un probe non deve
// riavviare l'app solo perché il DB è momentaneamente lento).
app.get('/health/live', async (_req, res) => {
  res.json(await liveness());
});

// Readiness: DB raggiungibile (+ MQTT se configurato). 503 = non pronto a
// ricevere traffico; il load balancer lo toglie dal pool senza ucciderlo.
app.get('/health/ready', async (_req, res) => {
  const snapshot = await healthSnapshot({
    sequelize,
    mqttClient: app.locals.mqttClient || null,
    mqttStatus: app.locals.iotGateway?.getConnectionStatus(),
    startedAt: app.locals.startedAt,
  });
  res.status(snapshot.status === 'ok' ? 200 : 503).json(snapshot);
});

// ============================================================
// Metriche Prometheus (scraping interno; token opzionale via METRICS_TOKEN)
// ============================================================
app.get('/metrics', metricsHandler());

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
    metrics: '/metrics',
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
// Servizi in background (MQTT) — avviati solo quando il server parte davvero,
// non al semplice require() del modulo, così i test possono importare l'app
// senza effetti collaterali.
// ============================================================
function initBackgroundServices() {
  // Il training TensorFlow all'avvio è stato rimosso: addestrava un modello
  // su dati casuali a ogni boot, senza alcun uso nel prodotto. Il modello di
  // classificazione vera vive in src/services/classificationService/.
  const iotGateway = require('./services/iotGateway');
  app.locals.iotGateway = iotGateway;
  if (process.env.MQTT_BROKER_URL) {
    try {
      const mqtt = require('mqtt');
      const client = mqtt.connect(process.env.MQTT_BROKER_URL, {
        resubscribe: false,
        reconnectPeriod: 10000,
        connectTimeout: 30000,
      });
      iotGateway.init(client); // sottoscrive telemetria droni/sensori + comandi
      app.locals.mqttClient = client;
      logger.info('IoT gateway (MQTT) initialized and attached to app.locals');
    } catch {
      iotGateway.init(null);
      logger.warn('IoT gateway not available (non-blocking)');

    }
  } else {
    // Degradazione con grazia: il gateway resta in modalità "no broker" (i
    // publish dei comandi sono no-op che ritornano false). L'app gira lo stesso.
    iotGateway.init(null);
    logger.info('MQTT broker not configured — IoT gateway in degraded mode');
  }

  // Retention telemetria/token scaduti: job periodico opzionale, spento da
  // TELEMETRY_RETENTION_ENABLED=false. Non parte nei test (solo startServer).
  const retention = require('./services/retentionService');
  app.locals.retentionTimer = retention.startRetentionJob();
}

// SQLite in dev può auto-creare lo schema (comodo). In produzione lo schema
// NON si tocca a runtime: lo gestiscono le migrazioni (`scripts/migrate.js`).
// Override espliciti: DB_SYNC=true|false.
function shouldSyncDatabase() {
  if (process.env.DB_SYNC === 'true') return true;
  if (process.env.DB_SYNC === 'false') return false;
  // Dialect risolto da Sequelize (considera anche DATABASE_URL), non solo
  // DB_DIALECT: un Postgres via URL non deve mai subire sync in dev.
  return process.env.NODE_ENV !== 'production' && sequelize.getDialect() === 'sqlite';
}

function installGracefulShutdown(server) {
  let shuttingDown = false;

  const shutdown = (signal) => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`Received ${signal}: shutting down gracefully...`);

    const forceTimer = setTimeout(() => {
      logger.error('Graceful shutdown timed out: forcing exit');
      process.exit(1);
    }, Number(process.env.SHUTDOWN_TIMEOUT_MS || 10000));
    forceTimer.unref();

    try {
      const io = require('./services/realtimeService').getIo();
      if (io) io.close();
    } catch (error) {
      logger.warn(`Socket.io close failed: ${error.message}`);
    }

    app.locals.iotGateway?.stop();
    require('./services/retentionService').stopRetentionJob();
    const mqttClient = app.locals.mqttClient;
    if (mqttClient && typeof mqttClient.end === 'function') {
      try {
        mqttClient.on('error', () => logger.warn('MQTT shutdown error'));
        mqttClient.end(true);
      } catch {
        logger.warn('MQTT close failed');
      }
    }

    server.close(async () => {
      try {
        await sequelize.close();
      } catch (error) {
        logger.warn(`Database close failed: ${error.message}`);
      }
      clearTimeout(forceTimer);
      logger.info('Shutdown complete');
      process.exit(0);
    });
  };

  process.once('SIGTERM', () => shutdown('SIGTERM'));
  process.once('SIGINT', () => shutdown('SIGINT'));
}

// ============================================================
// Avvio del server. In dev la connessione al DB è "best effort" (l'app parte
// anche senza DB, utile in demo). Con DB_REQUIRED=true l'avvio fallisce invece
// di servire un'API che non può leggere né scrivere.
// ============================================================
async function startServer() {
  app.locals.startedAt = new Date();

  try {
    await sequelize.authenticate();
    logger.info('Database connection established successfully.');

    if (shouldSyncDatabase()) {
      await sequelize.sync();
      logger.info('Database synchronized (dev SQLite; in produzione usare le migrazioni).');
    } else {
      logger.info('Database sync skipped: schema gestito da scripts/migrate.js.');
    }
  } catch (error) {
    logger.error(`Database unavailable: ${error.message}`);
    if (process.env.DB_REQUIRED === 'true') {
      logger.error('DB_REQUIRED=true: avvio interrotto perché il database non è raggiungibile');
      process.exit(1);
    }
    logger.warn('Continuo senza DB (modalità degradata).');
  }

  initBackgroundServices();

  // Server HTTP esplicito così Socket.io può agganciarsi sopra Express e
  // condividere la stessa porta (telemetria droni/incendi in tempo reale).
  const server = http.createServer(app);
  if (process.env.REQUEST_TIMEOUT_MS) {
    server.requestTimeout = Number(process.env.REQUEST_TIMEOUT_MS);
  }
  if (process.env.HEADERS_TIMEOUT_MS) {
    server.headersTimeout = Number(process.env.HEADERS_TIMEOUT_MS);
  }
  if (process.env.KEEP_ALIVE_TIMEOUT_MS) {
    server.keepAliveTimeout = Number(process.env.KEEP_ALIVE_TIMEOUT_MS);
  }
  initRealtime(server);
  installGracefulShutdown(server);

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
