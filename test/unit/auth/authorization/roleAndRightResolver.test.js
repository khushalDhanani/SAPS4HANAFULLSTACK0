'use strict';

const { PRINCIPAL_STATUS } = require('../../../../srv/auth/authorization/identityResolver');
const { extractRuntimeRoles, resolveRoles } = require('../../../../srv/auth/authorization/roleResolver');
const {
  OPERATIONS,
  normalizeOperation,
  resolveStaticRequirement,
  resolveRightsForRoles,
  evaluateRightAccess
} = require('../../../../srv/auth/authorization/rightResolver');

describe('srv/auth/authorization/roleResolver', () => {
  test('extracts normalized runtime roles from user.roles and user.is()', () => {
    expect(extractRuntimeRoles(null)).toEqual([]);
    expect(extractRuntimeRoles({ _is_anonymous: true, roles: ['Admin'] })).toEqual([]);

    const fromArray = extractRuntimeRoles({
      roles: [' Viewer ', 'PurchasingManager', 'Viewer', '', 123],
      is: (role) => role === 'Admin'
    });
    expect(fromArray).toEqual(['Admin', 'PurchasingManager', 'Viewer']);

    const fromMap = extractRuntimeRoles(
      { roles: { Viewer: true, SalesManager: false, CustomRole: true } },
      ['CustomRole']
    );
    expect(fromMap).toEqual(['CustomRole', 'Viewer']);
  });

  test('keeps DB roles strictly separate when principal is unresolved or UserRole is empty', async () => {
    const readUserRoles = jest.fn().mockResolvedValue(['PurchasingManager', 'Viewer']);
    const req = { user: { id: 'KHUSHAL', roles: ['Viewer'] } };

    const unresolved = await resolveRoles({
      req,
      identity: { principalStatus: PRINCIPAL_STATUS.UNRESOLVED_CANONICAL_PRINCIPAL, principalId: null },
      readUserRoles,
      source: 'database'
    });
    expect(readUserRoles).not.toHaveBeenCalled();
    expect(unresolved).toEqual({
      runtimeRoles: ['Viewer'],
      dbRoles: [],
      dbAssignmentsAvailable: false,
      effectiveRoles: [],
      roleSource: 'database'
    });

    const emptyDb = await resolveRoles({
      req,
      identity: { principalStatus: PRINCIPAL_STATUS.RESOLVED, principalId: 'uuid-1' },
      readUserRoles: jest.fn().mockResolvedValue([]),
      source: 'database'
    });
    expect(emptyDb.dbAssignmentsAvailable).toBe(false);
    expect(emptyDb.effectiveRoles).toEqual([]);

    const populatedDb = await resolveRoles({
      req,
      identity: { principalStatus: PRINCIPAL_STATUS.RESOLVED, principalId: 'uuid-1' },
      readUserRoles,
      source: 'database'
    });
    expect(populatedDb).toEqual({
      runtimeRoles: ['Viewer'],
      dbRoles: ['PurchasingManager', 'Viewer'],
      dbAssignmentsAvailable: true,
      effectiveRoles: ['PurchasingManager', 'Viewer'],
      roleSource: 'database'
    });
  });

  test('supports runtime and hybrid role modes explicitly', async () => {
    const req = { user: { id: 'u1', roles: ['Viewer'] } };
    const runtimeOnly = await resolveRoles({ req, identity: {}, source: 'runtime' });
    expect(runtimeOnly).toEqual({
      runtimeRoles: ['Viewer'],
      dbRoles: [],
      dbAssignmentsAvailable: false,
      effectiveRoles: ['Viewer'],
      roleSource: 'runtime'
    });

    const hybrid = await resolveRoles({
      req,
      identity: { principalStatus: PRINCIPAL_STATUS.RESOLVED, principalId: 'uuid-1' },
      readUserRoles: async () => ['SalesManager'],
      source: 'hybrid'
    });
    expect(hybrid.effectiveRoles).toEqual(['SalesManager', 'Viewer']);
  });
});

