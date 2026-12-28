'use strict';

/**
 * srv/authorization/sapSyncScheduler.js guards (readiness M-E): when the automatic sync runs, the cross-instance lease,
 * retry back-off, and one-cycle-at-a-time. The sync itself (userRoleSync) is mocked; SapSyncState uses a throwaway PostgreSQL test database.
 */

jest.mock('../../../../srv/authorization/userRoleSync', () => ({
  SYNC_STATE_ID: jest.requireActual('../../../../srv/authorization/userRoleSync').SYNC_STATE_ID,
  seedConfiguredLocalUserRoles: jest.fn().mockResolvedValue(undefined),
  syncAllSapUsersAndRoles: jest.fn()
}));

const path = require('node:path');
const cds = require('@sap/cds');
const { connectEmptyDatabase } = require('../../../support/database');
const { prepareAuthorizationDatabase } = require('../../../../srv/auth/authorization/capEnforcer');
const { SYNC_STATE_ID, syncAllSapUsersAndRoles } = require('../../../../srv/authorization/userRoleSync');
const { syncIntervalSec, isSyncScheduled, runSyncCycle, startJob, stopJob, DEFAULT_SYNC_INTERVAL_SEC } = require('../../../../srv/authorization/sapSyncScheduler');

const ROOT = path.resolve(__dirname, '../../../..');
const STATE = 'saps4hana.authorization.SapSyncState';
const NOW = new Date('2026-12-18T10:00:00.000Z');
const later = (ms) => new Date(NOW.getTime() + ms).toISOString();
const waitFor = async (check) => { for (let i = 0; i < 200 && !check(); i += 1) await new Promise((r) => setTimeout(r, 5)); };
const cycle = (db, extra = {}) => runSyncCycle({ db, reader: {}, env: {}, cache: { invalidateAll: jest.fn() }, sessionStore: {}, now: NOW, ...extra });

