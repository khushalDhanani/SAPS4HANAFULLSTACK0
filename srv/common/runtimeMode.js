'use strict';

/**
 * Where this process runs (ADR-0005, docs/architecture/transformation/ARCHITECTURAL_DECISION_RECORDS.md):
 *   'btp'         – NODE_ENV=production on SAP BTP (XSUAA, Destination service). Frozen, kept for reference.
 *   'selfhosted'  – NODE_ENV=production with the CAP profile 'selfhosted' (CDS_ENV=selfhosted): the self-hosted
 *                   Docker production. Every production hardening stays on; only the BTP services are replaced
 *                   (SAP login + session cookie, local SAP connection settings, PostgreSQL, roles from the app database).
 *   'development' – any other NODE_ENV except 'test'.
 *   'test'        – NODE_ENV=test.
 * A check that hardens production keeps reading NODE_ENV === 'production' (true for btp and selfhosted). A check that
 * exists only because of BTP asks isBtp().
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {'btp'|'selfhosted'|'development'|'test'}
 */
function runtimeMode(env = process.env) {
  const nodeEnv = String(env.NODE_ENV || '').trim().toLowerCase();
  if (nodeEnv === 'test') return 'test';
  if (nodeEnv === 'production') return hasSelfhostedProfile(env) ? 'selfhosted' : 'btp';
  return 'development';
}

function hasSelfhostedProfile(env) {
  return String(env.CDS_ENV || '').split(',').some((p) => p.trim().toLowerCase() === 'selfhosted');
}

const isBtp = (env = process.env) => runtimeMode(env) === 'btp';

/**
 * The 'selfhosted' profile is production only: without NODE_ENV=production it would run with mocked users, the dev
 * token issuer and the other development settings, which is what self-hosted production must never do (gap G-01).
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @throws {Error}
 */
function assertRuntimeMode(env = process.env) {
  const nodeEnv = String(env.NODE_ENV || '').trim().toLowerCase();
  if (hasSelfhostedProfile(env) && nodeEnv !== 'production') {
    throw new Error(
      `Startup check failed: CDS_ENV=selfhosted needs NODE_ENV=production (found '${nodeEnv || '(unset)'}'). ` +
      'Self-hosted production never runs the development profile.'
    );
  }
}

module.exports = { runtimeMode, isBtp, assertRuntimeMode };
