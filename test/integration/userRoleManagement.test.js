'use strict';

/**
 * Integration: real CAP HTTP OData V4, real Admin role gate, real UserManagementService,
 * UserManagementAdapter, UserRoleCatalogReader, UserRoleCoordinator, and AuthorizationAuditLog DB persistence.
 * Only RfcClient.session and resolveConnectionParams are stubbed; zero live SAP writes occur.
 */

const cds = require('@sap/cds');
const { RfcClient } = require('../../srv/integration/s4hana/RfcClient');
const { computeRolesVersion } = require('../../srv/integration/s4hana/admin/UserDetailReader');

const cdsTest = cds.test(__dirname + '/../../');
const { axios } = cdsTest;

const BASE = '/odata/v4/user-management';
const ADMIN = { auth: { username: 'khushal', password: '' }, validateStatus: () => true };
const VIEWER = { auth: { username: 'test-viewer-1120', password: '' }, validateStatus: () => true };
const ANONYMOUS = { validateStatus: () => true };

const EXISTING_ROLES = [
  { AGR_NAME: 'Z_EXISTING', FROM_DAT: '20250101', TO_DAT: '99991231', AGR_TEXT: 'Existing Role', ORG_FLAG: '' },
  { AGR_NAME: 'Z_COMP_CHILD', FROM_DAT: '20250101', TO_DAT: '99991231', AGR_TEXT: 'Child Role', ORG_FLAG: 'C' },
];

function detailResponse(roles, mod = { MODDATE: '20261201', MODTIME: '090000', MODIFIER: 'INIT' }) {
  return {
    ADDRESS: { FULLNAME: 'Alice Example' },
    LOGONDATA: { USTYP: 'A' },
    ISLOCKED: { WRNG_LOGON: 'U', NO_USER_PW: 'U', GLOB_LOCK: 'U', LOCAL_LOCK: 'U' },
    LASTMODIFIED: mod,
    ACTIVITYGROUPS: roles,
    PROFILES: [],
    RETURN: [],
  };
}

function stubRfc(handler) {
  const calls = [];
  jest.spyOn(RfcClient.prototype, 'resolveConnectionParams').mockResolvedValue({ user: 'CONNECTED_ADMIN' });
  jest.spyOn(RfcClient.prototype, 'session').mockImplementation((fn) => fn(async (fm, params) => {
    calls.push({ fm, params });
    return handler(fm, params, calls);
  }));
  return calls;
}

