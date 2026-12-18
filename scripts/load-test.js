#!/usr/bin/env node
'use strict';

// Load test HTTP leggero con concorrenza limitata e soglie di accettazione.
// Nessuna dipendenza esterna; pensato per smoke/load locali o staging.
// Uso: node scripts/load-test.js --url https://staging.example.com --path /health/ready
//        [--requests 100] [--concurrency 10] [--timeout-ms 5000]
//        [--max-error-rate 0.01] [--max-p95-ms 2000] [--ca-file FILE]
//        [--insecure] [--json]
const fs = require('node:fs');
const http = require('node:http');
const https = require('node:https');

const DEFAULT_REQUESTS = 100;
const DEFAULT_CONCURRENCY = 10;
const DEFAULT_TIMEOUT_MS = 5000;
const DEFAULT_MAX_ERROR_RATE = 0.01;
const DEFAULT_MAX_P95_MS = 2000;
const MAX_REQUESTS = 1000000;

function round(value, decimals = 2) {
  const factor = 10 ** decimals;
  return Math.round(Number(value) * factor) / factor;
}

function percentile(sortedValues, fraction) {
  if (!Array.isArray(sortedValues) || sortedValues.length === 0) return 0;
  const index = Math.max(
    0,
    Math.min(sortedValues.length - 1, Math.ceil(fraction * sortedValues.length) - 1),
  );
  return sortedValues[index];
}

function summarizeLatencies(durations) {
  if (!durations.length) {
    return { min: 0, mean: 0, p50: 0, p90: 0, p95: 0, p99: 0, max: 0 };
  }
  const sorted = [...durations].sort((left, right) => left - right);
  const total = sorted.reduce((sum, value) => sum + value, 0);
  return {
    min: round(sorted[0]),
    mean: round(total / sorted.length),
    p50: round(percentile(sorted, 0.5)),
    p90: round(percentile(sorted, 0.9)),
    p95: round(percentile(sorted, 0.95)),
    p99: round(percentile(sorted, 0.99)),
    max: round(sorted[sorted.length - 1]),
  };
}

function elapsedMs(startedAt) {
  return Number(process.hrtime.bigint() - startedAt) / 1e6;
}

function createRequester({
  url,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  ca,
  insecure = false,
  headers = {},
} = {}) {
  let target;
  try {
    target = new URL(url);
  } catch (_) {
    throw new Error(`URL non valido: ${url}`);
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    throw new Error(`Protocollo non supportato: ${target.protocol}`);
  }
  const transport = target.protocol === 'https:' ? https : http;
  return function requestOnce() {
    return new Promise((resolve) => {
      const startedAt = process.hrtime.bigint();
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        resolve({ ...result, durationMs: elapsedMs(startedAt) });
      };
      let req;
      try {
        req = transport.request(
          target,
          {
            method: 'GET',
            headers: { accept: '*/*', connection: 'close', ...headers },
            ca,
            rejectUnauthorized: !insecure,
            agent: false,
            signal: AbortSignal.timeout(timeoutMs),
          },
          (res) => {
            res.resume();
            res.on('end', () => {
              const status = res.statusCode;
              const ok = status >= 200 && status < 300;
              finish({ ok, status, error: ok ? null : `HTTP ${status}` });
            });
            res.on('error', (error) => {
              finish({ ok: false, status: res.statusCode || 0, error: error.message });
            });
          },
        );
      } catch (error) {
        finish({ ok: false, status: 0, error: error.message });
        return;
      }
      req.on('error', (error) => {
        const timedOut =
          error &&
          (error.name === 'TimeoutError' ||
            error.name === 'AbortError' ||
            error.code === 'ABORT_ERR');
        finish({
          ok: false,
          status: 0,
          error: timedOut ? `timeout dopo ${timeoutMs}ms` : error.message,
        });
      });
      req.end();
    });
  };
}

