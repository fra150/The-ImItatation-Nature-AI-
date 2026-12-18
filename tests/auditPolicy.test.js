'use strict';

// Policy npm audit: allowlist con scadenza, copertura avvisi, fail-closed.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const {
  evaluateAudit,
  validatePolicy,
  normalizeAdvisoryId,
  extractAdvisories,
} = require('../scripts/audit-policy');

const repoRoot = path.resolve(__dirname, '..');
const policyPath = path.join(repoRoot, 'security', 'audit-policy.json');
const fixedNow = new Date('2026-12-18T12:00:00.000Z');

function loadPolicy() {
  return JSON.parse(fs.readFileSync(policyPath, 'utf8'));
}

function auditReportFor(packageName, { severity = 'high', advisories = [] } = {}) {
  const via = advisories.map((advisory) => ({
    source: advisory.source ?? 1,
    title: advisory.title || 'test advisory',
    url: advisory.id ? `https://github.com/advisories/${advisory.id}` : '',
    severity: advisory.severity || severity,
    range: '<9.0.0',
  }));
  return {
    vulnerabilities: {
      [packageName]: {
        name: packageName,
        severity,
        via,
        effects: [],
        range: '<9.0.0',
        nodes: [`node_modules/${packageName}`],
      },
    },
    metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 1, critical: 0, total: 1 } },
  };
}

function tarPolicyAdvisories(policy = loadPolicy()) {
  return policy.scopes.root.allow[0].advisories.map((id) => ({ id }));
}

describe('auditPolicy - policy versionata', () => {
  test('allowlist root contiene solo tar high con motivazione, tracking e scadenza futura', () => {
    const policy = loadPolicy();
    expect(policy.version).toBe(1);
    expect(policy.scopes.frontend.allow).toEqual([]);
    expect(policy.scopes.root.allow).toHaveLength(1);
    const entry = policy.scopes.root.allow[0];
    expect(entry.package).toBe('tar');
    expect(entry.maxSeverity).toBe('high');
    expect(entry.reason.length).toBeGreaterThan(40);
    expect(entry.tracking).toMatch(/sqlite3/);
    expect(new Date(`${entry.expires}T23:59:59Z`).getTime()).toBeGreaterThan(fixedNow.getTime());
    expect(new Date(`${policy.reviewBy}T23:59:59Z`).getTime()).toBeGreaterThan(fixedNow.getTime());
    expect(entry.advisories.length).toBeGreaterThanOrEqual(20);
    expect(new Set(entry.advisories).size).toBe(entry.advisories.length);
    expect(validatePolicy(policy, { scope: 'root', now: fixedNow }).issues).toEqual([]);
    expect(validatePolicy(policy, { scope: 'frontend', now: fixedNow }).issues).toEqual([]);
  });

  test('report tar con tutti gli avvisi in policy viene accettato', () => {
    const policy = loadPolicy();
    const report = auditReportFor('tar', {
      severity: 'high',
      advisories: tarPolicyAdvisories(policy),
    });
    const result = evaluateAudit(report, policy, { scope: 'root', now: fixedNow });
    expect(result.ok).toBe(true);
    expect(result.allowed).toHaveLength(1);
    expect(result.allowed[0]).toMatchObject({ package: 'tar', severity: 'high', maxSeverity: 'high' });
    expect(result.blocked).toEqual([]);
    expect(result.policyIssues).toEqual([]);
  });
});

