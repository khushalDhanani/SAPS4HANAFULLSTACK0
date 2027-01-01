'use strict';

const cds = require('@sap/cds');
const { rateLimit, ipKeyGenerator } = require('express-rate-limit');
const LOG = require('./logger')('health');

/**
 * Health endpoints, registered before authentication (the platform probes them without credentials):
 *   /health/live          the process answers; never depends on anything else
 *   /health/ready         the app can serve requests: its own database answers (503 otherwise)
 *   /health/dependencies  the state of each dependency; informational, always 200
 *
 * Safety & Architecture Principle (Finding MON-01):
 * - Platform health probes execute without credentials at high frequency (e.g. every 10–30s).
 * - Unauthenticated probes must NEVER repeatedly log on to SAP with service account credentials:
 *   doing so risks technical user account lockouts, connection pool exhaustion, and denial of service.
 * - Therefore, /health/dependencies reports local configuration and SDK readiness only:
 *   - s4Destination: CONFIGURED (the connection settings resolve)
 *   - rfcSdk:        UP (native NW RFC SDK dynamic libraries can be loaded)
 *   - sapOData:      NOT_CHECKED (intentionally unprobed on unauthenticated requests)
 *   - sapSync:       freshness of the SAP user/role sync from the app's own database (checkSapSync; no SAP call)
 *   - redis:         optional shared L2 cache (UP / DOWN / DISABLED)
 *   - sessionStore:  optional encrypted session password store (UP / DOWN / DISABLED)
 * - Full end-to-end SAP reachability and persistence verification is provided via the separately
 *   controlled, authenticated diagnostic endpoint: /admin/diagnostics/sap (requires Admin role).
 *
 * Responses carry status words only, never hosts, users or error text.
 */

// Unauthenticated endpoints: a burst of calls must not become a burst of dependency checks.
const CACHE_MS = 15 * 1000;

async function checkDatabase() {
  try {
    await cds.db.run(cds.ql.SELECT.one.from('saps4hana.admin.UserLockMonitor').columns('id'));
    return 'UP';
  } catch {
    return 'DOWN';
  }
}

/** Whether a destination resolves (connection settings from the environment). It does not call SAP. */
async function checkS4Destination() {
  try {
    const { S4HttpClient } = require('../integration/s4hana/S4HttpClient');
    return (await new S4HttpClient().resolveDestination({ allowSystemCredentials: true })) ? 'CONFIGURED' : 'NOT_CONFIGURED';
  } catch {
    return 'DOWN';
  }
}

function checkRfcSdk() {
  try {
    return require('../integration/s4hana/RfcClient').RfcClient.isAvailable() ? 'UP' : 'DOWN';
  } catch {
    return 'DOWN';
  }
}

// A sync counts as stale after this many intervals without a success (two missed cycles are tolerated).
const SAP_SYNC_STALE_INTERVALS = 3;

/**
 * Freshness of the SAP user/role sync (audit F-03), from SapSyncState.lastSuccessAt in the app's own database.
 * Never calls SAP. DISABLED: the sync does not run in this environment; FRESH / STALE: last success within / beyond
 * SAP_SYNC_STALE_INTERVALS sync intervals; NEVER_SUCCEEDED: no success recorded; UNKNOWN: the state could not be read.
 */
async function checkSapSync({ db = cds.db, env = process.env, now = Date.now } = {}) {
  try {
    const { isSyncScheduled, syncIntervalSec } = require('../authorization/sapSyncScheduler');
    if (!isSyncScheduled(env)) return 'DISABLED';
    const { SYNC_STATE_ID } = require('../authorization/userRoleSync');
    const state = await db.run(cds.ql.SELECT.one.from('saps4hana.authorization.SapSyncState')
      .columns('lastSuccessAt', 'lastLockVerifiedAt', 'lastTransport').where({ id: SYNC_STATE_ID }));
    const lastSuccessMs = state && state.lastSuccessAt ? Date.parse(state.lastSuccessAt) : NaN;
    if (!Number.isFinite(lastSuccessMs)) return 'NEVER_SUCCEEDED';
    const maxAgeMs = syncIntervalSec(env) * 1000 * SAP_SYNC_STALE_INTERVALS;
    if (now() - lastSuccessMs > maxAgeMs) return 'STALE';
    if (state.lastTransport === 'http_userservice') {
      const lastLockMs = state.lastLockVerifiedAt ? Date.parse(state.lastLockVerifiedAt) : NaN;
      if (!Number.isFinite(lastLockMs) || now() - lastLockMs > maxAgeMs) return 'LOCKS_UNVERIFIED';
    }
    return 'FRESH';
  } catch {
    return 'UNKNOWN';
  }
}

