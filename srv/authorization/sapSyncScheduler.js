'use strict';

/**
 * Single-leader scheduled + incremental SAP S/4HANA user/role/scope synchronization runner.
 *
 * Mirrors lockNotifier.js leader/profile guards:
 *   - Runs automatically only when userRoleAssignmentsEnforced(env) is true (local/self-hosted dev or
 *     explicit APP_USER_ROLE_SOURCE=database) and skips test profiles or non-zero CF instances.
 *   - Non-overlapping execution guard prevents concurrent SAP pulls.
 *   - Respects durable exponential backoff (`SapSyncState.nextRetryAt`) during automatic ticks while
 *     allowing SecurityAdmin `triggerSapSync()` calls to execute immediately.
 */

const cds = require('@sap/cds');
const LOG = require('../common/logger')('sap-sync-scheduler');
const { SapAuthorizationReader } = require('../integration/s4hana/admin/SapAuthorizationReader');
const { getSharedAuthorizationCache } = require('../auth/authorization/authorizationCache');
const { userRoleAssignmentsEnforced, prepareAuthorizationDatabase } = require('../auth/authorization/capEnforcer');
const sapSessionStore = require('../auth/sapSessionStore');
const { isTestProfile } = require('../admin/LockNotifierConfig');
const { SYNC_STATE_ID, seedConfiguredLocalUserRoles, syncAllSapUsersAndRoles } = require('./userRoleSync');

const DEFAULT_SYNC_INTERVAL_SEC = 120;

let inFlight = null;
let sharedTimer = null;

function syncIntervalSec(env = process.env) {
  const raw = env.SAP_SYNC_INTERVAL_SEC;
  if (raw === undefined || raw === null || String(raw).trim() === '') return DEFAULT_SYNC_INTERVAL_SEC;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : DEFAULT_SYNC_INTERVAL_SEC;
}

async function _readSyncState(db) {
  if (!db || typeof db.run !== 'function') return null;
  try {
    return await db.tx({ user: cds.User.privileged }, (tx) =>
      tx.run(cds.ql.SELECT.one.from('saps4hana.authorization.SapSyncState').where({ id: SYNC_STATE_ID }))
    );
  } catch {
    return null;
  }
}

async function runSyncCycle({
  db = cds.db,
  reader = null,
  env = process.env,
  cache = getSharedAuthorizationCache(),
  sessionStore = sapSessionStore,
  mode = 'auto',
  respectBackoff = true,
  now = new Date()
} = {}) {
  if (inFlight) {
    return {
      ok: true,
      skipped: true,
      mode: String(mode || 'auto'),
      transport: 'none',
      usersScanned: 0,
      rolesGranted: 0,
      rolesRevoked: 0,
      scopesGranted: 0,
      scopesRevoked: 0,
      usersRevoked: 0,
      sessionsEnded: 0,
      durationMs: 0,
      message: 'SAP synchronization cycle already in progress'
    };
  }

  inFlight = (async () => {
    const targetDb = db || cds.db;
    if (!targetDb || typeof targetDb.run !== 'function') {
      return { ok: false, skipped: true, mode, transport: 'none', usersScanned: 0, rolesGranted: 0, rolesRevoked: 0, scopesGranted: 0, scopesRevoked: 0, usersRevoked: 0, sessionsEnded: 0, durationMs: 0, message: 'Authorization database unavailable' };
    }
    await prepareAuthorizationDatabase(targetDb);

    if (respectBackoff) {
      const state = await _readSyncState(targetDb);
      if (state && state.nextRetryAt) {
        const retryAtMs = Date.parse(state.nextRetryAt);
        if (Number.isFinite(retryAtMs) && Date.now() < retryAtMs) {
          return {
            ok: false,
            skipped: true,
            mode: String(mode || 'auto'),
            transport: state.lastTransport || 'none',
            usersScanned: 0,
            rolesGranted: 0,
            rolesRevoked: 0,
            scopesGranted: 0,
            scopesRevoked: 0,
            usersRevoked: 0,
            sessionsEnded: 0,
            durationMs: 0,
            message: `Waiting for retry backoff until ${state.nextRetryAt}`
          };
        }
      }
    }

    await seedConfiguredLocalUserRoles({ db: targetDb, env, cache, now });
    const activeReader = reader || new SapAuthorizationReader();
    return syncAllSapUsersAndRoles({
      db: targetDb,
      reader: activeReader,
      env,
      cache,
      sessionStore,
      mode,
      now
    });
  })();

  try {
    return await inFlight;
  } finally {
    inFlight = null;
  }
}

function startJob({ getDb = () => cds.db, getReader = null, env = process.env } = {}) {
  if (sharedTimer) return sharedTimer;
  const everySec = syncIntervalSec(env);
  const instance = env.CF_INSTANCE_INDEX;
  if (!userRoleAssignmentsEnforced(env) || isTestProfile(env) || everySec <= 0 || (instance !== undefined && String(instance) !== '0')) {
    return null;
  }
  const timer = setInterval(() => {
    runSyncCycle({
      db: getDb(),
      reader: typeof getReader === 'function' ? getReader() : null,
      env,
      mode: 'auto',
      respectBackoff: true
    }).catch((err) => {
      LOG.warn('Scheduled SAP authorization sync cycle failed:', err.message);
    });
  }, everySec * 1000);
  if (typeof timer.unref === 'function') timer.unref();
  sharedTimer = timer;
  return timer;
}

function stopJob() {
  if (sharedTimer) {
    clearInterval(sharedTimer);
    sharedTimer = null;
  }
}

module.exports = {
  DEFAULT_SYNC_INTERVAL_SEC,
  syncIntervalSec,
  runSyncCycle,
  startJob,
  stopJob
};
