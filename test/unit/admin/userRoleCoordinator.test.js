'use strict';

const { computeRolesVersion } = require('../../../srv/integration/s4hana/admin/UserDetailReader');
const {
  applyRoleChange,
  buildNextRowsForAssign,
  buildNextRowsForRevoke,
  verifyUnrelatedDirectRolesPreserved,
} = require('../../../srv/integration/s4hana/admin/UserRoleCoordinator');

function makeDetail(roles, mod = { MODDATE: '20261201', MODTIME: '080000', MODIFIER: 'INIT' }, ret = []) {
  return {
    ADDRESS: { FULLNAME: 'Test User' },
    LOGONDATA: { USTYP: 'A' },
    LASTMODIFIED: mod,
    ACTIVITYGROUPS: roles,
    RETURN: ret,
  };
}

const EXISTING = [
  { AGR_NAME: 'Z_KEEP_DIRECT', FROM_DAT: '20250101', TO_DAT: '99991231', AGR_TEXT: 'Keep Direct', ORG_FLAG: '' },
  { AGR_NAME: 'Z_KEEP_COMP', FROM_DAT: '20250101', TO_DAT: '99991231', AGR_TEXT: 'Keep Composite Child', ORG_FLAG: 'C' },
];

describe('Unit: UserRoleCoordinator', () => {
  test('assigns new role while preserving all unrelated direct and indirect ORG_FLAG rows, commits WAIT=X, and verifies read-back', async () => {
    const before = makeDetail(EXISTING);
    const after = makeDetail([
      ...EXISTING,
      { AGR_NAME: 'Z_NEW', FROM_DAT: '20270101', TO_DAT: '20271231', AGR_TEXT: 'New Role', ORG_FLAG: '' },
    ], { MODDATE: '20270102', MODTIME: '120000', MODIFIER: 'ADMIN1' });
    const expectedVersion = computeRolesVersion(before);
    let readCount = 0;
    const call = jest.fn(async (fm, params) => {
      if (fm === 'BAPI_USER_GET_DETAIL') return readCount++ === 0 ? before : after;
      if (fm === 'RFC_READ_TABLE' && params.QUERY_TABLE === 'AGR_DEFINE') {
        return { FIELDS: [{ FIELDNAME: 'AGR_NAME' }, { FIELDNAME: 'PARENT_AGR' }], DATA: [{ WA: 'Z_NEW|' }] };
      }
      if (fm === 'RFC_READ_TABLE' && params.QUERY_TABLE === 'AGR_TEXTS') {
        return { FIELDS: [{ FIELDNAME: 'AGR_NAME' }, { FIELDNAME: 'SPRAS' }, { FIELDNAME: 'LINE' }, { FIELDNAME: 'TEXT' }], DATA: [{ WA: 'Z_NEW|E|00000|New Role' }] };
      }
      if (fm === 'RFC_READ_TABLE' && params.QUERY_TABLE === 'AGR_AGRS') return { DATA: [] };
      if (fm === 'BAPI_USER_ACTGROUPS_ASSIGN') return { RETURN: [{ TYPE: 'W', ID: '01', NUMBER: '001', MESSAGE: 'Warning info' }] };
      if (fm === 'BAPI_TRANSACTION_COMMIT') return { RETURN: [] };
      throw new Error(`Unexpected call: ${fm}`);
    });

    const result = await applyRoleChange(call, {
      mode: 'assign',
      bname: 'ALICE',
      roleName: 'Z_NEW',
      validFrom: '20270101',
      validTo: '20271231',
      expectedVersion,
    });

    expect(result).toMatchObject({
      success: true,
      status: 'warning',
      effectiveAction: 'assign',
      readBackVerified: true,
      roleCount: 3,
      rolesVersion: computeRolesVersion(after),
    });
    expect(call).toHaveBeenCalledWith('BAPI_USER_ACTGROUPS_ASSIGN', {
      USERNAME: 'ALICE',
      ACTIVITYGROUPS: [
        ...EXISTING,
        { AGR_NAME: 'Z_NEW', FROM_DAT: '20270101', TO_DAT: '20271231', AGR_TEXT: 'New Role', ORG_FLAG: '' },
      ],
    });
    expect(call).toHaveBeenCalledWith('BAPI_TRANSACTION_COMMIT', { WAIT: 'X' });
  });

  test('updates validity of an existing direct role and tolerates SUID01/313 notice', async () => {
    const notice = { TYPE: 'E', ID: 'SUID01', NUMBER: '313', MESSAGE: 'No global user ID auth' };
    const before = makeDetail(EXISTING, undefined, [notice]);
    const after = makeDetail([
      { ...EXISTING[0], FROM_DAT: '20270201', TO_DAT: '20271231' },
      EXISTING[1],
    ], { MODDATE: '20270102', MODTIME: '121000', MODIFIER: 'ADMIN1' }, [notice]);
    let reads = 0;
    const call = jest.fn(async (fm, params) => {
      if (fm === 'BAPI_USER_GET_DETAIL') return reads++ === 0 ? before : after;
      if (fm === 'RFC_READ_TABLE' && params.QUERY_TABLE === 'AGR_DEFINE') {
        return { FIELDS: [{ FIELDNAME: 'AGR_NAME' }, { FIELDNAME: 'PARENT_AGR' }], DATA: [{ WA: 'Z_KEEP_DIRECT|' }] };
      }
      if (fm === 'RFC_READ_TABLE') return { DATA: [] };
      return { RETURN: [] };
    });

    const result = await applyRoleChange(call, {
      mode: 'assign',
      bname: 'ALICE',
      roleName: 'Z_KEEP_DIRECT',
      validFrom: '20270201',
      validTo: '20271231',
      expectedVersion: computeRolesVersion(before),
    });
    expect(result.effectiveAction).toBe('update');
    expect(result.status).toBe('success');
  });

  test('revokes only the target direct role and leaves unrelated and indirect rows untouched', async () => {
    const before = makeDetail(EXISTING);
    const after = makeDetail([EXISTING[1]], { MODDATE: '20270102', MODTIME: '130000', MODIFIER: 'ADMIN1' });
    let reads = 0;
    const call = jest.fn(async (fm) => {
      if (fm === 'BAPI_USER_GET_DETAIL') return reads++ === 0 ? before : after;
      return { RETURN: [] };
    });

    const res = await applyRoleChange(call, {
      mode: 'revoke',
      bname: 'ALICE',
      roleName: 'Z_KEEP_DIRECT',
      expectedVersion: computeRolesVersion(before),
    });
    expect(res).toMatchObject({ success: true, effectiveAction: 'revoke', roleCount: 1, readBackVerified: true });
    expect(call).toHaveBeenCalledWith('BAPI_USER_ACTGROUPS_ASSIGN', {
      USERNAME: 'ALICE',
      ACTIVITYGROUPS: [EXISTING[1]],
    });
  });

  test('rejects 409 on stale expectedVersion without calling write BAPI', async () => {
    const call = jest.fn().mockResolvedValue(makeDetail(EXISTING));
    await expect(applyRoleChange(call, {
      mode: 'revoke',
      bname: 'ALICE',
      roleName: 'Z_KEEP_DIRECT',
      expectedVersion: 'deadbeefdeadbeefdeadbeef',
    })).rejects.toMatchObject({ status: 409, code: 'ROLES_VERSION_CONFLICT' });
    expect(call).toHaveBeenCalledTimes(1);
  });

  test('refuses editing or revoking indirect (C/X/E) roles with 409 and missing roles with 404', () => {
    expect(() => buildNextRowsForAssign(EXISTING, { name: 'Z_KEEP_COMP', description: '' }, '20270101', '20271231'))
      .toThrow(/indirectly via composite role/i);
    expect(() => buildNextRowsForRevoke(EXISTING, 'Z_KEEP_COMP'))
      .toThrow(/composite role/i);
    expect(() => buildNextRowsForRevoke(EXISTING, 'Z_NOT_THERE'))
      .toThrow(/not directly assigned/i);
    try {
      buildNextRowsForRevoke(EXISTING, 'Z_NOT_THERE');
    } catch (e) {
      expect(e.status).toBe(404);
    }
    expect(() => buildNextRowsForRevoke([{ AGR_NAME: 'Z_HR', ORG_FLAG: 'X' }], 'Z_HR'))
      .toThrow(/HR organization management/i);
    expect(() => buildNextRowsForRevoke([{ AGR_NAME: 'Z_EP', ORG_FLAG: 'E' }], 'Z_EP'))
      .toThrow(/Enterprise Portal/i);
  });

  test('rolls back on BAPI RETURN E/A and on commit failure', async () => {
    const before = makeDetail(EXISTING);
    const callErr = jest.fn(async (fm) => {
      if (fm === 'BAPI_USER_GET_DETAIL') return before;
      if (fm === 'BAPI_USER_ACTGROUPS_ASSIGN') return { RETURN: [{ TYPE: 'E', ID: '01', NUMBER: '512', MESSAGE: 'No authorization' }] };
      return { RETURN: [] };
    });
    await expect(applyRoleChange(callErr, {
      mode: 'revoke',
      bname: 'ALICE',
      roleName: 'Z_KEEP_DIRECT',
      expectedVersion: computeRolesVersion(before),
    })).rejects.toMatchObject({ status: 502, sapMessage: { id: '01', number: '512' } });
    expect(callErr).toHaveBeenCalledWith('BAPI_TRANSACTION_ROLLBACK', {});
    expect(callErr).not.toHaveBeenCalledWith('BAPI_TRANSACTION_COMMIT', expect.anything());

    const callCommitFail = jest.fn(async (fm) => {
      if (fm === 'BAPI_USER_GET_DETAIL') return before;
      if (fm === 'BAPI_USER_ACTGROUPS_ASSIGN') return { RETURN: [] };
      if (fm === 'BAPI_TRANSACTION_COMMIT') return { RETURN: [{ TYPE: 'A', ID: '00', NUMBER: '001', MESSAGE: 'Commit failed' }] };
      return {};
    });
    await expect(applyRoleChange(callCommitFail, {
      mode: 'revoke',
      bname: 'ALICE',
      roleName: 'Z_KEEP_DIRECT',
      expectedVersion: computeRolesVersion(before),
    })).rejects.toMatchObject({ status: 502 });
    expect(callCommitFail).toHaveBeenCalledWith('BAPI_TRANSACTION_ROLLBACK', {});
  });

  test('surfaces 504 RFC_TIMEOUT as unknown outcome without rollback or retry, and 403 on auth refusal', async () => {
    const before = makeDetail(EXISTING);
    const callTimeout = jest.fn(async (fm) => {
      if (fm === 'BAPI_USER_GET_DETAIL') return before;
      throw Object.assign(new Error('timeout'), { status: 504, code: 'RFC_TIMEOUT', timedOut: true });
    });
    await expect(applyRoleChange(callTimeout, {
      mode: 'revoke',
      bname: 'ALICE',
      roleName: 'Z_KEEP_DIRECT',
      expectedVersion: computeRolesVersion(before),
    })).rejects.toMatchObject({ status: 504, code: 'RFC_TIMEOUT', timedOut: true });
    expect(callTimeout).not.toHaveBeenCalledWith('BAPI_TRANSACTION_ROLLBACK', expect.anything());

    const callAuth = jest.fn(async (fm) => {
      if (fm === 'BAPI_USER_GET_DETAIL') return before;
      throw Object.assign(new Error('not authorized'), { status: 403 });
    });
    await expect(applyRoleChange(callAuth, {
      mode: 'revoke',
      bname: 'ALICE',
      roleName: 'Z_KEEP_DIRECT',
      expectedVersion: computeRolesVersion(before),
    })).rejects.toMatchObject({ status: 403 });
  });

  test('fails 502 when read-back drops an unrelated role, changes unrelated dates, alters/drops indirect rows (C/X/E), or drops a duplicate/sibling indirect row', async () => {
    expect(() => verifyUnrelatedDirectRolesPreserved(
      [{ AGR_NAME: 'Z_A', FROM_DAT: '20250101', TO_DAT: '99991231', ORG_FLAG: '' }, { AGR_NAME: 'Z_B', FROM_DAT: '20250101', TO_DAT: '99991231', ORG_FLAG: '' }],
      [{ AGR_NAME: 'Z_B', FROM_DAT: '20250101', TO_DAT: '99991231', ORG_FLAG: '' }],
      'Z_NEW'
    )).toThrow(/missing or altered unrelated\/indirect roles/i);

    // Changed FROM_DAT on unrelated direct role
    expect(() => verifyUnrelatedDirectRolesPreserved(
      [{ AGR_NAME: 'Z_A', FROM_DAT: '20250101', TO_DAT: '99991231', ORG_FLAG: '' }],
      [{ AGR_NAME: 'Z_A', FROM_DAT: '20260101', TO_DAT: '99991231', ORG_FLAG: '' }],
      'Z_NEW'
    )).toThrow(/Z_A\|20250101\|99991231\|/);

    // Changed TO_DAT on unrelated direct role
    expect(() => verifyUnrelatedDirectRolesPreserved(
      [{ AGR_NAME: 'Z_A', FROM_DAT: '20250101', TO_DAT: '99991231', ORG_FLAG: '' }],
      [{ AGR_NAME: 'Z_A', FROM_DAT: '20250101', TO_DAT: '20281231', ORG_FLAG: '' }],
      'Z_NEW'
    )).toThrow(/Z_A\|20250101\|99991231\|/);

    // Missing or altered indirect roles across C, X, E
    for (const orgFlag of ['C', 'X', 'E']) {
      expect(() => verifyUnrelatedDirectRolesPreserved(
        [{ AGR_NAME: `Z_IND_${orgFlag}`, FROM_DAT: '20250101', TO_DAT: '99991231', ORG_FLAG: orgFlag }],
        [],
        'Z_NEW'
      )).toThrow(new RegExp(`Z_IND_${orgFlag}\\|20250101\\|99991231\\|${orgFlag}`));
      expect(() => verifyUnrelatedDirectRolesPreserved(
        [{ AGR_NAME: `Z_IND_${orgFlag}`, FROM_DAT: '20250101', TO_DAT: '99991231', ORG_FLAG: orgFlag }],
        [{ AGR_NAME: `Z_IND_${orgFlag}`, FROM_DAT: '20250101', TO_DAT: '20271231', ORG_FLAG: orgFlag }],
        'Z_NEW'
      )).toThrow(/missing or altered unrelated\/indirect roles/i);
    }

    // Multiset count check: 2 identical indirect rows before, only 1 after
    const dupRow = { AGR_NAME: 'Z_DUP', FROM_DAT: '20250101', TO_DAT: '99991231', ORG_FLAG: 'C' };
    expect(() => verifyUnrelatedDirectRolesPreserved([dupRow, dupRow], [dupRow], 'Z_NEW'))
      .toThrow(/Z_DUP\|20250101\|99991231\|C/);

    // Sibling indirect row with same AGR_NAME as target direct role must stay unchanged
    const siblingIndirect = { AGR_NAME: 'Z_DUAL', FROM_DAT: '20250101', TO_DAT: '99991231', ORG_FLAG: 'C' };
    const siblingDirect = { AGR_NAME: 'Z_DUAL', FROM_DAT: '20250101', TO_DAT: '99991231', ORG_FLAG: '' };
    expect(() => verifyUnrelatedDirectRolesPreserved(
      [siblingDirect, siblingIndirect],
      [{ AGR_NAME: 'Z_DUAL', FROM_DAT: '20270101', TO_DAT: '20271231', ORG_FLAG: '' }],
      'Z_DUAL'
    )).toThrow(/Z_DUAL\|20250101\|99991231\|C/);
    expect(() => verifyUnrelatedDirectRolesPreserved(
      [siblingDirect, siblingIndirect],
      [{ AGR_NAME: 'Z_DUAL', FROM_DAT: '20270101', TO_DAT: '20271231', ORG_FLAG: '' }, siblingIndirect],
      'Z_DUAL'
    )).not.toThrow();

    // Unexpected extra/duplicate unrelated direct row must fail read-back
    const keepDirect = { AGR_NAME: 'Z_KEEP', FROM_DAT: '20250101', TO_DAT: '99991231', ORG_FLAG: '' };
    expect(() => verifyUnrelatedDirectRolesPreserved(
      [keepDirect],
      [keepDirect, { AGR_NAME: 'Z_UNEXPECTED', FROM_DAT: '20250101', TO_DAT: '99991231', ORG_FLAG: '' }],
      'Z_NEW'
    )).toThrow(/unexpected unrelated direct roles: Z_UNEXPECTED\|20250101\|99991231\|/);
    expect(() => verifyUnrelatedDirectRolesPreserved(
      [keepDirect],
      [keepDirect, keepDirect],
      'Z_NEW'
    )).toThrow(/unexpected unrelated direct roles: Z_KEEP\|20250101\|99991231\|/);

    // Newly derived indirect row (ORG_FLAG=C) is tolerated for composite role assignments
    expect(() => verifyUnrelatedDirectRolesPreserved(
      [keepDirect],
      [keepDirect, { AGR_NAME: 'Z_COMP_DERIVED', FROM_DAT: '20270101', TO_DAT: '99991231', ORG_FLAG: 'C' }],
      'Z_COMP'
    )).not.toThrow();

    // Case-insensitive roleName normalization in helper functions
    expect(buildNextRowsForRevoke(EXISTING, 'z_keep_direct')).toEqual([EXISTING[1]]);
    expect(buildNextRowsForAssign(EXISTING, { name: 'z_keep_direct', description: '' }, '20270101', '20271231').action).toBe('update');

    const before = makeDetail(EXISTING);
    const callUnchanged = jest.fn(async (fm) => {
      if (fm === 'BAPI_USER_GET_DETAIL') return before;
      return { RETURN: [] };
    });
    await expect(applyRoleChange(callUnchanged, {
      mode: 'revoke',
      bname: 'ALICE',
      roleName: 'Z_KEEP_DIRECT',
      expectedVersion: computeRolesVersion(before),
    })).rejects.toMatchObject({ status: 502, code: 'ROLE_READBACK_MISMATCH' });
  });

  test('revoking a direct role preserves a sibling indirect row with the same AGR_NAME and fails 502 if read-back drops it', async () => {
    const dualRows = [
      { AGR_NAME: 'Z_DUAL', FROM_DAT: '20250101', TO_DAT: '99991231', AGR_TEXT: 'Direct Copy', ORG_FLAG: '' },
      { AGR_NAME: 'Z_DUAL', FROM_DAT: '20250101', TO_DAT: '99991231', AGR_TEXT: 'Composite Copy', ORG_FLAG: 'C' },
    ];
    const before = makeDetail(dualRows);
    const afterOk = makeDetail([dualRows[1]], { MODDATE: '20270102', MODTIME: '140000', MODIFIER: 'ADMIN1' });
    let reads = 0;
    const callOk = jest.fn(async (fm) => {
      if (fm === 'BAPI_USER_GET_DETAIL') return reads++ === 0 ? before : afterOk;
      return { RETURN: [] };
    });
    const okRes = await applyRoleChange(callOk, {
      mode: 'revoke',
      bname: 'ALICE',
      roleName: 'Z_DUAL',
      expectedVersion: computeRolesVersion(before),
    });
    expect(okRes).toMatchObject({ success: true, effectiveAction: 'revoke', roleCount: 1 });
    expect(callOk).toHaveBeenCalledWith('BAPI_USER_ACTGROUPS_ASSIGN', {
      USERNAME: 'ALICE',
      ACTIVITYGROUPS: [dualRows[1]],
    });

    const afterDropped = makeDetail([], { MODDATE: '20270102', MODTIME: '140000', MODIFIER: 'ADMIN1' });
    let readsBad = 0;
    const callBad = jest.fn(async (fm) => {
      if (fm === 'BAPI_USER_GET_DETAIL') return readsBad++ === 0 ? before : afterDropped;
      return { RETURN: [] };
    });
    await expect(applyRoleChange(callBad, {
      mode: 'revoke',
      bname: 'ALICE',
      roleName: 'Z_DUAL',
      expectedVersion: computeRolesVersion(before),
    })).rejects.toMatchObject({ status: 502, code: 'ROLE_READBACK_MISMATCH' });
  });

  test('covers read-detail errors (timeout, 403, 404, empty SUID01/313, 502) and generic write BAPI failure plus assign read-back mismatch', async () => {
    const base = { mode: 'revoke', bname: 'ALICE', roleName: 'Z_KEEP_DIRECT', expectedVersion: '0'.repeat(24) };
    await expect(applyRoleChange(jest.fn().mockRejectedValue(Object.assign(new Error('t'), { status: 504, code: 'RFC_TIMEOUT' })), base))
      .rejects.toMatchObject({ status: 504 });
    await expect(applyRoleChange(jest.fn().mockRejectedValue(Object.assign(new Error('a'), { status: 403 })), base))
      .rejects.toMatchObject({ status: 403 });
    await expect(applyRoleChange(jest.fn().mockRejectedValue(new Error('net')), base))
      .rejects.toMatchObject({ status: 502 });
    await expect(applyRoleChange(jest.fn().mockResolvedValue({ RETURN: [{ TYPE: 'E', ID: '01', NUMBER: '121', MESSAGE: 'does not exist' }] }), base))
      .rejects.toMatchObject({ status: 404 });
    await expect(applyRoleChange(jest.fn().mockResolvedValue({ RETURN: [{ TYPE: 'E', ID: 'SUID01', NUMBER: '313', MESSAGE: 'No global ID' }] }), base))
      .rejects.toMatchObject({ status: 502 });

    const before = makeDetail(EXISTING);
    const callWrite502 = jest.fn(async (fm) => {
      if (fm === 'BAPI_USER_GET_DETAIL') return before;
      throw new Error('RFC dropped');
    });
    await expect(applyRoleChange(callWrite502, {
      mode: 'revoke',
      bname: 'ALICE',
      roleName: 'Z_KEEP_DIRECT',
      expectedVersion: computeRolesVersion(before),
    })).rejects.toMatchObject({ status: 502 });

    const callAssignMismatch = jest.fn(async (fm, params) => {
      if (fm === 'BAPI_USER_GET_DETAIL') return before;
      if (fm === 'RFC_READ_TABLE' && params.QUERY_TABLE === 'AGR_DEFINE') {
        return { FIELDS: [{ FIELDNAME: 'AGR_NAME' }, { FIELDNAME: 'PARENT_AGR' }], DATA: [{ WA: 'Z_NEW|' }] };
      }
      if (fm === 'RFC_READ_TABLE') return { DATA: [] };
      return { RETURN: [] };
    });
    await expect(applyRoleChange(callAssignMismatch, {
      mode: 'assign',
      bname: 'ALICE',
      roleName: 'Z_NEW',
      validFrom: '20270101',
      validTo: '20271231',
      expectedVersion: computeRolesVersion(before),
    })).rejects.toMatchObject({ status: 502, code: 'ROLE_READBACK_MISMATCH' });
  });
});
