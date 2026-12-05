'use strict';

const {
  DIMENSIONS,
  resolveRuntimeScope,
  resolveDbScope,
  evaluateScopeAccess
} = require('../../../../srv/auth/authorization/scopeResolver');
const {
  validateRoleCode,
  validatePrincipalId,
  validateScopeEntry,
  validateRoleRightAssignment,
  validatePolicySnapshot
} = require('../../../../srv/auth/authorization/policyValidator');

describe('srv/auth/authorization/scopeResolver', () => {
  test('delegates runtime scope to srv/auth/scope.js without failing on missing attributes', () => {
    const adminUser = { is: (r) => r === 'Admin', attr: { Plant: ['1120'] } };
    expect(resolveRuntimeScope(adminUser)).toEqual({
      plants: ['*'],
      plantsUnrestricted: true,
      warehouses: ['*'],
      warehousesUnrestricted: true,
      source: 'runtime'
    });

    const plantUser = { is: () => false, attr: { Plant: [' 1120 '], WarehouseNumber: ['w01'] } };
    expect(resolveRuntimeScope(plantUser)).toEqual({
      plants: ['1120'],
      plantsUnrestricted: false,
      warehouses: ['W01'],
      warehousesUnrestricted: false,
      source: 'runtime'
    });

    expect(resolveRuntimeScope(null)).toEqual({
      plants: [],
      plantsUnrestricted: false,
      warehouses: [],
      warehousesUnrestricted: false,
      source: 'runtime'
    });
  });

  test('resolves DB role/user scopes and collapses wildcards cleanly', async () => {
    const adminDb = await resolveDbScope({ roles: ['Admin'], principalId: 'uuid-1' });
    expect(adminDb.plantsUnrestricted).toBe(true);
    expect(adminDb.warehousesUnrestricted).toBe(true);
    expect(evaluateScopeAccess(adminDb, { dimension: DIMENSIONS.WAREHOUSE, value: 'W01' })).toEqual({
      allowed: true,
      reason: 'UNRESTRICTED_WAREHOUSE'
    });
    expect(evaluateScopeAccess(adminDb, { dimension: DIMENSIONS.PLANT, value: '1120' })).toEqual({
      allowed: true,
      reason: 'UNRESTRICTED_PLANT'
    });

    const clerkDb = await resolveDbScope({
      roles: ['WarehouseClerk'],
      principalId: 'uuid-2',
      readRoleScopes: async () => [
        { dimension: 'PLANT', code: '1120' },
        { dimension: 'WAREHOUSE', code: 'w01' }
      ],
      readUserScopes: async () => [
        { dimension: 'PLANT', code: '*' },
        { dimension: 'WAREHOUSE', code: 'W12' }
      ]
    });
    expect(clerkDb).toEqual({
      plants: ['*'],
      plantsUnrestricted: true,
      warehouses: ['W01', 'W12'],
      warehousesUnrestricted: false,
      source: 'database'
    });
  });

  test('evaluates scope access fail-closed across valid, missing, and unknown inputs', () => {
    const scoped = { plants: ['1120'], plantsUnrestricted: false, warehouses: ['W01'], warehousesUnrestricted: false };

    expect(evaluateScopeAccess(scoped, { dimension: DIMENSIONS.PLANT, value: '1120' })).toEqual({
      allowed: true,
      reason: 'PLANT_ALLOWED'
    });
    expect(evaluateScopeAccess(scoped, { dimension: DIMENSIONS.PLANT, value: '1130' })).toEqual({
      allowed: false,
      reason: 'PLANT_OUT_OF_SCOPE'
    });
    expect(evaluateScopeAccess(scoped, { dimension: DIMENSIONS.WAREHOUSE, value: 'w01' })).toEqual({
      allowed: true,
      reason: 'WAREHOUSE_ALLOWED'
    });
    expect(evaluateScopeAccess(scoped, { dimension: DIMENSIONS.WAREHOUSE, value: 'W99' })).toEqual({
      allowed: false,
      reason: 'WAREHOUSE_OUT_OF_SCOPE'
    });
    expect(evaluateScopeAccess(scoped, { dimension: DIMENSIONS.PLANT, value: '' })).toEqual({
      allowed: false,
      reason: 'MISSING_PLANT_VALUE'
    });
    expect(evaluateScopeAccess(scoped, null).reason).toBe('INVALID_SCOPE_REQUEST');
    expect(evaluateScopeAccess(scoped, { dimension: 'COMPANY', value: '1000' }).reason).toBe(
      'UNKNOWN_SCOPE_DIMENSION:COMPANY'
    );
  });
});

