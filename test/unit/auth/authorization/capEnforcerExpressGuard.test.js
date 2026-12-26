'use strict';

/**
 * capEnforcer express guard and readableResources against the seeded role catalogue (mapped role source): an allowed
 * caller gets a decision and its data scope, a denied caller a 403 body, a failing evaluation fails closed. Runs on a
 * throwaway PostgreSQL test database (test/support/database.js); no SAP.
 */

const path = require('node:path');
const cds = require('@sap/cds');
const { connectEmptyDatabase } = require('../../../support/database');
const { authorizeExpressRequest, readableResources, prepareAuthorizationDatabase } = require('../../../../srv/auth/authorization/capEnforcer');
const { resetSharedAuthorizationCache } = require('../../../../srv/auth/authorization/authorizationCache');

const ROOT = path.resolve(__dirname, '../../../..');
const user = (id, roles) => new cds.User({ id, roles: Object.fromEntries(roles.map((r) => [r, 1])) });
function res() {
  const r = { code: 0, body: null };
  r.status = (c) => { r.code = c; return r; };
  r.json = (b) => { r.body = b; return r; };
  return r;
}

describe('capEnforcer express guard and readableResources', () => {
  let db;

  beforeAll(async () => {
    const model = cds.linked(await cds.load([
      path.join(ROOT, 'db/auth/authorization-schema.cds'),
      path.join(ROOT, 'srv/authorization-service.cds')
    ]));
    db = await connectEmptyDatabase(model);
    await prepareAuthorizationDatabase(db);
  });

  afterEach(() => resetSharedAuthorizationCache());
  afterAll(async () => { if (db) await db.disconnect(); });

  test('Admin may read a service: decision returned, no response written', async () => {
    const r = res();
    const out = await authorizeExpressRequest({ req: { user: user('ALICE', ['Admin']) }, res: r, resource: 'PurchaseOrderService', operation: 'read', db });
    expect(out.allowed).toBe(true);
    expect(r.code).toBe(0);
  });

  test('a user without any app role is refused with a 403 body', async () => {
    const r = res();
    const out = await authorizeExpressRequest({ req: { user: user('BOB', []) }, res: r, resource: 'PurchaseOrderService', operation: 'read', db });
    expect(out).toMatchObject({ allowed: false, statusCode: 403 });
    expect(r).toMatchObject({ code: 403, body: { error: 'Forbidden' } });
  });

  test('an evaluation that throws fails closed with 403', async () => {
    const broken = { run: jest.fn(async () => { throw new Error('connection lost'); }), model: db.model };
    const r = res();
    const out = await authorizeExpressRequest({ req: { user: user('ALICE', ['Admin']) }, res: r, resource: 'PurchaseOrderService', db: broken });
    expect(out).toMatchObject({ allowed: false, statusCode: 403 });
    expect(r.code).toBe(403);
  });

  test('without a database the guard refuses with 403 AUTH_DB_UNAVAILABLE', async () => {
    const r = res();
    await expect(authorizeExpressRequest({ req: { user: user('ALICE', ['Admin']) }, res: r, resource: 'PurchaseOrderService', db: { run: 'x' } }))
      .resolves.toMatchObject({ allowed: false, statusCode: 403, reason: 'AUTH_DB_UNAVAILABLE' });
  });

  test('readableResources: Admin reads known services only, de-duplicated; no roles reads nothing', async () => {
    const admin = await readableResources({ req: { user: user('ALICE', ['Admin']) }, resources: ['PurchaseOrderService', 'PurchaseOrderService', 'NoSuchService'], db });
    expect([...admin]).toEqual(['PurchaseOrderService']);
    const none = await readableResources({ req: { user: user('BOB', []) }, resources: ['PurchaseOrderService'], db });
    expect([...none]).toEqual([]);
  });
});
