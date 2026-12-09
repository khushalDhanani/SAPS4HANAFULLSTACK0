'use strict';

/**
 * Live CAP framework-level proof of database-enforced authorization at the CAP service,
 * action, $batch, Express streaming, and populated DB scope boundaries.
 *
 * Proves that revoking or modifying DB RoleRight / RightResource / RoleScope / UserScope
 * via AuthorizationService immediately overrides static CDS @requires outcomes in live HTTP calls.
 */

const path = require('path');
const cds = require('@sap/cds');
const connectivity = require('@sap-cloud-sdk/connectivity');
const httpClient = require('@sap-cloud-sdk/http-client');
const aiClient = require('../../../srv/common/aiClient');
const { resetSharedAuthorizationCache } = require('../../../srv/auth/authorization/authorizationCache');

const ROOT = path.resolve(__dirname, '../../..');
const { axios } = cds.test(ROOT);

const NS = 'saps4hana.authorization';
const SEC_ADMIN = { auth: { username: 'test-security-admin', password: '' }, validateStatus: () => true };
const PURCHASING = { auth: { username: 'test-purchasing', password: '' }, validateStatus: () => true };
const VIEWER_1120 = { auth: { username: 'test-viewer-1120', password: '' }, validateStatus: () => true };
const CLERK_1120 = { auth: { username: 'test-clerk-1120', password: '' }, validateStatus: () => true };
const CLERK_USER_SCOPE = { auth: { username: 'test-clerk-uuid-scope', password: '' }, validateStatus: () => true };
// A PurchaseOrderService read function (SAP is mocked in this suite): gated by the PurchaseOrderService read right.
const PO_READ_PROBE = "/odata/v4/purchase-order/getSupplierDefaults(Supplier='',CompanyCode='',PurchasingOrganization='')";

