'use strict';

/**
 * Role audit step 3 (2026-12-09): in mapped mode the plant / warehouse scope of a request is bound to the roles that
 * grant the service it calls, not the union over all of a user's roles. The per-role scope is fixed at sign-in
 * (srv/auth/sapRoleMapper.js scope.byRole -> session -> user attr RoleScope) and applied by capEnforcer.
 */

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cds = require('@sap/cds');
const sqliteService = require('@cap-js/sqlite');
const { authorizeCapRequest, prepareAuthorizationDatabase } = require('../../../../srv/auth/authorization/capEnforcer');
const { getDbScope } = require('../../../../srv/auth/dbScopeContext');
const { plantScope, warehouseScope } = require('../../../../srv/auth/scope');
const { sessionAttr } = require('../../../../srv/auth/sessionCookie');
const { resetSharedAuthorizationCache, getSharedAuthorizationCache } = require('../../../../srv/auth/authorization/authorizationCache');

const ROOT = path.resolve(__dirname, '../../../..');

async function createIsolatedDb(tmpDir) {
  const model = cds.linked(
    await cds.load([
      path.join(ROOT, 'db/auth/authorization-schema.cds'),
      path.join(ROOT, 'srv/authorization-service.cds')
    ])
  );
  const db = await cds.connect.to({
    kind: 'sqlite',
    impl: sqliteService,
    model,
    credentials: { url: path.join(tmpDir, 'per-role-scope.sqlite') }
  });
  for (const ddl of cds.compile(model).to.sql({ dialect: 'sqlite' })) {
    await db.run(ddl);
  }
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
  let tmpDir;
  let db;
  let cache;

  beforeEach(async () => {
    resetSharedAuthorizationCache();
    process.env.APP_USER_ROLE_SOURCE = 'mapped';
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'per-role-scope-'));
    db = await createIsolatedDb(tmpDir);
    cache = getSharedAuthorizationCache();
  });

  afterEach(async () => {
    delete process.env.APP_USER_ROLE_SOURCE;
    if (db && typeof db.disconnect === 'function') await db.disconnect();
    fs.rmSync(tmpDir, { recursive: true, force: true });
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

  test('without a per-role scope (explicit role list, XSUAA) the union attributes apply unchanged', async () => {
    const user = userOf({ username: 'LISTED', scope: { plants: ['1120', '1130'], warehouses: [] } });
    const huSrv = { name: 'saps4hana.wm.HandlingUnitService', operations: {} };
    expect((await authorizeCapRequest({ srv: huSrv, req: readReq(user, 'HandlingUnits'), db, cache })).allowed).toBe(true);
    expect(plantScope(user)).toEqual(['1120', '1130']);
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
