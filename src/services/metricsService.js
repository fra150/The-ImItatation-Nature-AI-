// src/services/metricsService.js
//
// Registro metriche leggero in stile Prometheus, senza dipendenze esterne.
// Espone contatori, gauge e istogrammi in memoria e li serializza nel formato
// testuale Prometheus 0.0.4. Le metriche sono per processo: con più repliche
// ogni istanza espone le proprie e Prometheus le aggrega scrapando ciascuna.
'use strict';

const pkg = require('../../package.json');

const DEFAULT_HTTP_BUCKETS = [0.005, 0.01, 0.025, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10];
const METRIC_NAME_PATTERN = /^[a-zA-Z_:][a-zA-Z0-9_:]*$/;
const START_TIME_SECONDS = Math.floor(Date.now() / 1000);

const counters = new Map();
const gauges = new Map();
const histograms = new Map();

function assertMetricName(name) {
  if (typeof name !== 'string' || !METRIC_NAME_PATTERN.test(name)) {
    throw new Error(`Invalid metric name: ${String(name)}`);
  }
}

function normalizeLabelValue(value) {
  return value == null ? '' : String(value);
}

function labelEntries(labels) {
  if (!labels || typeof labels !== 'object') return [];
  return Object.keys(labels)
    .filter((key) => labels[key] !== undefined && labels[key] !== null)
    .sort()
    .map((key) => [key, normalizeLabelValue(labels[key])]);
}

function escapeLabelValue(value) {
  return String(value)
    .replace(/\\/g, '\\\\')
    .replace(/\n/g, '\\n')
    .replace(/"/g, '\\"');
}

function formatLabels(entries) {
  if (!entries.length) return '';
  return `{${entries.map(([key, value]) => `${key}="${escapeLabelValue(value)}"`).join(',')}}`;
}

function seriesKey(entries) {
  return entries.map(([key, value]) => `${key}\u0000${value}`).join('\u0001');
}

function getOrCreate(map, name, entries, create) {
  const key = `${name}\u0002${seriesKey(entries)}`;
  let series = map.get(key);
  if (!series) {
    series = { name, labels: entries, ...create() };
    map.set(key, series);
  }
  return series;
}

function incrementCounter(name, labels = {}, value = 1) {
  assertMetricName(name);
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) return;
  const entries = labelEntries(labels);
  const series = getOrCreate(counters, name, entries, () => ({ value: 0 }));
  series.value += amount;
}

function setGauge(name, value, labels = {}) {
  assertMetricName(name);
  const amount = Number(value);
  if (!Number.isFinite(amount)) return;
  const entries = labelEntries(labels);
  const series = getOrCreate(gauges, name, entries, () => ({ value: 0 }));
  series.value = amount;
}

function adjustGauge(name, delta, labels = {}) {
  assertMetricName(name);
  const amount = Number(delta);
  if (!Number.isFinite(amount)) return;
  const entries = labelEntries(labels);
  const series = getOrCreate(gauges, name, entries, () => ({ value: 0 }));
  series.value += amount;
}

function observeHistogram(name, value, labels = {}, buckets = DEFAULT_HTTP_BUCKETS) {
  assertMetricName(name);
  const amount = Number(value);
  if (!Number.isFinite(amount) || amount < 0) return;
  const entries = labelEntries(labels);
  const bounds = Array.isArray(buckets) && buckets.length ? buckets : DEFAULT_HTTP_BUCKETS;
  const series = getOrCreate(histograms, name, entries, () => ({
    buckets: bounds.map((bound) => ({ le: bound, count: 0 })),
    sum: 0,
    count: 0,
    bounds,
  }));
  series.count += 1;
  series.sum += amount;
  for (const bucket of series.buckets) {
    if (amount <= bucket.le) bucket.count += 1;
  }
}

function sortSeries(seriesList) {
  return [...seriesList].sort((left, right) => {
    const leftKey = `${left.name}\u0002${seriesKey(left.labels)}`;
    const rightKey = `${right.name}\u0002${seriesKey(right.labels)}`;
    return leftKey.localeCompare(rightKey);
  });
}

function groupByName(seriesList) {
  const groups = new Map();
  for (const series of seriesList) {
    if (!groups.has(series.name)) groups.set(series.name, []);
    groups.get(series.name).push(series);
  }
  return [...groups.entries()].sort(([left], [right]) => left.localeCompare(right));
}

