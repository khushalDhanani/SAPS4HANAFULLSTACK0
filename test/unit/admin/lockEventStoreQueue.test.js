'use strict';

/**
 * srv/admin/lockEventStore.js (readiness M-E): duplicate suppression in commitCycle, the claim lease across workers,
 * retry/failed transitions, context expiry and the history cursor. Runs against a throwaway PostgreSQL test database
 * (test/support/database.js); no SAP, no email.
 */

const path = require('node:path');
const cds = require('@sap/cds');
const { connectEmptyDatabase } = require('../../support/database');
const store = require('../../../srv/admin/lockEventStore');

const ROOT = path.resolve(__dirname, '../../..');
const EVENT = 'saps4hana.admin.UserLockNotification';
const SNAPSHOT = 'saps4hana.admin.UserLockSnapshot';
const CONTEXT = 'saps4hana.admin.UserLockContext';
const MONITOR = 'saps4hana.admin.UserLockMonitor';
const NOW = new Date('2026-12-18T10:00:00.000Z');
const at = (minutes) => new Date(NOW.getTime() + minutes * 60000).toISOString();
const event = (username, lockedAt, extra = {}) => ({ username, lockedAt, uflag: 64, source: 'SAP', detectedAt: NOW.toISOString(), ...extra });
const rows = () => cds.db.run(cds.ql.SELECT.from(EVENT).orderBy('username', 'lockedAt'));
const row = (username, lockedAt) => cds.db.run(cds.ql.SELECT.one.from(EVENT).where({ username, lockedAt }));
const seed = (entries) => cds.db.run(cds.ql.INSERT.into(EVENT).entries(entries.map((e) => ({ attempts: 0, failureAudited: false, ...e }))));

