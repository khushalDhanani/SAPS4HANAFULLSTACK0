'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const cds = require('@sap/cds');
const { applyWhere } = require('../../../srv/common/cqnFilterEvaluator');
const { loadRoleMap } = require('../../../srv/auth/sapRoleMapper');
const { AuthorizationEngine } = require('../../../srv/auth/authorization/authorizationEngine');
const { evaluateScopeAccess } = require('../../../srv/auth/authorization/scopeResolver');

describe('Batch 31 edge cases', () => {
  test('cqnFilterEvaluator covers string localeCompare, unknown operand, NOT operator, and standalone primary', () => {
    const rows = [
      { name: 'Alice', active: true },
      { name: 'Charlie', active: false }
    ];
    expect(applyWhere(rows, [{ ref: ['name'] }, '<', { val: 'Bob' }])).toEqual([{ name: 'Alice', active: true }]);
    expect(applyWhere(rows, ['not', { ref: ['active'] }, '=', { val: true }])).toEqual([{ name: 'Charlie', active: false }]);
    expect(applyWhere(rows, [{ weird: 1 }, '=', { val: undefined }])).toEqual(rows);
    expect(applyWhere(rows, [{ val: 'standalone' }])).toEqual(rows);
  });

  test('sapRoleMapper.loadRoleMap covers invalid JSON, unknown role, and valid Viewer override', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rolemap-'));
    try {
      const fBad = path.join(tmpDir, 'bad.json');
      fs.writeFileSync(fBad, '{bad json');
      expect(() => loadRoleMap(fBad)).toThrow(/invalid JSON/);

      const fUnk = path.join(tmpDir, 'unk.json');
      fs.writeFileSync(fUnk, JSON.stringify({ Z_TEST: ['NoSuchRole'] }));
      expect(() => loadRoleMap(fUnk)).toThrow(/unknown app role/);

      const fOk = path.join(tmpDir, 'ok.json');
      fs.writeFileSync(fOk, JSON.stringify({ Z_TEST: ['Viewer'] }));
      expect(loadRoleMap(fOk)).toEqual({ Z_TEST: ['Viewer'] });
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('AuthorizationEngine mapped mode covers unauthenticated, missing mapped roles, denied right, and denied scope', async () => {
    const engine = new AuthorizationEngine({
      mode: 'enforce',
      roleSource: 'mapped',
      readActiveDbRoles: async () => ['Viewer', 'PurchasingManager'],
      readRoleScopes: async () => [{ dimension: 'PLANT', code: '1120' }],
      readUserScopes: async () => []
    });

    const rUnauth = await engine.evaluate({
      req: { user: cds.User.anonymous },
      resource: 'PurchaseOrderService',
      operation: 'read'
    });
    expect(rUnauth.allowed).toBe(false);
    expect(rUnauth.evaluationStatus).toBe('UNAUTHENTICATED');

    const rNoMap = await engine.evaluate({
      req: { user: new cds.User({ id: 'U1', roles: { UnknownCapRole: 1 }, attr: { user_uuid: 'u1' } }) },
      resource: 'PurchaseOrderService',
      operation: 'read'
    });
    expect(rNoMap.allowed).toBe(false);
    expect(rNoMap.evaluationStatus).toBe('MISSING_MAPPED_ROLES');

    const rDeniedRight = await engine.evaluate({
      req: { user: new cds.User({ id: 'U1', roles: { Viewer: 1 }, attr: { user_uuid: 'u1' } }) },
      resource: 'PurchaseOrderService',
      operation: 'create'
    });
    expect(rDeniedRight.allowed).toBe(false);
    expect(rDeniedRight.evaluationStatus).toBe('DENIED_RIGHT');

    const rDeniedScope = await engine.evaluate({
      req: { user: new cds.User({ id: 'U1', roles: { PurchasingManager: 1 }, attr: { user_uuid: 'u1', Plant: ['1120'] } }) },
      resource: 'PurchaseOrderService',
      operation: 'read',
      scopeRequests: [{ dimension: 'PLANT', value: '9999' }]
    });
    expect(rDeniedScope.allowed).toBe(false);
    expect(rDeniedScope.evaluationStatus).toBe('DENIED_SCOPE');
  });

  test('scopeResolver.evaluateScopeAccess covers unrestricted fallback and unrestricted custom dimension', () => {
    expect(evaluateScopeAccess(
      { plantsUnrestricted: true, warehousesUnrestricted: true, dimensions: {} },
      { dimension: 'COMPANY_CODE', value: '1000' }
    )).toEqual({ allowed: true, reason: 'UNRESTRICTED_COMPANY_CODE' });

    expect(evaluateScopeAccess(
      { plantsUnrestricted: false, warehousesUnrestricted: false, dimensions: { COMPANY_CODE: { unrestricted: true } } },
      { dimension: 'COMPANY_CODE', value: '1000' }
    )).toEqual({ allowed: true, reason: 'UNRESTRICTED_COMPANY_CODE' });
  });

  test('AuthAdapter.validateCredentials covers 401 locked and password-expired messages', async () => {
    const authAdapter = require('../../../srv/integration/s4hana/AuthAdapter');
    const resLocked = await authAdapter.validateCredentials('ALICE', 'pw', {
      baseUrl: 'https://sap.example.com',
      executeHttpRequest: jest.fn().mockRejectedValue({
        response: { status: 401, data: 'User is locked (sperr)' }
      })
    });
    expect(resLocked).toMatchObject({ authenticated: false, statusCode: 401 });
    expect(resLocked.message).toMatch(/locked/i);

    const resExpired = await authAdapter.validateCredentials('ALICE', 'pw', {
      baseUrl: 'https://sap.example.com',
      executeHttpRequest: jest.fn().mockRejectedValue({
        response: { status: 401, data: 'Password expired (kennwort)' }
      })
    });
    expect(resExpired).toMatchObject({ authenticated: false, statusCode: 401 });
    expect(resExpired.message).toMatch(/expired/i);
  });

  test('SystemLogSanitizer covers knownUsers redaction, Q04 fallback, and AU7-AUB redaction', () => {
    const { sanitizeMessage, sanitizeSyslogData } = require('../../../srv/integration/s4hana/admin/SystemLogSanitizer');
    expect(sanitizeMessage('User ALICE logged off', { redactUserTokens: true, knownUsers: ['ALICE'] }))
      .toBe('User [user] logged off');
    expect(sanitizeSyslogData('Q04', 'USER_ONLY', { includeUser: false })).toBe('[user]');
    expect(sanitizeSyslogData('AU7', 'ALICE', { includeUser: false })).toBe('[user]');
  });

  test('sapServiceRegistry covers wildcard glob matching and role without requiredOData', () => {
    const { hasGatewayServiceAuth, evaluateUserSapReadiness } = require('../../../srv/integration/s4hana/sapServiceRegistry');
    expect(hasGatewayServiceAuth(new Set(['*MM_PUR*']), 'MM_PUR_PO_MAINT_V2_SRV')).toBe(true);
    const readiness = evaluateUserSapReadiness({
      derivedRoles: ['NonExistentRole'],
      heldGatewayServices: []
    });
    expect(readiness.allowedRoles).toEqual(['NonExistentRole']);
  });
});
