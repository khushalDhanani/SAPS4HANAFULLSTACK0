'use strict';

/**
 * Single-leader scheduled + incremental SAP S/4HANA user/role/scope synchronization runner.
 *
 * Mirrors lockNotifier.js leader/profile guards (see isSyncScheduled):
 *   - Runs automatically when NODE_ENV=production (whatever the role source, so in production it also runs while
 *     the role source is 'mapped' and the synced UserRole rows do not change access), or when
 *     userRoleAssignmentsEnforced(env) is true (role source 'database' or 'hybrid', e.g. local development).
 *   - Off when SAP_SYNC_ENABLED=false, SAP_SYNC_INTERVAL_SEC <= 0, or in test profiles.
 *   - Freshness (SapSyncState.lastSuccessAt) is reported by /health/dependencies as `sapSync`.
 *   - One sync at a time: a guard in this process, and across instances a lease in SapSyncState that is renewed while
 *     the sync runs. A manual sync needs the lease as well.
 *   - Respects durable exponential backoff (`SapSyncState.nextRetryAt`) during automatic ticks while
 *     allowing SecurityAdmin `triggerSapSync()` calls to execute immediately.
 */

const os = require('node:os');
const crypto = require('node:crypto');
const cds = require('@sap/cds');
const LOG = require('../common/logger')('sap-sync-scheduler');
const { SapAuthorizationReader } = require('../integration/s4hana/admin/SapAuthorizationReader');
const { getSharedAuthorizationCache } = require('../auth/authorization/authorizationCache');
const { userRoleAssignmentsEnforced, prepareAuthorizationDatabase } = require('../auth/authorization/capEnforcer');
const sapSessionStore = require('../auth/sapSessionStore');
const { isTestProfile } = require('../admin/LockNotifierConfig');
const { SYNC_STATE_ID, seedConfiguredLocalUserRoles, syncAllSapUsersAndRoles, purgeExpiredRecords } = require('./userRoleSync');

const DEFAULT_SYNC_INTERVAL_SEC = 120;
// Renewed every 20 s while a sync runs, so this is only how long a crashed instance keeps the others from syncing.
const LEASE_DURATION_MS = 60 * 1000;
const INSTANCE_OWNER = `${os.hostname()}:${process.pid}:${crypto.randomBytes(3).toString('hex')}`;

// Retention deletes run at most once an hour, on the sync timer, whatever the sync result.
const RETENTION_EVERY_MS = 60 * 60 * 1000;

let inFlight = null;
let sharedTimer = null;
let lastRetentionAt = 0;

/** Runs the retention deletes when the last run is an hour old or more (the first tick after start runs them). */
async function runRetentionIfDue(db, nowMs = Date.now()) {
  if (!db || typeof db.run !== 'function' || nowMs - lastRetentionAt < RETENTION_EVERY_MS) return false;
  lastRetentionAt = nowMs;
  await purgeExpiredRecords({ db, now: new Date(nowMs) });
  return true;
}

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

async function _tryAcquireLease(db, ownerId, nowDate, leaseMs) {
  if (!db || typeof db.tx !== 'function') return true;
  const nowIso = nowDate.toISOString();
  const expiresIso = new Date(nowDate.getTime() + leaseMs).toISOString();
  try {
    return await db.tx({ user: cds.User.privileged }, async (tx) => {
      const existing = await tx.run(
        cds.ql.SELECT.one.from('saps4hana.authorization.SapSyncState').where({ id: SYNC_STATE_ID })
      );
      if (!existing) {
        await tx.run(
          cds.ql.INSERT.into('saps4hana.authorization.SapSyncState').entries({
            id: SYNC_STATE_ID,
            claimOwner: ownerId,
            claimExpiresAt: expiresIso,
            lastStatus: 'running'
          })
        );
        return true;
      }
      // The condition is part of the update, so of two instances only one can take a free or expired lease.
      const taken = await tx.run(
        cds.ql.UPDATE('saps4hana.authorization.SapSyncState')
          .set({ claimOwner: ownerId, claimExpiresAt: expiresIso, lastRunAt: nowIso })
          .where`id = ${SYNC_STATE_ID} and (claimOwner is null or claimOwner = '' or claimOwner = ${ownerId} or claimExpiresAt is null or claimExpiresAt <= ${nowIso})`
      );
      return taken === 1;
    });
  } catch (err) {
    LOG.warn('Failed to acquire SAP sync lease; skipping cycle:', err?.message || err);
    return false;
  }
}

