'use strict';

/**
 * productionGuard.js
 *
 * Startup check: dev-only flags must be off in production.
 * Call assertDevFlagsOff() once before server bootstrap.
 *
 * Checked flags:
 *   ENABLE_DEV_TOKEN_ISSUER  – local JWT issuer, must be absent / 'false' in prod
 *   LOCAL_AUTH_SECRET        – must be absent on BTP; required and strength-checked in self-hosted production, where
 *                              it keys the server-side SAP sessions (srv/auth/sapSessionStore.js)
 *   WM_ALLOW_MISMATCHED_TR   – sandbox-only WM override (also checked in wmMismatchOverrideGuard)
 *   S4_ALLOW_INSECURE_HTTP   – lets a non-production profile send SAP passwords over plain http (see assertS4ConnectionConfig)
 *   APP_USER_ROLE_SOURCE, CAP_SCOPE_ROW_MODE – self-hosted only: a value that weakens roles or plant limits
 *   auth.kind                – mocked/dummy/basic authentication (dev profile) must not reach production
 */

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const { runtimeMode, isBtp } = require('./runtimeMode');

const MIN_LOCAL_AUTH_SECRET_BYTES = 32;
// Files in Git whose values everybody with the repository knows.
const EXAMPLE_ENV_FILES = ['.env.example', '.env.docker.example'];
// SHA-256 of the LOCAL_AUTH_SECRET values in those files, for images that do not contain the files
// (Dockerfile copies neither). test/unit/common/productionGuard.test.js fails when a file value is missing here.
const EXAMPLE_SECRET_DIGESTS = Object.freeze([
  'e3be996c5295cae7d937e6d03dd478f230b7db4ef7d8d06058f4b24f11790b8b'
]);

class ProductionGuardError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ProductionGuardError';
  }
}

/**
 * Asserts that no development-only flags are active when NODE_ENV=production.
 *
 * @param {NodeJS.ProcessEnv} [env] - defaults to process.env; injectable for tests
 * @param {{kind?: string}} [auth] - the effective cds.requires.auth config (optional)
 * @throws {ProductionGuardError} if a dev flag is found active in production
 */
function assertDevFlagsOff(env = process.env, auth) {
  if (String(env.NODE_ENV || '').trim().toLowerCase() !== 'production') return;

  const violations = [];

  const aiEnabled = String(env.AI_ENABLED || '').trim().toLowerCase();
  if (aiEnabled && aiEnabled !== 'true' && aiEnabled !== 'false') {
    violations.push('AI_ENABLED must be either true or false when set. AI chat defaults to disabled in production.');
  }

  // Mocked users (with their Plant attributes) live under the [development] profile only; XSUAA is the production source.
  const authKind = String((auth && auth.kind) || '').trim().toLowerCase();
  if (authKind === 'mocked' || authKind === 'dummy' || authKind === 'basic') {
    violations.push(
      `Authentication kind '${authKind}' is not allowed in production. ` +
      'Mocked users and their Plant attributes are a [development] profile convenience; bind XSUAA in deployed environments.'
    );
  }

  if (String(env.ENABLE_DEV_TOKEN_ISSUER || '').trim().toLowerCase() === 'true') {
    violations.push(
      'ENABLE_DEV_TOKEN_ISSUER=true is not allowed in production. ' +
      'Remove it or set it to false. Use XSUAA for authentication in deployed environments.'
    );
  }

  if (isBtp(env) && env.LOCAL_AUTH_SECRET && env.LOCAL_AUTH_SECRET.trim() !== '') {
    violations.push(
      'LOCAL_AUTH_SECRET must not be set in production. ' +
      'It is a local dev JWT signing secret. Use XSUAA service bindings in deployed environments.'
    );
  }

  if (String(env.S4_ALLOW_INSECURE_HTTP || '').trim().toLowerCase() === 'true') {
    violations.push(
      'S4_ALLOW_INSECURE_HTTP=true is not allowed in production. ' +
      'It lets user passwords travel to SAP over plain http; production reaches SAP through BTP destinations.'
    );
  }

  if (runtimeMode(env) === 'selfhosted') {
    // Left over from a migration or a test, these would silently weaken access control (ADR-0007; EGM finding M8).
    for (const [name, required] of [['APP_USER_ROLE_SOURCE', 'database'], ['CAP_SCOPE_ROW_MODE', 'enforce']]) {
      const value = String(env[name] || '').trim().toLowerCase();
      if (value && value !== required) violations.push(`${name} must be '${required}' or unset in self-hosted production.`);
    }
  }

  if (violations.length > 0) {
    // Self-hosted production (no BTP) runs NODE_ENV=production with CDS_ENV=selfhosted (srv/common/runtimeMode.js).
    const standaloneHint = violations.some((v) => v.startsWith('ENABLE_DEV_TOKEN_ISSUER') || v.startsWith('LOCAL_AUTH_SECRET'))
      ? '\nSelf-hosted Docker without BTP: set CDS_ENV=selfhosted (with NODE_ENV=production) and remove ' +
        'ENABLE_DEV_TOKEN_ISSUER; the SAP login needs no dev token issuer there.'
      : '';
    throw new ProductionGuardError(
      `Production startup check failed — dev flags detected:\n` +
      violations.map((v, i) => `  ${i + 1}. ${v}`).join('\n') + standaloneHint
    );
  }
}

