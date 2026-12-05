'use strict';

const AuthorizationServiceHandler = require('../../../../srv/authorization-service');
const { upsertRole, grantRoleRight, revokeRoleRight, getRoleMatrix } = require('../../../../srv/authorization/role-rights/roleManagement');
const { upsertRight, linkRightResource, unlinkRightResource, validateCurrentPolicy } = require('../../../../srv/authorization/role-rights/rightsManagement');
const { assignUserRole, revokeUserRole, getPrincipalAssignments } = require('../../../../srv/authorization/role-rights/assignmentManagement');
const { setRoleScope, removeRoleScope, setUserScope, removeUserScope } = require('../../../../srv/authorization/role-rights/scopeManagement');

function makeReq(overrides = {}) {
  const reject = jest.fn((status, message) => {
    const err = new Error(message);
    err.statusCode = status;
    throw err;
  });
  return {
    user: { id: 'ADMIN1', roles: ['Admin'], attr: { user_uuid: 'uuid-admin-1' } },
    reject,
    ...overrides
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
        if (entity.endsWith('.RoleRight')) return [{ roleCode: 'Viewer', rightCode: 'AIService' }];
        if (entity.endsWith('.RoleScope')) return [{ roleCode: 'Viewer', dimension: 'PLANT', code: '1120' }];
      }
      return 1;
    });

    const role = await upsertRole(req, { code: 'CustomRole', description: 'Updated' }, deps);
    expect(role).toEqual({ code: 'CustomRole', description: 'Updated' });
    expect(deps.cache.bumpVersion).toHaveBeenCalledTimes(1);
    expect(deps.audit).toHaveBeenCalledTimes(1);

    const matrix = await getRoleMatrix(deps);
    expect(matrix).toEqual([
      {
        roleCode: 'Viewer',
        description: 'Read',
        rights: ['AIService'],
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

    expect(await revokeUserRole(req, { principalId: 'uuid-1', roleCode: 'Viewer' }, deps)).toEqual({ deleted: false });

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

  test('AuthorizationServiceHandler validates setPolicyMode and persists updates', async () => {
    const handler = new AuthorizationServiceHandler();
    const deps = makeDeps(async (q) => (q.SELECT ? { code: 'default', mode: 'shadow' } : 1));
    const req = makeReq();

    await expect(handler._setPolicyMode(req, { code: 'default', mode: 'invalid' }, deps))
      .rejects.toThrow("Unsupported policy mode 'invalid'");

    const saved = await handler._setPolicyMode(
      req,
      { code: 'default', mode: 'shadow', version: '2.0.0', description: 'Shadow mode', active: true },
      deps
    );
    expect(saved).toEqual({ code: 'default', mode: 'shadow' });
    expect(deps.cache.bumpVersion).toHaveBeenCalledTimes(1);
    expect(deps.audit).toHaveBeenCalledTimes(1);

    const noCacheHandler = new AuthorizationServiceHandler();
    const noCacheDeps = { db: { run: jest.fn(async (q) => (q.SELECT ? null : 1)) } };
    await noCacheHandler._setPolicyMode(req, { code: 'p2', mode: 'legacy' }, noCacheDeps);

    await expect(upsertRole(req, { code: 'NoCacheRole', description: 123 }, noCacheDeps)).resolves.toBeNull();
    await upsertRight(req, { code: 'ncRight', operation: 'read', moduleCode: 'mm', description: 123 }, {
      db: { run: jest.fn(async (q) => (q.SELECT && q.SELECT.from.ref[0].endsWith('.Module') ? { code: 'mm' } : null)) }
    });
    await revokeRoleRight(req, { roleCode: 'R1', rightCode: 'R2' }, {
      db: { run: jest.fn(async (q) => (q.SELECT ? { role_code: 'R1' } : 1)) }
    });
    await unlinkRightResource(req, { rightCode: 'R1', resourceCode: 'Res1' }, {
      db: { run: jest.fn(async (q) => (q.SELECT ? { right_code: 'R1' } : 1)) }
    });
    await revokeUserRole(req, { principalId: 'uuid-1', roleCode: 'Viewer' }, {
      db: { run: jest.fn(async (q) => (q.SELECT ? { principalId: 'uuid-1' } : 1)) }
    });
    await removeRoleScope(req, { roleCode: 'WarehouseClerk', dimension: 'PLANT', code: '1120' }, {
      db: { run: jest.fn(async (q) => (q.SELECT ? { role_code: 'WarehouseClerk' } : 1)) }
    });
    await removeUserScope(req, { principalId: 'uuid-1', dimension: 'WAREHOUSE', code: 'W01' }, {
      db: { run: jest.fn(async (q) => (q.SELECT ? { principalId: 'uuid-1' } : 1)) }
    });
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
      if (q.SELECT) return [{ id: 'assign-1', status: 'ACTIVE' }];
      return 1;
    });
    const res = await revokeUserRole(
      req,
      { principalId: 'uuid-1', roleCode: 'SalesManager', source: 'SAP_SYNC', sapSystemId: 'DS4', sapClient: '220', reason: 'Offboarded' },
      revokeDeps
    );
    expect(res).toEqual({ deleted: true });
    expect(queries.some((q) => q.UPDATE)).toBe(true);
    expect(queries.some((q) => q.DELETE)).toBe(false);
  });
});
