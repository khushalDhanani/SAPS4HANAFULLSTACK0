'use strict';

/**
 * Integration proof of user-wise DB UserRole and UserScope enforcement under APP_USER_ROLE_SOURCE=database:
 *   - Verifies local canonical principal resolution (`local_principal_id`), CAP `@requires` sync via
 *     `applyDatabaseUserRolesMiddleware`, `capEnforcer` DB enforcement, `AuthService.getUserInfo()`,
 *     runtime grant/revoke via `AuthorizationService`, `UserScope` narrowing, and four-eyes approval.
 */

const path = require('node:path');
const cds = require('@sap/cds');
const connectivity = require('@sap-cloud-sdk/connectivity');
const httpClient = require('@sap-cloud-sdk/http-client');
const localTokenUtil = require('../../../srv/auth/localTokenUtil');
const { resetSharedAuthorizationCache } = require('../../../srv/auth/authorization/authorizationCache');

const ROOT = path.resolve(__dirname, '../../..');

// Opt into DB UserRole enforcement and local bearer token acceptance for this suite before server.js boots.
process.env.APP_USER_ROLE_SOURCE = 'database';
process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
process.env.LOCAL_AUTH_SECRET = 'test-secret-key-at-least-32-characters-long';

const { axios } = cds.test(ROOT);

const NS = 'saps4hana.authorization';

function bearerFor(username, roles = ['Viewer']) {
  const { token } = localTokenUtil.issueToken(username, roles);
  return {
    headers: { Authorization: `Bearer ${token}` },
    validateStatus: () => true
  };
}

