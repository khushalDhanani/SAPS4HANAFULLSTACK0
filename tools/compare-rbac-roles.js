'use strict';

/**
 * Read-only M4 RBAC comparison CLI: compares SAP-derived capability roles in
 * `SapUserDirectory` against active `UserRole` assignments in the configured database.
 *
 * Usage:
 *   node tools/compare-rbac-roles.js [--include-matches] [--fail-on-diff]
 */

require('dotenv').config();
const cds = require('@sap/cds');
const { compareDirectoryVsDatabaseRoles } = require('../srv/authorization/roleComparison');

function parseArgs(argv = process.argv.slice(2)) {
  const args = new Set(argv);
  return {
    includeMatches: args.has('--include-matches'),
    failOnDiff: args.has('--fail-on-diff')
  };
}

async function runComparison(opts = parseArgs(), { db } = {}) {
  const targetDb = db || await cds.connect.to('db');
  const report = await compareDirectoryVsDatabaseRoles({ db: targetDb, includeMatches: opts.includeMatches });
  return {
    report,
    exitCode: opts.failOnDiff && report.diffCount > 0 ? 2 : 0
  };
}

if (require.main === module) {
  const opts = parseArgs();
  runComparison(opts)
    .then(({ report, exitCode }) => {
      console.log(JSON.stringify(report, null, 2));
      process.exit(exitCode);
    })
    .catch((err) => {
      console.error('RBAC comparison failed:', err.message);
      process.exit(1);
    });
}

module.exports = { parseArgs, runComparison };
