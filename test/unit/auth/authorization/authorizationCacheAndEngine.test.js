'use strict';

const { AuthorizationCache, AUTHORIZATION_CACHE_TTL_MS } = require('../../../../srv/auth/authorization/authorizationCache');
const {
  ENGINE_MODES,
  EVALUATION_STATUS,
  AuthorizationEngine
} = require('../../../../srv/auth/authorization/authorizationEngine');

describe('srv/auth/authorization/authorizationCache', () => {
  test('the default authorization entry expires promptly on each process', () => {
    expect(AUTHORIZATION_CACHE_TTL_MS).toBe(250);
    jest.useFakeTimers().setSystemTime(new Date('2026-12-09T00:00:00.000Z'));
    try {
      const cache = new AuthorizationCache();
      cache.set('decision', 'user-1', 'role', true);
      expect(cache.get('decision', 'user-1', 'role')).toBe(true);
      jest.advanceTimersByTime(AUTHORIZATION_CACHE_TTL_MS + 1);
      expect(cache.get('decision', 'user-1', 'role')).toBeUndefined();
    } finally {
      jest.useRealTimers();
    }
  });

  test('isolates cached entries by principal, supports targeted invalidation, and clears on version bump', async () => {
    const cache = new AuthorizationCache({ defaultTtlMs: 5000 });
    expect(cache.version).toBe(1);

    let fetches = 0;
    const loader = async () => {
      fetches += 1;
      return ['Viewer'];
    };

    expect(await cache.getOrSet('roles', 'p1', 'db', loader)).toEqual(['Viewer']);
    expect(await cache.getOrSet('roles', 'p1', 'db', loader)).toEqual(['Viewer']);
    expect(fetches).toBe(1);

    cache.invalidatePrincipal('p1');
    expect(await cache.getOrSet('roles', 'p1', 'db', loader)).toEqual(['Viewer']);
    expect(fetches).toBe(2);

    cache.set('roles', 'p2', 'db', ['Admin']);
    expect(cache.get('roles', 'p2', 'db')).toEqual(['Admin']);
    expect(cache.get(undefined, undefined, undefined)).toBeUndefined();
    cache.invalidatePrincipal();
    cache.bumpVersion();
    expect(cache.version).toBe(2);
    expect(cache.size).toBe(0);
    expect(cache.get('roles', 'p2', 'db')).toBeUndefined();

    const customCache = new AuthorizationCache({ defaultTtlMs: 0, maxEntries: 0 });
    expect(customCache.version).toBe(1);

    cache.clear();
    expect(cache.size).toBe(0);
  });
});