describe('srv/auth/authorization/rightResolver', () => {
  test('normalizes operations and resolves static service and action requirements', () => {
    expect(normalizeOperation('GET')).toBe(OPERATIONS.READ);
    expect(normalizeOperation('head')).toBe(OPERATIONS.READ);
    expect(normalizeOperation('POST')).toBe(OPERATIONS.EXECUTE);
    expect(normalizeOperation()).toBe(OPERATIONS.READ);

    const poRead = resolveStaticRequirement('PurchaseOrderService', 'GET');
    expect(poRead).toEqual({
      found: true,
      rightCode: 'PurchaseOrderService',
      requiredRoles: ['Admin', 'PurchasingManager', 'Viewer'],
      operation: 'read'
    });

    const poCreate = resolveStaticRequirement('PurchaseOrderService.createPurchaseOrder', 'POST');
    expect(poCreate).toEqual({
      found: true,
      rightCode: 'mmCreatePurchaseOrder',
      requiredRoles: ['Admin', 'PurchasingManager'],
      operation: 'execute'
    });

    const adminOp = resolveStaticRequirement('UserManagementService.lockUser', 'POST');
    expect(adminOp).toEqual({
      found: true,
      rightCode: 'UserManagementService.write',
      requiredRoles: ['Admin'],
      operation: 'execute'
    });

    const authRead = resolveStaticRequirement('AuthorizationService', 'GET');
    expect(authRead).toEqual({
      found: true,
      rightCode: 'AuthorizationService',
      requiredRoles: ['BusinessAdmin', 'SecurityAdmin', 'SecurityAuditor'],
      operation: 'read'
    });

    const authWrite = resolveStaticRequirement('AuthorizationService.upsertRole', 'POST');
    expect(authWrite).toEqual({
      found: true,
      rightCode: 'AuthorizationService.write',
      requiredRoles: ['SecurityAdmin'],
      operation: 'execute'
    });

    const authApprove = resolveStaticRequirement('AuthorizationService.approveChangeRequest', 'POST');
    expect(authApprove).toEqual({
      found: true,
      rightCode: 'AuthorizationService.write',
      requiredRoles: ['SecurityAdmin'],
      operation: 'execute'
    });

    const authDelegate = resolveStaticRequirement('AuthorizationService.assignUserRole', 'POST');
    expect(authDelegate).toEqual({
      found: true,
      rightCode: 'AuthorizationService.delegateWrite',
      requiredRoles: ['BusinessAdmin', 'SecurityAdmin'],
      operation: 'execute'
    });

    expect(resolveStaticRequirement('', 'read').found).toBe(false);
    expect(resolveStaticRequirement('UnknownService', 'read').found).toBe(false);
  });

  test('resolves rights per role and evaluates static and database-backed grants', async () => {
    const emptyRights = await resolveRightsForRoles([]);
    expect(emptyRights).toEqual({ rights: [], resources: [], source: 'static' });

    const pmRights = await resolveRightsForRoles(['PurchasingManager']);
    expect(pmRights.rights).toContain('PurchaseOrderService');
    expect(pmRights.rights).toContain('mmCreatePurchaseOrder');
    expect(pmRights.rights).not.toContain('sdCreateSalesOrder');

    const dbRights = await resolveRightsForRoles(['PurchasingManager'], {
      readRoleRights: async () => [
        { roleCode: 'PurchasingManager', rightCode: 'mmCreatePurchaseOrder', resourceCode: 'PurchaseOrderService.createPurchaseOrder' }
      ]
    });
    expect(dbRights).toEqual({
      rights: ['mmCreatePurchaseOrder'],
      resources: ['PurchaseOrderService.createPurchaseOrder'],
      source: 'database'
    });

    const viewerDenied = await evaluateRightAccess({
      roles: ['Viewer'],
      resource: 'PurchaseOrderService.createPurchaseOrder',
      operation: 'execute'
    });
    expect(viewerDenied.allowed).toBe(false);
    expect(viewerDenied.reason).toBe('ROLE_DENIED');

    const missingRes = await evaluateRightAccess({ roles: ['Admin'], resource: '', operation: 'read' });
    expect(missingRes.reason).toBe('MISSING_RESOURCE');

    const noDbRoles = await evaluateRightAccess({
      roles: [],
      resource: 'PurchaseOrderService',
      operation: 'read',
      readMatchingGrants: async () => []
    });
    expect(noDbRoles.reason).toBe('NO_ROLES');

    const dbGranted = await evaluateRightAccess({
      roles: ['PurchasingManager'],
      resource: 'PurchaseOrderService.createPurchaseOrder',
      operation: 'execute',
      readMatchingGrants: async () => [{
        roleCode: 'PurchasingManager',
        rightCode: 'mmCreatePurchaseOrder',
        resourceCode: 'PurchaseOrderService.createPurchaseOrder'
      }]
    });
    expect(dbGranted).toMatchObject({
      allowed: true,
      reason: 'GRANTED',
      matchedRoles: ['PurchasingManager'],
      matchedRights: ['mmCreatePurchaseOrder'],
      source: 'database'
    });
  });
});