/** Extends the lease while the sync runs (SAP can take longer than one lease). Returns the function that stops it. */
function _keepLease(db, ownerId, leaseMs) {
  if (!db || typeof db.tx !== 'function') return () => {};
  const timer = setInterval(() => {
    db.tx({ user: cds.User.privileged }, (tx) => tx.run(
      cds.ql.UPDATE('saps4hana.authorization.SapSyncState')
        .set({ claimExpiresAt: new Date(Date.now() + leaseMs).toISOString() })
        .where({ id: SYNC_STATE_ID, claimOwner: ownerId })
    )).catch((err) => LOG.warn('Could not renew the SAP sync lease:', err?.message || err));
  }, leaseMs / 3);
  timer.unref();
  return () => clearInterval(timer);
}

async function runSyncCycle({
  db = cds.db,
  reader = null,
  env = process.env,
  cache = getSharedAuthorizationCache(),
  sessionStore = sapSessionStore,
  mode = 'auto',
  actor = 'SAP_SYNC',
  respectBackoff = true,
  leaseMs = LEASE_DURATION_MS,
  now = new Date()
} = {}) {
  if (inFlight) {
    if (!respectBackoff) {
      await inFlight.catch(() => {});
    } else {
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
        capabilitiesDerived: 0,
        usersRevoked: 0,
        sessionsEnded: 0,
        durationMs: 0,
        message: 'SAP synchronization cycle already in progress'
      };
    }
  }

  inFlight = (async () => {
    const targetDb = db || cds.db;
    if (!targetDb || typeof targetDb.run !== 'function') {
      return { ok: false, skipped: true, mode, transport: 'none', usersScanned: 0, rolesGranted: 0, rolesRevoked: 0, scopesGranted: 0, scopesRevoked: 0, capabilitiesDerived: 0, usersRevoked: 0, sessionsEnded: 0, durationMs: 0, message: 'Authorization database unavailable' };
    }
    await prepareAuthorizationDatabase(targetDb);

    const refDate = now instanceof Date ? now : new Date(now);
    if (respectBackoff) {
      const state = await _readSyncState(targetDb);
      if (state && state.nextRetryAt) {
        const retryAtMs = Date.parse(state.nextRetryAt);
        if (Number.isFinite(retryAtMs) && refDate.getTime() < retryAtMs) {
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
            capabilitiesDerived: 0,
            usersRevoked: 0,
            sessionsEnded: 0,
            durationMs: 0,
            message: `Waiting for retry backoff until ${state.nextRetryAt}`
          };
        }
      }
    }
    const acquired = await _tryAcquireLease(targetDb, INSTANCE_OWNER, refDate, leaseMs);
    if (!acquired) {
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
        capabilitiesDerived: 0,
        usersRevoked: 0,
        sessionsEnded: 0,
        durationMs: 0,
        message: 'Another SAP synchronization is running, or one was interrupted. Nothing was synchronized; try again in a minute.'
      };
    }

    const stopRenewing = _keepLease(targetDb, INSTANCE_OWNER, leaseMs);
    try {
      await seedConfiguredLocalUserRoles({ db: targetDb, env, cache, now: refDate });
      const activeReader = reader || new SapAuthorizationReader();
      const sync = (syncReader) => syncAllSapUsersAndRoles({
        db: targetDb,
        reader: syncReader,
        env,
        cache,
        sessionStore,
        mode,
        actor,
        now: refDate
      });
      return typeof activeReader.withSharedConnection === 'function'
        ? await activeReader.withSharedConnection(sync)
        : await sync(activeReader);
    } finally {
      stopRenewing();
    }
  })();

  try {
    return await inFlight;
  } finally {
    inFlight = null;
  }
}

/** Whether this environment runs the automatic sync at all (on some instance); see the header for the rules. */
function isSyncScheduled(env = process.env) {
  const syncEnabled = String(env.SAP_SYNC_ENABLED || '').trim().toLowerCase() !== 'false';
  const shouldRun = userRoleAssignmentsEnforced(env) || String(env.NODE_ENV || '').trim().toLowerCase() === 'production';
  return syncEnabled && shouldRun && !isTestProfile(env) && syncIntervalSec(env) > 0;
}

function startJob({ getDb = () => cds.db, getReader = null, env = process.env } = {}) {
  if (sharedTimer) return sharedTimer;
  const everySec = syncIntervalSec(env);
  if (!isSyncScheduled(env)) {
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
    }).finally(() => runRetentionIfDue(getDb()).catch((err) => {
      LOG.warn('Scheduled retention deletes failed:', err.message);
    }));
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
  isSyncScheduled,
  runSyncCycle,
  runRetentionIfDue,
  startJob,
  stopJob
};
