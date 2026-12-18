'use strict';

/**
 * M2 TransactionAttempt operator CLI (READ-ONLY list by default).
 *
 * Usage:
 *   node tools/reconcile-tx-attempts.js [--flow <FLOW>] [--status <UNCERTAIN|PENDING>] [--limit <N>]
 *   node tools/reconcile-tx-attempts.js --resolve <KEY> --status <RECONCILED_FOUND|RECONCILED_NOT_FOUND|CONFIRMED|REJECTED> [--doc <DOC_NO>]
 */

require('dotenv').config();
const cds = require('@sap/cds');
const attempts = require('../srv/common/transactionAttempt');

function parseArgs(argv = process.argv.slice(2)) {
  const readFlag = (flag) => {
    const idx = argv.indexOf(flag);
    return idx >= 0 && idx + 1 < argv.length ? argv[idx + 1] : undefined;
  };
  const resolveKey = readFlag('--resolve');
  const status = readFlag('--status');
  const flow = readFlag('--flow');
  const doc = readFlag('--doc');
  const rawLimit = readFlag('--limit');
  const limit = rawLimit ? Number(rawLimit) : 100;
  return {
    mode: resolveKey ? 'resolve' : 'list',
    resolveKey,
    status,
    flow,
    doc,
    limit: Number.isFinite(limit) && limit > 0 ? limit : 100
  };
}

async function runCli(opts = parseArgs(), { db } = {}) {
  const targetDb = db || await cds.connect.to('db');
  if (opts.mode === 'resolve') {
    if (!opts.status) {
      throw new Error('--status is required with --resolve');
    }
    const updated = await attempts.resolveAttempt({
      key: opts.resolveKey,
      status: opts.status,
      documentNumber: opts.doc,
      errorCode: opts.status === 'RECONCILED_NOT_FOUND' ? 'NOT_FOUND_IN_SAP' : '',
      db: targetDb
    });
    return { mode: 'resolve', key: opts.resolveKey, status: opts.status, updated };
  }
  const rows = await attempts.listUnresolved({
    flow: opts.flow,
    status: opts.status,
    limit: opts.limit,
    db: targetDb
  });
  return { mode: 'list', count: rows.length, rows };
}

if (require.main === module) {
  const opts = parseArgs();
  runCli(opts)
    .then((result) => {
      console.log(JSON.stringify(result, null, 2));
      process.exit(0);
    })
    .catch((err) => {
      console.error('TransactionAttempt CLI failed:', err.message);
      process.exit(1);
    });
}

module.exports = { parseArgs, runCli };
