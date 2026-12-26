'use strict';

const cds = require('@sap/cds');
const path = require('path');
const {
  resolveCapOperation,
  extractScopeRequests,
  authorizeCapRequest,
  authorizeExpressRequest,
  installCapDbAuthorization,
  buildAuthorizationDbReaders
} = require('../../../../srv/auth/authorization/capEnforcer');
const { EXEMPT_SERVICES, EXTERNAL_PROXY_SERVICES } = require('../../../../srv/auth/authorization/capEnforcer');
const { resetSharedAuthorizationCache } = require('../../../../srv/auth/authorization/authorizationCache');
const { AuthorizationCache } = require('../../../../srv/auth/authorization/authorizationCache');

describe('srv/auth/authorization/capEnforcer', () => {
  afterEach(() => {
    resetSharedAuthorizationCache();
  });

  test('maps CAP services, read functions, audited read-style actions, and mutating actions fail-closed', () => {
    expect(resolveCapOperation({ name: 'AuthService' }, { event: 'getPermissions' })).toMatchObject({
      exempt: true,
      reason: 'EXEMPT_SERVICE'
    });
    expect(resolveCapOperation({ name: 'C_PURCHASEORDER_FS_SRV' }, { event: 'READ' })).toMatchObject({
      exempt: true,
      reason: 'EXTERNAL_PROXY_SERVICE'
    });
    expect(resolveCapOperation({ name: 'PurchaseOrderService' }, { event: '$metadata' })).toMatchObject({
      exempt: true,
      reason: 'METADATA'
    });

    const poSrv = {
      name: 'saps4hana.mm.PurchaseOrderService',
      operations: {
        createPurchaseOrder: { kind: 'action' },
        getDashboardMetrics: { kind: 'function' }
      }
    };
    expect(resolveCapOperation(poSrv, { event: 'READ', target: { name: 'PurchaseOrders' } })).toEqual({
      exempt: false,
      serviceName: 'PurchaseOrderService',
      resource: 'PurchaseOrderService',
      operation: 'read'
    });
    expect(resolveCapOperation(poSrv, { event: 'getDashboardMetrics' })).toEqual({
      exempt: false,
      serviceName: 'PurchaseOrderService',
      resource: 'PurchaseOrderService',
      operation: 'read'
    });
    expect(resolveCapOperation(poSrv, { event: 'createPurchaseOrder' })).toEqual({
      exempt: false,
      serviceName: 'PurchaseOrderService',
      resource: 'PurchaseOrderService.createPurchaseOrder',
      operation: 'execute'
    });
    expect(resolveCapOperation(poSrv, { event: 'CREATE', target: { name: 'PurchaseOrders' } })).toEqual({
      exempt: false,
      serviceName: 'PurchaseOrderService',
      resource: 'PurchaseOrderService.PurchaseOrders',
      operation: 'execute'
    });

    // Audited read-style actions remain mapped explicitly; any unknown action fails closed as execute
    const huSrv = {
      name: 'saps4hana.wm.HandlingUnitService',
      operations: {
        labels: { kind: 'action' },
        create: { kind: 'action' },
        undocumentedAction: { kind: 'action' }
      }
    };
    expect(resolveCapOperation(huSrv, { event: 'labels' })).toEqual({
      exempt: false,
      serviceName: 'HandlingUnitService',
      resource: 'HandlingUnitService',
      operation: 'read'
    });
    expect(resolveCapOperation(huSrv, { event: 'create' })).toEqual({
      exempt: false,
      serviceName: 'HandlingUnitService',
      resource: 'HandlingUnitService.create',
      operation: 'execute'
    });
    expect(resolveCapOperation(huSrv, { event: 'undocumentedAction' })).toEqual({
      exempt: false,
      serviceName: 'HandlingUnitService',
      resource: 'HandlingUnitService.undocumentedAction',
      operation: 'execute'
    });

    const umSrv = {
      name: 'UserManagementService',
      operations: {
        lockUser: { kind: 'action' },
        newDangerousAction: { kind: 'action' }
      }
    };
    expect(resolveCapOperation(umSrv, { event: 'lockUser' })).toEqual({
      exempt: false,
      serviceName: 'UserManagementService',
      resource: 'UserManagementService.lockUser',
      operation: 'execute'
    });
    expect(resolveCapOperation(umSrv, { event: 'newDangerousAction' })).toEqual({
      exempt: false,
      serviceName: 'UserManagementService',
      resource: 'UserManagementService.newDangerousAction',
      operation: 'execute'
    });
  });

  test('every CDS application service is protected or explicitly exempt, and every remote service is allow-listed', async () => {
    const model = await cds.load(path.resolve(__dirname, '../../../../srv'));
    const services = Object.entries(model.definitions).filter(([, def]) => def.kind === 'service').map(([name]) => name);
    const shortName = (name) => name.split('.').pop();
    const unprotected = services.filter((name) => {
      const short = shortName(name);
      if (EXEMPT_SERVICES.has(short) || EXTERNAL_PROXY_SERVICES.has(short)) return false;
      const srv = Object.assign(Object.create(cds.ApplicationService.prototype), {
        name,
        prepend: jest.fn(),
        before: jest.fn()
      });
      return !installCapDbAuthorization(srv);
    });
    expect(unprotected).toEqual([]);

    const configuredRemoteServices = Object.entries(cds.env.requires || {})
      .filter(([, def]) => def && /^odata-v[24]$/i.test(def.kind || ''))
      .map(([name]) => name)
      .sort();
    expect([...EXTERNAL_PROXY_SERVICES].sort()).toEqual(configuredRemoteServices);
  });

  test('extracts PLANT and WAREHOUSE scope requests from data payloads and CQN WHERE predicates', () => {
    const dims = new Set(['PLANT', 'WAREHOUSE']);

    expect(
      extractScopeRequests(
        'HandlingUnitService.create',
        { data: { plant: ' 1120 ' }, query: {} },
        dims
      )
    ).toEqual([{ dimension: 'PLANT', value: '1120' }]);

    expect(
      extractScopeRequests(
        'MibLabelService',
        { data: { WarehouseNumber: 'w01' } },
        dims
      )
    ).toEqual([{ dimension: 'WAREHOUSE', value: 'W01' }]);

    expect(
      extractScopeRequests(
        'OutboundDeliveryService',
        {
          query: {
            SELECT: {
              where: [
                { ref: ['Plant'] }, '=', { val: '1130' },
                'and',
                { xpr: [{ ref: ['Plant'] }, 'in', { list: [{ val: '1120' }, { val: '1130' }] }] }
              ]
            }
          }
        },
        dims
      )
    ).toEqual([
      { dimension: 'PLANT', value: '1130' },
      { dimension: 'PLANT', value: '1120' }
    ]);

    // Dimensions without populated DB rows do not emit requests
    expect(
      extractScopeRequests('HandlingUnitService.create', { data: { plant: '1120' } }, new Set())
    ).toEqual([]);
  });

  test('authorizeCapRequest fails closed when DB unavailable, DB throws, or mapping missing', async () => {
    const poSrv = {
      name: 'PurchaseOrderService',
      operations: { createPurchaseOrder: { kind: 'action' } }
    };
    const makeReq = (user) => ({
      event: 'createPurchaseOrder',
      user,
      data: {},
      reject: jest.fn((code, msg) => {
        const err = new Error(msg);
        err.code = code;
        throw err;
      })
    });

    await expect(
      authorizeCapRequest({ srv: poSrv, req: makeReq(new cds.User({ id: 'pm1', roles: ['PurchasingManager'] })), db: null })
    ).rejects.toMatchObject({ code: 403, message: 'Forbidden' });

    const brokenDb = {
      kind: 'hana',
      run: jest.fn().mockRejectedValue(new Error('DB connection lost'))
    };
    await expect(
      authorizeCapRequest({ srv: poSrv, req: makeReq(new cds.User({ id: 'pm1', roles: ['PurchasingManager'] })), db: brokenDb })
    ).rejects.toMatchObject({ code: 403, message: 'Forbidden' });

    await expect(
      authorizeCapRequest({ srv: poSrv, req: makeReq(cds.User.anonymous), db: brokenDb })
    ).rejects.toMatchObject({ code: 401, message: 'Unauthorized' });
  });

  test('external principals require exactly one active identity mapping; SAP-session principals use their server identity', async () => {
    const readAlias = async (rows, identity) => {
      const entity = 'saps4hana.authorization.PrincipalIdentityMap';
      const db = { kind: 'postgres', model: { definitions: { [entity]: { name: entity } } }, run: jest.fn().mockResolvedValue(rows) };
      const readers = buildAuthorizationDbReaders(db, new AuthorizationCache());
      return readers.resolvePrincipalAlias(identity);
    };

    const externalIdentity = { principalId: 'verified-subject-1', principalSource: 'attr.sub' };
    await expect(readAlias([
      { id: 'map-1', sapUsername: 'sapuser1', status: 'ACTIVE' }
    ], externalIdentity)).resolves.toEqual({ principalId: 'SAPUSER1', denialReason: null });
    await expect(readAlias([
      { id: 'map-1', sapUsername: 'SAPUSER1', status: 'ACTIVE' },
      { id: 'map-2', sapUsername: 'SAPUSER2', status: 'ACTIVE' }
    ], externalIdentity)).resolves.toEqual({ principalId: null, denialReason: 'IDENTITY_AMBIGUOUS' });
    await expect(readAlias([
      { id: 'map-1', sapUsername: 'SAPUSER1', status: 'REVOKED' }
    ], externalIdentity)).resolves.toEqual({ principalId: null, denialReason: 'IDENTITY_NOT_MAPPED' });

    const db = { kind: 'postgres', run: jest.fn() };
    const readers = buildAuthorizationDbReaders(db, new AuthorizationCache());
    await expect(readers.resolvePrincipalAlias({
      principalId: 'localuser1',
      principalSource: 'attr.local_principal_id'
    })).resolves.toEqual({ principalId: 'LOCALUSER1', denialReason: null });
    expect(db.run).not.toHaveBeenCalled();
  });

  test('reads the shared authorization cache stamp from the existing policy catalogue', async () => {
    const db = { kind: 'postgres', run: jest.fn().mockResolvedValue({ version: 'remote-stamp-1' }) };
    const readers = buildAuthorizationDbReaders(db, new AuthorizationCache());
    await expect(readers.readSharedAuthorizationVersion()).resolves.toBe('remote-stamp-1');
  });

  test('a denied request drops any DB row scope left on the user object (finding #5)', async () => {
    const { setDbScope, getDbScope } = require('../../../../srv/auth/dbScopeContext');
    const qlSrv = { name: 'saps4hana.wm.QuarantineLabelService', operations: { listDocuments: { kind: 'action' } } };
    const user = new cds.User({ id: 'clerk1', roles: ['WarehouseClerk'] });
    setDbScope(user, { plants: ['1130'] });
    const req = { event: 'listDocuments', user, data: {}, reject: jest.fn((code, msg) => { throw Object.assign(new Error(msg), { code }); }) };
    await expect(authorizeCapRequest({ srv: qlSrv, req, db: null })).rejects.toMatchObject({ code: 403 });
    expect(getDbScope(user)).toBeNull();

    const expressUser = new cds.User({ id: 'clerk2', roles: ['WarehouseClerk'] });
    setDbScope(expressUser, { warehouses: ['W12'] });
    const res = { status: jest.fn().mockReturnThis(), json: jest.fn() };
    await authorizeExpressRequest({ req: { user: expressUser }, res, resource: 'PurchaseOrderService', db: null });
    expect(getDbScope(expressUser)).toBeNull();
  });

  test('authorizeExpressRequest rejects unauthenticated 401 and unavailable DB 403 fail-closed', async () => {
    const makeRes = () => ({ status: jest.fn().mockReturnThis(), json: jest.fn() });

    const rAnon = makeRes();
    const resAnon = await authorizeExpressRequest({
      req: { user: cds.User.anonymous },
      res: rAnon,
      resource: 'PurchaseOrderService',
      db: null
    });
    expect(resAnon.statusCode).toBe(401);
    expect(rAnon.status).toHaveBeenCalledWith(401);

    const rNoDb = makeRes();
    const resNoDb = await authorizeExpressRequest({
      req: { user: new cds.User({ id: 'v1', roles: ['Viewer'] }) },
      res: rNoDb,
      resource: 'PurchaseOrderService',
      db: null
    });
    expect(resNoDb.statusCode).toBe(403);
    expect(rNoDb.status).toHaveBeenCalledWith(403);
  });

  test('installCapDbAuthorization skips non-ApplicationService and AuthService cleanly', () => {
    expect(installCapDbAuthorization({ name: 'AuthService' })).toBe(false);
    expect(installCapDbAuthorization({ name: 'C_PURCHASEORDER_FS_SRV' })).toBe(false);
  });

  test('rowInWriteScope checks a key-only write target by its own org fields and fails closed on an empty one', () => {
    const { setDbScope } = require('../../../../srv/auth/dbScopeContext');
    const { rowInWriteScope } = require('../../../../srv/auth/authorization/capEnforcer');
    const srv = { name: 'saps4hana.sd.CustomerInvoiceService' };
    const user = new cds.User({ id: 'sd_user', roles: ['SalesManager'] });
    setDbScope(user, { dimensions: { SALES_ORG: { codes: ['1000'] } } });
    const req = { user };

    expect(rowInWriteScope({ srv, req, row: { BillingDocument: '90000001', SalesOrganization: '1000' } })).toBe(true);
    expect(rowInWriteScope({ srv, req, row: { BillingDocument: '90000002', SalesOrganization: '2000' } })).toBe(false);
    expect(rowInWriteScope({ srv, req, row: { BillingDocument: '90000003', SalesOrganization: '' } })).toBe(false);
    expect(rowInWriteScope({ srv, req, row: null })).toBe(false);
    // A dimension the row has no field for (billing header has no Plant) is not applied.
    setDbScope(user, { dimensions: { SALES_ORG: { codes: ['1000'] }, PLANT: { codes: ['1120'] } } });
    expect(rowInWriteScope({ srv, req, row: { SalesOrganization: '1000' } })).toBe(true);

    const unscoped = new cds.User({ id: 'sd_free', roles: ['SalesManager'] });
    expect(rowInWriteScope({ srv, req: { user: unscoped }, row: { SalesOrganization: '2000' } })).toBe(true);
    const admin = new cds.User({ id: 'admin', roles: ['Admin'] });
    setDbScope(admin, { dimensions: { SALES_ORG: { codes: ['1000'] } } });
    expect(rowInWriteScope({ srv, req: { user: admin }, row: { SalesOrganization: '2000' } })).toBe(true);
  });

  test('filterCapResultByScope filters WORK_PLANT on PM notification plant field and PascalCase containers (Items/Documents/TransferOrders)', () => {
    const { setDbScope } = require('../../../../srv/auth/dbScopeContext');
    const { filterCapResultByScope } = require('../../../../srv/auth/authorization/capEnforcer');

    const pmUser = new cds.User({ id: 'pm_user', roles: ['MaintenanceUser'] });
    setDbScope(pmUser, { dimensions: { WORK_PLANT: { codes: ['1120'] } } });
    // A READ without a declared target type: every service dimension applies (fail closed).
    const pmReq = { user: pmUser, event: 'READ', target: { name: 'Notifications' } };
    const pmFiltered = filterCapResultByScope({
      srv: { name: 'saps4hana.pm.MaintenanceNotificationService' },
      req: pmReq,
      result: {
        items: [
          { notificationNumber: '1001', plant: '1120' },
          { notificationNumber: '1002', plant: '1600' }
        ],
        totalCount: 2
      }
    });
    expect(pmFiltered.items).toEqual([{ notificationNumber: '1001', plant: '1120' }]);
    expect(pmFiltered.totalCount).toBe(1);

    const wmUser = new cds.User({ id: 'wm_user', roles: ['WarehouseClerk'] });
    setDbScope(wmUser, { dimensions: { PLANT: { codes: ['1120'] } } });
    const huFiltered = filterCapResultByScope({
      srv: { name: 'saps4hana.wm.HandlingUnitService' },
      req: { user: wmUser, event: 'READ', target: { name: 'HandlingUnits' } },
      result: {
        TotalCount: 2,
        Items: [
          { HandlingUnitExternalID: '100', Plant: '1120' },
          { HandlingUnitExternalID: '200', Plant: '1600' }
        ]
      }
    });
    expect(huFiltered.Items).toEqual([{ HandlingUnitExternalID: '100', Plant: '1120' }]);
    expect(huFiltered.TotalCount).toBe(1);
  });

  test('enforced row scope is the default; shadow remains opt-in and allows rows missing scoped fields', () => {
    const { setDbScope } = require('../../../../srv/auth/dbScopeContext');
    const { filterCapResultByScope } = require('../../../../srv/auth/authorization/capEnforcer');
    const user = new cds.User({ id: 'pm_scope_user', roles: ['MaintenanceUser'] });
    setDbScope(user, { dimensions: { WORK_PLANT: { codes: ['1120'] } } });
    const input = [
      { notificationNumber: '1001', plant: '1120' },
      { notificationNumber: '1002' }
    ];
    const args = { srv: { name: 'saps4hana.pm.MaintenanceNotificationService' }, req: { user, event: 'READ', target: { name: 'Notifications' } }, result: input };
    const previousMode = process.env.CAP_SCOPE_ROW_MODE;
    delete process.env.CAP_SCOPE_ROW_MODE;
    try {
      expect(filterCapResultByScope(args)).toEqual([{ notificationNumber: '1001', plant: '1120' }]);
    } finally {
      if (previousMode === undefined) delete process.env.CAP_SCOPE_ROW_MODE;
      else process.env.CAP_SCOPE_ROW_MODE = previousMode;
    }
    expect(filterCapResultByScope({ ...args, mode: 'shadow' })).toEqual(input);
  });

  test('both example environment files opt into enforced row scope', () => {
    const fs = require('fs');
    const root = path.resolve(__dirname, '../../../..');
    for (const file of ['.env.example', '.env.docker.example']) {
      expect(fs.readFileSync(path.join(root, file), 'utf8')).toMatch(/^CAP_SCOPE_ROW_MODE=enforce$/m);
    }
  });

  test('filterCapResultByScope rejects /$count on scope-restricted entities for non-Admin users (H6)', () => {
    const { setDbScope } = require('../../../../srv/auth/dbScopeContext');
    const { filterCapResultByScope } = require('../../../../srv/auth/authorization/capEnforcer');

    const scopedUser = new cds.User({ id: 'po_scoped', roles: ['PurchasingManager'] });
    setDbScope(scopedUser, { dimensions: { PLANT: { codes: ['1120'] } } });
    const poTarget = { name: 'PurchaseOrders', elements: { PurchaseOrder: {}, Plant: {} } };
    const req = {
      user: scopedUser,
      event: 'READ',
      target: poTarget,
      reject: (code, msg) => { throw Object.assign(new Error(msg), { code }); }
    };

    expect(() => filterCapResultByScope({
      srv: { name: 'saps4hana.mm.PurchaseOrderService' },
      req,
      result: [{ $count: 42 }]
    })).toThrow(/Count query is not allowed/);

    // Entity without declared scope dimensions (e.g. value help) still allows /$count
    const vhTarget = { name: 'CurrencyVH', elements: { Currency: {}, Description: {} } };
    expect(filterCapResultByScope({
      srv: { name: 'saps4hana.mm.PurchaseOrderService' },
      req: { ...req, target: vhTarget },
      result: [{ $count: 5 }]
    })).toEqual([{ $count: 5 }]);

    // Admin is unrestricted
    const adminUser = new cds.User({ id: 'admin_user', roles: ['Admin'] });
    expect(filterCapResultByScope({
      srv: { name: 'saps4hana.mm.PurchaseOrderService' },
      req: { ...req, user: adminUser },
      result: [{ $count: 42 }]
    })).toEqual([{ $count: 42 }]);
  });
});
