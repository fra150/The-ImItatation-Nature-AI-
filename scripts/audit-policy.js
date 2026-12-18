#!/usr/bin/env node
'use strict';

// Verifica npm audit contro una allowlist versionata con scadenza.
// Uso:
//   node scripts/audit-policy.js [--scope root|frontend] [--cwd DIR]
//     [--policy FILE] [--input AUDIT_JSON] [--output FILE] [--json] [--now ISO]
// Senza --input esegue `npm audit --omit=dev --json` nella directory dello scope.
// Exit code: 0 = conforme, 1 = violazioni/policy non valida, 2 = errore d'uso.
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPO_ROOT = path.resolve(__dirname, '..');
const DEFAULT_POLICY = path.join(REPO_ROOT, 'security', 'audit-policy.json');
const SEVERITY_RANK = { info: 0, low: 1, moderate: 2, high: 3, critical: 4 };
const GHSA_PATTERN = /GHSA-[a-z0-9]{4}-[a-z0-9]{4}-[a-z0-9]{4}/i;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const SCOPES = ['root', 'frontend'];

function normalizeSeverity(value) {
  const normalized = String(value || '').trim().toLowerCase();
  return Object.prototype.hasOwnProperty.call(SEVERITY_RANK, normalized) ? normalized : null;
}

function parsePolicyDate(value) {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) return null;
  const end = new Date(`${value}T23:59:59.999Z`);
  if (!Number.isFinite(end.getTime())) return null;
  if (end.toISOString().slice(0, 10) !== value) return null;
  return end;
}

function normalizeAdvisoryId(value) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (GHSA_PATTERN.test(trimmed)) {
    const match = trimmed.match(GHSA_PATTERN);
    return match[0].toUpperCase();
  }
  if (/^source:\d+$/i.test(trimmed)) return trimmed.toLowerCase();
  return null;
}

function extractAdvisories(via) {
  const advisories = [];
  if (!Array.isArray(via)) return advisories;
  for (const item of via) {
    if (!item || typeof item !== 'object') continue;
    const url = typeof item.url === 'string' ? item.url : '';
    const fromUrl = url.match(GHSA_PATTERN);
    let id = fromUrl ? fromUrl[0].toUpperCase() : null;
    if (!id && item.source !== undefined && item.source !== null) {
      id = `source:${item.source}`;
    }
    if (!id && typeof item.id === 'string') {
      id = normalizeAdvisoryId(item.id);
    }
    advisories.push({
      id,
      source: item.source ?? null,
      severity: normalizeSeverity(item.severity),
      title: typeof item.title === 'string' ? item.title : '',
    });
  }
  return advisories;
}

