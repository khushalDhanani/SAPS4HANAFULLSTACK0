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
});