function extractUser(req) {
  if (req.user && !req.user._is_anonymous) return req.user;
  const authHeader = req.headers && req.headers.authorization;
  if (authHeader) {
    const [, token] = /^bearer\s+(\S.*)$/i.exec(authHeader) || [];
    if (token) {
      try {
        const { verifyToken } = require('../auth/localTokenUtil');
        const u = verifyToken(token);
        if (u) return u;
      } catch (_) {}
    }
  }
  if (cds.context && cds.context.user && !cds.context.user._is_anonymous) {
    return cds.context.user;
  }
  return null;
}

// Admin only (audit 2026-12-04, L3): a 'TechnicalUser' role was also accepted, though no role source defines it.
function hasAdminRole(user) {
  if (!user) return false;
  if (typeof user.is === 'function') {
    return user.is('Admin');
  }
  if (Array.isArray(user.roles)) {
    return user.roles.includes('Admin');
  }
  return false;
}

let _passwordStoreForHealth = null;

function setPasswordStoreForHealth(store) {
  _passwordStoreForHealth = store || null;
}

async function checkRedis() {
  const cache = require('./redisCache').getSharedRedisCache();
  if (!cache || typeof cache.ping !== 'function') return 'DISABLED';
  try {
    return (await cache.ping()) === 'UP' ? 'UP' : 'DOWN';
  } catch {
    return 'DOWN';
  }
}

async function checkSessionStore() {
  const store = _passwordStoreForHealth;
  if (!store || typeof store.ping !== 'function') return 'DISABLED';
  try {
    return (await store.ping()) === 'UP' ? 'UP' : 'DOWN';
  } catch {
    return 'DOWN';
  }
}

const defaultChecks = {
  database: checkDatabase,
  s4Destination: checkS4Destination,
  rfcSdk: checkRfcSdk,
  sapSync: () => checkSapSync(),
  redis: checkRedis,
  sessionStore: checkSessionStore
};
const SAP_SYNC_DEGRADED = new Set(['STALE', 'NEVER_SUCCEEDED', 'UNKNOWN']);
const REDIS_DEGRADED = new Set(['DOWN', 'DEGRADED']);

