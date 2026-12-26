'use strict';

const cds = require('@sap/cds');
const AuthorizationServiceHandler = require('../../../../srv/authorization-service');
const { upsertRole, grantRoleRight, revokeRoleRight, getRoleMatrix } = require('../../../../srv/authorization/role-rights/roleManagement');
const { upsertRight, linkRightResource, unlinkRightResource, validateCurrentPolicy } = require('../../../../srv/authorization/role-rights/rightsManagement');
const { assignUserRole, revokeUserRole, getPrincipalAssignments, USER_ROLE_NOT_ENFORCED_NOTICE } = require('../../../../srv/authorization/role-rights/assignmentManagement');
const { setRoleScope, removeRoleScope, setUserScope, removeUserScope } = require('../../../../srv/authorization/role-rights/scopeManagement');
const { approveChangeRequest, rejectChangeRequest } = require('../../../../srv/authorization/role-rights/changeApproval');
const { upsertHybridRecord } = require('../../../../srv/authorization/role-rights/hybridLifecycle');

function makeReq(overrides = {}) {
  const reject = jest.fn((status, message) => {
    const err = new Error(message);
    err.statusCode = status;
    err.status = status;
    throw err;
  });
  const roles = overrides.roles || ['SecurityAdmin'];
  const id = overrides.id || 'SECADMIN1';
  const attr = overrides.attr !== undefined ? overrides.attr : { user_uuid: 'uuid-secadmin-1' };
  const extra = { ...overrides };
  delete extra.roles;
  delete extra.id;
  delete extra.attr;
  return {
    user: new cds.User({ id, roles, attr }),
    reject,
    ...extra
  };
}

function makeDeps(runImpl) {
  return {
    db: { run: jest.fn(runImpl) },
    cache: { bumpVersion: jest.fn(), invalidatePrincipal: jest.fn() },
    audit: jest.fn().mockResolvedValue({ persisted: true })
  };
}