describe('auditPolicy - valutazione fail-closed', () => {
  test('allowlist scaduta blocca la vulnerabilità e segnala policy issue', () => {
    const policy = loadPolicy();
    const report = auditReportFor('tar', { advisories: tarPolicyAdvisories(policy) });
    const result = evaluateAudit(report, policy, {
      scope: 'root',
      now: new Date('2027-04-01T00:00:00.000Z'),
    });
    expect(result.ok).toBe(false);
    expect(result.blocked).toHaveLength(1);
    expect(result.blocked[0].reason).toBe('allowlist-expired');
    expect(result.policyIssues.join('\n')).toMatch(/scaduta/i);
  });

  test('severità critica o avviso più severo del massimo non è coperto', () => {
    const policy = loadPolicy();
    const critical = evaluateAudit(
      auditReportFor('tar', { severity: 'critical', advisories: tarPolicyAdvisories(policy) }),
      policy,
      { scope: 'root', now: fixedNow },
    );
    expect(critical.ok).toBe(false);
    expect(critical.blocked[0].reason).toBe('severity-exceeds');

    const mixed = tarPolicyAdvisories(policy);
    mixed[0] = { ...mixed[0], severity: 'critical' };
    const advisorySeverity = evaluateAudit(
      auditReportFor('tar', { severity: 'high', advisories: mixed }),
      policy,
      { scope: 'root', now: fixedNow },
    );
    expect(advisorySeverity.ok).toBe(false);
    expect(advisorySeverity.blocked[0].reason).toBe('advisory-severity-exceeds');
  });

  test('nuovo avviso GHSA non elencato blocca il pacchetto e indica quale manca', () => {
    const policy = loadPolicy();
    const advisories = [...tarPolicyAdvisories(policy), { id: 'GHSA-aaaa-bbbb-cccc' }];
    const result = evaluateAudit(
      auditReportFor('tar', { advisories }),
      policy,
      { scope: 'root', now: fixedNow },
    );
    expect(result.ok).toBe(false);
    expect(result.blocked[0].reason).toBe('advisory-not-listed');
    expect(result.blocked[0].missingAdvisories).toContain('GHSA-AAAA-BBBB-CCCC');
  });

  test('pacchetto fuori allowlist o scope frontend bloccano qualsiasi vulnerabilità', () => {
    const policy = loadPolicy();
    const unknown = evaluateAudit(
      auditReportFor('lodash', { severity: 'moderate', advisories: [{ id: 'GHSA-1111-2222-3333' }] }),
      policy,
      { scope: 'root', now: fixedNow },
    );
    expect(unknown.ok).toBe(false);
    expect(unknown.blocked[0].reason).toBe('not-allowlisted');

    const frontend = evaluateAudit(
      auditReportFor('react', { severity: 'high', advisories: [{ id: 'GHSA-4444-5555-6666' }] }),
      policy,
      { scope: 'frontend', now: fixedNow },
    );
    expect(frontend.ok).toBe(false);
    expect(frontend.blocked[0].reason).toBe('not-allowlisted');
  });

  test('report pulito è ok; report incoerente con metadata fallisce', () => {
    const policy = loadPolicy();
    const clean = evaluateAudit(
      { vulnerabilities: {}, metadata: { vulnerabilities: { total: 0 } } },
      policy,
      { scope: 'root', now: fixedNow },
    );
    expect(clean.ok).toBe(true);
    expect(clean.checked).toBe(0);

    const inconsistent = evaluateAudit(
      { vulnerabilities: {}, metadata: { vulnerabilities: { total: 2 } } },
      policy,
      { scope: 'root', now: fixedNow },
    );
    expect(inconsistent.ok).toBe(false);
    expect(inconsistent.policyIssues.join('\n')).toMatch(/metadata\.total/);
  });

  test('policy malformata o mancante di campi fallisce chiusa', () => {
    const policy = loadPolicy();
    const broken = {
      ...policy,
      reviewBy: '2020-01-01',
      scopes: {
        root: {
          allow: [
            { package: 'tar', maxSeverity: 'high', advisories: [], reason: 'breve', expires: '2027-01-01' },
          ],
        },
      },
    };
    const validation = validatePolicy(broken, { scope: 'root', now: fixedNow });
    expect(validation.issues.length).toBeGreaterThanOrEqual(4);
    const result = evaluateAudit(
      { vulnerabilities: {}, metadata: { vulnerabilities: { total: 0 } } },
      broken,
      { scope: 'root', now: fixedNow },
    );
    expect(result.ok).toBe(false);
    expect(result.policyIssues.join('\n')).toMatch(/reviewBy/);
    expect(result.policyIssues.join('\n')).toMatch(/advisories/);
    expect(result.policyIssues.join('\n')).toMatch(/reason/);
    expect(result.policyIssues.join('\n')).toMatch(/tracking/);

    const missingScope = evaluateAudit(
      { vulnerabilities: {}, metadata: { vulnerabilities: { total: 0 } } },
      policy,
      { scope: 'altro', now: fixedNow },
    );
    expect(missingScope.ok).toBe(false);
    expect(missingScope.policyIssues.join('\n')).toMatch(/scope/);
  });

  test('estrazione avvisi: GHSA da URL, source fallback, stringhe ignorate', () => {
    const advisories = extractAdvisories([
      'altro-pacchetto',
      { source: 42, title: 'senza url', severity: 'high' },
      { source: 7, url: 'https://github.com/advisories/GHSA-25mm-r35j-6hgm', severity: 'moderate' },
    ]);
    expect(advisories).toEqual([
      { id: 'source:42', source: 42, severity: 'high', title: 'senza url' },
      {
        id: 'GHSA-25MM-R35J-6HGM',
        source: 7,
        severity: 'moderate',
        title: '',
      },
    ]);
    expect(normalizeAdvisoryId('ghsa-25mm-r35j-6hgm')).toBe('GHSA-25MM-R35J-6HGM');
    expect(normalizeAdvisoryId('source:99')).toBe('source:99');
    expect(normalizeAdvisoryId('non-valido')).toBeNull();
  });

  test('input non validi producono errori espliciti', () => {
    const policy = loadPolicy();
    expect(() => evaluateAudit(null, policy)).toThrow(/Report npm audit/);
    expect(() => evaluateAudit({}, policy)).toThrow(/vulnerabilities/);
    expect(() => evaluateAudit({ vulnerabilities: {} }, policy, { now: 'non-data' }))
      .toThrow(/Data di valutazione/);
  });
});