function normalizeOutcome(outcome, fallbackDurationMs) {
  const status = Number(outcome && outcome.status) || 0;
  const error = outcome && outcome.error ? String(outcome.error) : null;
  const ok = Boolean(outcome && outcome.ok);
  const duration = Number(outcome && outcome.durationMs);
  return {
    ok,
    status,
    error: ok ? null : error || (status ? `HTTP ${status}` : 'errore sconosciuto'),
    durationMs: Number.isFinite(duration) && duration >= 0 ? duration : Math.max(0, fallbackDurationMs),
  };
}

async function runLoadTest({
  url,
  requests = DEFAULT_REQUESTS,
  concurrency = DEFAULT_CONCURRENCY,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  ca,
  insecure = false,
  headers = {},
  requestImpl,
} = {}) {
  const totalRequests = Number(requests);
  const workers = Number(concurrency);
  if (!Number.isInteger(totalRequests) || totalRequests < 1 || totalRequests > MAX_REQUESTS) {
    throw new Error(`requests deve essere un intero tra 1 e ${MAX_REQUESTS}`);
  }
  if (!Number.isInteger(workers) || workers < 1 || workers > Math.min(totalRequests, 1000)) {
    throw new Error('concurrency deve essere un intero tra 1 e min(requests, 1000)');
  }
  const runRequest =
    requestImpl ||
    createRequester({ url, timeoutMs, ca, insecure, headers });
  if (typeof runRequest !== 'function') throw new Error('requestImpl deve essere una funzione');

  const startedAt = process.hrtime.bigint();
  const results = new Array(totalRequests);
  let nextIndex = 0;
  let active = 0;
  let maxActive = 0;

  async function worker() {
    for (;;) {
      const index = nextIndex;
      nextIndex += 1;
      if (index >= totalRequests) return;
      active += 1;
      if (active > maxActive) maxActive = active;
      const requestStarted = process.hrtime.bigint();
      let outcome;
      try {
        outcome = await runRequest();
      } catch (error) {
        outcome = { ok: false, status: 0, error: error.message || String(error) };
      }
      active -= 1;
      results[index] = normalizeOutcome(outcome, elapsedMs(requestStarted));
    }
  }

  await Promise.all(Array.from({ length: workers }, () => worker()));
  const totalMs = elapsedMs(startedAt);

  const statusCounts = {};
  const errorCounts = {};
  let okCount = 0;
  for (const result of results) {
    const key = String(result.status);
    statusCounts[key] = (statusCounts[key] || 0) + 1;
    if (result.ok) okCount += 1;
    else errorCounts[result.error] = (errorCounts[result.error] || 0) + 1;
  }
  const errors = totalRequests - okCount;
  const errorSamples = Object.entries(errorCounts)
    .sort((left, right) => right[1] - left[1])
    .slice(0, 5)
    .map(([message, count]) => ({ message, count }));

  return {
    url: requestImpl ? null : url,
    requests: totalRequests,
    concurrency: workers,
    maxConcurrency: maxActive,
    completed: results.length,
    ok: okCount,
    errors,
    errorRate: round(errors / totalRequests, 4),
    statusCounts,
    errorSamples,
    latencyMs: summarizeLatencies(results.map((result) => result.durationMs)),
    totalMs: round(totalMs),
    requestsPerSecond: totalMs > 0 ? round(totalRequests / (totalMs / 1000)) : 0,
  };
}

function evaluateThresholds(
  summary,
  { maxErrorRate = DEFAULT_MAX_ERROR_RATE, maxP95Ms = DEFAULT_MAX_P95_MS } = {},
) {
  const violations = [];
  if (!summary || typeof summary !== 'object') {
    return { ok: false, violations: ['riepilogo mancante'] };
  }
  if (summary.errorRate > maxErrorRate) {
    violations.push(
      `error rate ${(summary.errorRate * 100).toFixed(2)}% > ${(maxErrorRate * 100).toFixed(2)}%`,
    );
  }
  if (summary.latencyMs && summary.latencyMs.p95 > maxP95Ms) {
    violations.push(`p95 ${summary.latencyMs.p95}ms > ${maxP95Ms}ms`);
  }
  return { ok: violations.length === 0, violations };
}