function validatePolicy(policy, { scope, now = new Date() } = {}) {
  const issues = [];
  const entries = [];

  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) {
    return { issues: ['policy: deve essere un oggetto JSON'], entries };
  }
  if (policy.version !== 1) {
    issues.push(`policy.version: atteso 1, trovato ${JSON.stringify(policy.version)}`);
  }
  const reviewBy = parsePolicyDate(policy.reviewBy);
  if (!reviewBy) {
    issues.push('policy.reviewBy: data YYYY-MM-DD mancante o non valida');
  } else if (now.getTime() > reviewBy.getTime()) {
    issues.push(`policy.reviewBy: revisione scaduta il ${policy.reviewBy}`);
  }
  if (!policy.scopes || typeof policy.scopes !== 'object' || Array.isArray(policy.scopes)) {
    issues.push('policy.scopes: oggetto richiesto');
    return { issues, entries };
  }
  if (!scope || !Object.prototype.hasOwnProperty.call(policy.scopes, scope)) {
    issues.push(`policy.scopes: scope "${scope}" non definito`);
    return { issues, entries };
  }
  const scopeConfig = policy.scopes[scope];
  if (!scopeConfig || typeof scopeConfig !== 'object' || !Array.isArray(scopeConfig.allow)) {
    issues.push(`policy.scopes.${scope}.allow: array richiesto`);
    return { issues, entries };
  }

  scopeConfig.allow.forEach((raw, index) => {
    const label = `policy.scopes.${scope}.allow[${index}]`;
    const entry = {
      package: null,
      maxSeverity: null,
      advisories: [],
      reason: '',
      tracking: '',
      expires: null,
      expiresEnd: null,
      expired: false,
      valid: true,
    };
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      issues.push(`${label}: oggetto richiesto`);
      return;
    }
    if (typeof raw.package !== 'string' || !raw.package.trim()) {
      issues.push(`${label}.package: stringa non vuota richiesta`);
      entry.valid = false;
    } else {
      entry.package = raw.package.trim();
    }
    const maxSeverity = normalizeSeverity(raw.maxSeverity);
    if (!maxSeverity) {
      issues.push(`${label}.maxSeverity: uno tra ${Object.keys(SEVERITY_RANK).join(', ')}`);
      entry.valid = false;
    } else {
      entry.maxSeverity = maxSeverity;
    }
    if (!Array.isArray(raw.advisories) || raw.advisories.length === 0) {
      issues.push(`${label}.advisories: elenco non vuoto di GHSA/source richiesto`);
      entry.valid = false;
    } else {
      for (const advisory of raw.advisories) {
        const id = normalizeAdvisoryId(advisory);
        if (!id) {
          issues.push(`${label}.advisories: id non valido ${JSON.stringify(advisory)}`);
          entry.valid = false;
        } else if (!entry.advisories.includes(id)) {
          entry.advisories.push(id);
        }
      }
      if (entry.advisories.length === 0) entry.valid = false;
    }
    if (typeof raw.reason !== 'string' || raw.reason.trim().length < 10) {
      issues.push(`${label}.reason: motivazione testuale (>=10 caratteri) richiesta`);
      entry.valid = false;
    } else {
      entry.reason = raw.reason.trim();
    }
    if (typeof raw.tracking !== 'string' || raw.tracking.trim().length < 5) {
      issues.push(`${label}.tracking: riferimento di tracciamento richiesto`);
      entry.valid = false;
    } else {
      entry.tracking = raw.tracking.trim();
    }
    const expiresEnd = parsePolicyDate(raw.expires);
    if (!expiresEnd) {
      issues.push(`${label}.expires: data YYYY-MM-DD mancante o non valida`);
      entry.valid = false;
    } else {
      entry.expires = raw.expires;
      entry.expiresEnd = expiresEnd;
      if (now.getTime() > expiresEnd.getTime()) {
        entry.expired = true;
        issues.push(`${label} (${entry.package || '?'}) : allowlist scaduta il ${raw.expires}`);
      }
    }
    entries.push(entry);
  });

  return { issues, entries };
}

