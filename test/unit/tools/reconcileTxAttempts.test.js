'use strict';

const path = require('node:path');
const cds = require('@sap/cds');
const { connectEmptyDatabase } = require('../../support/database');
const attempts = require('../../../srv/common/transactionAttempt');
const { parseArgs, runCli } = require('../../../tools/reconcile-tx-attempts');

const ROOT = path.resolve(__dirname, '../../..');
const TS = '2026-12-18T09:00:00.000Z';
const row = (idempotencyKey, flow, status, documentNumber = '') => ({
  idempotencyKey, flow, userId: 'tester', payloadHash: 'h', status, documentNumber, errorCode: '', createdAt: TS, updatedAt: TS
});
const allRows = (db) => db.run(cds.ql.SELECT.from(attempts.ENTITY).orderBy('idempotencyKey'));

describe('tools/reconcile-tx-attempts.js (operator CLI for unresolved TransactionAttempt rows)', () => {
  describe('parseArgs', () => {
    test('defaults to a read-only list of 100 rows', () => {
      expect(parseArgs([])).toEqual({ mode: 'list', resolveKey: undefined, status: undefined, flow: undefined, doc: undefined, limit: 100 });
    });

    test('reads list filters and resolve arguments', () => {
      expect(parseArgs(['--flow', 'MM_PO_CREATE', '--status', 'UNCERTAIN', '--limit', '5']))
        .toMatchObject({ mode: 'list', flow: 'MM_PO_CREATE', status: 'UNCERTAIN', limit: 5 });
      expect(parseArgs(['--resolve', 'key-1', '--status', 'RECONCILED_FOUND', '--doc', '4500000010']))
        .toMatchObject({ mode: 'resolve', resolveKey: 'key-1', status: 'RECONCILED_FOUND', doc: '4500000010' });
    });

    test.each([
      [['--bogus', 'x'], 'Unknown argument: --bogus'],
      [['UNCERTAIN'], 'Unknown argument: UNCERTAIN'],
      [['--resolve'], '--resolve needs a value'],
      [['--resolve', '--status', 'REJECTED'], '--resolve needs a value'],
      [['--doc', '   '], '--doc needs a value'],
      [['--limit', '0'], '--limit must be a whole number of 1 or more'],
      [['--limit', 'ten'], '--limit must be a whole number of 1 or more'],
      [['--limit', '2.5'], '--limit must be a whole number of 1 or more']
    ])('rejects invalid arguments %j', (argv, message) => {
      expect(() => parseArgs(argv)).toThrow(message);
    });
  });

  describe('runCli against a throwaway PostgreSQL test database', () => {
    let db;

    beforeAll(async () => {
      const model = cds.linked(await cds.load(path.join(ROOT, 'db/tx/transaction-attempt.cds')));
      db = await connectEmptyDatabase(model);
    });

    beforeEach(async () => {
      await db.run(cds.ql.DELETE.from(attempts.ENTITY));
      await db.run(cds.ql.INSERT.into(attempts.ENTITY).entries([
        row('key-u-po', 'MM_PO_CREATE', 'UNCERTAIN'),
        row('key-u-so', 'SD_SO_CREATE', 'UNCERTAIN'),
        row('key-p-po', 'MM_PO_CREATE', 'PENDING'),
        row('key-c-po', 'MM_PO_CREATE', 'CONFIRMED', '4500000001')
      ]));
    });

    afterAll(async () => {
      if (db) await db.disconnect();
    });

    test('lists only unresolved rows and writes nothing', async () => {
      const before = await allRows(db);
      const result = await runCli(parseArgs([]), { db });
      expect(result.mode).toBe('list');
      expect(result.rows.map((r) => r.idempotencyKey).sort()).toEqual(['key-p-po', 'key-u-po', 'key-u-so']);
      expect(await allRows(db)).toEqual(before);
    });

    test('applies flow, status and limit filters', async () => {
      const byFlow = await runCli(parseArgs(['--flow', 'MM_PO_CREATE', '--status', 'UNCERTAIN']), { db });
      expect(byFlow.rows.map((r) => r.idempotencyKey)).toEqual(['key-u-po']);
      const limited = await runCli(parseArgs(['--limit', '1']), { db });
      expect(limited.count).toBe(1);
    });

    test('refuses a final status as a list filter', async () => {
      await expect(runCli(parseArgs(['--status', 'CONFIRMED']), { db })).rejects.toThrow('Invalid unresolved status filter: CONFIRMED');
    });

    test('resolves only the named row when SAP evidence is given', async () => {
      const result = await runCli(parseArgs(['--resolve', 'key-u-po', '--status', 'RECONCILED_FOUND', '--doc', '4500000010']), { db });
      expect(result).toEqual({ mode: 'resolve', key: 'key-u-po', status: 'RECONCILED_FOUND', updated: true });
      const rows = await allRows(db);
      const changed = rows.find((r) => r.idempotencyKey === 'key-u-po');
      expect(changed).toMatchObject({ status: 'RECONCILED_FOUND', documentNumber: '4500000010', errorCode: '' });
      expect(rows.filter((r) => r.idempotencyKey !== 'key-u-po').map((r) => [r.idempotencyKey, r.status])).toEqual([
        ['key-c-po', 'CONFIRMED'], ['key-p-po', 'PENDING'], ['key-u-so', 'UNCERTAIN']
      ]);
    });

    test('records NOT_FOUND_IN_SAP when the document is absent in SAP', async () => {
      await runCli(parseArgs(['--resolve', 'key-u-so', '--status', 'RECONCILED_NOT_FOUND']), { db });
      expect((await allRows(db)).find((r) => r.idempotencyKey === 'key-u-so'))
        .toMatchObject({ status: 'RECONCILED_NOT_FOUND', errorCode: 'NOT_FOUND_IN_SAP' });
    });

    test('reports updated=false and changes nothing for a final row or an unknown key', async () => {
      const before = await allRows(db);
      expect((await runCli(parseArgs(['--resolve', 'key-c-po', '--status', 'REJECTED']), { db })).updated).toBe(false);
      expect((await runCli(parseArgs(['--resolve', 'no-such-key', '--status', 'REJECTED']), { db })).updated).toBe(false);
      expect(await allRows(db)).toEqual(before);
    });

    test.each([
      [['--resolve', 'key-u-po'], '--status is required with --resolve'],
      [['--resolve', 'key-u-po', '--status', 'RECONCILED_FOUND'], '--doc is required with --status RECONCILED_FOUND'],
      [['--resolve', 'key-u-po', '--status', 'CONFIRMED'], '--doc is required with --status CONFIRMED'],
      [['--resolve', 'key-u-po', '--status', 'UNCERTAIN'], 'Invalid resolution status: UNCERTAIN']
    ])('refuses an incomplete resolve %j without writing', async (argv, message) => {
      const before = await allRows(db);
      await expect(runCli(parseArgs(argv), { db })).rejects.toThrow(message);
      expect(await allRows(db)).toEqual(before);
    });
  });

  describe('runCli with a failing database', () => {
    const failingDb = { tx: jest.fn(() => Promise.reject(new Error('connection refused'))) };

    test('propagates the error for list and resolve', async () => {
      await expect(runCli(parseArgs([]), { db: failingDb })).rejects.toThrow('connection refused');
      await expect(runCli(parseArgs(['--resolve', 'k', '--status', 'REJECTED']), { db: failingDb })).rejects.toThrow('connection refused');
    });

    test('validates a resolve before touching the database', async () => {
      failingDb.tx.mockClear();
      await expect(runCli(parseArgs(['--resolve', 'k', '--status', 'CONFIRMED']), { db: failingDb })).rejects.toThrow('--doc is required');
      expect(failingDb.tx).not.toHaveBeenCalled();
    });
  });
});
