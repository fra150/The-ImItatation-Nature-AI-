#!/usr/bin/env node
'use strict';

// Esegue un ciclo di retention una tantum (utile in cron/systemd timer).
// Uso:
//   node scripts/retention.js [--dry-run] [--days N]
// Le variabili TELEMETRY_RETENTION_* restano la configurazione predefinita.
const { sequelize } = require('../src/config/database');
const { getRetentionConfig, runRetentionCycle } = require('../src/services/retentionService');

function parseArgs(argv) {
  const options = { dryRun: false, days: undefined, help: false };
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    if (arg === '--help' || arg === '-h') options.help = true;
    else if (arg === '--dry-run') options.dryRun = true;
    else if (arg === '--days' || arg.startsWith('--days=')) {
      const raw = arg === '--days' ? argv[++index] : arg.slice('--days='.length);
      const days = Number(raw);
      if (!Number.isInteger(days) || days < 1 || days > 3650) {
        throw new Error('--days richiede un intero tra 1 e 3650');
      }
      options.days = days;
    } else {
      throw new Error(`Argomento non riconosciuto: ${arg}`);
    }
  }
  return options;
}

function usage() {
  return [
    'Uso: node scripts/retention.js [--dry-run] [--days N]',
    '',
    '  --dry-run   conta le righe da eliminare senza cancellarle',
    '  --days N    sovrascrive TELEMETRY_RETENTION_DAYS per questo ciclo',
    '  -h, --help  mostra questo aiuto',
  ].join('\n');
}

async function main(argv = process.argv.slice(2), { env = process.env } = {}) {
  const options = parseArgs(argv);
  if (options.help) {
    console.log(usage());
    return { help: true };
  }
  const config = getRetentionConfig(env);
  const runtimeEnv = options.days === undefined
    ? env
    : { ...env, TELEMETRY_RETENTION_DAYS: String(options.days), TELEMETRY_RETENTION_ENABLED: 'true' };
  if (!config.enabled) {
    console.log('Retention disabilitata (TELEMETRY_RETENTION_ENABLED=false).');
    return { skipped: true, reason: 'disabled' };
  }
  try {
    await sequelize.authenticate();
    const result = await runRetentionCycle({ env: runtimeEnv, dryRun: options.dryRun });
    console.log(JSON.stringify(result, null, 2));
    return result;
  } finally {
    await sequelize.close();
  }
}

if (require.main === module) {
  main()
    .then(() => {
      process.exitCode = 0;
    })
    .catch((error) => {
      console.error(`Errore retention: ${error.message}`);
      process.exitCode = 1;
    });
}

module.exports = { parseArgs, usage, main };