function evaluateAudit(report, policy, { scope = 'root', now = new Date() } = {}) {
  const current = now instanceof Date ? now : new Date(now);
  if (!Number.isFinite(current.getTime())) {
    throw new Error('Data di valutazione non valida');
  }
  if (!report || typeof report !== 'object' || Array.isArray(report)) {
    throw new Error('Report npm audit non valido');
  }
  const vulnerabilities = report.vulnerabilities;
  if (!vulnerabilities || typeof vulnerabilities !== 'object' || Array.isArray(vulnerabilities)) {
    throw new Error('Report npm audit privo di vulnerabilities');
  }

  const { issues: policyIssues, entries } = validatePolicy(policy, { scope, now: current });
  const allowed = [];
  const blocked = [];

  for (const [packageName, vuln] of Object.entries(vulnerabilities)) {
    const severity = normalizeSeverity(vuln && vuln.severity);
    const advisories = extractAdvisories(vuln && vuln.via);
    const advisoryIds = advisories.map((advisory) => advisory.id || 'unknown');
    const matching = entries.filter((entry) => entry.package === packageName);

    let reason = null;
    let missingAdvisories = [];
    let chosen = null;

    if (!severity) {
      reason = 'unknown-severity';
    } else if (matching.length === 0) {
      reason = 'not-allowlisted';
    } else if (matching.every((entry) => !entry.valid)) {
      reason = 'invalid-allowlist-entry';
    } else if (matching.every((entry) => entry.valid && entry.expired)) {
      reason = 'allowlist-expired';
    } else {
      const candidates = matching.filter((entry) => entry.valid && !entry.expired);
      let bestReason = null;
      for (const entry of candidates) {
        if (SEVERITY_RANK[severity] > SEVERITY_RANK[entry.maxSeverity]) {
          bestReason = bestReason || 'severity-exceeds';
          continue;
        }
        const advisoryTooSevere = advisories.some(
          (advisory) =>
            advisory.severity && SEVERITY_RANK[advisory.severity] > SEVERITY_RANK[entry.maxSeverity],
        );
        if (advisoryTooSevere) {
          bestReason = bestReason || 'advisory-severity-exceeds';
          continue;
        }
        const listed = new Set(entry.advisories);
        const missing = advisories
          .filter((advisory) => !advisory.id || !listed.has(advisory.id))
          .map((advisory) => advisory.id || 'unknown');
        if (missing.length > 0) {
          bestReason = bestReason || 'advisory-not-listed';
          if (missingAdvisories.length === 0) missingAdvisories = missing;
          continue;
        }
        chosen = entry;
        break;
      }
      if (!chosen) {
        reason = bestReason || 'not-allowlisted';
      }
    }

    if (chosen) {
      allowed.push({
        package: packageName,
        severity,
        maxSeverity: chosen.maxSeverity,
        advisories: advisoryIds,
        expires: chosen.expires,
        tracking: chosen.tracking,
      });
    } else {
      blocked.push({
        package: packageName,
        severity: severity || String((vuln && vuln.severity) || 'unknown'),
        reason,
        advisories: advisoryIds,
        ...(missingAdvisories.length > 0 ? { missingAdvisories } : {}),
        range: typeof (vuln && vuln.range) === 'string' ? vuln.range : null,
      });
    }
  }

  const metadataSummary =
    report.metadata && report.metadata.vulnerabilities
      ? report.metadata.vulnerabilities
      : null;
  const effectiveIssues = [...policyIssues];
  if (
    metadataSummary &&
    Number(metadataSummary.total) > 0 &&
    Object.keys(vulnerabilities).length === 0
  ) {
    effectiveIssues.push(
      `report incoerente: metadata.total=${metadataSummary.total} ma nessuna vulnerabilità dettagliata`,
    );
  }

  return {
    scope,
    generatedAt: current.toISOString(),
    ok: blocked.length === 0 && effectiveIssues.length === 0,
    checked: Object.keys(vulnerabilities).length,
    allowed,
    blocked,
    policyIssues: effectiveIssues,
    summary: metadataSummary,
  };
}

function parseArgs(argv) {
  const options = {
    scope: 'root',
    policy: DEFAULT_POLICY,
    cwd: null,
    input: null,
    output: null,
    json: false,
    now: null,
    help: false,
  };
  const valueOf = (arg, name, index) => {
    if (arg === name) {
      const next = argv[index + 1];
      if (next === undefined) throw new Error(`${name} richiede un valore`);
      return { value: next, nextIndex: index + 1 };
    }
    if (arg.startsWith(`${name}=`)) {
      return { value: arg.slice(name.length + 1), nextIndex: index };
    }
    return null;
  };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--json') options.json = true;
    else {
      const flags = [
        ['--scope', 'scope'],
        ['--policy', 'policy'],
        ['--cwd', 'cwd'],
        ['--input', 'input'],
        ['--output', 'output'],
        ['--now', 'now'],
      ];
      let matched = false;
      for (const [flag, key] of flags) {
        const parsed = valueOf(arg, flag, index);
        if (parsed) {
          options[key] = parsed.value;
          index = parsed.nextIndex;
          matched = true;
          break;
        }
      }
      if (!matched) throw new Error(`Argomento non riconosciuto: ${arg}`);
    }
  }
  if (!SCOPES.includes(options.scope)) {
    throw new Error(`--scope deve essere uno tra: ${SCOPES.join(', ')}`);
  }
  return options;
}

