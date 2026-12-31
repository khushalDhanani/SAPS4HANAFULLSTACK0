'use strict';

/**
 * Role audit step 3 (2026-12-09): in mapped mode the plant / warehouse scope of a request is bound to the roles that
 * grant the service it calls, not the union over all of a user's roles. The per-role scope is fixed at sign-in
 * (srv/auth/sapRoleMapper.js scope.byRole -> session -> user attr RoleScope) and applied by capEnforcer.
 */

const path = require('node:path');
const cds = require('@sap/cds');
const { connectEmptyDatabase } = require('../../../support/database');
const { authorizeCapRequest, prepareAuthorizationDatabase } = require('../../../../srv/auth/authorization/capEnforcer');
const { getDbScope } = require('../../../../srv/auth/dbScopeContext');
const { plantScope, warehouseScope } = require('../../../../srv/auth/scope');
const { sessionAttr } = require('../../../../srv/auth/sessionCookie');
const { resetSharedAuthorizationCache, getSharedAuthorizationCache } = require('../../../../srv/auth/authorization/authorizationCache');

const ROOT = path.resolve(__dirname, '../../../..');

async function createIsolatedDb() {
  const model = cds.linked(
    await cds.load([
      path.join(ROOT, 'db/auth/authorization-schema.cds'),
      path.join(ROOT, 'srv/authorization-service.cds')
    ])
  );
  const db = await connectEmptyDatabase(model);
  await prepareAuthorizationDatabase(db);
  return db;
}

// SalesManager may see every plant; the same user's WarehouseClerk role is limited to plant 1120 / warehouse W01.
const SESSION = {
  username: 'DUALUSER',
  scope: {
    plants: ['*'],
    warehouses: ['W01'],
    byRole: {
      SalesManager: { plants: ['*'], warehouses: [] },
      WarehouseClerk: { plants: ['1120'], warehouses: ['W01'] }
    }
  }
};

const userOf = (session, roles = ['SalesManager', 'WarehouseClerk']) => new cds.User({
  id: session.username,
  roles: Object.fromEntries(roles.map((r) => [r, 1])),
  attr: sessionAttr(session)
});

const readReq = (user, entity) => ({ event: 'READ', target: { name: entity }, user, data: {} });

describe('per-role plant / warehouse scope (mapped mode)', () => {
  let db;
  let cache;

  beforeEach(async () => {
    resetSharedAuthorizationCache();
    process.env.APP_USER_ROLE_SOURCE = 'mapped';
    db = await createIsolatedDb();
    cache = getSharedAuthorizationCache();
  });

  afterEach(async () => {
    delete process.env.APP_USER_ROLE_SOURCE;
    if (db && typeof db.disconnect === 'function') await db.disconnect();
  });

  test('the session exposes the per-role scope next to the union attributes', () => {
    const attr = sessionAttr(SESSION);
    expect(attr.Plant).toEqual(['*']);
    expect(attr.RoleScope).toEqual(SESSION.scope.byRole);
    expect(sessionAttr({ username: 'X', scope: { plants: ['1120'], warehouses: [] } }).RoleScope).toBeUndefined();
  });

  test('a WM service sees only the scope of WarehouseClerk, not the SalesManager "*"', async () => {
    const user = userOf(SESSION);
    const huSrv = { name: 'saps4hana.wm.HandlingUnitService', operations: {} };
    const evaluation = await authorizeCapRequest({ srv: huSrv, req: readReq(user, 'HandlingUnits'), db, cache });
    expect(evaluation.allowed).toBe(true);
    expect(getDbScope(user)).toEqual({ plants: ['1120'], warehouses: ['W01'] });
    expect(plantScope(user)).toEqual(['1120']);
    expect(warehouseScope(user)).toEqual(['W01']);
  });

  test('a service both roles grant sees the union of their scopes', async () => {
    const user = userOf(SESSION);
    const odSrv = { name: 'saps4hana.le.OutboundDeliveryService', operations: {} };
    const evaluation = await authorizeCapRequest({ srv: odSrv, req: readReq(user, 'OutboundDeliveries'), db, cache });
    expect(evaluation.allowed).toBe(true);
    // Plants: SalesManager "*" -> no plant limit; warehouses: only WarehouseClerk holds one.
    expect(plantScope(user)).toBeNull();
    expect(getDbScope(user)).toEqual({ plants: null, warehouses: ['W01'] });
  });

  test('a matched role without a recorded scope adds nothing (fail closed)', async () => {
    const session = { username: 'NOSCOPE', scope: { plants: ['*'], warehouses: [], byRole: { SalesManager: { plants: ['*'], warehouses: [] } } } };
    const user = userOf(session);
    const huSrv = { name: 'saps4hana.wm.HandlingUnitService', operations: {} };
    expect((await authorizeCapRequest({ srv: huSrv, req: readReq(user, 'HandlingUnits'), db, cache })).allowed).toBe(true);
    expect(plantScope(user)).toEqual([]);
  });

  test('without a per-role scope (explicit role list) the union attributes apply unchanged', async () => {
    const user = userOf({ username: 'LISTED', scope: { plants: ['1120', '1130'], warehouses: [] } });
    const huSrv = { name: 'saps4hana.wm.HandlingUnitService', operations: {} };
    expect((await authorizeCapRequest({ srv: huSrv, req: readReq(user, 'HandlingUnits'), db, cache })).allowed).toBe(true);
    expect(plantScope(user)).toEqual(['1120', '1130']);
  });

  test('approving follows the plants of the approver role, not those of the role that reads orders (2026-12-31)', async () => {
    const srv = { name: 'saps4hana.pm.MaintenanceOrderService', operations: { approveRequisition: {}, listPendingRequisitions: {} } };
    const plantsFor = async (approver) => {
      const byRole = { MaintenanceUser: { plants: ['*'], warehouses: [] }, ...(approver && { MaintenanceApprover: approver }) };
      const user = userOf({ username: 'APPROVER', scope: { plants: ['*'], warehouses: [], byRole } }, ['MaintenanceUser', 'MaintenanceApprover']);
      const seen = [];
      for (const event of ['listPendingRequisitions', 'approveRequisition']) {
        expect((await authorizeCapRequest({ srv, req: { event, user, data: {} }, db, cache })).allowed).toBe(true);
        seen.push(plantScope(user));
      }
      return seen;
    };
    expect(await plantsFor({ plants: ['1120'], warehouses: [] })).toEqual([['1120'], ['1120']]);
    expect(await plantsFor(null)).toEqual([[], []]);
  });

  test('database mode leaves scope to the role-bound UserScope rows', async () => {
    process.env.APP_USER_ROLE_SOURCE = 'database';
    const user = userOf(SESSION);
    const huSrv = { name: 'saps4hana.wm.HandlingUnitService', operations: {} };
    // No UserRole rows in this DB: database mode denies before any scope applies.
    await expect(
      authorizeCapRequest({ srv: huSrv, req: { ...readReq(user, 'HandlingUnits'), reject: (code, msg) => { throw Object.assign(new Error(msg), { code }); } }, db, cache })
    ).rejects.toMatchObject({ code: 403 });
  });
});