describe('srv/auth/authorization/authorizationEngine', () => {
  test('fails closed on unauthenticated users, unresolved canonical principals, and empty DB assignments', async () => {
    const engine = new AuthorizationEngine({
      mode: ENGINE_MODES.SHADOW,
      roleSource: 'database',
      readUserRoles: jest.fn().mockResolvedValue([])
    });

    const unauth = await engine.evaluate({
      req: { user: { id: 'anonymous' } },
      resource: 'PurchaseOrderService',
      operation: 'read',
      legacyAllowed: false
    });
    expect(unauth).toMatchObject({
      allowed: false,
      legacyAllowed: false,
      matched: true,
      evaluationStatus: EVALUATION_STATUS.UNAUTHENTICATED
    });

    const unresolved = await engine.evaluate({
      req: { user: { id: 'KHUSHAL', roles: ['PurchasingManager'], attr: { logon_name: 'KHUSHAL' } } },
      resource: 'PurchaseOrderService.createPurchaseOrder',
      operation: 'execute',
      legacyAllowed: true
    });
    expect(unresolved).toMatchObject({
      allowed: false,
      legacyAllowed: true,
      matched: false,
      evaluationStatus: EVALUATION_STATUS.UNRESOLVED_PRINCIPAL
    });

    const emptyDb = await engine.evaluate({
      req: { user: { id: 'KHUSHAL', roles: ['PurchasingManager'], attr: { user_uuid: 'uuid-1' } } },
      resource: 'PurchaseOrderService.createPurchaseOrder',
      operation: 'execute',
      legacyAllowed: true
    });
    expect(emptyDb).toMatchObject({
      allowed: false,
      legacyAllowed: true,
      matched: false,
      evaluationStatus: EVALUATION_STATUS.MISSING_ASSIGNMENTS
    });
  });

  test('evaluates database roles, DB rights, and DB scopes accurately in shadow and enforce modes', async () => {
    const engine = new AuthorizationEngine({
      mode: ENGINE_MODES.ENFORCE,
      roleSource: 'database',
      rightSource: 'database',
      scopeSource: 'database',
      readUserRoles: async () => ['WarehouseClerk'],
      readMatchingGrants: async (roles, resource, operation) => {
        if (roles.includes('WarehouseClerk') && resource === 'HandlingUnitService.create' && operation === 'execute') {
          return [{ roleCode: 'WarehouseClerk', rightCode: 'wmHandlingUnitWrite', resourceCode: resource }];
        }
        return [];
      },
      readRoleScopes: async () => [{ dimension: 'PLANT', code: '1120' }],
      readUserScopes: async () => []
    });

    const req = { user: { id: 'clerk1', attr: { user_uuid: 'uuid-clerk-1' } } };

    const allowed = await engine.evaluate({
      req,
      resource: 'HandlingUnitService.create',
      operation: 'execute',
      scopeRequests: [{ dimension: 'PLANT', value: '1120' }],
      legacyAllowed: true
    });
    expect(allowed).toMatchObject({
      mode: 'enforce',
      allowed: true,
      matched: true,
      evaluationStatus: EVALUATION_STATUS.EVALUATED,
      effectiveRoles: ['WarehouseClerk']
    });

    const deniedPlant = await engine.evaluate({
      req,
      resource: 'HandlingUnitService.create',
      operation: 'execute',
      scopeRequests: [{ dimension: 'PLANT', value: '1130' }],
      legacyAllowed: false
    });
    expect(deniedPlant).toMatchObject({
      allowed: false,
      matched: true,
      evaluationStatus: EVALUATION_STATUS.DENIED_SCOPE,
      reason: 'PLANT_OUT_OF_SCOPE'
    });

    const deniedRight = await engine.evaluate({
      req,
      resource: 'PurchaseOrderService.createPurchaseOrder',
      operation: 'execute',
      legacyAllowed: false
    });
    expect(deniedRight).toMatchObject({
      allowed: false,
      matched: true,
      evaluationStatus: EVALUATION_STATUS.DENIED_RIGHT,
      reason: 'NO_MATCHING_RIGHT'
    });
  });

  test('supports runtime role and runtime scope parity shadow checks', async () => {
    const engine = new AuthorizationEngine({
      mode: ENGINE_MODES.SHADOW,
      roleSource: 'runtime',
      rightSource: 'static',
      scopeSource: 'runtime'
    });

    const req = {
      user: {
        id: 'pm1',
        roles: ['PurchasingManager', 'Viewer'],
        is: (r) => ['PurchasingManager', 'Viewer'].includes(r)
      }
    };

    const result = await engine.evaluate({
      req,
      resource: 'PurchaseOrderService.createPurchaseOrder',
      operation: 'execute',
      legacyAllowed: true
    });
    expect(result).toMatchObject({
      allowed: true,
      matched: true,
      evaluationStatus: EVALUATION_STATUS.EVALUATED
    });
  });

  test('defaults AuthorizationEngine mode to enforce and enforces mapped CAP roles against DB grants', async () => {
    const cds = require('@sap/cds');
    const defaultEngine = new AuthorizationEngine();
    expect(defaultEngine.mode).toBe(ENGINE_MODES.ENFORCE);

    const mappedEngine = new AuthorizationEngine({
      roleSource: 'mapped',
      rightSource: 'database',
      scopeSource: 'database',
      readActiveDbRoles: jest.fn().mockResolvedValue(['PurchasingManager', 'Viewer']),
      readMatchingGrants: jest.fn(async (roles, resource, operation) => {
        if (roles.includes('PurchasingManager') && resource === 'PurchaseOrderService.createPurchaseOrder' && operation === 'execute') {
          return [{ roleCode: 'PurchasingManager', rightCode: 'mmCreatePurchaseOrder', resourceCode: resource }];
        }
        return [];
      }),
      readRoleScopes: async () => [],
      readUserScopes: async () => []
    });

    // Synthetic plain object without CAP User provenance must be rejected even if role strings look valid.
    const forged = await mappedEngine.evaluate({
      req: { user: { id: 'pm1', roles: ['PurchasingManager'], is: () => true } },
      resource: 'PurchaseOrderService.createPurchaseOrder',
      operation: 'execute'
    });
    expect(forged).toMatchObject({
      mode: ENGINE_MODES.ENFORCE,
      allowed: false,
      evaluationStatus: EVALUATION_STATUS.UNTRUSTED_PRINCIPAL
    });

    const authentic = await mappedEngine.evaluate({
      req: { user: new cds.User({ id: 'pm1', roles: ['PurchasingManager'] }) },
      resource: 'PurchaseOrderService.createPurchaseOrder',
      operation: 'execute'
    });
    expect(authentic).toMatchObject({
      mode: ENGINE_MODES.ENFORCE,
      allowed: true,
      evaluationStatus: EVALUATION_STATUS.EVALUATED,
      effectiveRoles: ['PurchasingManager']
    });
  });
});
