'use strict';

jest.mock('../../../srv/authorization/audit/authorizationAudit', () => ({
  recordAuditEvent: jest.fn().mockResolvedValue({ persisted: true, record: {} }),
}));

const { recordAuditEvent } = require('../../../srv/authorization/audit/authorizationAudit');
const {
  isRealSapDate,
  withUserRoleLock,
  handleListAvailableRoles,
  handleAssignUserRole,
  handleRevokeUserRole,
} = require('../../../srv/admin/AdminUserRoleHandler');

const VERSION = 'a1b2c3d4e5f6a1b2c3d4e5f6';

function makeService(adapterOverrides = {}) {
  const adapter = {
    listAvailableRoles: jest.fn().mockResolvedValue([]),
    assignUserRole: jest.fn().mockResolvedValue({
      success: true,
      status: 'success',
      effectiveAction: 'assign',
      message: 'Assigned',
      username: 'BOB',
      roleName: 'Z_ROLE',
      validFrom: '20270101',
      validTo: '99991231',
      rolesVersion: 'f6e5d4c3b2a1f6e5d4c3b2a1',
      roleCount: 1,
      readBackVerified: true,
      roles: [{ name: 'Z_ROLE', description: 'Role', validFrom: '20270101', validTo: '99991231', orgFlag: '' }],
      beforeRoles: [],
      afterRoles: [{ name: 'Z_ROLE' }],
      messages: [],
    }),
    revokeUserRole: jest.fn().mockResolvedValue({
      success: true,
      status: 'success',
      effectiveAction: 'revoke',
      message: 'Revoked',
      username: 'BOB',
      roleName: 'Z_ROLE',
      validFrom: '',
      validTo: '',
      rolesVersion: 'f6e5d4c3b2a1f6e5d4c3b2a1',
      roleCount: 0,
      readBackVerified: true,
      roles: [],
      beforeRoles: [{ name: 'Z_ROLE' }],
      afterRoles: [],
      messages: [],
    }),
    getConnectionUser: jest.fn().mockResolvedValue('RFC_CONN'),
    ...adapterOverrides,
  };
  return { _getAdapter: () => adapter, adapter };
}

function makeReq(data = {}, user = 'ADMIN1') {
  return {
    data,
    user: { id: user, attr: { sapUsername: user }, roles: { Admin: true } },
    _db: { run: jest.fn() },
    reject: jest.fn((statusOrObj, message) => {
      if (typeof statusOrObj === 'object') {
        return Object.assign(new Error(statusOrObj.message), { status: statusOrObj.status, code: statusOrObj.code });
      }
      return Object.assign(new Error(message), { status: statusOrObj });
    }),
  };
}

