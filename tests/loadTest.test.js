'use strict';

// Load test leggero: concorrenza limitata, errori, timeout, soglie, CLI.
const http = require('node:http');
const {
  percentile,
  summarizeLatencies,
  createRequester,
  runLoadTest,
  evaluateThresholds,
  parseArgs,
  main,
} = require('../scripts/load-test');

async function listen(handler) {
  const server = http.createServer(handler);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  return {
    server,
    url: `http://127.0.0.1:${port}`,
    close: async () => {
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function capture() {
  const out = { stdout: '', stderr: '' };
  return {
    out,
    io: {
      env: {},
      stdout: (text) => {
        out.stdout += text;
      },
      stderr: (text) => {
        out.stderr += text;
      },
    },
  };
}

describe('loadTest - statistiche', () => {
  test('percentili e riepilogo latenze', () => {
    expect(percentile([], 0.5)).toBe(0);
    expect(percentile([1, 2, 3, 4, 5], 0.5)).toBe(3);
    expect(percentile([1, 2, 3, 4, 5], 0.95)).toBe(5);
    expect(percentile([42], 0.99)).toBe(42);
    expect(summarizeLatencies([])).toEqual({ min: 0, mean: 0, p50: 0, p90: 0, p95: 0, p99: 0, max: 0 });
    expect(summarizeLatencies([10, 20, 30, 40, 50])).toEqual({
      min: 10,
      mean: 30,
      p50: 30,
      p90: 50,
      p95: 50,
      p99: 50,
      max: 50,
    });
  });

  test('evaluateThresholds passa al limite e fallisce oltre soglia', () => {
    const base = { errorRate: 0.01, latencyMs: { p95: 2000 } };
    expect(evaluateThresholds(base, { maxErrorRate: 0.01, maxP95Ms: 2000 }))
      .toEqual({ ok: true, violations: [] });

    const over = evaluateThresholds(
      { errorRate: 0.05, latencyMs: { p95: 2500 } },
      { maxErrorRate: 0.01, maxP95Ms: 2000 },
    );
    expect(over.ok).toBe(false);
    expect(over.violations).toHaveLength(2);
    expect(over.violations[0]).toMatch(/error rate 5\.00%/);
    expect(over.violations[1]).toMatch(/p95 2500ms/);

    expect(evaluateThresholds(null).ok).toBe(false);
  });

  test('createRequester rifiuta URL non validi o protocolli non HTTP', () => {
    expect(() => createRequester({ url: 'non-url' })).toThrow(/URL non valido/);
    expect(() => createRequester({ url: 'ftp://example.com' })).toThrow(/Protocollo/);
  });
});

describe('loadTest - esecuzione reale su HTTP locale', () => {
  test('concorrenza limitata e tutte le risposte 200', async () => {
    let active = 0;
    let maxActive = 0;
    const server = await listen(async (_req, res) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await sleep(5);
      active -= 1;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"status":"ok"}');
    });
    try {
      const summary = await runLoadTest({
        url: `${server.url}/health`,
        requests: 24,
        concurrency: 4,
        timeoutMs: 2000,
      });
      expect(summary.requests).toBe(24);
      expect(summary.completed).toBe(24);
      expect(summary.ok).toBe(24);
      expect(summary.errors).toBe(0);
      expect(summary.errorRate).toBe(0);
      expect(summary.maxConcurrency).toBeLessThanOrEqual(4);
      expect(summary.maxConcurrency).toBeGreaterThanOrEqual(2);
      expect(maxActive).toBeLessThanOrEqual(4);
      expect(summary.statusCounts).toEqual({ 200: 24 });
      expect(summary.errorSamples).toEqual([]);
      const { min, mean, p50, p90, p95, p99, max } = summary.latencyMs;
      expect(min).toBeGreaterThanOrEqual(0);
      expect(min).toBeLessThanOrEqual(p50);
      expect(p50).toBeLessThanOrEqual(p90);
      expect(p90).toBeLessThanOrEqual(p95);
      expect(p95).toBeLessThanOrEqual(p99);
      expect(p99).toBeLessThanOrEqual(max);
      expect(mean).toBeGreaterThanOrEqual(min);
      expect(summary.totalMs).toBeGreaterThan(0);
      expect(summary.requestsPerSecond).toBeGreaterThan(0);
    } finally {
      await server.close();
    }
  });

  test('status 500 e risposte miste conteggiati come errori', async () => {
    let counter = 0;
    const server = await listen((_req, res) => {
      counter += 1;
      const status = counter % 3 === 0 ? 500 : 200;
      res.writeHead(status);
      res.end('x');
    });
    try {
      const summary = await runLoadTest({
        url: `${server.url}/mixed`,
        requests: 9,
        concurrency: 1,
        timeoutMs: 2000,
      });
      expect(summary.ok).toBe(6);
      expect(summary.errors).toBe(3);
      expect(summary.errorRate).toBeCloseTo(0.3333, 3);
      expect(summary.statusCounts).toEqual({ 200: 6, 500: 3 });
      expect(summary.errorSamples).toEqual([{ message: 'HTTP 500', count: 3 }]);
      const thresholds = evaluateThresholds(summary, { maxErrorRate: 0.01, maxP95Ms: 5000 });
      expect(thresholds.ok).toBe(false);
      expect(thresholds.violations.join(' ')).toMatch(/error rate/);
    } finally {
      await server.close();
    }
  });

  test('richieste appese scadono al timeout e non bloccano il processo', async () => {
    const pending = [];
    const server = await listen((_req, res) => {
      pending.push(res); // non risponde mai
    });
    try {
      const summary = await runLoadTest({
        url: `${server.url}/hang`,
        requests: 4,
        concurrency: 2,
        timeoutMs: 60,
      });
      expect(summary.ok).toBe(0);
      expect(summary.errors).toBe(4);
      expect(summary.errorRate).toBe(1);
      expect(summary.statusCounts).toEqual({ 0: 4 });
      expect(summary.errorSamples[0]).toEqual({ message: 'timeout dopo 60ms', count: 4 });
      const thresholds = evaluateThresholds(summary, { maxErrorRate: 0, maxP95Ms: 5000 });
      expect(thresholds.ok).toBe(false);
    } finally {
      for (const res of pending) res.destroy();
      await server.close();
    }
  });

  test('requestImpl che lancia o rifiuta viene conteggiato senza far fallire il run', async () => {
    let call = 0;
    const summary = await runLoadTest({
      requests: 4,
      concurrency: 2,
      requestImpl: async () => {
        call += 1;
        if (call % 2 === 0) throw new Error('socket esploso');
        return { ok: true, status: 204, durationMs: 3 };
      },
    });
    expect(summary.ok).toBe(2);
    expect(summary.errors).toBe(2);
    expect(summary.errorRate).toBe(0.5);
    expect(summary.errorSamples).toEqual([{ message: 'socket esploso', count: 2 }]);
    expect(summary.statusCounts).toEqual({ 204: 2, 0: 2 });
    expect(summary.url).toBeNull();
  });

  test('parametri non validi vengono rifiutati', async () => {
    expect(runLoadTest({ url: 'http://127.0.0.1:1', requests: 0 })).rejects.toThrow(/requests/);
    expect(runLoadTest({ url: 'http://127.0.0.1:1', requests: 2, concurrency: 3 }))
      .rejects.toThrow(/concurrency/);
    expect(runLoadTest({ url: 'http://127.0.0.1:1', requests: 2, concurrency: 1, requestImpl: 'x' }))
      .rejects.toThrow(/requestImpl/);
  });
});

describe('loadTest - argomenti e CLI', () => {
  test('parseArgs da env e flag con validazione', () => {
    const fromEnv = parseArgs([], { LOAD_URL: 'https://staging.example.com' });
    expect(fromEnv).toMatchObject({
      url: 'https://staging.example.com',
      path: '/health',
      requests: 100,
      concurrency: 10,
    });
    const flags = parseArgs([
      '--url', 'https://staging.example.com',
      '--path', '/health/ready',
      '--requests=20',
      '--concurrency', '4',
      '--timeout-ms', '1500',
      '--max-error-rate', '0.05',
      '--max-p95-ms', '800',
      '--insecure',
      '--json',
    ], {});
    expect(flags).toMatchObject({
      url: 'https://staging.example.com',
      path: '/health/ready',
      requests: 20,
      concurrency: 4,
      timeoutMs: 1500,
      maxErrorRate: 0.05,
      maxP95Ms: 800,
      insecure: true,
      json: true,
    });
    expect(() => parseArgs([], {})).toThrow(/--url obbligatorio/);
    expect(() => parseArgs(['--url', 'https://x.example', '--path', 'health'], {})).toThrow(/--path/);
    expect(() => parseArgs(['--url', 'https://x.example', '--max-error-rate', '2'], {}))
      .toThrow(/max-error-rate/);
    expect(() => parseArgs(['--url', 'https://x.example', '--timeout-ms', '10'], {}))
      .toThrow(/timeout-ms/);
    expect(() => parseArgs(['--url', 'https://x.example', '--boh'], {})).toThrow(/non riconosciuto/);
    expect(() => parseArgs(['--url', 'https://x.example', '--ca-file', 'missing.pem'], {}))
      .toThrow(/ca-file/);
  });

  test('main(): help, errori d\'uso, output JSON/testo e exit code', async () => {
    const help = capture();
    expect((await main(['--help'], help.io)).exitCode).toBe(0);
    expect(help.out.stdout).toMatch(/--requests N/);

    const bad = capture();
    expect((await main([], bad.io)).exitCode).toBe(2);
    expect(bad.out.stderr).toMatch(/--url obbligatorio/);

    const server = await listen((req, res) => {
      if (req.url === '/fail') {
        res.writeHead(503);
        return res.end('down');
      }
      res.writeHead(200);
      return res.end('ok');
    });
    try {
      const ok = capture();
      const okRun = await main([
        '--url', server.url,
        '--path', '/health',
        '--requests', '8',
        '--concurrency', '2',
        '--json',
      ], ok.io);
      expect(okRun.exitCode).toBe(0);
      const parsed = JSON.parse(ok.out.stdout);
      expect(parsed.ok).toBe(8);
      expect(parsed.thresholds).toEqual({ ok: true, violations: [] });

      const text = capture();
      const textRun = await main([
        '--url', server.url,
        '--path', '/health',
        '--requests', '4',
        '--concurrency', '2',
      ], text.io);
      expect(textRun.exitCode).toBe(0);
      expect(text.out.stdout).toMatch(/Load test GET/);
      expect(text.out.stdout).toMatch(/SOGLIE OK/);

      const failing = capture();
      const failingRun = await main([
        '--url', server.url,
        '--path', '/fail',
        '--requests', '4',
        '--concurrency', '2',
        '--max-error-rate', '0',
      ], failing.io);
      expect(failingRun.exitCode).toBe(1);
      expect(failing.out.stdout).toMatch(/SOGLIE FALLITE: error rate/);
    } finally {
      await server.close();
    }
  });
});