describe('srv/authorization/role-rights unit handlers', () => {
  test('assignment upsert refuses an already-ambiguous active assignment set', async () => {
    const db = { run: jest.fn().mockResolvedValue([
      { id: 'assignment-1' },
      { id: 'assignment-2' }
    ]) };

    await expect(upsertHybridRecord({
      db,
      entityName: 'saps4hana.authorization.UserRole',
      identityWhere: { principalId: 'SYNTHETIC_USER', role_code: 'Viewer' },
      data: { source: 'MANUAL' },
      actor: 'SYNTHETIC_ADMIN'
    })).rejects.toMatchObject({ statusCode: 409, code: 'DUPLICATE_ACTIVE_ASSIGNMENT' });
    expect(db.run).toHaveBeenCalledTimes(1);
  });

  test('roleManagement rejects invalid input, missing targets, and forbidden read-only execute grants', async () => {
    const req = makeReq();
    const deps = makeDeps(async () => null);

    await expect(upsertRole(req, {}, deps)).rejects.toThrow('code is required');
    await expect(upsertRole(req, { code: '1BadRole!' }, deps)).rejects.toThrow("Invalid role code '1BadRole!'");

    await expect(grantRoleRight(req, { roleCode: 'Missing', rightCode: 'PurchaseOrderService' }, deps))
      .rejects.toThrow("Role 'Missing' not found");

    const depsMissingRight = makeDeps(async (q) => (q.SELECT.from.ref[0].endsWith('.Role') ? { code: 'Viewer' } : null));
    await expect(grantRoleRight(req, { roleCode: 'Viewer', rightCode: 'NoRight' }, depsMissingRight))
      .rejects.toThrow("Right 'NoRight' not found");

    const depsViewerExec = makeDeps(async (q) => {
      const entity = q.SELECT.from.ref[0];
      if (entity.endsWith('.Role') && q.SELECT.where) return { code: 'Viewer' };
      if (entity.endsWith('.Role')) return [{ code: 'Viewer' }];
      if (entity.endsWith('.Right')) return { code: 'mmCreatePurchaseOrder', operation: 'execute', moduleCode: 'mm' };
      return null;
    });
    await expect(grantRoleRight(req, { roleCode: 'Viewer', rightCode: 'mmCreatePurchaseOrder' }, depsViewerExec))
      .rejects.toThrow(/Read-only role 'Viewer'/);

    expect(await revokeRoleRight(req, { roleCode: 'Viewer', rightCode: 'None' }, deps)).toEqual({ deleted: false });
  });

  test('roleManagement updates/creates roles and builds sorted matrix', async () => {
    const req = makeReq();
    const deps = makeDeps(async (q) => {
      if (q.SELECT) {
        const entity = q.SELECT.from.ref[0];
        if (entity.endsWith('.Role') && q.SELECT.where) return { code: 'CustomRole', description: 'Updated' };
        if (entity.endsWith('.Role')) return [{ code: 'Viewer', description: 'Read' }];
        if (entity.endsWith('.RoleRight')) return [{ roleCode: 'Viewer', rightCode: 'PurchaseOrderService' }];
        if (entity.endsWith('.RoleScope')) return [{ roleCode: 'Viewer', dimension: 'PLANT', code: '1120' }];
      }
      return 1;
    });

    const role = await upsertRole(req, { code: 'CustomRole', description: 'Updated' }, deps);
    expect(role).toMatchObject({
      code: 'CustomRole',
      description: 'Updated',
      pendingApproval: false,
      approvalStatus: 'APPLIED'
    });
    expect(deps.cache.bumpVersion).toHaveBeenCalledTimes(1);
    expect(deps.audit).toHaveBeenCalledTimes(1);

    const matrix = await getRoleMatrix(deps);
    expect(matrix).toEqual([
      {
        roleCode: 'Viewer',
        description: 'Read',
        rights: ['PurchaseOrderService'],
        scopes: [{ dimension: 'PLANT', code: '1120' }]
      }
    ]);
  });

  test('rightsManagement validates operations, modules, links, and policy snapshots', async () => {
    const req = makeReq();
    const deps = makeDeps(async () => null);

    await expect(upsertRight(req, { code: 'r1', operation: 'delete', moduleCode: 'mm' }, deps))
      .rejects.toThrow("Unsupported operation 'delete'");
    await expect(upsertRight(req, { code: 'r1', operation: 'read', moduleCode: 'unknown' }, deps))
      .rejects.toThrow("Module 'unknown' not found");

    await expect(linkRightResource(req, { rightCode: 'r1', resourceCode: 'res1' }, deps))
      .rejects.toThrow("Right 'r1' not found");

    const depsNoRes = makeDeps(async (q) => (q.SELECT.from.ref[0].endsWith('.Right') ? { code: 'r1' } : null));
    await expect(linkRightResource(req, { rightCode: 'r1', resourceCode: 'res1' }, depsNoRes))
      .rejects.toThrow("Resource 'res1' not found");

    expect(await unlinkRightResource(req, { rightCode: 'r1', resourceCode: 'res1' }, deps)).toEqual({ deleted: false });

    const snapDeps = makeDeps(async (q) => {
      const entity = q.SELECT.from.ref[0];
      if (entity.endsWith('.Role')) return [{ code: 'Viewer' }];
      if (entity.endsWith('.Right')) return [{ code: 'r1', operation: 'execute', moduleCode: 'mm' }];
      if (entity.endsWith('.RoleRight')) return [{ roleCode: 'Viewer', rightCode: 'r1' }];
      return [];
    });
    const validation = await validateCurrentPolicy(snapDeps);
    expect(validation.valid).toBe(false);
    expect(validation.errors[0]).toMatch(/Read-only role 'Viewer'/);
  });

  test('assignmentManagement and scopeManagement enforce principal/scope checks and invalidate principal cache', async () => {
    const req = makeReq();
    const deps = makeDeps(async (q) => {
      if (q.SELECT && q.SELECT.from.ref[0].endsWith('.Role')) return { code: 'WarehouseClerk' };
      return null;
    });

    await expect(assignUserRole(req, { principalId: '*', roleCode: 'Viewer' }, deps))
      .rejects.toThrow("principalId '*' is forbidden");
    await expect(revokeUserRole(req, { principalId: 'anonymous', roleCode: 'Viewer' }, deps))
      .rejects.toThrow("principalId 'anonymous' is forbidden");
    await expect(getPrincipalAssignments(req, { principalId: '*' }, deps))
      .rejects.toThrow("principalId '*' is forbidden");

    const missingRoleDeps = makeDeps(async () => null);
    await expect(assignUserRole(req, { principalId: 'uuid-1', roleCode: 'Missing' }, missingRoleDeps))
      .rejects.toThrow("Role 'Missing' not found");

    expect(await revokeUserRole(req, { principalId: 'uuid-1', roleCode: 'Viewer' }, deps)).toEqual({
      deleted: false,
      enforced: false,
      message: USER_ROLE_NOT_ENFORCED_NOTICE
    });

    await expect(setRoleScope(req, { roleCode: 'WarehouseClerk', dimension: 'PLANT', code: 'BADPLANT' }, deps))
      .rejects.toThrow(/Invalid PLANT scope code/);
    await expect(setRoleScope(req, { roleCode: 'Missing', dimension: 'PLANT', code: '1120' }, missingRoleDeps))
      .rejects.toThrow("Role 'Missing' not found");
    await expect(setUserScope(req, { principalId: '*', dimension: 'PLANT', code: '1120' }, deps))
      .rejects.toThrow("principalId '*' is forbidden");
    await expect(setUserScope(req, { principalId: 'uuid-1', dimension: 'WAREHOUSE', code: 'BAD99' }, deps))
      .rejects.toThrow(/Invalid WAREHOUSE scope code/);

    expect(await removeRoleScope(req, { roleCode: 'WarehouseClerk', dimension: 'PLANT', code: '1120' }, deps))
      .toEqual({ deleted: false });
    expect(await removeUserScope(req, { principalId: 'uuid-1', dimension: 'WAREHOUSE', code: 'W01' }, deps))
      .toEqual({ deleted: false });
  });

  test('AuthorizationServiceHandler stages setPolicyMode for 4-eyes approval and applies on distinct approver', async () => {
    const handler = new AuthorizationServiceHandler();
    const store = { reqRow: null, policy: null };
    const deps = makeDeps(async (q) => {
      if (q.INSERT && q.INSERT.into.ref[0].endsWith('.AuthorizationChangeRequest')) {
        store.reqRow = q.INSERT.entries[0];
        return 1;
      }
      if (q.SELECT && q.SELECT.from.ref[0].endsWith('.AuthorizationChangeRequest')) {
        return store.reqRow;
      }
      if (q.UPDATE && q.UPDATE.entity.ref[0].endsWith('.AuthorizationChangeRequest')) {
        Object.assign(store.reqRow, q.UPDATE.data);
        return 1;
      }
      if (q.INSERT && q.INSERT.into.ref[0].endsWith('.AuthorizationPolicy')) {
        store.policy = q.INSERT.entries[0];
        return 1;
      }
      if (q.UPDATE && q.UPDATE.entity.ref[0].endsWith('.AuthorizationPolicy')) {
        store.policy = { code: 'default', ...q.UPDATE.data };
        return 1;
      }
      if (q.SELECT && q.SELECT.from.ref[0].endsWith('.AuthorizationPolicy')) {
        return store.policy;
      }
      return [];
    });
    const requesterReq = makeReq({ id: 'SECADMIN1', roles: ['SecurityAdmin'], attr: { user_uuid: 'uuid-secadmin-1' } });
    const approverReq = makeReq({ id: 'SECADMIN2', roles: ['SecurityAdmin'], attr: { user_uuid: 'uuid-secadmin-2' } });

    await expect(handler._setPolicyMode(requesterReq, { code: 'default', mode: 'invalid' }, deps))
      .rejects.toThrow("Unsupported policy mode 'invalid'");
    await expect(handler._setPolicyMode(
      requesterReq,
      { code: '__INTERNAL_AUTHZ_CACHE_VERSION__', mode: 'enforce' },
      deps
    )).rejects.toThrow(/reserved for internal cache coordination/);

    const staged = await handler._setPolicyMode(
      requesterReq,
      { code: 'default', mode: 'shadow', version: '2.0.0', description: 'Shadow mode', active: true },
      deps
    );
    expect(staged).toMatchObject({
      code: 'default',
      mode: 'shadow',
      pendingApproval: true,
      approvalStatus: 'PENDING_APPROVAL'
    });
    expect(deps.cache.bumpVersion).not.toHaveBeenCalled();

    // Same SecurityAdmin cannot self-approve
    await expect(approveChangeRequest(requesterReq, { requestId: staged.approvalRequestId }, deps))
      .rejects.toMatchObject({ statusCode: 403 });

    const approved = await approveChangeRequest(approverReq, { requestId: staged.approvalRequestId, reason: 'Peer review' }, deps);
    expect(approved.status).toBe('APPROVED');
    expect(store.policy).toMatchObject({ code: 'default', mode: 'shadow', version: '2.0.0', active: true });
    expect(deps.cache.bumpVersion).toHaveBeenCalledTimes(1);
    expect(deps.audit).toHaveBeenCalled();

    const noCacheDeps = { db: { run: jest.fn(async (q) => (q.SELECT ? null : 1)) } };
    await expect(upsertRole(requesterReq, { code: 'NoCacheRole', description: 123 }, noCacheDeps)).resolves.toMatchObject({
      pendingApproval: false,
      approvalStatus: 'APPLIED'
    });
    await upsertRight(requesterReq, { code: 'ncRight', operation: 'read', moduleCode: 'mm', description: 123 }, {
      db: { run: jest.fn(async (q) => (q.SELECT && q.SELECT.from.ref[0].endsWith('.Module') ? { code: 'mm' } : null)) }
    });
    await revokeRoleRight(requesterReq, { roleCode: 'R1', rightCode: 'R2' }, {
      db: {
        run: jest.fn(async (q) => {
          const entity = q.SELECT && q.SELECT.from.ref[0];
          if (entity && entity.endsWith('.RoleRight') && q.SELECT.where && q.SELECT.where.right_code) return { role_code: 'R1' };
          return q.SELECT ? [] : 1;
        })
      }
    });
    await unlinkRightResource(requesterReq, { rightCode: 'R1', resourceCode: 'Res1' }, {
      db: {
        run: jest.fn(async (q) => {
          const entity = q.SELECT && q.SELECT.from.ref[0];
          if (entity && entity.endsWith('.RightResource')) return { right_code: 'R1' };
          return q.SELECT ? null : 1;
        })
      }
    });
    await revokeUserRole(requesterReq, { principalId: 'uuid-1', roleCode: 'Viewer' }, {
      db: {
        run: jest.fn(async (q) => {
          const entity = q.SELECT && q.SELECT.from.ref[0];
          if (entity && entity.endsWith('.UserRole') && !q.SELECT.where.role_code) return [];
          return q.SELECT ? { principalId: 'uuid-1' } : 1;
        })
      }
    });
    await removeRoleScope(requesterReq, { roleCode: 'WarehouseClerk', dimension: 'PLANT', code: '1120' }, {
      db: {
        run: jest.fn(async (q) => {
          const entity = q.SELECT && q.SELECT.from.ref[0];
          if (entity && entity.endsWith('.RoleRight')) return [];
          return q.SELECT ? { role_code: 'WarehouseClerk' } : 1;
        })
      }
    });
    await removeUserScope(requesterReq, { principalId: 'uuid-1', dimension: 'WAREHOUSE', code: 'W01' }, {
      db: {
        run: jest.fn(async (q) => {
          const entity = q.SELECT && q.SELECT.from.ref[0];
          if (entity && entity.endsWith('.UserRole')) return [];
          return q.SELECT ? { principalId: 'uuid-1' } : 1;
        })
      }
    });
    await expect(
      rejectChangeRequest(approverReq, { requestId: 'missing-req' }, { db: { run: jest.fn(async () => null) } })
    ).rejects.toMatchObject({ statusCode: 404 });
    await expect(getRoleMatrix({
      db: {
        run: jest.fn(async (q) => (q.SELECT.from.ref[0].endsWith('.Role') ? [{ code: 'EmptyRole' }] : []))
      }
    })).resolves.toEqual([{ roleCode: 'EmptyRole', description: '', rights: [], scopes: [] }]);
  });

  test('assignmentManagement enforces hybrid metadata validation and non-destructive revocation updates', async () => {
    const req = makeReq();
    const deps = makeDeps(async (q) => {
      if (q.SELECT && q.SELECT.from.ref[0].endsWith('.Role')) return { code: 'SalesManager' };
      return null;
    });

    await expect(
      assignUserRole(req, { principalId: 'uuid-1', roleCode: 'SalesManager', source: 'SAP_SYNC' }, deps)
    ).rejects.toThrow(/sapSystemId/);

    await expect(
      assignUserRole(
        req,
        {
          principalId: 'uuid-1',
          roleCode: 'SalesManager',
          validFrom: '2026-10-01T00:00:00Z',
          validTo: '2026-09-01T00:00:00Z'
        },
        deps
      )
    ).rejects.toThrow(/validTo cannot be earlier than validFrom/);

    await expect(
      revokeUserRole(req, { principalId: 'uuid-1', roleCode: 'SalesManager', sapSystemId: 'DS4' }, deps)
    ).rejects.toThrow(/source=SAP_SYNC is required/);

    const queries = [];
    const revokeDeps = makeDeps(async (q) => {
      queries.push(q);
      if (q.SELECT && q.SELECT.from.ref[0].endsWith('.RoleRight')) return [];
      if (q.SELECT && q.SELECT.from.ref[0].endsWith('.UserRole')) return [{ id: 'assign-1', status: 'ACTIVE' }];
      return 1;
    });
    const res = await revokeUserRole(
      req,
      { principalId: 'uuid-1', roleCode: 'SalesManager', source: 'SAP_SYNC', sapSystemId: 'DS4', sapClient: '220', reason: 'Offboarded' },
      revokeDeps
    );
    expect(res).toMatchObject({ deleted: true, pendingApproval: false, approvalStatus: 'APPLIED' });
    expect(queries.some((q) => q.UPDATE)).toBe(true);
    expect(queries.some((q) => q.DELETE)).toBe(false);
  });
});