describe('auditPolicy - CLI', () => {
  function runCli(args, cwd = repoRoot) {
    return spawnSync(process.execPath, [path.join(repoRoot, 'scripts', 'audit-policy.js'), ...args], {
      cwd,
      encoding: 'utf8',
      timeout: 20000,
    });
  }

  test('CLI con input conforme esce 0 e scrive il report JSON', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nature-audit-'));
    try {
      const policy = loadPolicy();
      const input = path.join(dir, 'audit.json');
      const output = path.join(dir, 'result.json');
      fs.writeFileSync(
        input,
        JSON.stringify(auditReportFor('tar', { advisories: tarPolicyAdvisories(policy) })),
      );
      const result = runCli([
        '--input', input,
        '--policy', policyPath,
        '--scope', 'root',
        '--now', fixedNow.toISOString(),
        '--output', output,
      ]);
      expect(result.status).toBe(0);
      expect(result.stdout).toMatch(/Audit root OK/);
      const parsed = JSON.parse(fs.readFileSync(output, 'utf8'));
      expect(parsed.ok).toBe(true);
      expect(parsed.allowed[0].package).toBe('tar');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('CLI con violazioni esce 1 e stampa il motivo; --json emette JSON puro', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'nature-audit-'));
    try {
      const input = path.join(dir, 'audit.json');
      fs.writeFileSync(
        input,
        JSON.stringify(auditReportFor('express', {
          severity: 'high',
          advisories: [{ id: 'GHSA-aaaa-bbbb-cccc' }],
        })),
      );
      const result = runCli([
        '--input', input,
        '--policy', policyPath,
        '--scope', 'root',
        '--now', fixedNow.toISOString(),
      ]);
      expect(result.status).toBe(1);
      expect(result.stderr).toMatch(/BLOCCATO: express \(high\): not-allowlisted/);

      const json = runCli([
        '--input', input,
        '--policy', policyPath,
        '--scope', 'root',
        '--now', fixedNow.toISOString(),
        '--json',
      ]);
      expect(json.status).toBe(1);
      const parsed = JSON.parse(json.stdout);
      expect(parsed.ok).toBe(false);
      expect(parsed.blocked[0].package).toBe('express');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test('CLI argomenti non validi o file mancante escono 2; help esce 0', () => {
    expect(runCli(['--scope', 'inesistente']).status).toBe(2);
    expect(runCli(['--sconosciuto']).status).toBe(2);
    expect(runCli(['--input', 'file-che-non-esiste.json']).status).toBe(2);
    const help = runCli(['--help']);
    expect(help.status).toBe(0);
    expect(help.stdout).toMatch(/--scope root\|frontend/);
  });
});