describe('Unit: AdminUserRoleHandler', () => {
  beforeEach(() => jest.clearAllMocks());

  test('isRealSapDate validates leap years and rejects impossible dates', () => {
    expect(isRealSapDate('20240229')).toBe(true);
    expect(isRealSapDate('20250229')).toBe(false);
    expect(isRealSapDate('20271301')).toBe(false);
    expect(isRealSapDate('99991231')).toBe(true);
    expect(isRealSapDate('2027-01-01')).toBe(false);
  });

  test('withUserRoleLock serializes concurrent calls for the same user without blocking other users', async () => {
    const order = [];
    let releaseFirst;
    const p1 = withUserRoleLock('BOB', async () => {
      order.push('bob-1-start');
      await new Promise((r) => { releaseFirst = r; });
      order.push('bob-1-end');
    });
    const p2 = withUserRoleLock('BOB', async () => {
      order.push('bob-2-start');
    });
    const p3 = withUserRoleLock('CAROL', async () => {
      order.push('carol-start');
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(order).toContain('bob-1-start');
    expect(order).toContain('carol-start');
    expect(order).not.toContain('bob-2-start');
    releaseFirst();
    await Promise.all([p1, p2, p3]);
    expect(order.indexOf('bob-1-end')).toBeLessThan(order.indexOf('bob-2-start'));
  });

  test('handleListAvailableRoles validates bounds and forwards valid search params', async () => {
    const svc = makeService();
    const badMax = makeReq({ maxRows: 201 });
    await handleListAvailableRoles(svc, badMax);
    expect(badMax.reject).toHaveBeenCalledWith(400, expect.any(String));

    const badType = makeReq({ roleType: 'unknown' });
    await handleListAvailableRoles(svc, badType);
    expect(badType.reject).toHaveBeenCalledWith(400, expect.any(String));

    await handleListAvailableRoles(svc, makeReq({ search: ' Z_ ', maxRows: 25, roleType: 'single' }));
    expect(svc.adapter.listAvailableRoles).toHaveBeenCalledWith({ search: 'Z_', maxRows: 25, roleType: 'single' });
  });

  test('handleAssignUserRole validates required fields, dates, reason length, and expectedVersion', async () => {
    const svc = makeService();
    const cases = [
      [{ roleName: 'Z_ROLE', expectedVersion: VERSION }, /username/i],
      [{ username: 'BOB', expectedVersion: VERSION }, /roleName/i],
      [{ username: 'BOB', roleName: 'Z BAD', expectedVersion: VERSION }, /invalid characters/i],
      [{ username: 'BOB', roleName: 'Z_ROLE', reason: 'x'.repeat(501), expectedVersion: VERSION }, /reason/i],
      [{ username: 'BOB', roleName: 'Z_ROLE' }, /expectedVersion/i],
      [{ username: 'BOB', roleName: 'Z_ROLE', validFrom: '20270230', expectedVersion: VERSION }, /validFrom/i],
      [{ username: 'BOB', roleName: 'Z_ROLE', validFrom: '20270601', validTo: '20270501', expectedVersion: VERSION }, /on or before/i],
    ];
    for (const [data, pattern] of cases) {
      const req = makeReq(data);
      await handleAssignUserRole(svc, req);
      expect(req.reject).toHaveBeenCalledWith(400, expect.stringMatching(pattern));
    }
    expect(svc.adapter.assignUserRole).not.toHaveBeenCalled();
  });

  test('refuses self-modification and active RFC connection user modification with 403 and records DENY audit', async () => {
    const svc = makeService();
    const selfReq = makeReq({ username: 'ADMIN1', roleName: 'Z_ROLE', expectedVersion: VERSION }, 'ADMIN1');
    await handleAssignUserRole(svc, selfReq);
    expect(selfReq.reject).toHaveBeenCalledWith(expect.objectContaining({ status: 403 }));
    expect(recordAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({ eventType: 'sap_pfcg_role_change', decision: 'DENY' }),
      expect.objectContaining({ bestEffort: true })
    );

    const connReq = makeReq({ username: 'RFC_CONN', roleName: 'Z_ROLE', expectedVersion: VERSION }, 'ADMIN1');
    await handleRevokeUserRole(svc, connReq);
    expect(connReq.reject).toHaveBeenCalledWith(expect.objectContaining({ status: 403 }));
    expect(svc.adapter.assignUserRole).not.toHaveBeenCalled();
    expect(svc.adapter.revokeUserRole).not.toHaveBeenCalled();
  });

  test('persists durable ALLOW audit with eventType sap_pfcg_role_change (never role_change) and fail-closed bestEffort=false', async () => {
    const svc = makeService();
    const req = makeReq({
      username: 'bob',
      roleName: 'z_role',
      validFrom: '20270101',
      validTo: '99991231',
      reason: 'Ticket 42',
      expectedVersion: VERSION,
    });
    const res = await handleAssignUserRole(svc, req);
    expect(res).toMatchObject({ success: true, username: 'BOB', roleName: 'Z_ROLE', readBackVerified: true });
    expect(recordAuditEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        channel: 'user-management',
        eventType: 'sap_pfcg_role_change',
        principalId: 'BOB',
        actor: 'ADMIN1',
        resource: 'UserManagementService.assignUserRole',
        decision: 'ALLOW',
        reason: 'Ticket 42',
      }),
      expect.objectContaining({ db: req._db, bestEffort: false })
    );
  });

  test('passes through 409 conflict and 504 timeout codes from adapter', async () => {
    const svc = makeService({
      revokeUserRole: jest.fn()
        .mockRejectedValueOnce(Object.assign(new Error('Version drifted'), { status: 409, code: 'ROLES_VERSION_CONFLICT' }))
        .mockRejectedValueOnce(Object.assign(new Error('Timed out'), { status: 504, code: 'RFC_TIMEOUT' })),
    });
    const req1 = makeReq({ username: 'BOB', roleName: 'Z_ROLE', expectedVersion: VERSION });
    await handleRevokeUserRole(svc, req1);
    expect(req1.reject).toHaveBeenCalledWith(expect.objectContaining({ status: 409, code: 'ROLES_VERSION_CONFLICT' }));

    const req2 = makeReq({ username: 'BOB', roleName: 'Z_ROLE', expectedVersion: VERSION });
    await handleRevokeUserRole(svc, req2);
    expect(req2.reject).toHaveBeenCalledWith(expect.objectContaining({ status: 504, code: 'RFC_TIMEOUT' }));
  });

  test('covers invalid username, missing audit db fail-closed, SAP message id rejection, and listAvailableRoles errors', async () => {
    const svc = makeService({
      listAvailableRoles: jest.fn()
        .mockRejectedValueOnce(Object.assign(new Error('bad search'), { status: 400 }))
        .mockRejectedValueOnce(new Error('down')),
      revokeUserRole: jest.fn()
        .mockRejectedValueOnce(Object.assign(new Error('SAP err'), { status: 502, sapMessage: { id: '01', number: '512' } }))
        .mockRejectedValueOnce(new Error('unexpected failure')),
    });

    const badUser = makeReq({ username: 'BAD USER!', roleName: 'Z_ROLE', expectedVersion: VERSION });
    await handleAssignUserRole(svc, badUser);
    expect(badUser.reject).toHaveBeenCalledWith(400, expect.stringMatching(/invalid characters/i));

    const badList400 = makeReq({ search: 'bad' });
    await handleListAvailableRoles(svc, badList400);
    expect(badList400.reject).toHaveBeenCalledWith(400, 'bad search');

    const badList502 = makeReq({ search: 'Z_' });
    await handleListAvailableRoles(svc, badList502);
    expect(badList502.reject).toHaveBeenCalled();

    const noDbReq = makeReq({ username: 'BOB', roleName: 'Z_ROLE', expectedVersion: VERSION });
    noDbReq._db = null;
    await handleAssignUserRole(svc, noDbReq);
    expect(noDbReq.reject).toHaveBeenCalledWith(500, expect.stringMatching(/Audit database unavailable.*before execution/i));
    expect(svc.adapter.assignUserRole).not.toHaveBeenCalled();

    const invalidDbReq = makeReq({ username: 'BOB', roleName: 'Z_ROLE', expectedVersion: VERSION });
    invalidDbReq._db = {};
    await handleRevokeUserRole(svc, invalidDbReq);
    expect(invalidDbReq.reject).toHaveBeenCalledWith(500, expect.stringMatching(/Audit database unavailable.*before execution/i));
    expect(svc.adapter.revokeUserRole).not.toHaveBeenCalled();

    // Fail-closed post-write guard remains active if DB drops during SAP execution
    const vanishedDbReq = makeReq({ username: 'BOB', roleName: 'Z_ROLE', expectedVersion: VERSION });
    const vanishedSvc = makeService({
      assignUserRole: jest.fn(async () => {
        vanishedDbReq._db = null;
        return {
          success: true,
          status: 'success',
          effectiveAction: 'assign',
          username: 'BOB',
          roleName: 'Z_ROLE',
          validFrom: '20270101',
          validTo: '99991231',
          rolesVersion: VERSION,
          roleCount: 1,
          readBackVerified: true,
          roles: [],
          beforeRoles: [],
          afterRoles: [],
          messages: [],
        };
      }),
    });
    await handleAssignUserRole(vanishedSvc, vanishedDbReq);
    expect(vanishedDbReq.reject).toHaveBeenCalledWith(500, expect.stringMatching(/Audit database unavailable after SAP role change/i));
    expect(vanishedSvc.adapter.assignUserRole).toHaveBeenCalledTimes(1);

    const sapErrReq = makeReq({ username: 'BOB', roleName: 'Z_ROLE', expectedVersion: VERSION });
    await handleRevokeUserRole(svc, sapErrReq);
    expect(sapErrReq.reject).toHaveBeenCalledWith(expect.objectContaining({ status: 502, code: '01/512' }));

    const genericReq = makeReq({ username: 'BOB', roleName: 'Z_ROLE', expectedVersion: VERSION });
    await handleRevokeUserRole(svc, genericReq);
    expect(genericReq.reject).toHaveBeenCalled();
  });
});
