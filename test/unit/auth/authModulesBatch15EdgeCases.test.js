'use strict';

const sessionCookie = require('../../../srv/auth/sessionCookie');
const sapSessionStore = require('../../../srv/auth/sapSessionStore');
const { verifyAuthenticatedPrincipal, mapCapRolesToDbRoles } = require('../../../srv/auth/authorization/roleMapping');
const { evaluateScopeAccess } = require('../../../srv/auth/authorization/scopeResolver');
const { validatePolicySnapshot } = require('../../../srv/auth/authorization/policyValidator');

describe('Batch 15 auth modules edge cases', () => {
  afterEach(() => {
    sapSessionStore.clearAll();
    jest.restoreAllMocks();
  });

  test('sessionCookie covers pmNotificationTypes attr, missing session clear, and existing req.user sapSessionId', () => {
    const sess = sapSessionStore.createSession({
      username: 'ALICE',
      password: 'pw',
      sapClient: '220',
      roles: ['Viewer'],
      pmNotificationTypes: { ok: false, types: ['M1'] }
    });

    const attr = sessionCookie.sessionAttr(sess);
    expect(attr.PmNotificationTypes).toEqual([]);
    expect(attr.PmNotificationTypesCheck).toBe('FAILED');

    // Unknown cookie -> clears cookie
    const res1 = { setHeader: jest.fn(), getHeader: jest.fn() };
    const next1 = jest.fn();
    sessionCookie.applySessionCookie({ headers: { cookie: `saps4_sid=${'a'.repeat(64)}` } }, res1, next1);
    expect(res1.setHeader).toHaveBeenCalledWith('Set-Cookie', expect.stringContaining('Max-Age=0'));
    expect(next1).toHaveBeenCalled();

    // Existing non-anonymous req.user -> attaches sapSessionId
    const existingUser = { id: 'ALICE', _is_anonymous: false };
    const req2 = { headers: { cookie: `saps4_sid=${sess.sessionId}` }, user: existingUser };
    const res2 = { setHeader: jest.fn(), getHeader: jest.fn() };
    const next2 = jest.fn();
    sessionCookie.applySessionCookie(req2, res2, next2);
    expect(existingUser.sapSessionId).toBe(sess.sessionId);
    expect(next2).toHaveBeenCalled();

    // Expired rolesValidUntil -> destroys session and clears cookie
    const expiredSess = sapSessionStore.createSession({
      username: 'EXPIRED_U',
      password: 'pw',
      sapClient: '220',
      roles: ['Viewer'],
      rolesValidUntil: '2020-01-01'
    });
    const res3 = { setHeader: jest.fn(), getHeader: jest.fn() };
    const next3 = jest.fn();
    sessionCookie.applySessionCookie({ headers: { cookie: `saps4_sid=${expiredSess.sessionId}` } }, res3, next3);
    expect(res3.setHeader).toHaveBeenCalledWith('Set-Cookie', expect.stringContaining('Max-Age=0'));
    expect(next3).toHaveBeenCalled();
  });

  test('roleMapping covers prototype chain walk, missing authenticated-user claim, and array roles', () => {
    class JwtUser {
      constructor(id, roles, isAuth) {
        this.id = id;
        this.roles = roles;
        this._isAuth = isAuth;
      }
      is(role) {
        if (role === 'authenticated-user') return this._isAuth;
        return this._isAuth && Array.isArray(this.roles) && this.roles.includes(role);
      }
    }

    const notAuth = new JwtUser('U1', ['Viewer'], false);
    expect(verifyAuthenticatedPrincipal({ user: notAuth })).toMatchObject({
      trusted: false,
      reason: 'MISSING_AUTHENTICATED_USER_CLAIM'
    });

    const okUser = new JwtUser('U1', ['Viewer', ' '], true);
    expect(verifyAuthenticatedPrincipal({ user: okUser })).toMatchObject({ trusted: true, userId: 'U1' });

    const mapped = mapCapRolesToDbRoles({ user: okUser }, { activeDbRoles: ['Viewer'] });
    expect(mapped.mappedDbRoles).toContain('Viewer');
  });

  test('scopeResolver evaluateScopeAccess covers custom dimensions (COMPANY_CODE / SALES_ORG)', () => {
    expect(evaluateScopeAccess(
      { plantsUnrestricted: true, warehousesUnrestricted: true, dimensions: {} },
      { dimension: 'COMPANY_CODE', value: '1000' }
    )).toEqual({ allowed: true, reason: 'UNRESTRICTED_COMPANY_CODE' });

    expect(evaluateScopeAccess(
      { plantsUnrestricted: false, warehousesUnrestricted: false, dimensions: {} },
      { dimension: 'COMPANY_CODE', value: '1000' }
    )).toEqual({ allowed: false, reason: 'COMPANY_CODE_OUT_OF_SCOPE' });

    expect(evaluateScopeAccess(
      { dimensions: { COMPANY_CODE: { unrestricted: true, codes: [] } } },
      { dimension: 'COMPANY_CODE', value: '1000' }
    )).toEqual({ allowed: true, reason: 'UNRESTRICTED_COMPANY_CODE' });

    expect(evaluateScopeAccess(
      { dimensions: { SALES_ORG: { unrestricted: false, codes: ['1000'] } } },
      { dimension: 'SALES_ORG', value: '1000' }
    )).toEqual({ allowed: true, reason: 'SALES_ORG_ALLOWED' });

    expect(evaluateScopeAccess(
      { dimensions: { SALES_ORG: { unrestricted: false, codes: ['1000'] } } },
      { dimension: 'SALES_ORG', value: '2000' }
    )).toEqual({ allowed: false, reason: 'SALES_ORG_OUT_OF_SCOPE' });
  });

  test('policyValidator validatePolicySnapshot validates roleScopes and userRoles hybrid metadata', () => {
    const res = validatePolicySnapshot({
      roles: ['Viewer'],
      roleScopes: [{ roleCode: 'Viewer', dimension: 'PLANT', code: '1120', source: 'INVALID_SOURCE' }],
      userRoles: [{ principalId: 'U1', roleCode: 'Viewer', status: 'INVALID_STATUS' }]
    });
    expect(res.valid).toBe(false);
    expect(res.errors.length).toBeGreaterThanOrEqual(2);
  });
});