function registerHealth(app, {
  checks = defaultChecks,
  cacheMs = CACHE_MS,
  now = Date.now,
  diagnosticsRunner = null,
  startupLog = process.env.NODE_ENV === 'test' ? null : LOG,
  includePublic = true,
  includeDiagnostics = true
} = {}) {
  let cached = null;
  let inFlightDeps = null;

  // Say it once at startup instead of on the first RFC call.
  if (includePublic && startupLog && typeof checks.rfcSdk === 'function' && checks.rfcSdk() !== 'UP') {
    startupLog.warn('SAP NW RFC SDK / node-rfc is not loadable in this runtime: every RFC-based function will answer 503. '
      + 'See docs/deployment/rfc-production-readiness.md and check that the SDK directory is mounted.');
  }

  async function dependencies() {
    if (cached && now() - cached.at < cacheMs) return cached.value;
    if (inFlightDeps) return inFlightDeps;
    inFlightDeps = (async () => {
      try {
        const names = Object.keys(checks);
        const results = await Promise.all(names.map((name) => checks[name]()));
        const value = Object.fromEntries(names.map((name, i) => [name, results[i]]));
        // Finding MON-01: SAP OData reachability is NOT probed in unauthenticated health probes
        // to protect technical service accounts from repeated logons and lockouts.
        value.sapOData = 'NOT_CHECKED';
        cached = { at: now(), value };
        return value;
      } finally {
        inFlightDeps = null;
      }
    })();
    return inFlightDeps;
  }

  const send = (res, code, body) => res.set('Cache-Control', 'no-store').status(code).json(body);

  if (includePublic) {
    app.get('/health/live', (_req, res) => send(res, 200, { status: 'UP' }));

    app.get('/health/ready', async (_req, res) => {
      const up = (await dependencies()).database === 'UP';
      send(res, up ? 200 : 503, { status: up ? 'UP' : 'DOWN' });
    });

    app.get('/health/dependencies', async (_req, res) => {
      const deps = await dependencies();
      const degraded = deps.database !== 'UP' || deps.s4Destination !== 'CONFIGURED' || deps.rfcSdk !== 'UP'
        || SAP_SYNC_DEGRADED.has(deps.sapSync) || REDIS_DEGRADED.has(deps.redis)
        || REDIS_DEGRADED.has(deps.sessionStore);
      send(res, 200, {
        status: degraded ? 'DEGRADED' : 'UP',
        dependencies: deps,
        checkedAt: new Date(cached.at).toISOString(),
        diagnosticsEndpoint: '/admin/diagnostics/sap',
        note: 'Unauthenticated dependency health reports local configuration and SDK state only (sapOData is NOT_CHECKED to prevent service account lockouts). For full 6-stage live SAP connectivity and persistence verification, use the authenticated integration diagnostic endpoint with an approved technical identity.'
      });
    });
  }

  // Separately controlled, authenticated integration diagnostic endpoint (Finding MON-01)
  const handleDiagnostics = async (req, res) => {
    const user = extractUser(req);
    if (!user) {
      return send(res, 401, {
        error: 'AUTHENTICATION_REQUIRED',
        message: 'SAP integration diagnostics require authentication with an approved technical identity (Admin role). Unauthenticated health probes are prohibited from repeatedly logging on to SAP to prevent service account lockouts and repeated load.',
        requiredRole: 'Admin'
      });
    }

    if (cds.db && typeof cds.db.run === 'function') {
      const { authorizeExpressRequest } = require('../auth/authorization/capEnforcer');
      const authResult = await authorizeExpressRequest({
        req: { ...req, user },
        res,
        resource: 'UserManagementService',
        operation: 'read',
        db: cds.db
      });
      if (!authResult || !authResult.allowed) {
        return undefined;
      }
    } else if (!hasAdminRole(user)) {
      return send(res, 403, {
        error: 'FORBIDDEN',
        message: 'SAP integration diagnostics require an approved technical identity with the Admin role.',
        requiredRole: 'Admin'
      });
    }

    const runner = diagnosticsRunner || require('./integrationDiagnostics').runIntegrationDiagnostics;
    try {
      const channel = req.query.channel || 'all';
      const includeServices = String(req.query.includeServices || '').toLowerCase() === 'true';
      const scope = String(req.query.scope || '').toLowerCase();
      const odataOptions = scope === 'user' ? {} : { allowSystemCredentials: true };
      const report = await runner({
        channel,
        user: user.id || 'admin',
        ...(includeServices ? { includeServices: true, odataOptions } : {})
      });
      const statusCode = report.overallStatus === 'FAILED' ? 502 : 200;
      return send(res, statusCode, report);
    } catch (err) {
      return send(res, 500, {
        error: 'DIAGNOSTIC_EXECUTION_ERROR',
        message: String(err && err.message ? err.message : err).split('\n')[0]
      });
    }
  };

  if (includeDiagnostics) {
    // Each run sends several requests to SAP: one user must not start runs without end. Anonymous calls count per
    // address, so they cannot use up an Admin's limit.
    const diagnosticsLimit = rateLimit({
      windowMs: 60 * 1000,
      limit: 10,
      standardHeaders: 'draft-7',
      legacyHeaders: false,
      keyGenerator: (req) => {
        const user = extractUser(req);
        return user ? `user:${user.id}` : `ip:${ipKeyGenerator(req.ip)}`;
      },
      handler: (_req, res) => send(res, 429, {
        error: 'TOO_MANY_REQUESTS',
        message: 'Too many SAP diagnostics requests. Wait one minute and try again.'
      })
    });
    app.get('/admin/diagnostics/sap', diagnosticsLimit, handleDiagnostics);
    app.get('/health/diagnostic', diagnosticsLimit, handleDiagnostics);
  }
}

module.exports = {
  registerHealth,
  setPasswordStoreForHealth,
  checkRedis,
  checkSessionStore,
  checkSapSync,
  extractUser,
  hasAdminRole
};