describe('Integration: User-wise DB UserRole & UserScope enforcement (database mode)', () => {
  beforeAll(async () => {
    const { INSERT } = cds.ql;
    const nowIso = new Date().toISOString();
    // Seed two SecurityAdmins and one normal local user (initially zero roles) in UserRole
    await cds.db.run(
      INSERT.into(`${NS}.UserRole`).entries([
        {
          id: 'ur-sec-1',
          principalId: 'SEC_ADMIN_1',
          role_code: 'SecurityAdmin',
          source: 'MANUAL',
          sapSystemId: '',
          sapClient: '',
          status: 'ACTIVE',
          grantedAt: nowIso,
          grantedBy: 'TEST_SETUP'
        },
        {
          id: 'ur-sec-2',
          principalId: 'SEC_ADMIN_2',
          role_code: 'SecurityAdmin',
          source: 'MANUAL',
          sapSystemId: '',
          sapClient: '',
          status: 'ACTIVE',
          grantedAt: nowIso,
          grantedBy: 'TEST_SETUP'
        }
      ])
    );
    resetSharedAuthorizationCache();
  });

  beforeEach(() => {
    jest.spyOn(connectivity, 'getDestination').mockResolvedValue({ url: 'https://s4.example.test', sapClient: '220' });
    jest.spyOn(httpClient, 'executeHttpRequest').mockResolvedValue({
      status: 200,
      headers: {},
      data: { d: { results: [] } }
    });
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    const { DELETE } = cds.ql;
    await cds.db.run(DELETE.from(`${NS}.UserRole`).where({ principalId: 'LOCAL_USER_1' }));
    await cds.db.run(DELETE.from(`${NS}.UserScope`).where({ principalId: 'LOCAL_USER_1' }));
    await cds.db.run(DELETE.from(`${NS}.SapUserDirectory`).where({ principalId: 'LOCAL_USER_1' }));
    await cds.db.run(DELETE.from(`${NS}.AuthorizationChangeRequest`).where({ targetPrincipalId: 'LOCAL_USER_1' }));
    resetSharedAuthorizationCache();
  });

  test('assignUserRole, revokeUserRole, and setUserScope enforce immediately across getUserInfo, @requires, and capEnforcer', async () => {
    const sec1 = bearerFor('SEC_ADMIN_1', ['SecurityAdmin']);
    const userAuth = bearerFor('LOCAL_USER_1', ['Admin']); // stale/forged token claim overridden by DB UserRole!

    // 1. User with zero DB UserRole rows has empty scopes and is refused everywhere (even if token claims Admin)
    const infoEmpty = await axios.get('/odata/v4/auth/getUserInfo()', userAuth);
    expect(infoEmpty.status).toBe(200);
    expect(infoEmpty.data.scopes).toEqual([]);

    const deniedDashboard = await axios.get('/odata/v4/dashboard/getDashboardMetrics()', userAuth);
    expect(deniedDashboard.status).toBe(403);

    // 2. SecurityAdmin assigns Viewer -> enforced: true and immediately allows read + updates getUserInfo()
    const assignViewer = await axios.post(
      '/odata/v4/authorization/assignUserRole',
      { principalId: 'LOCAL_USER_1', roleCode: 'Viewer' },
      sec1
    );
    expect(assignViewer.status).toBe(200);
    expect(assignViewer.data.enforced).toBe(true);

    const infoViewer = await axios.get('/odata/v4/auth/getUserInfo()', userAuth);
    expect(infoViewer.data.scopes).toEqual(['$XSAPPNAME.Viewer']);

    const allowedDashboard = await axios.get('/odata/v4/dashboard/getDashboardMetrics()', userAuth);
    expect(allowedDashboard.status).not.toBe(401);
    expect(allowedDashboard.status).not.toBe(403);

    // 3. SecurityAdmin revokes Viewer -> immediately blocks again
    const revokeViewer = await axios.post(
      '/odata/v4/authorization/revokeUserRole',
      { principalId: 'LOCAL_USER_1', roleCode: 'Viewer' },
      sec1
    );
    expect(revokeViewer.status).toBe(200);
    expect(revokeViewer.data.enforced).toBe(true);

    const deniedAfterRevoke = await axios.get('/odata/v4/dashboard/getDashboardMetrics()', userAuth);
    expect(deniedAfterRevoke.status).toBe(403);
  });

  test('dashboard returns only the figures of modules the DB role may read (MaintenanceUser only)', async () => {
    const sec1 = bearerFor('SEC_ADMIN_1', ['SecurityAdmin']);
    const userAuth = bearerFor('LOCAL_USER_1', ['Admin']);

    const assign = await axios.post('/odata/v4/authorization/assignUserRole', { principalId: 'LOCAL_USER_1', roleCode: 'MaintenanceUser' }, sec1);
    expect(assign.status).toBe(200);
    expect(assign.data.enforced).toBe(true);

    // No PurchaseOrderService right: the old cross-module function on the PO service is not the dashboard's gate any more.
    const poRead = await axios.get("/odata/v4/purchase-order/getSupplierDefaults(Supplier='',CompanyCode='',PurchasingOrganization='')", userAuth);
    expect(poRead.status).toBe(403);

    const res = await axios.get('/odata/v4/dashboard/getDashboardMetrics()', userAuth);
    expect(res.status).toBe(200);
    const metrics = JSON.parse(res.data.value);
    expect(metrics.notPermitted).toEqual(expect.arrayContaining(['totalCount', 'supplierCount', 'salesInquiryCount', 'customerInvoiceCount']));
    expect(metrics.notPermitted).not.toContain('maintenanceOrderCount');
    expect(metrics.notPermitted).not.toContain('maintenanceNotificationCount');
    expect(metrics.totalCount).toBeNull();
    expect(metrics.status.totalCount).toBe('not_permitted');
    expect(metrics.status.maintenanceOrderCount).not.toBe('not_permitted');
  });

  // EGM finding H6: a role without any plant or warehouse row used to be read as "all plants".
  test.each([
    ['no limit at all', 'Viewer', null, '/odata/v4/purchase-order/PurchaseOrders?$top=1', true],
    ['a warehouse does not limit purchase orders', 'Viewer', 'WAREHOUSE', '/odata/v4/purchase-order/PurchaseOrders?$top=1', true],
    ['a notification type is no plant', 'MaintenanceUser', 'PM_NOTIF_TYPE', '/odata/v4/maintenance-order/list()', true],
    ['a plant is enough', 'Viewer', 'PLANT', '/odata/v4/purchase-order/PurchaseOrders?$top=1', false],
    ['a maintenance plant is enough for PM', 'MaintenanceUser', 'MAINT_PLANT', '/odata/v4/maintenance-order/list()', false]
  ])('missing plant limits: %s', async (_name, role, dimension, url, refused) => {
    const common = { principalId: 'LOCAL_USER_1', role_code: role, source: 'SAP_SYNC', status: 'ACTIVE' };
    await cds.db.run(cds.ql.INSERT.into(`${NS}.UserRole`).entries({ id: 'ur-h6', sapSystemId: '', sapClient: '', ...common }));
    if (dimension) await cds.db.run(cds.ql.INSERT.into(`${NS}.UserScope`).entries({ id: 'us-h6', dimension, code: '1120', ...common }));
    resetSharedAuthorizationCache();
    const res = await axios.get(url, bearerFor('LOCAL_USER_1', ['Viewer']));
    const text = JSON.stringify(res.data);
    if (refused) {
      expect(res.status).toBe(403);
      expect(text).toContain('no plant or warehouse assigned');
    } else {
      expect(text).not.toContain('no plant or warehouse assigned');
      expect([401, 403, 404]).not.toContain(res.status);
    }
  });

  test('local UserScope narrows WarehouseClerk plants and four-eyes approval activates privileged Admin role', async () => {
    const sec1 = bearerFor('SEC_ADMIN_1', ['SecurityAdmin']);
    const sec2 = bearerFor('SEC_ADMIN_2', ['SecurityAdmin']);
    const userAuth = bearerFor('LOCAL_USER_1', ['Viewer']);

    await axios.post('/odata/v4/authorization/assignUserRole', { principalId: 'LOCAL_USER_1', roleCode: 'WarehouseClerk' }, sec1);
    await axios.post('/odata/v4/authorization/setUserScope', { principalId: 'LOCAL_USER_1', dimension: 'PLANT', code: '1130' }, sec1);

    const deniedPlant1120 = await axios.post(
      '/odata/v4/quarantine-label/listDocuments',
      { Plant: '1120', DateFrom: '2026-11-01', DateTo: '2026-11-05' },
      userAuth
    );
    expect(deniedPlant1120.status).toBe(403);
    expect(deniedPlant1120.data?.error?.message).toBe('Access denied by authorization scope');

    // Privileged Admin assignment requires 4-eyes approval from SEC_ADMIN_2
    const stageAdmin = await axios.post(
      '/odata/v4/authorization/assignUserRole',
      { principalId: 'LOCAL_USER_1', roleCode: 'Admin' },
      sec1
    );
    expect(stageAdmin.status).toBe(200);
    expect(stageAdmin.data.pendingApproval).toBe(true);

    // Before approval, LOCAL_USER_1 does not have Admin or SapLogsReader
    const infoBeforeApproval = await axios.get('/odata/v4/auth/getUserInfo()', userAuth);
    expect(infoBeforeApproval.data.scopes).toEqual(['$XSAPPNAME.WarehouseClerk']);

    // Self-approval by SEC_ADMIN_1 is refused
    const selfApprove = await axios.post(
      '/odata/v4/authorization/approveChangeRequest',
      { requestId: stageAdmin.data.approvalRequestId, reason: 'self' },
      sec1
    );
    expect(selfApprove.status).toBe(403);

    // Second SecurityAdmin approves -> Admin + implied SapLogsReader take effect immediately
    const approve = await axios.post(
      '/odata/v4/authorization/approveChangeRequest',
      { requestId: stageAdmin.data.approvalRequestId, reason: 'verified' },
      sec2
    );
    expect(approve.status).toBe(200);
    expect(approve.data.status).toBe('APPROVED');

    const infoAfterApproval = await axios.get('/odata/v4/auth/getUserInfo()', userAuth);
    expect(infoAfterApproval.data.scopes).toEqual(['$XSAPPNAME.Admin', '$XSAPPNAME.SapLogsReader', '$XSAPPNAME.WarehouseClerk']);
  });

  test('immediately blocks active sessions server-side when SapUserDirectory marks user LOCKED, and gates triggerSapSync to SecurityAdmin', async () => {
    const sec1 = bearerFor('SEC_ADMIN_1', ['SecurityAdmin']);
    const bizAdmin = bearerFor('LOCAL_USER_1', ['BusinessAdmin']);
    const userAuth = bearerFor('LOCAL_USER_1', ['Viewer']);

    await axios.post('/odata/v4/authorization/assignUserRole', { principalId: 'LOCAL_USER_1', roleCode: 'Viewer' }, sec1);
    const allowedBeforeLock = await axios.get('/odata/v4/dashboard/getDashboardMetrics()', userAuth);
    expect(allowedBeforeLock.status).not.toBe(401);
    expect(allowedBeforeLock.status).not.toBe(403);

    // Non-SecurityAdmin cannot triggerSapSync
    const forbiddenSync = await axios.post('/odata/v4/authorization/triggerSapSync', { mode: 'full' }, bizAdmin);
    expect(forbiddenSync.status).toBe(403);

    // SecurityAuditor / BusinessAdmin / SecurityAdmin can read SapUsers & SapSyncStates
    const sapUsersResp = await axios.get('/odata/v4/authorization/SapUsers', sec1);
    expect(sapUsersResp.status).toBe(200);
    const syncStateResp = await axios.get('/odata/v4/authorization/SapSyncStates', sec1);
    expect(syncStateResp.status).toBe(200);

    // Mark LOCAL_USER_1 as LOCKED in SapUserDirectory -> blocked immediately on next request even with active MANUAL role!
    await cds.db.run(
      cds.ql.INSERT.into(`${NS}.SapUserDirectory`).entries({
        principalId: 'LOCAL_USER_1',
        username: 'LOCAL_USER_1',
        userType: 'A',
        uflag: 64,
        isLocked: true,
        existsInSap: true,
        directoryStatus: 'LOCKED',
        lifecycleVerified: true,
        sapSystemId: 'DS4',
        sapClient: '220',
        syncSource: 'RFC_FULL',
        lastSyncedAt: new Date().toISOString()
      })
    );
    resetSharedAuthorizationCache();

    const deniedAfterLock = await axios.get('/odata/v4/dashboard/getDashboardMetrics()', userAuth);
    expect(deniedAfterLock.status).toBe(403);

    const userInfoAfterLock = await axios.get('/odata/v4/auth/getUserInfo()', userAuth);
    expect(userInfoAfterLock.status).toBe(200);
    expect(userInfoAfterLock.data.authenticated).toBe(false);
    expect(userInfoAfterLock.data.scopes).toEqual([]);
  });
});