function usage() {
  return [
    'Uso: node scripts/audit-policy.js [opzioni]',
    '',
    '  --scope root|frontend  scope della policy (default: root)',
    '  --cwd DIR              directory per npm audit (default: radice o frontend/)',
    '  --policy FILE          file policy JSON (default: security/audit-policy.json)',
    '  --input FILE           legge un report `npm audit --json` da file (salta npm)',
    '  --output FILE          scrive il risultato JSON della valutazione',
    '  --now ISO              data di valutazione (default: adesso; per test/dry-run)',
    '  --json                 stampa il risultato JSON su stdout',
    '  -h, --help             mostra questo aiuto',
  ].join('\n');
}

function runNpmAudit(cwd) {
  const result = spawnSync('npm audit --omit=dev --json', [], {
    cwd,
    encoding: 'utf8',
    shell: true,
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120000,
  });
  if (result.error) throw result.error;
  const stdout = String(result.stdout || '').trim();
  if (!stdout) {
    throw new Error(
      `npm audit non ha prodotto output JSON (exit ${result.status}): ${String(result.stderr || '').trim()}`,
    );
  }
  try {
    return JSON.parse(stdout);
  } catch (error) {
    throw new Error(`Output npm audit non valido: ${error.message}`);
  }
}

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function defaultCwd(scope) {
  return scope === 'frontend' ? path.join(REPO_ROOT, 'frontend') : REPO_ROOT;
}

function describeBlocked(item) {
  let detail = `${item.package} (${item.severity}): ${item.reason}`;
  if (item.missingAdvisories && item.missingAdvisories.length > 0) {
    detail += ` [non elencati: ${item.missingAdvisories.join(', ')}]`;
  }
  return detail;
}

function main(argv = process.argv.slice(2), io = {}) {
  const writeOut = io.stdout || ((text) => process.stdout.write(text));
  const writeErr = io.stderr || ((text) => process.stderr.write(text));
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    writeErr(`${error.message}\n${usage()}\n`);
    return { exitCode: 2 };
  }
  if (options.help) {
    writeOut(`${usage()}\n`);
    return { exitCode: 0 };
  }

  let result;
  try {
    const policyPath = path.resolve(options.policy);
    const policy = readJson(policyPath);
    const report = options.input
      ? readJson(path.resolve(options.input))
      : runNpmAudit(path.resolve(options.cwd || defaultCwd(options.scope)));
    const now = options.now ? new Date(options.now) : new Date();
    if (!Number.isFinite(now.getTime())) throw new Error(`--now non valido: ${options.now}`);
    result = evaluateAudit(report, policy, { scope: options.scope, now });
    if (options.output) {
      const outputPath = path.resolve(options.output);
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      fs.writeFileSync(outputPath, `${JSON.stringify(result, null, 2)}\n`);
    }
  } catch (error) {
    writeErr(`Errore audit policy: ${error.message}\n`);
    return { exitCode: 2 };
  }

  if (options.json) {
    writeOut(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    const status = result.ok ? 'OK' : 'FALLITO';
    const outputSuffix = options.output ? ` -> ${options.output}` : '';
    writeOut(
      `Audit ${result.scope} ${status}: ${result.checked} pacchetti vulnerabili, ` +
        `${result.allowed.length} in allowlist, ${result.blocked.length} bloccati, ` +
        `${result.policyIssues.length} problemi policy${outputSuffix}\n`,
    );
    for (const item of result.allowed) {
      writeOut(`  allowlist: ${item.package} (${item.severity}, scade ${item.expires})\n`);
    }
    if (!result.ok) {
      for (const item of result.blocked) {
        writeErr(`  BLOCCATO: ${describeBlocked(item)}\n`);
      }
      for (const issue of result.policyIssues) {
        writeErr(`  POLICY: ${issue}\n`);
      }
    }
  }

  return { exitCode: result.ok ? 0 : 1, result };
}

if (require.main === module) {
  const { exitCode } = main();
  process.exitCode = exitCode;
}

module.exports = {
  SEVERITY_RANK,
  normalizeSeverity,
  normalizeAdvisoryId,
  extractAdvisories,
  validatePolicy,
  evaluateAudit,
  parseArgs,
  usage,
  runNpmAudit,
  main,
};