function parseArgs(argv, env = process.env) {
  const options = {
    url: env.LOAD_URL || null,
    path: '/health',
    requests: DEFAULT_REQUESTS,
    concurrency: DEFAULT_CONCURRENCY,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    maxErrorRate: DEFAULT_MAX_ERROR_RATE,
    maxP95Ms: DEFAULT_MAX_P95_MS,
    caFile: env.LOAD_CA_FILE || null,
    insecure: false,
    json: false,
    help: false,
  };
  const withValue = (arg, flag, index) => {
    if (arg === flag) {
      const value = argv[index + 1];
      if (value === undefined) throw new Error(`${flag} richiede un valore`);
      return { value, nextIndex: index + 1 };
    }
    if (arg.startsWith(`${flag}=`)) {
      return { value: arg.slice(flag.length + 1), nextIndex: index };
    }
    return null;
  };
  const numericFlags = [
    ['--requests', 'requests', 'int'],
    ['--concurrency', 'concurrency', 'int'],
    ['--timeout-ms', 'timeoutMs', 'int'],
    ['--max-error-rate', 'maxErrorRate', 'float'],
    ['--max-p95-ms', 'maxP95Ms', 'float'],
  ];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--json') options.json = true;
    else if (arg === '--insecure') options.insecure = true;
    else {
      const stringFlags = [
        ['--url', 'url'],
        ['--path', 'path'],
        ['--ca-file', 'caFile'],
      ];
      let matched = false;
      for (const [flag, key] of stringFlags) {
        const parsed = withValue(arg, flag, index);
        if (parsed) {
          options[key] = parsed.value;
          index = parsed.nextIndex;
          matched = true;
          break;
        }
      }
      if (matched) continue;
      for (const [flag, key, kind] of numericFlags) {
        const parsed = withValue(arg, flag, index);
        if (!parsed) continue;
        const value = Number(parsed.value);
        if (!Number.isFinite(value)) throw new Error(`${flag} richiede un numero`);
        options[key] = kind === 'int' ? Math.floor(value) : value;
        index = parsed.nextIndex;
        matched = true;
        break;
      }
      if (!matched) throw new Error(`Argomento non riconosciuto: ${arg}`);
    }
  }
  if (options.help) return options;
  if (!options.url) throw new Error('--url obbligatorio (oppure LOAD_URL)');
  if (!options.path.startsWith('/')) throw new Error('--path deve iniziare con /');
  if (!Number.isInteger(options.requests) || options.requests < 1 || options.requests > MAX_REQUESTS) {
    throw new Error(`--requests deve essere un intero tra 1 e ${MAX_REQUESTS}`);
  }
  if (!Number.isInteger(options.concurrency) || options.concurrency < 1) {
    throw new Error('--concurrency deve essere un intero >= 1');
  }
  if (!Number.isFinite(options.timeoutMs) || options.timeoutMs < 50 || options.timeoutMs > 120000) {
    throw new Error('--timeout-ms deve essere tra 50 e 120000');
  }
  if (options.maxErrorRate < 0 || options.maxErrorRate > 1) {
    throw new Error('--max-error-rate deve essere tra 0 e 1');
  }
  if (options.maxP95Ms <= 0) throw new Error('--max-p95-ms deve essere > 0');
  if (options.caFile && !fs.existsSync(options.caFile)) {
    throw new Error(`--ca-file: file non trovato (${options.caFile})`);
  }
  return options;
}

function usage() {
  return [
    'Uso: node scripts/load-test.js --url URL [opzioni]',
    '',
    '  --url URL             origine di base (es. https://staging.example.com)',
    '  --path PATH           path GET da colpire (default: /health)',
    '  --requests N          numero totale richieste (default: 100)',
    '  --concurrency N       richieste concorrenti massime (default: 10)',
    '  --timeout-ms N        timeout per richiesta (default: 5000)',
    '  --max-error-rate F    soglia errori 0..1 (default: 0.01)',
    '  --max-p95-ms N        soglia latenza p95 in ms (default: 2000)',
    '  --ca-file FILE        CA personalizzata per TLS',
    '  --insecure            non verifica il certificato TLS (solo collaudo locale)',
    '  --json                output JSON',
    '  -h, --help            mostra questo aiuto',
  ].join('\n');
}

