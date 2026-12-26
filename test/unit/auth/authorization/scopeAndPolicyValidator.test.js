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
  validateHybridMetadata,
  isAssignmentEffective,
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

    // Manual UserScope rows intersect with (clamp <=) RoleScope / SAP_SYNC ceilings rather than widening them
    const clerkDb = await resolveDbScope({
      roles: ['WarehouseClerk'],
      principalId: 'uuid-2',
      readRoleScopes: async () => [
        { role_code: 'WarehouseClerk', dimension: 'PLANT', code: '1120' },
        { role_code: 'WarehouseClerk', dimension: 'WAREHOUSE', code: 'w01' }
      ],
      readUserScopes: async () => [
        { dimension: 'PLANT', code: '*' },
        { dimension: 'WAREHOUSE', code: 'W12' }
      ]
    });
    expect(clerkDb).toMatchObject({
      plants: ['1120'],
      plantsUnrestricted: false,
      warehouses: [],
      warehousesUnrestricted: false,
      source: 'database'
    });

    // Manually revoking the last UserScope fails closed (`explicitlyRevoked: true`, `codes: []`)
    const revokedDb = await resolveDbScope({
      roles: ['WarehouseClerk'],
      principalId: 'uuid-revoked',
      readRoleScopes: async () => [],
      readUserScopes: async () => [
        { dimension: 'PLANT', code: '1120', source: 'SAP_SYNC', status: 'REVOKED', revokedBy: 'KHUSHAL' }
      ]
    });
    expect(revokedDb.plants).toEqual([]);
    expect(revokedDb.plantsUnrestricted).toBe(false);
    expect(revokedDb.dimensions.PLANT).toEqual({
      codes: [],
      unrestricted: false,
      explicitlyRevoked: true
    });

    // F4 per-role binding: SalesManager PLANT:* must not leak into WarehouseClerk matched action
    const f4Clerk = await resolveDbScope({
      roles: ['SalesManager', 'WarehouseClerk'],
      matchedRoles: ['WarehouseClerk'],
      principalId: 'uuid-f4',
      readRoleScopes: async () => [],
      readUserScopes: async () => [
        { role_code: 'SalesManager', dimension: 'PLANT', code: '*', source: 'SAP_SYNC', status: 'ACTIVE' },
        { role_code: 'WarehouseClerk', dimension: 'PLANT', code: '1120', source: 'SAP_SYNC', status: 'ACTIVE' }
      ]
    });
    expect(f4Clerk.plants).toEqual(['1120']);
    expect(f4Clerk.plantsUnrestricted).toBe(false);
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

    // Every refusal names the dimension, so the administrator sees which field is wrong.
    expect(validateScopeEntry({ dimension: 'PLANT', code: ' ' }).error).toBe("Scope code is required for dimension 'PLANT'");
    expect(validateScopeEntry({ dimension: 'PLANT', code: '11;0' }).error).toBe("Invalid PLANT scope code '11;0'");
    expect(validateScopeEntry({ dimension: 'WAREHOUSE', code: 'W0;1..W02' }).error).toBe("Invalid WAREHOUSE scope code 'W0;1..W02'");
    expect(validateScopeEntry({ dimension: 'SALES_ORG', code: '10;0' }).error).toBe("Invalid SALES_ORG scope code '10;0'");
    expect(validateScopeEntry({ dimension: 'sales_org', code: '1000' })).toEqual({ valid: true, value: { dimension: 'SALES_ORG', code: '1000' } });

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

    expect(
      validateRoleRightAssignment({
        roleCode: 'BusinessAdmin',
        rightCode: 'AuthorizationService',
        operation: 'read',
        moduleCode: 'admin'
      }).valid
    ).toBe(true);

    expect(
      validateRoleRightAssignment({
        roleCode: 'BusinessAdmin',
        rightCode: 'AuthorizationService.delegateWrite',
        operation: 'execute',
        moduleCode: 'admin'
      }).valid
    ).toBe(true);

    expect(
      validateRoleRightAssignment({
        roleCode: 'BusinessAdmin',
        rightCode: 'AuthorizationService.write',
        operation: 'execute',
        moduleCode: 'admin'
      }).valid
    ).toBe(false);

    expect(
      validateRoleRightAssignment({
        roleCode: 'Admin',
        rightCode: 'AuthorizationService.delegateWrite',
        operation: 'execute',
        moduleCode: 'admin'
      }).valid
    ).toBe(false);

    expect(
      validateRoleRightAssignment({
        roleCode: 'BusinessAdmin',
        rightCode: 'SapLogsService',
        operation: 'read',
        moduleCode: 'admin'
      }).valid
    ).toBe(false);

    expect(
      validateRoleRightAssignment({
        roleCode: 'BusinessAdmin',
        rightCode: 'mmCreatePurchaseOrder',
        operation: 'execute',
        moduleCode: 'mm'
      }).valid
    ).toBe(false);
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

  test('validates hybrid provenance metadata and evaluates status/validity windows', () => {
    expect(validateHybridMetadata()).toMatchObject({
      valid: true,
      value: { source: 'MANUAL', sapSystemId: '', sapClient: '', status: 'ACTIVE' }
    });
    expect(validateHybridMetadata({
      source: 'SAP_SYNC',
      sapSystemId: 'ds4',
      sapClient: '220',
      externalRoleName: 'Z_SALES_GROUP_L1',
      validFrom: '2026-01-01T00:00:00Z',
      validTo: '2027-01-01T00:00:00Z'
    })).toMatchObject({
      valid: true,
      value: {
        source: 'SAP_SYNC',
        sapSystemId: 'DS4',
        sapClient: '220',
        externalRoleName: 'Z_SALES_GROUP_L1',
        status: 'ACTIVE'
      }
    });

    expect(validateHybridMetadata({ source: 'ORACLE' }).valid).toBe(false);
    expect(validateHybridMetadata({ source: 'SAP_SYNC', sapClient: '220' }).valid).toBe(false);
    expect(validateHybridMetadata({ source: 'SAP_SYNC', sapSystemId: 'DS4', sapClient: '22' }).valid).toBe(false);
    expect(validateHybridMetadata({ source: 'MANUAL', sapSystemId: 'DS4' }).valid).toBe(false);
    expect(validateHybridMetadata({ source: 'MANUAL', externalRoleName: 'Z_FOO' }).valid).toBe(false);
    expect(validateHybridMetadata({ validFrom: 'not-a-date' }).valid).toBe(false);
    expect(validateHybridMetadata({ validFrom: '2026-06-01T00:00:00Z', validTo: '2026-05-01T00:00:00Z' }).valid).toBe(false);

    const now = new Date('2026-12-05T12:00:00Z');
    expect(isAssignmentEffective({ status: 'ACTIVE' }, now)).toBe(true);
    expect(isAssignmentEffective({ status: 'REVOKED' }, now)).toBe(false);
    expect(isAssignmentEffective({ status: 'EXPIRED' }, now)).toBe(false);
    expect(isAssignmentEffective({ status: 'ACTIVE', validFrom: '2026-12-06T00:00:00Z' }, now)).toBe(false);
    expect(isAssignmentEffective({ status: 'ACTIVE', validTo: '2026-12-04T23:59:59Z' }, now)).toBe(false);
    expect(isAssignmentEffective({ status: 'ACTIVE', validFrom: '2026-12-01T00:00:00Z', validTo: '2026-12-10T00:00:00Z' }, now)).toBe(true);
  });
});