/** AI chat is opt-in in production; non-production profiles keep the existing default-on behavior. */
function isAIChatEnabled(env = process.env) {
  const nodeEnv = String(env.NODE_ENV || '').trim().toLowerCase();
  const setting = String(env.AI_ENABLED || '').trim().toLowerCase();
  if (setting === 'false') return false;
  if (nodeEnv === 'production') return setting === 'true';
  return true;
}

/** The AI agent (tools and order proposals) is opt-in in every profile, and never runs while AI chat is off. */
function isAIAgentEnabled(env = process.env) {
  return isAIChatEnabled(env) && String(env.AI_AGENT_ENABLED || '').trim().toLowerCase() === 'true';
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * Why S4_DESTINATION_URL may not be used outside production, or '' when it may. In the standalone stack every user's
 * own SAP password is sent to this host (HTTP Basic for OData), so the scheme must be https. Plain http is accepted
 * only towards the loopback address (a local mock) or with S4_ALLOW_INSECURE_HTTP=true, an explicit opt-in for an
 * isolated lab. The message never contains the URL: it may carry credentials.
 *
 * @param {NodeJS.ProcessEnv} env
 * @returns {string}
 */
function s4UrlProblem(env) {
  const raw = String(env.S4_DESTINATION_URL || '').trim();
  if (!raw) return '';
  let url;
  try { url = new URL(raw); } catch (_) { return 'S4_DESTINATION_URL is not a valid URL (expected https://host:port)'; }
  if (url.protocol === 'https:') return '';
  const optIn = String(env.S4_ALLOW_INSECURE_HTTP || '').trim().toLowerCase() === 'true';
  if (url.protocol === 'http:' && (LOOPBACK_HOSTS.has(url.hostname) || optIn)) return '';
  return 'S4_DESTINATION_URL must start with https:// because user passwords are sent to SAP with every call ' +
    '(plain http is accepted only to localhost, or with S4_ALLOW_INSECURE_HTTP=true for an isolated lab)';
}

/**
 * Asserts that the S/4HANA connection is configured for the current profile, at startup:
 *   production  – Destination service binding (VCAP_SERVICES) + S4_DESTINATION_NAME + S4_RFC_DESTINATION_NAME;
 *                 no credentials, URL or client in environment variables (they come from the destinations)
 *   development – S4_DESTINATION_URL (https, see s4UrlProblem) and S4_CLIENT (local .env.local)
 *   test        – not checked (tests mock SAP)
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @throws {ProductionGuardError}
 */
function assertS4ConnectionConfig(env = process.env) {
  const nodeEnv = String(env.NODE_ENV || '').trim().toLowerCase();
  if (nodeEnv === 'test') return;
  const missing = [];
  const forbidden = [];
  const insecure = [];
  // BTP takes SAP from its destinations; self-hosted production uses the local connection settings like development.
  if (isBtp(env)) {
    let hasDestinationBinding = false;
    try { hasDestinationBinding = Boolean(JSON.parse(env.VCAP_SERVICES || '{}').destination); } catch (_) { hasDestinationBinding = false; }
    if (!hasDestinationBinding) missing.push('Destination service binding (VCAP_SERVICES.destination)');
    for (const k of ['S4_DESTINATION_NAME', 'S4_RFC_DESTINATION_NAME']) if (!String(env[k] || '').trim()) missing.push(k);
    for (const k of ['S4_DESTINATION_URL', 'S4_CLIENT', 'S4_USERNAME', 'S4_PASSWORD', 'S4_RFC_SYSNR']) if (String(env[k] || '').trim()) forbidden.push(k);
  } else {
    for (const k of ['S4_DESTINATION_URL', 'S4_CLIENT']) if (!String(env[k] || '').trim()) missing.push(k);
    const problem = s4UrlProblem(env);
    if (problem) insecure.push(problem);
  }
  if (missing.length || forbidden.length || insecure.length) {
    throw new ProductionGuardError(
      `S/4HANA connection configuration check failed (NODE_ENV=${nodeEnv || '(unset)'}):` +
      (missing.length ? `\n  missing: ${missing.join(', ')}` : '') +
      (forbidden.length ? `\n  not allowed in production (use the BTP destinations instead): ${forbidden.join(', ')}` : '') +
      (insecure.length ? `\n  ${insecure.join('\n  ')}` : '')
    );
  }
}

/** Every non-empty value assigned in the example env files that exist under rootDir. */
function exampleEnvValues(rootDir, fsImpl) {
  const values = new Set();
  for (const file of EXAMPLE_ENV_FILES) {
    let text;
    try { text = fsImpl.readFileSync(path.join(rootDir, file), 'utf8'); } catch (_) { continue; }
    for (const line of text.split(/\r?\n/)) {
      const match = /^\s*(?:export\s+)?[A-Za-z_][A-Za-z0-9_]*\s*=(.*)$/.exec(line);
      const value = match ? match[1].trim().replace(/^(['"])(.*)\1$/, '$2').trim() : '';
      if (value) values.add(value);
    }
  }
  return values;
}

/**
 * Asserts at startup that the signing secret of the local token issuer (srv/auth/localTokenUtil.js) is not one
 * that others know or can guess: whoever has it can sign a token for any user, without a password.
 *
 * Refused: a LOCAL_AUTH_SECRET under 32 bytes, and one equal to a value in .env.example or .env.docker.example.
 * Checked when the secret is set or ENABLE_DEV_TOKEN_ISSUER=true. Not checked under NODE_ENV=test (tests use
 * fixed secrets) or on BTP, where assertDevFlagsOff() refuses any LOCAL_AUTH_SECRET.
 * The message never contains the secret.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{rootDir?: string, fsImpl?: object}} [options] - injectable for tests
 * @throws {ProductionGuardError}
 */
function assertLocalAuthSecret(env = process.env, { rootDir = path.resolve(__dirname, '../..'), fsImpl = fs } = {}) {
  const mode = runtimeMode(env);
  if (mode === 'test' || mode === 'btp') return;

  const secret = String(env.LOCAL_AUTH_SECRET || '').trim();
  const issuerOn = String(env.ENABLE_DEV_TOKEN_ISSUER || '').trim().toLowerCase() === 'true';
  // Not required: unset, sapSessionStore.js keys the in-memory SAP passwords with a per-process random key.
  if (!secret && !issuerOn) return;

  const howTo = 'Set LOCAL_AUTH_SECRET to a new random value, for example the output of: ' +
    'node -e "console.log(require(\'crypto\').randomBytes(48).toString(\'base64url\'))"';
  if (Buffer.byteLength(secret, 'utf8') < MIN_LOCAL_AUTH_SECRET_BYTES) {
    throw new ProductionGuardError(
      `Startup check failed: LOCAL_AUTH_SECRET must be at least ${MIN_LOCAL_AUTH_SECRET_BYTES} bytes. ${howTo}`
    );
  }
  const digest = crypto.createHash('sha256').update(secret).digest('hex');
  if (EXAMPLE_SECRET_DIGESTS.includes(digest) || exampleEnvValues(rootDir, fsImpl).has(secret)) {
    throw new ProductionGuardError(
      `Startup check failed: LOCAL_AUTH_SECRET is a value from ${EXAMPLE_ENV_FILES.join(' / ')}. ` +
      `Those files are in Git, so anyone with the repository could sign in as any user. ${howTo}`
    );
  }
}

module.exports = {
  assertDevFlagsOff,
  assertS4ConnectionConfig,
  assertLocalAuthSecret,
  isAIChatEnabled,
  isAIAgentEnabled,
  ProductionGuardError,
  EXAMPLE_ENV_FILES,
  EXAMPLE_SECRET_DIGESTS
};
