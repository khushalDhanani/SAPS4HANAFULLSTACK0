'use strict';

const { UserManagementAdapter } = require('../../../srv/integration/s4hana/admin/UserManagementAdapter');
const { computeRolesVersion } = require('../../../srv/integration/s4hana/admin/UserDetailReader');

function makeDetail(roles, mod = { MODDATE: '20261201', MODTIME: '090000', MODIFIER: 'INIT' }) {
  return {
    ADDRESS: { FULLNAME: 'Bob Example' },
    LOGONDATA: { USTYP: 'A' },
    LASTMODIFIED: mod,
    ACTIVITYGROUPS: roles,
    RETURN: [],
  };
}

function makeAdapter(handler, connectionUser = 'RFC_CONN') {
  const rfcClient = {
    resolveConnectionParams: jest.fn().mockResolvedValue({ user: connectionUser }),
    session: (fn) => fn(handler),
  };
  return new UserManagementAdapter({ rfcClient });
}

describe('Unit: UserManagementAdapter PFCG role methods', () => {
  test('listAvailableRoles delegates to UserRoleCatalogReader via RFC session', async () => {
    const adapter = makeAdapter(async (_fm, params) => {
      if (params.QUERY_TABLE === 'AGR_DEFINE') {
        return { FIELDS: [{ FIELDNAME: 'AGR_NAME' }, { FIELDNAME: 'PARENT_AGR' }], DATA: [{ WA: 'Z_TEST|' }] };
      }
      if (params.QUERY_TABLE === 'AGR_TEXTS') {
        return { FIELDS: [{ FIELDNAME: 'AGR_NAME' }, { FIELDNAME: 'SPRAS' }, { FIELDNAME: 'LINE' }, { FIELDNAME: 'TEXT' }], DATA: [{ WA: 'Z_TEST|E|00000|Test Role' }] };
      }
      return { DATA: [] };
    });

    await expect(adapter.listAvailableRoles({ search: 'Z_TEST', maxRows: 10 })).resolves.toEqual([
      { name: 'Z_TEST', description: 'Test Role', roleType: 'single', parentRole: '' },
    ]);
  });

  test('assignUserRole validates input, blocks active connection user (403), executes LUW, and invalidates cache', async () => {
    const before = makeDetail([]);
    const after = makeDetail([{ AGR_NAME: 'Z_NEW', FROM_DAT: '20270101', TO_DAT: '20271231', AGR_TEXT: 'New', ORG_FLAG: '' }]);
    let reads = 0;
    const adapter = makeAdapter(async (fm, params) => {
      if (fm === 'BAPI_USER_GET_DETAIL') return reads++ === 0 ? before : after;
      if (fm === 'RFC_READ_TABLE' && params.QUERY_TABLE === 'AGR_DEFINE') {
        return { FIELDS: [{ FIELDNAME: 'AGR_NAME' }, { FIELDNAME: 'PARENT_AGR' }], DATA: [{ WA: 'Z_NEW|' }] };
      }
      if (fm === 'RFC_READ_TABLE' && params.QUERY_TABLE === 'AGR_TEXTS') {
        return { FIELDS: [{ FIELDNAME: 'AGR_NAME' }, { FIELDNAME: 'SPRAS' }, { FIELDNAME: 'LINE' }, { FIELDNAME: 'TEXT' }], DATA: [{ WA: 'Z_NEW|E|00000|New' }] };
      }
      return { RETURN: [] };
    });

    const spyInvalidate = jest.spyOn(adapter, 'invalidateUserCache');
    await expect(adapter.assignUserRole({ username: '', roleName: 'Z_NEW' })).rejects.toMatchObject({ status: 400 });
    await expect(adapter.assignUserRole({ username: 'BOB', roleName: '' })).rejects.toMatchObject({ status: 400 });
    await expect(adapter.assignUserRole({ username: 'rfc_conn', roleName: 'Z_NEW', expectedVersion: 'x' })).rejects.toMatchObject({ status: 403 });

    const res = await adapter.assignUserRole({
      username: 'bob',
      roleName: 'z_new',
      validFrom: '20270101',
      validTo: '20271231',
      expectedVersion: computeRolesVersion(before),
    });
    expect(res).toMatchObject({ success: true, username: 'BOB', roleName: 'Z_NEW', readBackVerified: true });
    expect(spyInvalidate).toHaveBeenCalledWith('BOB');
  });

  test('revokeUserRole validates input, blocks connection user (403), executes LUW, and always invalidates cache on error', async () => {
    const existing = [{ AGR_NAME: 'Z_OLD', FROM_DAT: '20250101', TO_DAT: '99991231', AGR_TEXT: 'Old', ORG_FLAG: '' }];
    const before = makeDetail(existing);
    const after = makeDetail([]);
    let reads = 0;
    const adapter = makeAdapter(async (fm) => {
      if (fm === 'BAPI_USER_GET_DETAIL') return reads++ === 0 ? before : after;
      return { RETURN: [] };
    });

    const spyInvalidate = jest.spyOn(adapter, 'invalidateUserCache');
    await expect(adapter.revokeUserRole({ username: '', roleName: 'Z_OLD' })).rejects.toMatchObject({ status: 400 });
    await expect(adapter.revokeUserRole({ username: 'BOB', roleName: '' })).rejects.toMatchObject({ status: 400 });
    await expect(adapter.revokeUserRole({ username: 'RFC_CONN', roleName: 'Z_OLD', expectedVersion: 'x' })).rejects.toMatchObject({ status: 403 });

    const res = await adapter.revokeUserRole({
      username: 'bob',
      roleName: 'z_old',
      expectedVersion: computeRolesVersion(before),
    });
    expect(res).toMatchObject({ success: true, effectiveAction: 'revoke', roleCount: 0 });
    expect(spyInvalidate).toHaveBeenCalledWith('BOB');

    await expect(adapter.revokeUserRole({
      username: 'bob',
      roleName: 'z_old',
      expectedVersion: '000000000000000000000000',
    })).rejects.toMatchObject({ status: 409 });
    expect(spyInvalidate).toHaveBeenCalledTimes(2);
  });
});
