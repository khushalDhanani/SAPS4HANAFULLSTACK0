'use strict';

const path = require('node:path');
const cds = require('@sap/cds');
const { connectEmptyDatabase } = require('../../support/database');
const attempts = require('../../../srv/common/transactionAttempt');
const reconcileCli = require('../../../tools/reconcile-tx-attempts');

const ROOT = path.resolve(__dirname, '../../..');

describe('operator CLI tools/reconcile-tx-attempts.js', () => {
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

  test('reconcile-tx-attempts CLI lists unresolved rows and resolves a key manually', async () => {
    const ts = '2026-12-18T11:00:00.000Z';
    await db.run(cds.ql.INSERT.into(attempts.ENTITY).entries({
      idempotencyKey: 'cli-key-1', flow: 'MM_PO_CREATE', userId: 'U1', payloadHash: 'h1', status: 'UNCERTAIN', documentNumber: '4500000999', errorCode: '504', createdAt: ts, updatedAt: ts
    }));

    const listed = await reconcileCli.runCli(reconcileCli.parseArgs(['--flow', 'MM_PO_CREATE']), { db });
    expect(listed).toMatchObject({ mode: 'list', count: 1 });

    const resolved = await reconcileCli.runCli(
      reconcileCli.parseArgs(['--resolve', 'cli-key-1', '--status', 'RECONCILED_FOUND', '--doc', '4500000999']),
      { db }
    );
    expect(resolved).toMatchObject({ mode: 'resolve', key: 'cli-key-1', status: 'RECONCILED_FOUND', updated: true });

    const afterList = await reconcileCli.runCli(reconcileCli.parseArgs([]), { db });
    expect(afterList.count).toBe(0);
  });
});