describe('lockEventStore queue', () => {
  let db;

  beforeAll(async () => {
    const model = cds.linked(await cds.load(path.join(ROOT, 'db/admin/user-lock.cds')));
    db = await connectEmptyDatabase(model);
    cds.db = db;
  });

  beforeEach(async () => {
    for (const entity of [EVENT, SNAPSHOT, CONTEXT, MONITOR]) await cds.db.run(cds.ql.DELETE.from(entity));
  });

  afterAll(async () => {
    await db.disconnect();
    cds.db = undefined;
  });

  test('recordAppLockEvent queues one pending event per (user, lockedAt) and marks the user locked', async () => {
    await store.recordAppLockEvent(event('JDOE', '20261218100000', { source: 'Fiori app', uflag: 0 }));
    await store.recordAppLockEvent(event('JDOE', '20261218100000', { source: 'Fiori app' }));
    expect(await rows()).toEqual([expect.objectContaining({ username: 'JDOE', status: 'pending', attempts: 0 })]);
    expect((await store.readSnapshots()).get('JDOE')).toMatchObject({ uflag: 64 });
    await expect(store.lastLockedAt('JDOE')).resolves.toBe('20261218100000');
    await expect(store.lastLockedAt('NOBODY')).resolves.toBe('');
  });

  describe('commitCycle duplicate suppression', () => {
    test('the same lock again is skipped', async () => {
      await store.commitCycle({ events: [event('A', '20261218100000')] }, NOW.toISOString());
      await store.commitCycle({ events: [event('A', '20261218100000', { reason: 'changed' })] }, NOW.toISOString());
      expect(await rows()).toHaveLength(1);
      expect((await row('A', '20261218100000')).reason).toBeNull();
    });

    test('a queued app lock without history key gets the SAP key instead of a second email', async () => {
      await seed([{ username: 'A', lockedAt: '20261218095900', status: 'processing', source: 'Fiori app', detectedAt: NOW.toISOString() }]);
      await store.commitCycle({ events: [event('A', '20261218100000', { historyKey: 'H1' })] }, NOW.toISOString());
      expect(await rows()).toEqual([expect.objectContaining({ lockedAt: '20261218095900', historyKey: 'H1' })]);
    });

    test('a queued event keeps its own history key', async () => {
      await seed([{ username: 'A', lockedAt: '20261218095900', status: 'pending', historyKey: 'H0', detectedAt: NOW.toISOString() }]);
      await store.commitCycle({ events: [event('A', '20261218100000', { historyKey: 'H1' })] }, NOW.toISOString());
      expect(await rows()).toEqual([expect.objectContaining({ historyKey: 'H0' })]);
    });

    test('an app lock sent within 5 minutes is enriched; an older one does not stop a new event', async () => {
      await seed([
        { username: 'A', lockedAt: '20261218095800', status: 'sent', source: 'Fiori app', detectedAt: at(-4) },
        { username: 'B', lockedAt: '20261218094000', status: 'sent', source: 'Fiori app', detectedAt: at(-20) }
      ]);
      await store.commitCycle({ events: [event('A', '20261218100000', { historyKey: 'HA' }), event('B', '20261218100000', { historyKey: 'HB' })] }, NOW.toISOString());
      expect((await rows()).map((r) => [r.username, r.lockedAt, r.status, r.historyKey])).toEqual([
        ['A', '20261218095800', 'sent', 'HA'],
        ['B', '20261218094000', 'sent', null],
        ['B', '20261218100000', 'pending', 'HB']
      ]);
    });

    test('stores snapshots, removals, history-only status, used and expired contexts, and the cursor in one call', async () => {
      await cds.db.run(cds.ql.INSERT.into(SNAPSHOT).entries([{ username: 'GONE', uflag: 64, seenAt: at(-60) }]));
      await cds.db.run(cds.ql.INSERT.into(CONTEXT).entries([
        { username: 'USED', at: NOW.toISOString(), historyKey: '' },
        { username: 'OLD_EMPTY', at: at(-120), historyKey: '' },
        { username: 'OLD_NULL', at: at(-120), historyKey: null },
        { username: 'OLD_KEYED', at: at(-120), historyKey: 'K' },
        { username: 'FRESH', at: NOW.toISOString(), historyKey: '' }
      ]));
      await store.commitCycle({
        states: [{ username: 'A', uflag: 128 }], removed: ['GONE'], events: [event('A', '20261218100000')], eventStatus: 'recorded',
        usedContexts: ['USED'], expiredBefore: at(-60), historyCursor: { at: '20261218100000', key: 'K1' }
      }, NOW.toISOString());
      await store.commitCycle({ historyCursor: { at: '20261218100500', key: 'K2' } }, NOW.toISOString());

      expect([...(await store.readSnapshots()).keys()]).toEqual(['A']);
      expect((await row('A', '20261218100000')).status).toBe('recorded');
      expect((await store.readContexts()).map((c) => c.username).sort()).toEqual(['FRESH', 'OLD_KEYED']);
      await expect(store.readHistoryCursor()).resolves.toEqual({ at: '20261218100500', key: 'K2' });
    });
  });

  describe('claim lease', () => {
    test('claims due pending and expired processing events, not future retries or live claims; a second worker gets nothing', async () => {
      await seed([
        { username: 'DUE', lockedAt: '1', status: 'pending', detectedAt: at(-3) },
        { username: 'RETRY_DUE', lockedAt: '1', status: 'pending', nextRetryAt: at(-1), detectedAt: at(-2) },
        { username: 'RETRY_LATER', lockedAt: '1', status: 'pending', nextRetryAt: at(5), detectedAt: at(-2) },
        { username: 'CRASHED', lockedAt: '1', status: 'processing', claimOwner: 'w0', claimExpiresAt: at(-1), detectedAt: at(-1) },
        { username: 'BUSY', lockedAt: '1', status: 'processing', claimOwner: 'w0', claimExpiresAt: at(1), detectedAt: at(-1) },
        { username: 'SENT', lockedAt: '1', status: 'sent', detectedAt: at(-1) }
      ]);
      const claimed = await store.claimPendingEvents({ workerId: 'w1', now: NOW, leaseDurationMs: 60000 });
      expect(claimed.map((e) => e.username).sort()).toEqual(['CRASHED', 'DUE', 'RETRY_DUE']);
      expect(claimed[0]).toMatchObject({ status: 'processing', claimOwner: 'w1', claimExpiresAt: at(1) });
      await expect(store.claimPendingEvents({ workerId: 'w2', now: NOW })).resolves.toEqual([]);
      expect((await row('BUSY', '1')).claimOwner).toBe('w0');
    });

    test('honours the limit', async () => {
      await seed([1, 2, 3].map((n) => ({ username: `U${n}`, lockedAt: '1', status: 'pending', detectedAt: at(-n) })));
      expect(await store.claimPendingEvents({ workerId: 'w1', now: NOW, limit: 2 })).toHaveLength(2);
    });
  });

  describe('outcome transitions', () => {
    const claimedRow = { username: 'A', lockedAt: '1', status: 'processing', claimOwner: 'w1', claimedAt: at(0), claimExpiresAt: at(1), attempts: 2, detectedAt: at(0) };

    test('completeEvents marks sent and clears the lease', async () => {
      await seed([claimedRow]);
      await store.completeEvents([claimedRow], { sentAt: at(0), attempts: (e) => e.attempts + 1 });
      expect(await row('A', '1')).toMatchObject({ status: 'sent', attempts: 3, claimOwner: null, claimExpiresAt: null, nextRetryAt: null });
      await expect(store.lastDispatchedAt()).resolves.toBeTruthy();
    });

    test('releaseOrFailEvents returns to pending with back-off, or fails at the attempt limit', async () => {
      await seed([claimedRow, { ...claimedRow, username: 'B' }]);
      await store.releaseOrFailEvents([claimedRow], { attempts: 3, lastError: 'SMTP_TIMEOUT', nextRetryAt: at(5), maxAttempts: 30 });
      await store.releaseOrFailEvents([{ ...claimedRow, username: 'B' }], { attempts: 30, lastError: 'SMTP_AUTH', maxAttempts: 30 });
      expect(await row('A', '1')).toMatchObject({ status: 'pending', attempts: 3, lastError: 'SMTP_TIMEOUT', claimOwner: null });
      expect(Date.parse((await row('A', '1')).nextRetryAt)).toBe(Date.parse(at(5)));
      expect(await row('B', '1')).toMatchObject({ status: 'failed', attempts: 30, failureAudited: true });
      expect((await store.failedEvents()).map((e) => e.username)).toEqual(['B']);
    });

    test('updateEvents clears the lease for sent and pending, and keeps a pending back-off', async () => {
      await seed([claimedRow, { ...claimedRow, username: 'B' }]);
      await store.updateEvents([claimedRow], { status: 'sent', sentAt: at(0) });
      await store.updateEvents([{ ...claimedRow, username: 'B' }], () => ({ status: 'pending', nextRetryAt: at(10) }));
      expect(await row('A', '1')).toMatchObject({ status: 'sent', claimOwner: null, nextRetryAt: null });
      expect(await row('B', '1')).toMatchObject({ status: 'pending', claimOwner: null });
      expect(Date.parse((await row('B', '1')).nextRetryAt)).toBe(Date.parse(at(10)));
      expect((await store.pendingEvents({ includeProcessing: false })).map((e) => e.username)).toEqual(['B']);
    });
  });

  test('monitor and history cursor helpers', async () => {
    await expect(store.readMonitor()).resolves.toBeNull();
    await store.saveMonitor({ lastStatus: 'ok', ush02At: '20261218100000' });
    await expect(store.readHistoryCursor()).resolves.toBeNull();
    expect(await store.readMonitor()).toMatchObject({ id: 'lock-monitor', lastStatus: 'ok' });
  });

  test('generateWorkerId names the Cloud Foundry instance when there is one', () => {
    const saved = { guid: process.env.CF_INSTANCE_GUID, idx: process.env.CF_INSTANCE_INDEX };
    try {
      process.env.CF_INSTANCE_GUID = 'abc-guid';
      expect(store.generateWorkerId()).toMatch(/^cf:abc-guid:[0-9a-f]{8}$/);
      delete process.env.CF_INSTANCE_GUID;
      delete process.env.CF_INSTANCE_INDEX;
      expect(store.generateWorkerId()).not.toMatch(/^cf:/);
    } finally {
      if (saved.guid === undefined) delete process.env.CF_INSTANCE_GUID; else process.env.CF_INSTANCE_GUID = saved.guid;
      if (saved.idx === undefined) delete process.env.CF_INSTANCE_INDEX; else process.env.CF_INSTANCE_INDEX = saved.idx;
    }
  });
});