describe('srv/auth/authorization/policyValidator', () => {
  test('validates roles, principals, scopes, and module/read-only role boundaries', () => {
    expect(validateRoleCode('SecurityAdmin').valid).toBe(true);
    expect(validateRoleCode('BogusRole').valid).toBe(false);
    expect(validateRoleCode('').valid).toBe(false);

    expect(validatePrincipalId('uuid-1234').valid).toBe(true);
    expect(validatePrincipalId('*').valid).toBe(false);
    expect(validatePrincipalId('anonymous').valid).toBe(false);
    expect(validatePrincipalId('   ').valid).toBe(false);
    expect(validatePrincipalId(42).valid).toBe(false);
    expect(validatePrincipalId('a'.repeat(256)).valid).toBe(false);

    expect(validateScopeEntry({ dimension: 'PLANT', code: '1120' }).valid).toBe(true);
    expect(validateScopeEntry({ dimension: 'PLANT', code: '*' }).valid).toBe(true);
    expect(validateScopeEntry({ dimension: 'PLANT', code: '11205' }).valid).toBe(false);
    expect(validateScopeEntry({ dimension: 'WAREHOUSE', code: 'W01' }).valid).toBe(true);
    expect(validateScopeEntry({ dimension: 'WAREHOUSE', code: 'W010' }).valid).toBe(false);
    expect(validateScopeEntry({ dimension: 'ORG', code: '1000' }).valid).toBe(false);

    expect(
      validateRoleRightAssignment({
        roleCode: 'Viewer',
        rightCode: 'mmCreatePurchaseOrder',
        operation: 'execute',
        moduleCode: 'mm'
      }).valid
    ).toBe(false);

    expect(
      validateRoleRightAssignment({
        roleCode: 'PurchasingManager',
        rightCode: 'sdCreateSalesOrder',
        operation: 'execute',
        moduleCode: 'sd'
      }).valid
    ).toBe(false);

    expect(
      validateRoleRightAssignment({
        roleCode: 'PurchasingManager',
        rightCode: 'mmCreatePurchaseOrder',
        operation: 'execute',
        moduleCode: 'mm'
      }).valid
    ).toBe(true);

    expect(
      validateRoleRightAssignment({
        roleCode: 'SecurityAuditor',
        rightCode: 'AuthorizationService.write',
        operation: 'execute',
        moduleCode: 'admin'
      }).valid
    ).toBe(false);

    expect(
      validateRoleRightAssignment({
        roleCode: 'Admin',
        rightCode: 'AuthorizationService',
        operation: 'read',
        moduleCode: 'admin'
      }).valid
    ).toBe(false);

    expect(
      validateRoleRightAssignment({
        roleCode: 'Admin',
        rightCode: 'AuthorizationService.write',
        operation: 'execute',
        moduleCode: 'admin'
      }).valid
    ).toBe(false);

    expect(
      validateRoleRightAssignment({
        roleCode: 'SecurityAdmin',
        rightCode: 'mmCreatePurchaseOrder',
        operation: 'execute',
        moduleCode: 'mm'
      }).valid
    ).toBe(false);

    expect(
      validateRoleRightAssignment({
        roleCode: 'SecurityAdmin',
        rightCode: 'AuthorizationService.write',
        operation: 'execute',
        moduleCode: 'admin'
      }).valid
    ).toBe(true);
  });

  test('validates full policy snapshots and collects all invariant violations', () => {
    const validSnap = validatePolicySnapshot({
      rights: [{ code: 'mmCreatePurchaseOrder', operation: 'execute', moduleCode: 'mm' }],
      roleRights: [{ roleCode: 'PurchasingManager', rightCode: 'mmCreatePurchaseOrder' }],
      roleScopes: [{ roleCode: 'WarehouseClerk', dimension: 'PLANT', code: '1120' }],
      userRoles: [{ principalId: 'uuid-1', roleCode: 'PurchasingManager' }]
    });
    expect(validSnap).toEqual({ valid: true, errors: [] });

    const invalidSnap = validatePolicySnapshot({
      rights: [{ code: 'mmCreatePurchaseOrder', operation: 'execute', moduleCode: 'mm' }, {}],
      roleRights: [{ roleCode: 'Viewer', rightCode: 'mmCreatePurchaseOrder' }],
      roleScopes: [{ roleCode: 'UnknownRole', dimension: 'PLANT', code: 'BADPLANT' }],
      userRoles: [{ principalId: '*', roleCode: 'BadRole' }]
    });
    expect(invalidSnap.valid).toBe(false);
    expect(invalidSnap.errors.length).toBeGreaterThanOrEqual(5);
  });
});