function formatNumber(value) {
  if (!Number.isFinite(value)) return '0';
  return Number.isInteger(value) ? String(value) : String(Number(value.toPrecision(12)));
}

function renderSeries(series) {
  return `${series.name}${formatLabels(series.labels)} ${formatNumber(series.value)}`;
}

function renderHistogram(name, seriesList) {
  const lines = [];
  lines.push(`# HELP ${name} ${name} histogram`);
  lines.push(`# TYPE ${name} histogram`);
  for (const series of sortSeries(seriesList)) {
    for (const bucket of series.buckets) {
      lines.push(
        `${name}_bucket${formatLabels([
          ...series.labels,
          ['le', formatNumber(bucket.le)],
        ])} ${bucket.count}`,
      );
    }
    lines.push(
      `${name}_bucket${formatLabels([...series.labels, ['le', '+Inf']])} ${series.count}`,
    );
    lines.push(`${name}_sum${formatLabels(series.labels)} ${formatNumber(series.sum)}`);
    lines.push(`${name}_count${formatLabels(series.labels)} ${series.count}`);
  }
  return lines;
}

function runtimeGauges() {
  let memory = { rss: 0, heapTotal: 0, heapUsed: 0, external: 0 };
  try {
    const usage = process.memoryUsage();
    memory = {
      rss: usage.rss,
      heapTotal: usage.heapTotal,
      heapUsed: usage.heapUsed,
      external: usage.external,
    };
  } catch {
    // In ambienti minimali process.memoryUsage può mancare: meglio 0 che crash.
  }
  let uptime = 0;
  try {
    uptime = process.uptime();
  } catch {
    uptime = 0;
  }
  return [
    { name: 'nature_build_info', labels: [['version', pkg.version || 'unknown']], value: 1 },
    { name: 'nature_process_resident_memory_bytes', labels: [], value: memory.rss },
    { name: 'nature_process_heap_total_bytes', labels: [], value: memory.heapTotal },
    { name: 'nature_process_heap_used_bytes', labels: [], value: memory.heapUsed },
    { name: 'nature_process_external_memory_bytes', labels: [], value: memory.external },
    { name: 'nature_process_start_time_seconds', labels: [], value: START_TIME_SECONDS },
    { name: 'nature_process_uptime_seconds', labels: [], value: Math.max(0, uptime) },
  ];
}

function renderMetrics() {
  const lines = [];

  for (const [name, seriesList] of groupByName([...counters.values()])) {
    lines.push(`# HELP ${name} ${name} counter`);
    lines.push(`# TYPE ${name} counter`);
    for (const series of sortSeries(seriesList)) lines.push(renderSeries(series));
  }

  for (const [name, seriesList] of groupByName([...gauges.values()])) {
    lines.push(`# HELP ${name} ${name} gauge`);
    lines.push(`# TYPE ${name} gauge`);
    for (const series of sortSeries(seriesList)) lines.push(renderSeries(series));
  }

  for (const [name, seriesList] of groupByName([...histograms.values()])) {
    lines.push(...renderHistogram(name, seriesList));
  }

  const runtime = runtimeGauges();
  for (const [name, seriesList] of groupByName(runtime)) {
    lines.push(`# HELP ${name} ${name} gauge`);
    lines.push(`# TYPE ${name} gauge`);
    for (const series of sortSeries(seriesList)) lines.push(renderSeries(series));
  }

  return `${lines.join('\n')}\n`;
}

// Utile per i test: azzera solo il registro, non lo stato del processo.
function resetMetrics() {
  counters.clear();
  gauges.clear();
  histograms.clear();
}

function snapshotMetrics() {
  return {
    counters: Object.fromEntries(sortSeries([...counters.values()]).map((series) => [
      `${series.name}${formatLabels(series.labels)}`,
      series.value,
    ])),
    gauges: Object.fromEntries(sortSeries([...gauges.values()]).map((series) => [
      `${series.name}${formatLabels(series.labels)}`,
      series.value,
    ])),
    histograms: [...histograms.values()].map((series) => ({
      name: series.name,
      labels: Object.fromEntries(series.labels),
      count: series.count,
      sum: series.sum,
      buckets: series.buckets.map((bucket) => ({ ...bucket })),
    })),
  };
}

module.exports = {
  incrementCounter,
  setGauge,
  adjustGauge,
  observeHistogram,
  renderMetrics,
  resetMetrics,
  snapshotMetrics,
  escapeLabelValue,
  formatLabels,
  DEFAULT_HTTP_BUCKETS,
};
