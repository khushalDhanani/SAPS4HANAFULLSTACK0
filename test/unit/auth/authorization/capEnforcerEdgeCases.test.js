'use strict';

const cds = require('@sap/cds');
const { setDbScope } = require('../../../../srv/auth/dbScopeContext');
const {
  effectiveRoleSource,
  authorizeCapRequest,
  filterCapResultByScope,
  applyDatabaseUserRolesMiddleware
} = require('../../../../srv/auth/authorization/capEnforcer');

describe('capEnforcer.js edge cases (Batch 23)', () => {
  const origEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...origEnv };
    jest.restoreAllMocks();
  });

  test('effectiveRoleSource covers selfhosted production and unknown-env fallback', () => {
    expect(effectiveRoleSource({ NODE_ENV: 'production', CDS_ENV: 'selfhosted' })).toBe('database');
    expect(effectiveRoleSource({ NODE_ENV: 'staging' })).toBe('mapped');
  });

  test('authorizeCapRequest throws Error with statusCode when neither req.reject nor res.status exists', async () => {
    await expect(authorizeCapRequest({
      srv: { name: 'MaintenanceOrderService' },
      req: { event: 'READ', target: { name: 'MaintenanceOrderService.MaintenanceOrders' } },
      db: null
    })).rejects.toMatchObject({ code: 401, statusCode: 401 });
  });

  test('filterCapResultByScope evaluates wildcard (*), range (1000..1200), and glob (11*) patterns', () => {
    const baseReq = (plants) => {
      const user = { is: () => false };
      setDbScope(user, { plants });
      return {
        event: 'READ',
        target: { name: 'MaintenanceOrderService.MaintenanceOrders' },
        user
      };
    };
    const rWild = filterCapResultByScope({
      srv: { name: 'MaintenanceOrderService' },
      req: baseReq(['*']),
      result: [{ MaintenancePlant: '9999' }]
    });
    expect(rWild).toHaveLength(1);

    const rRange = filterCapResultByScope({
      srv: { name: 'MaintenanceOrderService' },
      req: baseReq(['1000..1200']),
      result: [{ MaintenancePlant: '1120' }, { MaintenancePlant: '1500' }]
    });
    expect(rRange.map((x) => x.MaintenancePlant)).toEqual(['1120']);

    const rGlob = filterCapResultByScope({
      srv: { name: 'MaintenanceOrderService' },
      req: baseReq(['11*']),
      result: [{ MaintenancePlant: '1120' }, { MaintenancePlant: '2200' }]
    });
    expect(rGlob.map((x) => x.MaintenancePlant)).toEqual(['1120']);
  });

  test('filterCapResultByScope compiles a glob scope value once, not once per row; dots stay literal', () => {
    const user = { is: () => false };
    setDbScope(user, { plants: ['1.2*'] });
    const req = { event: 'READ', target: { name: 'MaintenanceOrderService.MaintenanceOrders' }, user };
    const rows = Array.from({ length: 50 }, (_, i) => ({ MaintenancePlant: i % 2 ? `1.2${i}` : `1x2${i}` }));
    const built = jest.spyOn(global, 'RegExp');
    const run = () => filterCapResultByScope({ srv: { name: 'MaintenanceOrderService' }, req, result: rows });

    expect(run()).toHaveLength(25);
    expect(run()).toHaveLength(25);
    expect(built.mock.calls.filter(([source]) => source === '^1\\.2.*$')).toHaveLength(1);
  });

  test('applyDatabaseUserRolesMiddleware covers diagnostics wrapper, PM_NOTIF_TYPE intersection, and DB failure fallback', async () => {
    process.env.LOGIN_PERF_DIAGNOSTICS = 'true';
    process.env.APP_USER_ROLE_SOURCE = 'database';

    const mw = applyDatabaseUserRolesMiddleware({
      getDb: () => ({
        run: jest.fn().mockRejectedValue(new Error('DB lookup error'))
      })
    });

    const req = {
      headers: { 'x-login-diagnostic-id': '11111111-1111-4111-8111-111111111111' },
      user: new cds.User({
        id: 'ALICE',
        roles: { MaintenanceUser: 1 },
        attr: {
          local_principal_id: 'ALICE',
          PmNotificationTypes: ['M1', 'M2'],
          PmNotificationTypesCheck: 'OK'
        }
      })
    };
    const next = jest.fn();
    await mw(req, {}, next);
    expect(next).toHaveBeenCalled();
    // When DB throws, effectiveRoles falls back to []
    expect(req.user.is('MaintenanceUser')).toBe(false);
  });

  test('applyDatabaseUserRolesMiddleware enforces lifecycle-blocked users and PM_NOTIF_TYPE DB scopes', async () => {
    const path = require('node:path');
    const { connectEmptyDatabase } = require('../../../support/database');
    const { prepareAuthorizationDatabase } = require('../../../../srv/auth/authorization/capEnforcer');
    const { resetSharedAuthorizationCache } = require('../../../../srv/auth/authorization/authorizationCache');

    resetSharedAuthorizationCache();
    process.env.APP_USER_ROLE_SOURCE = 'database';
    const root = path.resolve(__dirname, '../../../..');
    const model = cds.linked(await cds.load([
      path.join(root, 'db/auth/authorization-schema.cds'),
      path.join(root, 'srv/authorization-service.cds')
    ]));
    const db = await connectEmptyDatabase(model);
    try {
      await prepareAuthorizationDatabase(db);
      await db.run(
        "INSERT INTO saps4hana_authorization_SapUserDirectory (principalId, username, sapSystemId, sapClient, directoryStatus, isLocked, lifecycleVerified) VALUES ('BLOCKED_U', 'BLOCKED_U', 'S4D', '220', 'LOCKED', true, true)"
      );
      await db.run(
        "INSERT INTO saps4hana_authorization_UserRole (id, principalId, role_code, externalRoleName, source, sapSystemId, sapClient, status, grantedAt, grantedBy) VALUES " +
        "('ur-pm1', 'PM_U', 'MaintenanceUser', 'MANUAL', 'MANUAL', '', '', 'ACTIVE', '2026-12-01T00:00:00Z', 'SECADMIN')"
      );
      await db.run(
        "INSERT INTO saps4hana_authorization_RoleScope (id, role_code, dimension, code, source, status) VALUES " +
        "('rs-pm1', 'MaintenanceUser', 'PM_NOTIF_TYPE', 'M1', 'MANUAL', 'ACTIVE')"
      );

      const mw = applyDatabaseUserRolesMiddleware({ db });

      const blockedReq = { user: new cds.User({ id: 'BLOCKED_U', roles: { MaintenanceUser: 1 }, attr: { local_principal_id: 'BLOCKED_U' } }) };
      await mw(blockedReq, {}, jest.fn());
      expect(blockedReq.user.is('MaintenanceUser')).toBe(false);
      expect(blockedReq.user.attr.Plant).toEqual([]);
      expect(blockedReq.user.attr.PmNotificationTypesCheck).toBe('OK');

      const failedReq = { user: new cds.User({ id: 'PM_U', roles: {}, attr: { local_principal_id: 'PM_U', PmNotificationTypes: ['M1'], PmNotificationTypesCheck: 'FAILED' } }) };
      await mw(failedReq, {}, jest.fn());
      expect(failedReq.user.attr.PmNotificationTypes).toEqual([]);
      expect(failedReq.user.attr.Plant).toEqual([]);
      expect(failedReq.user.attr.WarehouseNumber).toEqual([]);

      const okReq = { user: new cds.User({ id: 'PM_U', roles: {}, attr: { local_principal_id: 'PM_U', PmNotificationTypes: ['M1', 'M2'], PmNotificationTypesCheck: 'OK' } }) };
      await mw(okReq, {}, jest.fn());
      expect(okReq.user.attr.PmNotificationTypes).toEqual(['M1']);

      const freshReq = { user: new cds.User({ id: 'PM_U', roles: {}, attr: { local_principal_id: 'PM_U' } }) };
      await mw(freshReq, {}, jest.fn());
      expect(freshReq.user.attr.PmNotificationTypes).toEqual(['M1']);
      expect(freshReq.user.attr.PmNotificationTypesCheck).toBe('OK');
    } finally {
      if (typeof db.disconnect === 'function') await db.disconnect();
    }
  });
});
