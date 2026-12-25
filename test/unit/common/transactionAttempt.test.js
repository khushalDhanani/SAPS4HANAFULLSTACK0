'use strict';

const path = require('node:path');
const cds = require('@sap/cds');
const { connectEmptyDatabase } = require('../../support/database');
const attempts = require('../../../srv/common/transactionAttempt');

const ROOT = path.resolve(__dirname, '../../..');
const base = { flow: 'MM_PO_CREATE', userId: 'BUYER1', payload: { header: { Supplier: '17300001' }, items: [{ Material: 'M1' }] } };

describe('srv/common/transactionAttempt (TransactionAttempt claim / finish, real PostgreSQL)', () => {
  let db;

  beforeAll(async () => {
    const model = cds.linked(await cds.load(path.join(ROOT, 'db/tx/transaction-attempt.cds')));
    db = await connectEmptyDatabase(model);
  });
  afterAll(() => db.disconnect());

  const claim = (key, over = {}) => attempts.claim({ ...base, ...over, key, db });
  const row = (key) => db.run(cds.ql.SELECT.one.from(attempts.ENTITY).where({ idempotencyKey: key }));

  test('first claim inserts a PENDING row; a parallel second claim of the same key cannot also proceed', async () => {
    const results = await Promise.allSettled([claim('key-parallel-1'), claim('key-parallel-1')]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((r) => r.status === 'rejected').reason).toMatchObject({ status: 409, code: 'REQUEST_IN_PROGRESS' });
    expect(await row('key-parallel-1')).toMatchObject({ status: 'PENDING', userId: 'BUYER1', flow: 'MM_PO_CREATE' });
  });

  test('CONFIRMED key replays the SAP document instead of writing again', async () => {
    await claim('key-confirmed');
    await attempts.finish({ key: 'key-confirmed', status: 'CONFIRMED', documentNumber: '4500001234', db });
    expect(await claim('key-confirmed')).toEqual({ replay: true, documentNumber: '4500001234' });
  });

  test('REJECTED key may try again once; UNCERTAIN key is refused with the not-confirmed text', async () => {
    await claim('key-rejected');
    await attempts.finish({ key: 'key-rejected', status: 'REJECTED', errorCode: 'SAP_400', db });
    const retries = await Promise.allSettled([claim('key-rejected'), claim('key-rejected')]);
    expect(retries.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect((await row('key-rejected')).status).toBe('PENDING');

    await claim('key-uncertain');
    await attempts.finish({ key: 'key-uncertain', status: 'UNCERTAIN', documentNumber: '4500009999', db });
    await expect(claim('key-uncertain')).rejects.toMatchObject({ status: 409, code: 'SAP_WRITE_NOT_CONFIRMED', message: expect.stringMatching(/NOT confirmed.*4500009999.*Check it in SAP before/) });
  });

  test('a REJECTED key takes a corrected body, but not another user', async () => {
    await claim('key-corrected');
    await attempts.finish({ key: 'key-corrected', status: 'REJECTED', db });
    await expect(claim('key-corrected', { userId: 'BUYER2' })).rejects.toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
    const payload = { header: { Supplier: 'CORRECTED' }, items: [] };
    expect(await claim('key-corrected', { payload })).toEqual({ replay: false });
    expect((await row('key-corrected')).payloadHash).toBe(attempts.hashPayload(payload));
  });

  test.each([
    ['an input error with a visible text', { status: 400, $sanitize: false }, false],
    ['a refusal by SAP', { status: 400, code: 'SAP_BAPI_ERROR', $sanitize: false }, false],
    ['a write without an answer', { status: 504, code: 'SAP_WRITE_NOT_CONFIRMED' }, true],
    ['a create without a number', { status: 502, code: 'NO_DOCUMENT_NUMBER' }, true],
    ['an error that names the maintenance order', { status: 502, maintenanceOrder: '4000001' }, true]
  ])('isNotConfirmed: %s', (_case, err, expected) => expect(attempts.isNotConfirmed(err)).toBe(expected));

  test('same key with another body, user or flow is refused (no replay of someone else\'s document)', async () => {
    await claim('key-owned');
    await attempts.finish({ key: 'key-owned', status: 'CONFIRMED', documentNumber: '4500000001', db });
    await expect(claim('key-owned', { payload: { header: { Supplier: 'OTHER' }, items: [] } }))
      .rejects.toMatchObject({ status: 409, code: 'REQUEST_ALREADY_SAVED', message: expect.stringContaining('4500000001') });
    for (const over of [{ userId: 'BUYER2' }, { flow: 'SD_SO_CREATE' }]) {
      await expect(claim('key-owned', over)).rejects.toMatchObject({ status: 409, code: 'IDEMPOTENCY_KEY_REUSED' });
    }
  });

  test('key format: 8-100 letters, digits, - or _', () => {
    expect(attempts.isValidKey('mm-po-abc123')).toBe(true);
    for (const bad of ['', 'short', 'x'.repeat(101), "key'; DROP", undefined]) expect(attempts.isValidKey(bad)).toBe(false);
  });

  test('withOptionalIdempotency: passthrough without key, replay on CONFIRMED, UNCERTAIN on unanswered error', async () => {
    const run = jest.fn().mockResolvedValue({ maintenanceOrder: '4000099999' });
    const noKey = await attempts.withOptionalIdempotency({ headers: {} }, { flow: 'PM_ORD_CREATE', userId: 'U1', payload: { a: 1 }, run, db });
    expect(noKey).toEqual({ maintenanceOrder: '4000099999' });
    expect(run).toHaveBeenCalledTimes(1);

    const req = { headers: { 'idempotency-key': 'idem-key-12345' } };
    const first = await attempts.withOptionalIdempotency(req, {
      flow: 'PM_ORD_CREATE',
      userId: 'U1',
      payload: { a: 1 },
      extractDocumentNumber: (r) => r.maintenanceOrder,
      formatReplay: (doc) => ({ maintenanceOrder: doc }),
      run,
      db
    });
    expect(first).toEqual({ maintenanceOrder: '4000099999' });
    expect(run).toHaveBeenCalledTimes(2);

    const replay = await attempts.withOptionalIdempotency(req, {
      flow: 'PM_ORD_CREATE',
      userId: 'U1',
      payload: { a: 1 },
      formatReplay: (doc) => ({ maintenanceOrder: doc }),
      run,
      db
    });
    expect(replay).toEqual({ maintenanceOrder: '4000099999' });
    expect(run).toHaveBeenCalledTimes(2);

    await expect(attempts.withOptionalIdempotency(
      { headers: { 'idempotency-key': 'idem-key-uncertain' } },
      {
        flow: 'LE_DLV_CREATE',
        userId: 'U1',
        payload: { b: 2 },
        run: async () => { throw Object.assign(new Error('timeout'), { status: 504, $sanitize: false }); },
        db
      }
    )).rejects.toMatchObject({ status: 504 });
    expect(await row('idem-key-uncertain')).toMatchObject({ status: 'UNCERTAIN' });
  });

  it('purgeOlderThan deletes old CONFIRMED and REJECTED rows but preserves PENDING and UNCERTAIN rows', async () => {
    const oldTs = '2025-01-01T00:00:00.000Z';
    const newTs = '2026-12-17T00:00:00.000Z';
    const cutoff = '2026-01-01T00:00:00.000Z';
    await db.run(cds.ql.INSERT.into(attempts.ENTITY).entries([
      { idempotencyKey: 'old-confirmed', flow: 'MM_PO_CREATE', userId: 'U1', payloadHash: 'h1', status: 'CONFIRMED', documentNumber: '4500000001', errorCode: '', createdAt: oldTs, updatedAt: oldTs },
      { idempotencyKey: 'old-rejected', flow: 'MM_PO_CREATE', userId: 'U1', payloadHash: 'h2', status: 'REJECTED', documentNumber: '', errorCode: '400', createdAt: oldTs, updatedAt: oldTs },
      { idempotencyKey: 'old-pending', flow: 'MM_PO_CREATE', userId: 'U1', payloadHash: 'h3', status: 'PENDING', documentNumber: '', errorCode: '', createdAt: oldTs, updatedAt: oldTs },
      { idempotencyKey: 'old-uncertain', flow: 'MM_PO_CREATE', userId: 'U1', payloadHash: 'h4', status: 'UNCERTAIN', documentNumber: '', errorCode: 'SAP_WRITE_NOT_CONFIRMED', createdAt: oldTs, updatedAt: oldTs },
      { idempotencyKey: 'new-confirmed', flow: 'MM_PO_CREATE', userId: 'U1', payloadHash: 'h5', status: 'CONFIRMED', documentNumber: '4500000002', errorCode: '', createdAt: newTs, updatedAt: newTs }
    ]));

    await attempts.purgeOlderThan(cutoff, db);

    expect(await row('old-confirmed')).toBeUndefined();
    expect(await row('old-rejected')).toBeUndefined();
    expect(await row('old-pending')).toMatchObject({ status: 'PENDING' });
    expect(await row('old-uncertain')).toMatchObject({ status: 'UNCERTAIN' });
    expect(await row('new-confirmed')).toMatchObject({ status: 'CONFIRMED' });
  });

  it('resolveIdempotencyKey applies warn (default), optional, and enforce modes', () => {
    const warnLog = { warn: jest.fn() };
    expect(attempts.resolveIdempotencyKey({ headers: {} }, { flow: 'SD_SO_CREATE', env: {}, log: warnLog })).toBeNull();
    expect(warnLog.warn).toHaveBeenCalledTimes(1);

    const optLog = { warn: jest.fn() };
    expect(attempts.resolveIdempotencyKey({ headers: {} }, { flow: 'SD_SO_CREATE', env: { IDEMPOTENCY_KEY_MODE: 'optional' }, log: optLog })).toBeNull();
    expect(optLog.warn).not.toHaveBeenCalled();

    expect(() => attempts.resolveIdempotencyKey({ headers: {} }, { flow: 'SD_SO_CREATE', env: { IDEMPOTENCY_KEY_MODE: 'enforce' } }))
      .toThrow(expect.objectContaining({ status: 400, code: 'IDEMPOTENCY_KEY_REQUIRED' }));

    expect(() => attempts.resolveIdempotencyKey({ headers: { 'idempotency-key': 'bad' } }, { flow: 'SD_SO_CREATE', env: {} }))
      .toThrow(expect.objectContaining({ status: 400 }));
  });

  it('listUnresolved and resolveAttempt transition UNCERTAIN/PENDING rows atomically', async () => {
    const ts = '2026-12-18T10:00:00.000Z';
    await db.run(cds.ql.INSERT.into(attempts.ENTITY).entries([
      { idempotencyKey: 'key-u-1', flow: 'MM_PO_CREATE', userId: 'U1', payloadHash: 'h1', status: 'UNCERTAIN', documentNumber: '4500000010', errorCode: 'SAP_READBACK_UNCONFIRMED', createdAt: ts, updatedAt: ts },
      { idempotencyKey: 'key-p-1', flow: 'SD_SO_CREATE', userId: 'U1', payloadHash: 'h2', status: 'PENDING', documentNumber: '', errorCode: '', createdAt: ts, updatedAt: ts },
      { idempotencyKey: 'key-c-1', flow: 'MM_PO_CREATE', userId: 'U1', payloadHash: 'h3', status: 'CONFIRMED', documentNumber: '4500000011', errorCode: '', createdAt: ts, updatedAt: ts }
    ]));

    const unresolved = await attempts.listUnresolved({ db });
    const keys = unresolved.map((r) => r.idempotencyKey);
    expect(keys).toEqual(expect.arrayContaining(['key-u-1', 'key-p-1']));
    expect(keys).not.toContain('key-c-1');

    const updated = await attempts.resolveAttempt({ key: 'key-u-1', status: 'RECONCILED_FOUND', documentNumber: '4500000010', db });
    expect(updated).toBe(true);
    expect(await row('key-u-1')).toMatchObject({ status: 'RECONCILED_FOUND', documentNumber: '4500000010' });

    // The same request sent again stays refused, and the message says what the operator found.
    await attempts.resolveAttempt({ key: 'key-p-1', status: 'RECONCILED_NOT_FOUND', db });
    await expect(claim('key-u-1', { flow: 'MM_PO_CREATE', userId: 'U1' })).rejects
      .toMatchObject({ status: 409, code: 'REQUEST_SETTLED', message: expect.stringMatching(/saved in SAP as document 4500000010/) });
    await expect(claim('key-p-1', { flow: 'SD_SO_CREATE', userId: 'U1' })).rejects
      .toMatchObject({ status: 409, code: 'REQUEST_SETTLED', message: expect.stringMatching(/not saved in SAP/) });

    const secondTry = await attempts.resolveAttempt({ key: 'key-u-1', status: 'RECONCILED_NOT_FOUND', db });
    expect(secondTry).toBe(false);
    expect(await attempts.resolveAttempt({ key: 'key-c-1', status: 'REJECTED', db })).toBe(false);
  });
});