function formatSummary(summary, thresholds) {
  const lines = [];
  lines.push(
    `Load test GET ${summary.url}: ${summary.requests} richieste, concorrenza ${summary.concurrency} ` +
      `(max attiva ${summary.maxConcurrency})`,
  );
  lines.push(
    `  successi ${summary.ok}/${summary.requests} (${(summary.errorRate * 100).toFixed(2)}% errori), ` +
      `status ${JSON.stringify(summary.statusCounts)}`,
  );
  lines.push(
    `  latenza ms: min ${summary.latencyMs.min}, p50 ${summary.latencyMs.p50}, ` +
      `p90 ${summary.latencyMs.p90}, p95 ${summary.latencyMs.p95}, p99 ${summary.latencyMs.p99}, ` +
      `max ${summary.latencyMs.max}, media ${summary.latencyMs.mean}`,
  );
  lines.push(
    `  ${summary.requestsPerSecond} req/s in ${summary.totalMs} ms` +
      (summary.errorSamples.length > 0
        ? `; errori: ${summary.errorSamples.map((item) => `${item.message} x${item.count}`).join(', ')}`
        : ''),
  );
  lines.push(
    thresholds.ok
      ? '  SOGLIE OK'
      : `  SOGLIE FALLITE: ${thresholds.violations.join('; ')}`,
  );
  return lines.join('\n');
}

async function main(argv = process.argv.slice(2), io = {}) {
  const writeOut = io.stdout || ((text) => process.stdout.write(text));
  const writeErr = io.stderr || ((text) => process.stderr.write(text));
  let options;
  try {
    options = parseArgs(argv, io.env || process.env);
  } catch (error) {
    writeErr(`${error.message}\n${usage()}\n`);
    return { exitCode: 2 };
  }
  if (options.help) {
    writeOut(`${usage()}\n`);
    return { exitCode: 0 };
  }
  try {
    const target = new URL(options.path, options.url).toString();
    const ca = options.caFile ? fs.readFileSync(options.caFile) : null;
    const summary = await runLoadTest({
      url: target,
      requests: options.requests,
      concurrency: options.concurrency,
      timeoutMs: options.timeoutMs,
      ca,
      insecure: options.insecure,
    });
    const thresholds = evaluateThresholds(summary, {
      maxErrorRate: options.maxErrorRate,
      maxP95Ms: options.maxP95Ms,
    });
    if (options.json) {
      writeOut(`${JSON.stringify({ ...summary, thresholds }, null, 2)}\n`);
    } else {
      if (options.insecure) writeErr('ATTENZIONE: verifica TLS disabilitata (--insecure).\n');
      writeOut(`${formatSummary(summary, thresholds)}\n`);
    }
    return { exitCode: thresholds.ok ? 0 : 1, summary, thresholds };
  } catch (error) {
    writeErr(`Errore load test: ${error.message}\n`);
    return { exitCode: 2 };
  }
}

if (require.main === module) {
  main()
    .then(({ exitCode }) => {
      process.exitCode = exitCode;
    })
    .catch((error) => {
      console.error(`Errore load test: ${error.message}`);
      process.exitCode = 2;
    });
}

module.exports = {
  DEFAULT_REQUESTS,
  DEFAULT_CONCURRENCY,
  DEFAULT_TIMEOUT_MS,
  DEFAULT_MAX_ERROR_RATE,
  DEFAULT_MAX_P95_MS,
  percentile,
  summarizeLatencies,
  createRequester,
  runLoadTest,
  evaluateThresholds,
  parseArgs,
  usage,
  formatSummary,
  main,
};