describe('Integration: SAP PFCG user-role management via UserManagementService', () => {
  beforeEach(() => {
    cds.services.UserManagementService._getAdapter().clearCache();
  });
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('non-Admin gets 403 and unauthenticated gets 401 with zero RFC calls', async () => {
    const calls = stubRfc(() => ({ RETURN: [] }));
    expect((await axios.get(`${BASE}/listAvailableRoles(search='Z_',maxRows=10,roleType='')`, VIEWER)).status).toBe(403);
    expect((await axios.post(`${BASE}/assignUserRole`, { username: 'ALICE', roleName: 'Z_NEW', expectedVersion: '0123456789abcdef01234567' }, VIEWER)).status).toBe(403);
    expect((await axios.post(`${BASE}/revokeUserRole`, { username: 'ALICE', roleName: 'Z_NEW', expectedVersion: '0123456789abcdef01234567' }, ANONYMOUS)).status).toBe(401);
    expect(calls).toEqual([]);
  });

  test('listAvailableRoles returns enriched single/composite roles via OData V4', async () => {
    stubRfc((fm, params) => {
      if (params.QUERY_TABLE === 'AGR_DEFINE') {
        return { FIELDS: [{ FIELDNAME: 'AGR_NAME' }, { FIELDNAME: 'PARENT_AGR' }], DATA: [{ WA: 'Z_NEW|' }, { WA: 'Z_COMP|' }] };
      }
      if (params.QUERY_TABLE === 'AGR_TEXTS') {
        return { FIELDS: [{ FIELDNAME: 'AGR_NAME' }, { FIELDNAME: 'SPRAS' }, { FIELDNAME: 'LINE' }, { FIELDNAME: 'TEXT' }], DATA: [{ WA: 'Z_NEW|E|00000|New Single' }, { WA: 'Z_COMP|E|00000|Composite' }] };
      }
      if (params.QUERY_TABLE === 'AGR_AGRS') {
        return { FIELDS: [{ FIELDNAME: 'AGR_NAME' }, { FIELDNAME: 'CHILD_AGR' }], DATA: [{ WA: 'Z_COMP|Z_NEW' }] };
      }
      return { DATA: [] };
    });

    const res = await axios.get(`${BASE}/listAvailableRoles(search='Z_',maxRows=10,roleType='')`, ADMIN);
    expect(res.status).toBe(200);
    expect(res.data.value).toEqual([
      { name: 'Z_COMP', description: 'Composite', roleType: 'composite', parentRole: '' },
      { name: 'Z_NEW', description: 'New Single', roleType: 'single', parentRole: '' },
    ]);
  });

  test('assignUserRole -> LUW BAPI_USER_ACTGROUPS_ASSIGN + COMMIT + read-back + durable AuthorizationAuditLog', async () => {
    const before = detailResponse(EXISTING_ROLES);
    const after = detailResponse([
      ...EXISTING_ROLES,
      { AGR_NAME: 'Z_NEW', FROM_DAT: '20270101', TO_DAT: '20271231', AGR_TEXT: 'New Single', ORG_FLAG: '' },
    ], { MODDATE: '20270102', MODTIME: '100000', MODIFIER: 'khushal' });
    let detailReads = 0;

    const calls = stubRfc((fm, params) => {
      if (fm === 'BAPI_USER_GET_DETAIL') return detailReads++ === 0 ? before : after;
      if (fm === 'RFC_READ_TABLE' && params.QUERY_TABLE === 'AGR_DEFINE') {
        return { FIELDS: [{ FIELDNAME: 'AGR_NAME' }, { FIELDNAME: 'PARENT_AGR' }], DATA: [{ WA: 'Z_NEW|' }] };
      }
      if (fm === 'RFC_READ_TABLE' && params.QUERY_TABLE === 'AGR_TEXTS') {
        return { FIELDS: [{ FIELDNAME: 'AGR_NAME' }, { FIELDNAME: 'SPRAS' }, { FIELDNAME: 'LINE' }, { FIELDNAME: 'TEXT' }], DATA: [{ WA: 'Z_NEW|E|00000|New Single' }] };
      }
      if (fm === 'RFC_READ_TABLE' && params.QUERY_TABLE === 'AGR_AGRS') return { DATA: [] };
      if (fm === 'BAPI_USER_ACTGROUPS_ASSIGN') return { RETURN: [] };
      if (fm === 'BAPI_TRANSACTION_COMMIT') return { RETURN: [] };
      return { DATA: [] };
    });

    const expectedVersion = computeRolesVersion(before);
    const res = await axios.post(`${BASE}/assignUserRole`, {
      username: 'ALICE',
      roleName: 'Z_NEW',
      validFrom: '20270101',
      validTo: '20271231',
      reason: 'Approved request 101',
      expectedVersion,
    }, ADMIN);

    expect(res.status).toBe(200);
    expect(res.data).toMatchObject({
      success: true,
      username: 'ALICE',
      roleName: 'Z_NEW',
      roleCount: 3,
      readBackVerified: true,
      rolesVersion: computeRolesVersion(after),
    });
    expect(calls.filter((c) => c.fm === 'BAPI_USER_ACTGROUPS_ASSIGN')[0].params.ACTIVITYGROUPS).toEqual([
      ...EXISTING_ROLES,
      { AGR_NAME: 'Z_NEW', FROM_DAT: '20270101', TO_DAT: '20271231', AGR_TEXT: 'New Single', ORG_FLAG: '' },
    ]);

    const auditRows = await cds.db.run(
      cds.ql.SELECT.from('saps4hana.authorization.AuthorizationAuditLog').where({
        eventType: 'sap_pfcg_role_change',
        principalId: 'ALICE',
      })
    );
    expect(auditRows.length).toBeGreaterThanOrEqual(1);
    expect(auditRows[auditRows.length - 1]).toMatchObject({
      channel: 'user-management',
      decision: 'ALLOW',
      resource: 'UserManagementService.assignUserRole',
      reason: 'Approved request 101',
    });
  });

  test('assignUserRole returns 409 on stale expectedVersion and never invokes write BAPI', async () => {
    const calls = stubRfc((fm) => (fm === 'BAPI_USER_GET_DETAIL' ? detailResponse(EXISTING_ROLES) : { RETURN: [] }));
    const res = await axios.post(`${BASE}/assignUserRole`, {
      username: 'ALICE',
      roleName: 'Z_NEW',
      validFrom: '20270101',
      validTo: '20271231',
      expectedVersion: '000000000000000000000000',
    }, ADMIN);
    expect(res.status).toBe(409);
    expect(calls.some((c) => c.fm === 'BAPI_USER_ACTGROUPS_ASSIGN')).toBe(false);
  });

  test('revokeUserRole refuses indirect composite role with 409 and succeeds for direct role', async () => {
    const before = detailResponse(EXISTING_ROLES);
    const after = detailResponse([EXISTING_ROLES[1]], { MODDATE: '20270102', MODTIME: '101500', MODIFIER: 'khushal' });
    let reads = 0;
    stubRfc((fm) => {
      if (fm === 'BAPI_USER_GET_DETAIL') return reads++ === 0 ? before : after;
      return { RETURN: [] };
    });

    const indirect = await axios.post(`${BASE}/revokeUserRole`, {
      username: 'ALICE',
      roleName: 'Z_COMP_CHILD',
      expectedVersion: computeRolesVersion(before),
    }, ADMIN);
    expect(indirect.status).toBe(409);

    reads = 0;
    const direct = await axios.post(`${BASE}/revokeUserRole`, {
      username: 'ALICE',
      roleName: 'Z_EXISTING',
      reason: 'Offboarding',
      expectedVersion: computeRolesVersion(before),
    }, ADMIN);
    expect(direct.status).toBe(200);
    expect(direct.data).toMatchObject({ success: true, roleCount: 1, readBackVerified: true });
  });
});
