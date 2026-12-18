'use strict';

const path = require('node:path');
const cds = require('@sap/cds');
const { connectEmptyDatabase } = require('../../support/database');
const attempts = require('../../../srv/common/transactionAttempt');
const { reconcilePendingAndUncertain, reconcileAttempt, isReconcilerScheduled, startReconcilerJob, stopReconcilerJob } = require('../../../srv/common/transactionReconciler');

const ROOT = path.resolve(__dirname, '../../..');

describe('srv/common/transactionReconciler (M2 UNCERTAIN/PENDING reconciliation)', () => {
  let db;

  beforeAll(async () => {
    const model = cds.linked(await cds.load(path.join(ROOT, 'db/tx/transaction-attempt.cds')));
    db = await connectEmptyDatabase(model);
  });

  beforeEach(async () => {
    await db.run(cds.ql.DELETE.from(attempts.ENTITY));
  });

  afterAll(async () => {
    if (db) await db.disconnect();
  });

  test('reconcilePendingAndUncertain resolves found/not-found rows and skips rows without doc or verifier', async () => {
    const oldTs = '2026-12-18T09:00:00.000Z';
    const recentTs = new Date().toISOString();
    await db.run(cds.ql.INSERT.into(attempts.ENTITY).entries([
      { idempotencyKey: 'k-found-1', flow: 'MM_PO_CREATE', userId: 'U1', payloadHash: 'h1', status: 'UNCERTAIN', documentNumber: '4500000100', errorCode: 'SAP_READBACK_UNCONFIRMED', createdAt: oldTs, updatedAt: oldTs },
      { idempotencyKey: 'k-missing-1', flow: 'MM_PO_CREATE', userId: 'U1', payloadHash: 'h2', status: 'UNCERTAIN', documentNumber: '4500000101', errorCode: 'SAP_WRITE_NOT_CONFIRMED', createdAt: oldTs, updatedAt: oldTs },
      { idempotencyKey: 'k-nodoc-1', flow: 'MM_PO_CREATE', userId: 'U1', payloadHash: 'h3', status: 'UNCERTAIN', documentNumber: '', errorCode: 'SAP_WRITE_NOT_CONFIRMED', createdAt: oldTs, updatedAt: oldTs },
      { idempotencyKey: 'k-noverifier-1', flow: 'SD_SO_CREATE', userId: 'U1', payloadHash: 'h4', status: 'UNCERTAIN', documentNumber: '0000000123', errorCode: 'SAP_WRITE_NOT_CONFIRMED', createdAt: oldTs, updatedAt: oldTs },
      { idempotencyKey: 'k-recent-pending', flow: 'MM_PO_CREATE', userId: 'U1', payloadHash: 'h5', status: 'PENDING', documentNumber: '4500000102', errorCode: '', createdAt: recentTs, updatedAt: recentTs }
    ]));

    const verifiers = {
      MM_PO_CREATE: jest.fn(async (doc) => ({ found: doc === '4500000100' }))
    };

    const summary = await reconcilePendingAndUncertain({ verifiers, pendingGraceMs: 5 * 60 * 1000, db });

    expect(summary).toMatchObject({
      scanned: 4,
      reconciledFound: 1,
      reconciledNotFound: 1,
      skipped: 2,
      errors: 0
    });

    const rowFound = await db.run(cds.ql.SELECT.one.from(attempts.ENTITY).where({ idempotencyKey: 'k-found-1' }));
    const rowMissing = await db.run(cds.ql.SELECT.one.from(attempts.ENTITY).where({ idempotencyKey: 'k-missing-1' }));
    const rowNoDoc = await db.run(cds.ql.SELECT.one.from(attempts.ENTITY).where({ idempotencyKey: 'k-nodoc-1' }));
    const rowRecentPending = await db.run(cds.ql.SELECT.one.from(attempts.ENTITY).where({ idempotencyKey: 'k-recent-pending' }));

    expect(rowFound.status).toBe('RECONCILED_FOUND');
    expect(rowMissing.status).toBe('RECONCILED_NOT_FOUND');
    expect(rowNoDoc.status).toBe('UNCERTAIN');
    expect(rowRecentPending.status).toBe('PENDING');
  });

  test('reconcileAttempt leaves row UNCERTAIN when SAP verifier throws', async () => {
    const ts = '2026-12-18T09:00:00.000Z';
    await db.run(cds.ql.INSERT.into(attempts.ENTITY).entries({
      idempotencyKey: 'k-err-1', flow: 'PM_ORD_CREATE', userId: 'U1', payloadHash: 'h1', status: 'UNCERTAIN', documentNumber: '4000000123', errorCode: '504', createdAt: ts, updatedAt: ts
    }));

    const log = { warn: jest.fn() };
    const res = await reconcileAttempt(
      { idempotencyKey: 'k-err-1', flow: 'PM_ORD_CREATE', documentNumber: '4000000123' },
      { verifiers: { PM_ORD_CREATE: async () => { throw new Error('SAP unavailable'); } }, db, log }
    );

    expect(res).toMatchObject({ action: 'error', error: 'SAP unavailable' });
    expect(log.warn).toHaveBeenCalledTimes(1);
    const after = await db.run(cds.ql.SELECT.one.from(attempts.ENTITY).where({ idempotencyKey: 'k-err-1' }));
    expect(after.status).toBe('UNCERTAIN');
  });

  test('isReconcilerScheduled and startReconcilerJob/stopReconcilerJob respect env and test profile guards', () => {
    expect(isReconcilerScheduled({ NODE_ENV: 'production', TX_RECONCILER_ENABLED: 'false' })).toBe(false);
    expect(isReconcilerScheduled({ NODE_ENV: 'test', TX_RECONCILER_ENABLED: 'true' })).toBe(false);
    expect(isReconcilerScheduled({ NODE_ENV: 'production', TX_RECONCILER_ENABLED: 'true', TX_RECONCILER_INTERVAL_SEC: '0' })).toBe(false);
    expect(isReconcilerScheduled({ NODE_ENV: 'production', TX_RECONCILER_ENABLED: 'true', TX_RECONCILER_INTERVAL_SEC: '60' })).toBe(true);

    expect(startReconcilerJob({ env: { NODE_ENV: 'production', TX_RECONCILER_ENABLED: 'false' } })).toBe(false);
    expect(startReconcilerJob({ env: { NODE_ENV: 'production', TX_RECONCILER_ENABLED: 'true', TX_RECONCILER_INTERVAL_SEC: '60' } })).toBe(true);
    stopReconcilerJob();
  });

  test('reconcileAttempt returns inconclusive when verifier returns null and startReconcilerJob ticks cleanly', async () => {
    const res = await reconcileAttempt(
      { idempotencyKey: 'k-inc-1', flow: 'MM_PO_CREATE', documentNumber: '4500000999' },
      { verifiers: { MM_PO_CREATE: async () => null }, db }
    );
    expect(res).toMatchObject({ action: 'skipped', reason: 'inconclusive' });

    jest.useFakeTimers();
    const log = { warn: jest.fn() };
    // Null DB tick
    expect(startReconcilerJob({
      getDb: () => null,
      env: { NODE_ENV: 'production', TX_RECONCILER_ENABLED: 'true', TX_RECONCILER_INTERVAL_SEC: '10' },
      log
    })).toBe(true);
    await jest.advanceTimersByTimeAsync(10000);
    stopReconcilerJob();

    // Failing DB tick logs warning + duplicate startReconcilerJob returns false
    const badDb = { tx: jest.fn().mockRejectedValue(new Error('db fail')) };
    expect(startReconcilerJob({
      getDb: () => badDb,
      env: { NODE_ENV: 'production', TX_RECONCILER_ENABLED: 'true', TX_RECONCILER_INTERVAL_SEC: '10' },
      log
    })).toBe(true);
    expect(startReconcilerJob({
      getDb: () => badDb,
      env: { NODE_ENV: 'production', TX_RECONCILER_ENABLED: 'true', TX_RECONCILER_INTERVAL_SEC: '10' },
      log
    })).toBe(false);
    await jest.advanceTimersByTimeAsync(10000);
    stopReconcilerJob();
    jest.useRealTimers();
    expect(log.warn).toHaveBeenCalledWith('Transaction reconciler cycle failed:', 'db fail');
  });
});
