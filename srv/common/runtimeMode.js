'use strict';

/**
 * Where this process runs (docs/decisions/ADR-0005-self-hosted-production.md):
 *   'selfhosted'  – NODE_ENV=production: the self-hosted Docker production. It needs the CAP profile 'selfhosted'
 *                   (CDS_ENV=selfhosted): SAP login + session cookie, local SAP connection settings, PostgreSQL,
 *                   roles from the app database. assertRuntimeMode() refuses to start without that profile.
 *   'development' – any other NODE_ENV except 'test'.
 *   'test'        – NODE_ENV=test.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {'selfhosted'|'development'|'test'}
 */
function runtimeMode(env = process.env) {
  const nodeEnv = String(env.NODE_ENV || '').trim().toLowerCase();
  if (nodeEnv === 'test') return 'test';
  if (nodeEnv === 'production') return 'selfhosted';
  return 'development';
}

function hasSelfhostedProfile(env) {
  return String(env.CDS_ENV || '').split(',').some((p) => p.trim().toLowerCase() === 'selfhosted');
}

/**
 * NODE_ENV=production and the 'selfhosted' profile belong together. The profile alone would run with mocked users, the
 * dev token issuer and the other development settings; production alone would have no sign-in and no database.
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
  if (nodeEnv === 'production' && !hasSelfhostedProfile(env)) {
    throw new Error('Startup check failed: NODE_ENV=production needs CDS_ENV=selfhosted, the only production profile.');
  }
}

module.exports = { runtimeMode, assertRuntimeMode };
