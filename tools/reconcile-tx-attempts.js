'use strict';

/**
 * M2 TransactionAttempt operator CLI (READ-ONLY list by default).
 *
 * Usage:
 *   node tools/reconcile-tx-attempts.js [--flow <FLOW>] [--status <UNCERTAIN|PENDING>] [--limit <N>]
 *   node tools/reconcile-tx-attempts.js --resolve <KEY> --status <RECONCILED_FOUND|RECONCILED_NOT_FOUND|CONFIRMED|REJECTED> [--doc <DOC_NO>]
 *
 * `--resolve` is a manual database write: run it only after checking the document in SAP
 * (docs/runbooks/rollback-and-reconciliation.md §6.7). It never calls SAP and never resubmits a write.
 */

const cds = require('@sap/cds');
const attempts = require('../srv/common/transactionAttempt');

const KNOWN_FLAGS = new Set(['--resolve', '--status', '--flow', '--doc', '--limit']);
// A row closed as "found in SAP" or "confirmed" must carry the SAP document number the operator checked.
const DOC_REQUIRED_STATUSES = new Set(['RECONCILED_FOUND', 'CONFIRMED']);
const DEFAULT_LIMIT = 100;

function parseArgs(argv = process.argv.slice(2)) {
  const values = {};
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (!KNOWN_FLAGS.has(flag)) throw new Error(`Unknown argument: ${flag}`);
    if (value === undefined || KNOWN_FLAGS.has(value) || String(value).trim() === '') {
      throw new Error(`${flag} needs a value`);
    }
    values[flag] = String(value).trim();
  }
  let limit = DEFAULT_LIMIT;
  if (values['--limit'] !== undefined) {
    limit = Number(values['--limit']);
    if (!Number.isInteger(limit) || limit < 1) throw new Error('--limit must be a whole number of 1 or more');
  }
  return {
    mode: values['--resolve'] ? 'resolve' : 'list',
    resolveKey: values['--resolve'],
    status: values['--status'],
    flow: values['--flow'],
    doc: values['--doc'],
    limit
  };
}

async function runCli(opts = parseArgs(), { db } = {}) {
  if (opts.mode === 'resolve') {
    if (!opts.status) {
      throw new Error('--status is required with --resolve');
    }
    if (DOC_REQUIRED_STATUSES.has(opts.status) && !opts.doc) {
      throw new Error(`--doc is required with --status ${opts.status}`);
    }
  }
  const targetDb = db || await cds.connect.to('db');
  if (opts.mode === 'resolve') {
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
  require('dotenv').config({ quiet: true });
  Promise.resolve()
    .then(() => runCli(parseArgs()))
    .then((result) => {
      console.log(JSON.stringify(result, null, 2));
      // A resolve that changed nothing (unknown key, or row already final) must not look like success.
      process.exit(result.mode === 'resolve' && !result.updated ? 1 : 0);
    })
    .catch((err) => {
      console.error('TransactionAttempt CLI failed:', err.message);
      process.exit(1);
    });
}

module.exports = { parseArgs, runCli };