describe('sapSyncScheduler guards', () => {
  describe('syncIntervalSec and isSyncScheduled', () => {
    test.each([[undefined, DEFAULT_SYNC_INTERVAL_SEC], ['  ', DEFAULT_SYNC_INTERVAL_SEC], ['abc', DEFAULT_SYNC_INTERVAL_SEC], ['30', 30], ['0', 0]])(
      'SAP_SYNC_INTERVAL_SEC=%j -> %s', (raw, expected) => {
        expect(syncIntervalSec({ SAP_SYNC_INTERVAL_SEC: raw })).toBe(expected);
      });

    test.each([
      [{ NODE_ENV: 'production', APP_USER_ROLE_SOURCE: 'mapped' }, true],
      [{ NODE_ENV: 'production', SAP_SYNC_ENABLED: ' FALSE ' }, false],
      [{ NODE_ENV: 'production', SAP_SYNC_INTERVAL_SEC: '0' }, false],
      [{ NODE_ENV: 'production', SAP_SYNC_INTERVAL_SEC: '-5' }, false],
      [{ NODE_ENV: 'test', APP_USER_ROLE_SOURCE: 'database' }, false]
    ])('%j scheduled: %s', (env, expected) => {
      expect(isSyncScheduled(env)).toBe(expected);
    });
  });

  describe('startJob / stopJob', () => {
    afterEach(() => stopJob());

    test('does not start when switched off', () => {
      expect(startJob({ env: { NODE_ENV: 'production', SAP_SYNC_ENABLED: 'false' } })).toBeNull();
    });

    test('starts once and stops', () => {
      const env = { NODE_ENV: 'production', SAP_SYNC_INTERVAL_SEC: '3600' };
      const timer = startJob({ env });
      expect(timer).not.toBeNull();
      expect(startJob({ env })).toBe(timer);
      stopJob();
      expect(startJob({ env: { NODE_ENV: 'production', SAP_SYNC_ENABLED: 'false' } })).toBeNull();
    });
  });

  describe('runSyncCycle', () => {
    let db;

    beforeAll(async () => {
      const model = cds.linked(await cds.load([
        path.join(ROOT, 'db/auth/authorization-schema.cds'),
        path.join(ROOT, 'srv/authorization-service.cds')
      ]));
      db = await connectEmptyDatabase(model);
      await prepareAuthorizationDatabase(db);
    });

    beforeEach(async () => {
      jest.clearAllMocks();
      syncAllSapUsersAndRoles.mockReset();
      syncAllSapUsersAndRoles.mockResolvedValue({ ok: true, skipped: false, usersScanned: 2 });
      await db.run(cds.ql.DELETE.from(STATE));
    });

    afterAll(async () => {
      if (db) await db.disconnect();
    });

    test('without a usable database nothing runs', async () => {
      await expect(runSyncCycle({ db: { run: 'not a function' }, reader: {}, env: {} }))
        .resolves.toMatchObject({ ok: false, skipped: true, message: 'Authorization database unavailable' });
      expect(syncAllSapUsersAndRoles).not.toHaveBeenCalled();
    });

    test('takes a free lease, runs the sync and records the lease owner', async () => {
      await expect(cycle(db)).resolves.toMatchObject({ ok: true, usersScanned: 2 });
      expect(syncAllSapUsersAndRoles).toHaveBeenCalledTimes(1);
      const state = await db.run(cds.ql.SELECT.one.from(STATE).where({ id: SYNC_STATE_ID }));
      expect(state.claimOwner).toBeTruthy();
      expect(Date.parse(state.claimExpiresAt)).toBeGreaterThan(NOW.getTime());
    });

    test('reads SAP with the reader that shares one connection', async () => {
      const sharing = { shared: true };
      const reader = { withSharedConnection: jest.fn((run) => run(sharing)) };
      await expect(cycle(db, { reader })).resolves.toMatchObject({ ok: true, usersScanned: 2 });
      expect(reader.withSharedConnection).toHaveBeenCalledTimes(1);
      expect(syncAllSapUsersAndRoles.mock.calls[0][0].reader).toBe(sharing);
    });

    test('skips while another instance holds an unexpired lease, also for a manual sync', async () => {
      await db.run(cds.ql.INSERT.into(STATE).entries({ id: SYNC_STATE_ID, claimOwner: 'other-host:1:abc', claimExpiresAt: later(30000) }));
      for (const respectBackoff of [true, false]) {
        await expect(cycle(db, { respectBackoff })).resolves.toMatchObject({ ok: true, skipped: true, message: expect.stringMatching(/^Another SAP synchronization is running/) });
      }
      expect(syncAllSapUsersAndRoles).not.toHaveBeenCalled();
    });

    test('takes over an expired lease of another instance', async () => {
      await db.run(cds.ql.INSERT.into(STATE).entries({ id: SYNC_STATE_ID, claimOwner: 'crashed-host:1:abc', claimExpiresAt: later(-1) }));
      await cycle(db);
      expect(syncAllSapUsersAndRoles).toHaveBeenCalledTimes(1);
      const state = await db.run(cds.ql.SELECT.one.from(STATE).where({ id: SYNC_STATE_ID }));
      expect(state.claimOwner).not.toBe('crashed-host:1:abc');
    });

    test('an automatic cycle waits for the back-off; a manual one does not', async () => {
      await db.run(cds.ql.INSERT.into(STATE).entries({ id: SYNC_STATE_ID, nextRetryAt: later(60000), lastTransport: 'rfc_full' }));
      await expect(cycle(db, { respectBackoff: true })).resolves.toMatchObject({ ok: false, skipped: true, transport: 'rfc_full', message: expect.stringMatching(/^Waiting for retry backoff until/) });
      expect(syncAllSapUsersAndRoles).not.toHaveBeenCalled();
      await cycle(db, { respectBackoff: false });
      expect(syncAllSapUsersAndRoles).toHaveBeenCalledTimes(1);
    });

    test('a past or unreadable back-off does not block', async () => {
      await db.run(cds.ql.INSERT.into(STATE).entries({ id: SYNC_STATE_ID, nextRetryAt: later(-60000) }));
      await cycle(db, { respectBackoff: true });
      expect(syncAllSapUsersAndRoles).toHaveBeenCalledTimes(1);
    });

    test('one cycle at a time: an automatic call is skipped, a manual call waits and then runs', async () => {
      let release;
      syncAllSapUsersAndRoles.mockImplementationOnce(() => new Promise((resolve) => { release = () => resolve({ ok: true, first: true }); }));
      const first = cycle(db);
      await waitFor(() => syncAllSapUsersAndRoles.mock.calls.length === 1);
      await expect(cycle(db, { respectBackoff: true })).resolves.toMatchObject({ skipped: true, message: 'SAP synchronization cycle already in progress' });
      const manual = cycle(db, { respectBackoff: false });
      await new Promise((r) => setTimeout(r, 20));
      expect(syncAllSapUsersAndRoles).toHaveBeenCalledTimes(1);
      release();
      await expect(first).resolves.toMatchObject({ first: true });
      await expect(manual).resolves.toMatchObject({ ok: true, usersScanned: 2 });
      expect(syncAllSapUsersAndRoles).toHaveBeenCalledTimes(2);
    });

    test('a failing sync is passed on and does not block the next cycle', async () => {
      syncAllSapUsersAndRoles.mockRejectedValueOnce(new Error('SAP down'));
      await expect(cycle(db)).rejects.toThrow('SAP down');
      await expect(cycle(db)).resolves.toMatchObject({ ok: true });
    });
  });
});
