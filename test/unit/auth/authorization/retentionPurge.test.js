'use strict';

/**
 * Retention (ADR-0002): purgeExpiredRecords deletes year-old rows on its own, and the sync scheduler runs it at most
 * once an hour whatever the SAP sync result (it used to run only after a successful full SAP sync).
 */

const path = require('node:path');
const cds = require('@sap/cds');
const { connectEmptyDatabase } = require('../../../support/database');

const ROOT = path.resolve(__dirname, '../../../..');
const NOW = new Date('2026-12-18T10:00:00.000Z');
const OLD = '2025-12-01T00:00:00.000Z';
const RECENT = '2026-12-01T00:00:00.000Z';
const HOUR = 60 * 60 * 1000;

/** A database stand-in: records each DELETE target; every other query fails, as when the sync breaks. */
const fakeDb = ({ failDeleteOf } = {}) => {
  const deleted = [];
  const db = {
    run: async (q) => {
      const target = q?.DELETE?.from?.ref?.[0] || q?.DELETE?.from;
      if (!target) throw new Error('SAP down');
      if (target === failDeleteOf) throw new Error('lock timeout');
      deleted.push(target);
      return 0;
    },
    tx: (_opts, fn) => fn(db),
    deleted
  };
  return db;
};

describe('purgeExpiredRecords against a throwaway PostgreSQL test database', () => {
  const { purgeExpiredRecords } = require('../../../../srv/authorization/userRoleSync');
  let db;

  beforeAll(async () => {
    const model = cds.linked(await cds.load(['tx/transaction-attempt', 'pm/maintenance-notification', 'admin/user-lock',
      'admin/password-expiry', 'auth/authorization-schema'].map((f) => path.join(ROOT, 'db', `${f}.cds`))));
    db = await connectEmptyDatabase(model);
  });
  afterAll(() => db.disconnect());

  test('deletes rows older than one year, keeps recent ones and unresolved SAP write attempts', async () => {
    const attempt = (key, status, updatedAt) => ({ idempotencyKey: key, flow: 'MM_PO_CREATE', status, updatedAt });
    await db.run(cds.ql.INSERT.into('saps4hana.tx.TransactionAttempt').entries([
      attempt('old-done', 'CONFIRMED', OLD), attempt('old-open', 'UNCERTAIN', OLD), attempt('new-done', 'CONFIRMED', RECENT)
    ]));
    await db.run(cds.ql.INSERT.into('saps4hana.pm.NotificationAudit').entries([
      { requestKey: 'old', status: 'CREATED', updatedAt: OLD }, { requestKey: 'old-pending', status: 'PENDING', updatedAt: OLD },
      { requestKey: 'new', status: 'CREATED', updatedAt: RECENT }
    ]));
    await db.run(cds.ql.INSERT.into('saps4hana.admin.UserLockNotification').entries([
      { username: 'OLD', lockedAt: '20251201000000', detectedAt: OLD }, { username: 'NEW', lockedAt: '20261201000000', detectedAt: RECENT }
    ]));
    await db.run(cds.ql.INSERT.into('saps4hana.admin.UserPasswordNotification').entries([
      { username: 'OLD', milestone: '7_days', cycleDate: '20251201', detectedAt: OLD },
      { username: 'NEW', milestone: '7_days', cycleDate: '20261201', detectedAt: RECENT }
    ]));
    await db.run(cds.ql.INSERT.into('saps4hana.authorization.AuthorizationAuditLog').entries([
      { id: cds.utils.uuid(), occurredAt: OLD, reason: 'old' }, { id: cds.utils.uuid(), occurredAt: RECENT, reason: 'new' }
    ]));

    await purgeExpiredRecords({ db, now: NOW });

    const keys = async (entity, column) => (await db.run(cds.ql.SELECT.from(entity).columns(column))).map((r) => r[column]).sort();
    expect(await keys('saps4hana.tx.TransactionAttempt', 'idempotencyKey')).toEqual(['new-done', 'old-open']);
    expect(await keys('saps4hana.pm.NotificationAudit', 'requestKey')).toEqual(['new', 'old-pending']);
    expect(await keys('saps4hana.admin.UserLockNotification', 'username')).toEqual(['NEW']);
    expect(await keys('saps4hana.admin.UserPasswordNotification', 'username')).toEqual(['NEW']);
    expect(await keys('saps4hana.authorization.AuthorizationAuditLog', 'reason')).toEqual(['new']);
  });

  test('one failing delete does not stop the others', async () => {
    const stub = fakeDb({ failDeleteOf: 'saps4hana.pm.NotificationAudit' });
    await expect(purgeExpiredRecords({ db: stub, now: NOW })).resolves.toBeUndefined();
    expect(stub.deleted).toEqual(['saps4hana.tx.TransactionAttempt', 'saps4hana.admin.UserLockNotification',
      'saps4hana.admin.UserPasswordNotification', 'saps4hana.authorization.AuthorizationAuditLog']);
  });
});

describe('sapSyncScheduler retention', () => {
  const freshScheduler = () => {
    let scheduler;
    jest.isolateModules(() => { scheduler = require('../../../../srv/authorization/sapSyncScheduler'); });
    return scheduler;
  };

  test('runRetentionIfDue runs on the first call, then at most once an hour', async () => {
    const { runRetentionIfDue } = freshScheduler();
    const db = fakeDb();
    const t = NOW.getTime();
    expect(await runRetentionIfDue(db, t)).toBe(true);
    expect(await runRetentionIfDue(db, t + HOUR - 1)).toBe(false);
    expect(await runRetentionIfDue(db, t + HOUR)).toBe(true);
    expect(await runRetentionIfDue(null, t + 3 * HOUR)).toBe(false);
    expect(db.deleted).toHaveLength(10);
  });

  test('a scheduled tick runs the retention deletes even when the SAP sync fails', async () => {
    jest.useFakeTimers({ now: NOW });
    const { startJob, stopJob } = freshScheduler();
    const db = fakeDb();
    try {
      startJob({ getDb: () => db, env: { NODE_ENV: 'production', SAP_SYNC_INTERVAL_SEC: '60' } });
      await jest.advanceTimersByTimeAsync(60 * 1000);
      jest.useRealTimers();
      for (let i = 0; i < 100 && db.deleted.length < 5; i += 1) await new Promise((r) => setTimeout(r, 5));
      expect(db.deleted).toContain('saps4hana.tx.TransactionAttempt');
      expect(db.deleted).toContain('saps4hana.authorization.AuthorizationAuditLog');
    } finally {
      stopJob();
      jest.useRealTimers();
    }
  });
});