describe('Integration: active DB authorization enforcement at CAP boundary', () => {
  const revokedGrants = [];
  const unlinkedResources = [];
  const createdRoleScopes = [];
  const createdUserScopes = [];
  const createdIdentityMaps = [];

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

    for (const [roleCode, rightCode] of revokedGrants.splice(0)) {
      await axios.post('/odata/v4/authorization/grantRoleRight', { roleCode, rightCode }, SEC_ADMIN);
    }
    for (const [rightCode, resourceCode] of unlinkedResources.splice(0)) {
      await axios.post('/odata/v4/authorization/linkRightResource', { rightCode, resourceCode }, SEC_ADMIN);
    }
    for (const s of createdRoleScopes.splice(0)) {
      await axios.post('/odata/v4/authorization/removeRoleScope', s, SEC_ADMIN);
      await cds.db.run(DELETE.from(`${NS}.RoleScope`).where({ role_code: s.roleCode, dimension: s.dimension, code: s.code }));
    }
    for (const s of createdUserScopes.splice(0)) {
      await cds.db.run(DELETE.from(`${NS}.UserScope`).where(s));
    }
    for (const m of createdIdentityMaps.splice(0)) {
      await cds.db.run(DELETE.from(`${NS}.PrincipalIdentityMap`).where(m));
    }
    resetSharedAuthorizationCache();
  });

  test('revoking DB RoleRight immediately blocks CAP reads and write actions even when @requires matches', async () => {
    const beforeRead = await axios.get(PO_READ_PROBE, VIEWER_1120);
    expect(beforeRead.status).not.toBe(401);
    expect(beforeRead.status).not.toBe(403);

    const revokeRead = await axios.post(
      '/odata/v4/authorization/revokeRoleRight',
      { roleCode: 'Viewer', rightCode: 'PurchaseOrderService' },
      SEC_ADMIN
    );
    expect(revokeRead.status).toBe(200);
    revokedGrants.push(['Viewer', 'PurchaseOrderService']);

    const afterRevokeRead = await axios.get(PO_READ_PROBE, VIEWER_1120);
    expect(afterRevokeRead.status).toBe(403);

    const revokeWrite = await axios.post(
      '/odata/v4/authorization/revokeRoleRight',
      { roleCode: 'PurchasingManager', rightCode: 'mmCreatePurchaseOrder' },
      SEC_ADMIN
    );
    expect(revokeWrite.status).toBe(200);
    revokedGrants.push(['PurchasingManager', 'mmCreatePurchaseOrder']);

    const afterRevokeWrite = await axios.post(
      '/odata/v4/purchase-order/createPurchaseOrder',
      { header: { CompanyCode: '1000', PurchasingOrganization: '1000', PurchasingGroup: '001', Supplier: '100001' }, items: [] },
      PURCHASING
    );
    expect(afterRevokeWrite.status).toBe(403);

    // Re-granting immediately restores access via shared cache invalidation
    await axios.post(
      '/odata/v4/authorization/grantRoleRight',
      { roleCode: 'Viewer', rightCode: 'PurchaseOrderService' },
      SEC_ADMIN
    );
    revokedGrants.splice(revokedGrants.findIndex(([role, rc]) => role === 'Viewer' && rc === 'PurchaseOrderService'), 1);

    const restoredRead = await axios.get(PO_READ_PROBE, VIEWER_1120);
    expect(restoredRead.status).not.toBe(403);
  });

  test('missing RightResource link fails closed on write action even when RoleRight remains', async () => {
    const unlinkRes = await axios.post(
      '/odata/v4/authorization/unlinkRightResource',
      { rightCode: 'mmCreatePurchaseOrder', resourceCode: 'PurchaseOrderService.createPurchaseOrder' },
      SEC_ADMIN
    );
    expect(unlinkRes.status).toBe(200);
    unlinkedResources.push(['mmCreatePurchaseOrder', 'PurchaseOrderService.createPurchaseOrder']);

    const res = await axios.post(
      '/odata/v4/purchase-order/createPurchaseOrder',
      { header: { CompanyCode: '1000', PurchasingOrganization: '1000', PurchasingGroup: '001', Supplier: '100001' }, items: [] },
      PURCHASING
    );
    expect(res.status).toBe(403);
  });

  test('enforces DB rights inside OData $batch sub-requests and keeps AuthService exempt', async () => {
    const boundary = 'batch_test_auth_1';
    const buildBatchBody = () => [
      `--${boundary}`,
      'Content-Type: application/http',
      'Content-Transfer-Encoding: binary',
      '',
      "GET getSupplierDefaults(Supplier='',CompanyCode='',PurchasingOrganization='') HTTP/1.1",
      '',
      '',
      `--${boundary}--`
    ].join('\r\n');

    const headers = { 'Content-Type': `multipart/mixed; boundary=${boundary}` };
    const allowedBatch = await axios.post('/odata/v4/purchase-order/$batch', buildBatchBody(), {
      ...VIEWER_1120,
      headers
    });
    expect(allowedBatch.status).toBe(200);
    expect(String(allowedBatch.data)).not.toContain('403 Forbidden');

    await axios.post(
      '/odata/v4/authorization/revokeRoleRight',
      { roleCode: 'Viewer', rightCode: 'PurchaseOrderService' },
      SEC_ADMIN
    );
    revokedGrants.push(['Viewer', 'PurchaseOrderService']);

    const revokedBatch = await axios.post('/odata/v4/purchase-order/$batch', buildBatchBody(), {
      ...VIEWER_1120,
      headers
    });
    expect(revokedBatch.status).toBe(200);
    expect(String(revokedBatch.data)).toContain('403 Forbidden');

    const authInfo = await axios.get('/odata/v4/auth/getUserInfo()', VIEWER_1120);
    expect(authInfo.status).toBe(200);
  });

  test('enforces DB AIService right on POST /ai/chat/stream Express SSE endpoint', async () => {
    jest.spyOn(aiClient, 'chatStream').mockImplementation(async function* () {
      yield 'hello';
      return { model: 'test-model', finishReason: 'stop' };
    });

    const beforeRevoke = await axios.post(
      '/ai/chat/stream',
      { messages: [{ role: 'user', content: 'hi' }] },
      VIEWER_1120
    );
    expect(beforeRevoke.status).toBe(200);

    await axios.post(
      '/odata/v4/authorization/revokeRoleRight',
      { roleCode: 'Viewer', rightCode: 'AIService' },
      SEC_ADMIN
    );
    revokedGrants.push(['Viewer', 'AIService']);

    const streamSpy = jest.spyOn(aiClient, 'chatStream');
    streamSpy.mockClear();
    const afterRevoke = await axios.post(
      '/ai/chat/stream',
      { messages: [{ role: 'user', content: 'hi' }] },
      VIEWER_1120
    );
    expect(afterRevoke.status).toBe(403);
    expect(streamSpy).not.toHaveBeenCalled();
  });

  test('enforces populated DB RoleScope and UserScope boundaries before service handlers run', async () => {
    const scopeRes = await axios.post(
      '/odata/v4/authorization/setRoleScope',
      { roleCode: 'WarehouseClerk', dimension: 'PLANT', code: '1130' },
      SEC_ADMIN
    );
    expect(scopeRes.status).toBe(200);
    createdRoleScopes.push({ roleCode: 'WarehouseClerk', dimension: 'PLANT', code: '1130' });

    // test-clerk-1120 has runtime attr Plant=['1120'], but populated DB RoleScope restricts WarehouseClerk to 1130!
    const deniedByDbRoleScope = await axios.post(
      '/odata/v4/quarantine-label/listDocuments',
      { Plant: '1120', DateFrom: '2026-11-01', DateTo: '2026-11-05' },
      CLERK_1120
    );
    expect(deniedByDbRoleScope.status).toBe(403);
    expect(deniedByDbRoleScope.data?.error?.message).toBe('Access denied by authorization scope');

    // UserScope also enforces principal-level restrictions cleanly. An external subject (user_uuid) is a principal
    // only through exactly one active PrincipalIdentityMap row (RBAC Phase 1: no raw-subject fallback), so the
    // scope is keyed on the mapped SAP user name, as the SAP sync writes it.
    const { INSERT } = cds.ql;
    await cds.db.run(INSERT.into(`${NS}.PrincipalIdentityMap`).entries({
      externalSubject: 'uuid-live-user-scope', sapUsername: 'CLERK_UUID_SCOPE', status: 'ACTIVE'
    }));
    createdIdentityMaps.push({ externalSubject: 'uuid-live-user-scope' });
    await cds.db.run(INSERT.into(`${NS}.UserScope`).entries({ principalId: 'CLERK_UUID_SCOPE', dimension: 'WAREHOUSE', code: 'W99' }));
    createdUserScopes.push({ principalId: 'CLERK_UUID_SCOPE', dimension: 'WAREHOUSE', code: 'W99' });

    const deniedByDbUserScope = await axios.get(
      "/odata/v4/handling-unit/detail(handlingUnitExternalID='100',warehouse='W01')",
      CLERK_USER_SCOPE
    );
    expect(deniedByDbUserScope.status).toBe(403);
    expect(deniedByDbUserScope.data?.error?.message).toBe('Access denied by authorization scope');
  });

  test('populated DB RoleScope narrows the plants a service filters rows by, not only the requested plant (finding #5)', async () => {
    const plantContext = async () => {
      const res = await axios.get('/odata/v4/quarantine-label/getPlantContext()', CLERK_1120);
      expect(res.status).toBe(200);
      return { plants: res.data.plants, unrestricted: res.data.unrestricted };
    };

    // No DB rows: the runtime Plant attribute (1120) applies unchanged.
    expect(await plantContext()).toEqual({ plants: ['1120'], unrestricted: false });

    // DB limits WarehouseClerk to 1130: the attribute plant 1120 is outside it, so the user filters by no plant at all,
    // even on a request that names no plant (before finding #5 the handler still filtered by 1120).
    const add1130 = await axios.post('/odata/v4/authorization/setRoleScope', { roleCode: 'WarehouseClerk', dimension: 'PLANT', code: '1130' }, SEC_ADMIN);
    expect(add1130.status).toBe(200);
    createdRoleScopes.push({ roleCode: 'WarehouseClerk', dimension: 'PLANT', code: '1130' });
    expect(await plantContext()).toEqual({ plants: [], unrestricted: false });

    // DB adds 1120: the intersection is 1120 again; DB 1130 never widens the user beyond the attribute.
    const add1120 = await axios.post('/odata/v4/authorization/setRoleScope', { roleCode: 'WarehouseClerk', dimension: 'PLANT', code: '1120' }, SEC_ADMIN);
    expect(add1120.status).toBe(200);
    createdRoleScopes.push({ roleCode: 'WarehouseClerk', dimension: 'PLANT', code: '1120' });
    expect(await plantContext()).toEqual({ plants: ['1120'], unrestricted: false });
  });

  test('ignores REVOKED or expired DB scope history rows during CAP enforcement', async () => {
    const { INSERT } = cds.ql;
    await cds.db.run(
      INSERT.into(`${NS}.RoleScope`).entries([
        {
          role_code: 'WarehouseClerk',
          dimension: 'PLANT',
          code: '1130',
          source: 'SAP_SYNC',
          sapSystemId: 'DS4',
          sapClient: '220',
          status: 'REVOKED',
          revokedAt: '2026-12-01T00:00:00Z',
          revokedBy: 'TEST_SEC_ADMIN'
        },
        {
          role_code: 'WarehouseClerk',
          dimension: 'PLANT',
          code: '1130',
          source: 'MANUAL',
          sapSystemId: '',
          sapClient: '',
          status: 'ACTIVE',
          validFrom: '2020-01-01T00:00:00Z',
          validTo: '2021-01-01T00:00:00Z',
          grantedBy: 'TEST_SEC_ADMIN'
        }
      ])
    );
    createdRoleScopes.push({ roleCode: 'WarehouseClerk', dimension: 'PLANT', code: '1130' });
    resetSharedAuthorizationCache();

    // Neither the REVOKED SAP_SYNC scope nor the expired MANUAL scope restricts Plant 1120 at CAP pre-handler
    const res = await axios.post(
      '/odata/v4/quarantine-label/listDocuments',
      { Plant: '1120', DateFrom: '2026-11-01', DateTo: '2026-11-05' },
      CLERK_1120
    );
    expect(res.status).not.toBe(403);
  });
});
