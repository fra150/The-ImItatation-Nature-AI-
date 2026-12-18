// src/middleware/metrics.js
//
// Middleware HTTP + endpoint /metrics in formato Prometheus.
//
// L'endpoint è pensato per lo scraping interno (rete privata / reverse proxy).
// Se METRICS_TOKEN è impostata richiede Bearer token o header X-Metrics-Token;
// METRICS_ENABLED=false disabilita completamente l'endpoint (404).
'use strict';

const crypto = require('crypto');
const {
  incrementCounter,
  adjustGauge,
  observeHistogram,
} = require('../services/metricsService');

const IN_FLIGHT_METRIC = 'nature_http_requests_in_flight';
const REQUESTS_METRIC = 'nature_http_requests_total';
const DURATION_METRIC = 'nature_http_request_duration_seconds';
const EXCLUDED_PATHS = new Set(['/metrics']);

function resolveRoute(req) {
  try {
    const routePath = req && req.route && req.route.path;
    if (typeof routePath === 'string' || Array.isArray(routePath)) {
      const base = typeof req.baseUrl === 'string' ? req.baseUrl : '';
      const path = Array.isArray(routePath) ? routePath.join('|') : routePath;
      const combined = `${base}${path}`.replace(/\/+/g, '/');
      return (combined || '/').slice(0, 160);
    }
  } catch {
    // Fallback sotto: non vogliamo che una richiesta anomala rompa la risposta.
  }
  return 'unmatched';
}

function normalizeMethod(req) {
  const method = req && typeof req.method === 'string' ? req.method.toUpperCase() : '';
  return /^[A-Z]{2,10}$/.test(method) ? method : 'UNKNOWN';
}

function isExcludedRequest(req) {
  try {
    const raw = (req && (req.originalUrl || req.url)) || '';
    const path = String(raw).split('?')[0].split('#')[0] || '/';
    return EXCLUDED_PATHS.has(path);
  } catch {
    return false;
  }
}

function elapsedSeconds(startedAt, fallbackMs) {
  if (typeof process.hrtime.bigint === 'function' && typeof startedAt === 'bigint') {
    return Number(process.hrtime.bigint() - startedAt) / 1e9;
  }
  return Math.max(0, Date.now() - fallbackMs) / 1000;
}

function metricsMiddleware() {
  return function metricsMiddleware(req, res, next) {
    if (isExcludedRequest(req)) {
      if (typeof next === 'function') next();
      return;
    }

    const startedAt = typeof process.hrtime.bigint === 'function' ? process.hrtime.bigint() : null;
    const startedAtMs = Date.now();
    let completed = false;
    adjustGauge(IN_FLIGHT_METRIC, 1);

    const finish = () => {
      if (completed) return;
      completed = true;
      adjustGauge(IN_FLIGHT_METRIC, -1);
      try {
        const status = Number(res && res.statusCode) || 0;
        const labels = {
          method: normalizeMethod(req),
          route: resolveRoute(req),
          status: String(status),
        };
        incrementCounter(REQUESTS_METRIC, labels, 1);
        observeHistogram(DURATION_METRIC, elapsedSeconds(startedAt, startedAtMs), {
          method: labels.method,
          route: labels.route,
        });
      } catch {
        // Le metriche non devono mai influire sull'esito della richiesta.
      }
    };

    if (res && typeof res.on === 'function') {
      res.on('finish', finish);
      res.on('close', finish);
    }
    if (typeof next === 'function') next();
  };
}

function safeEqual(left, right) {
  const a = Buffer.from(String(left));
  const b = Buffer.from(String(right));
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function readPresentedToken(req) {
  const headers = (req && req.headers) || {};
  const authorization = headers.authorization;
  if (typeof authorization === 'string') {
    const match = authorization.match(/^Bearer\s+(.+)$/i);
    if (match) return match[1].trim();
  }
  const headerToken = headers['x-metrics-token'];
  if (typeof headerToken === 'string' && headerToken.trim()) return headerToken.trim();
  return null;
}

function metricsHandler({ env = process.env } = {}) {
  return function metricsEndpoint(req, res) {
    if (String(env.METRICS_ENABLED || '').toLowerCase() === 'false') {
      return res.status(404).json({ error: 'Route not found' });
    }
    const expected = typeof env.METRICS_TOKEN === 'string' ? env.METRICS_TOKEN : '';
    if (expected) {
      const presented = readPresentedToken(req);
      if (!presented || !safeEqual(presented, expected)) {
        res.setHeader('WWW-Authenticate', 'Bearer realm="metrics"');
        return res.status(401).json({ error: 'Unauthorized' });
      }
    }
    let body;
    try {
      // Require lazy per evitare cicli durante il boot e permettere ai test
      // di resettare il registro prima di renderizzare.
      body = require('../services/metricsService').renderMetrics();
    } catch {
      return res.status(500).json({ error: 'Metrics rendering failed' });
    }
    res.setHeader('Content-Type', 'text/plain; version=0.0.4; charset=utf-8');
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).send(body);
  };
}

module.exports = {
  metricsMiddleware,
  metricsHandler,
  resolveRoute,
  IN_FLIGHT_METRIC,
  REQUESTS_METRIC,
  DURATION_METRIC,
};
