'use strict';

/**
 * Audit F-03 (2026-12-09): /health/dependencies reports whether the SAP user/role sync actually succeeds,
 * read from SapSyncState.lastSuccessAt in the app's own database (no SAP call).
 */

const { checkSapSync } = require('../../../srv/common/health');
const { isSyncScheduled, syncIntervalSec, DEFAULT_SYNC_INTERVAL_SEC } = require('../../../srv/authorization/sapSyncScheduler');

const NOW = Date.parse('2026-12-09T12:00:00.000Z');
const PROD = { NODE_ENV: 'production' };

function dbReturning(row) {
  const run = jest.fn().mockResolvedValue(row);
  return { run };
}

describe('isSyncScheduled (one rule for the scheduler and the health check)', () => {
  test('runs in production whatever the role source, and wherever UserRole is enforced', () => {
    expect(isSyncScheduled({ NODE_ENV: 'production' })).toBe(true);
    expect(isSyncScheduled({ NODE_ENV: 'production', APP_USER_ROLE_SOURCE: 'mapped' })).toBe(true);
    expect(isSyncScheduled({ NODE_ENV: 'development' })).toBe(true);
    expect(isSyncScheduled({ APP_USER_ROLE_SOURCE: 'hybrid' })).toBe(true);
  });

  test('is off when disabled, with a non-positive interval, in the test profile, or in mapped non-production', () => {
    expect(isSyncScheduled({ NODE_ENV: 'production', SAP_SYNC_ENABLED: 'false' })).toBe(false);
    expect(isSyncScheduled({ NODE_ENV: 'production', SAP_SYNC_INTERVAL_SEC: '0' })).toBe(false);
    expect(isSyncScheduled({ NODE_ENV: 'test' })).toBe(false);
    expect(isSyncScheduled({ NODE_ENV: 'development', APP_USER_ROLE_SOURCE: 'mapped' })).toBe(false);
  });
});

describe('checkSapSync', () => {
  const maxAgeMs = syncIntervalSec(PROD) * 1000 * 3;

  test('DISABLED without reading the database when the sync does not run here', async () => {
    const db = dbReturning(null);
    expect(await checkSapSync({ db, env: { NODE_ENV: 'production', SAP_SYNC_ENABLED: 'false' }, now: () => NOW })).toBe('DISABLED');
    expect(db.run).not.toHaveBeenCalled();
  });

  test('FRESH within three sync intervals, STALE beyond', async () => {
    expect(syncIntervalSec(PROD)).toBe(DEFAULT_SYNC_INTERVAL_SEC);
    const at = (ageMs) => dbReturning({ lastSuccessAt: new Date(NOW - ageMs).toISOString() });
    expect(await checkSapSync({ db: at(0), env: PROD, now: () => NOW })).toBe('FRESH');
    expect(await checkSapSync({ db: at(maxAgeMs), env: PROD, now: () => NOW })).toBe('FRESH');
    expect(await checkSapSync({ db: at(maxAgeMs + 1000), env: PROD, now: () => NOW })).toBe('STALE');
  });

  test('NEVER_SUCCEEDED when there is no state row or no success recorded', async () => {
    expect(await checkSapSync({ db: dbReturning(undefined), env: PROD, now: () => NOW })).toBe('NEVER_SUCCEEDED');
    expect(await checkSapSync({ db: dbReturning({ lastSuccessAt: null }), env: PROD, now: () => NOW })).toBe('NEVER_SUCCEEDED');
  });

  test('UNKNOWN when the state cannot be read', async () => {
    const db = { run: jest.fn().mockRejectedValue(new Error('no such table')) };
    expect(await checkSapSync({ db, env: PROD, now: () => NOW })).toBe('UNKNOWN');
  });

  test('reads the sap-user-sync row only', async () => {
    const db = dbReturning({ lastSuccessAt: new Date(NOW).toISOString() });
    await checkSapSync({ db, env: PROD, now: () => NOW });
    expect(JSON.stringify(db.run.mock.calls[0][0])).toContain('sap-user-sync');
  });

  test('LOCKS_UNVERIFIED when HTTP fallback sync succeeded without recent lock-verified RFC sync (M4)', async () => {
    const fresh = new Date(NOW).toISOString();
    const stale = new Date(NOW - maxAgeMs - 1000).toISOString();
    expect(await checkSapSync({
      db: dbReturning({ lastSuccessAt: fresh, lastTransport: 'http_userservice', lastLockVerifiedAt: null }),
      env: PROD,
      now: () => NOW
    })).toBe('LOCKS_UNVERIFIED');
    expect(await checkSapSync({
      db: dbReturning({ lastSuccessAt: fresh, lastTransport: 'http_userservice', lastLockVerifiedAt: stale }),
      env: PROD,
      now: () => NOW
    })).toBe('LOCKS_UNVERIFIED');
    expect(await checkSapSync({
      db: dbReturning({ lastSuccessAt: fresh, lastTransport: 'http_userservice', lastLockVerifiedAt: fresh }),
      env: PROD,
      now: () => NOW
    })).toBe('FRESH');
  });
});
