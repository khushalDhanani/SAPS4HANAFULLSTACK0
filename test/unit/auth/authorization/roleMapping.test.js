'use strict';

const cds = require('@sap/cds');
const {
  TRUSTED_AUTH_SOURCES,
  PRINCIPAL_TRUST_STATUS,
  CAP_TO_DB_ROLE_MAP,
  verifyAuthenticatedPrincipal,
  mapCapRolesToDbRoles
} = require('../../../../srv/auth/authorization/roleMapping');

describe('srv/auth/authorization/roleMapping', () => {
  test('rejects missing, anonymous, privileged pseudo-users, and forged plain identity objects', () => {
    expect(verifyAuthenticatedPrincipal(null)).toMatchObject({
      trusted: false,
      authenticated: false,
      status: PRINCIPAL_TRUST_STATUS.UNAUTHENTICATED,
      reason: 'MISSING_USER'
    });

    expect(verifyAuthenticatedPrincipal({ user: cds.User.anonymous })).toMatchObject({
      trusted: false,
      authenticated: false,
      status: PRINCIPAL_TRUST_STATUS.UNAUTHENTICATED,
      reason: 'ANONYMOUS_USER'
    });

    expect(verifyAuthenticatedPrincipal({ user: cds.User.privileged })).toMatchObject({
      trusted: false,
      status: PRINCIPAL_TRUST_STATUS.UNTRUSTED_PRINCIPAL,
      reason: 'PRIVILEGED_PSEUDO_USER_REJECTED'
    });

    // Forged plain object claiming SecurityAdmin + fake is() must fail closed
    const forgedPlain = {
      id: 'attacker',
      roles: ['SecurityAdmin', 'Admin'],
      authInfo: { checkLocalScope: () => true },
      is: () => true
    };
    expect(verifyAuthenticatedPrincipal({ user: forgedPlain })).toMatchObject({
      trusted: false,
      status: PRINCIPAL_TRUST_STATUS.UNTRUSTED_PRINCIPAL,
      reason: 'UNTRUSTED_IDENTITY_OBJECT'
    });
  });

  test('detects trusted provenance sources for verified CAP User instances', () => {
    const xsuaaUser = new cds.User({
      id: 'xsuaa-1',
      roles: ['SecurityAdmin'],
      authInfo: { checkLocalScope: () => true }
    });
    expect(verifyAuthenticatedPrincipal({ user: xsuaaUser })).toMatchObject({
      trusted: true,
      authenticated: true,
      authSource: TRUSTED_AUTH_SOURCES.XSUAA_JWT,
      userId: 'xsuaa-1'
    });

    const sapSessionUser = new cds.User({
      id: 'SAPUSER1',
      roles: ['PurchasingManager'],
      attr: { sapSessionId: 'sid-123' }
    });
    expect(verifyAuthenticatedPrincipal({ user: sapSessionUser })).toMatchObject({
      trusted: true,
      authenticated: true,
      authSource: TRUSTED_AUTH_SOURCES.SAP_SESSION,
      userId: 'SAPUSER1'
    });

    const localTokenUser = new cds.User({
      id: 'local-1',
      roles: ['Viewer'],
      attr: { auth_source: 'local-token' }
    });
    expect(verifyAuthenticatedPrincipal({ user: localTokenUser })).toMatchObject({
      trusted: true,
      authenticated: true,
      authSource: TRUSTED_AUTH_SOURCES.LOCAL_TOKEN
    });
  });

  test('maps only allowlisted CAP roles backed by active DB roles and rejects Admin lateral privilege inference', () => {
    const activeDbRoles = new Set(Object.values(CAP_TO_DB_ROLE_MAP));
    const bizAdmin = new cds.User({
      id: 'admin-user',
      roles: ['Admin', 'RogueRole']
    });

    const result = mapCapRolesToDbRoles(
      {
        user: bizAdmin,
        headers: { 'x-roles': 'SecurityAdmin' },
        data: { roles: ['SecurityAdmin', 'BusinessAdmin'] }
      },
      { activeDbRoles }
    );

    expect(result).toMatchObject({
      trusted: true,
      authenticated: true,
      capRoles: ['Admin'],
      mappedDbRoles: ['Admin']
    });
    expect(result.mappedDbRoles).not.toContain('SecurityAdmin');
    expect(result.mappedDbRoles).not.toContain('SecurityAuditor');
    expect(result.mappedDbRoles).not.toContain('BusinessAdmin');
    expect(result.mappedDbRoles).not.toContain('SapLogsReader');
    expect(result.rejectedClaims).toEqual([
      { claim: 'RogueRole', reason: 'UNMAPPED_CAP_ROLE' }
    ]);

    const delegated = new cds.User({ id: 'biz-admin-1', roles: ['BusinessAdmin'] });
    expect(mapCapRolesToDbRoles({ user: delegated }, { activeDbRoles })).toMatchObject({
      trusted: true,
      capRoles: ['BusinessAdmin'],
      mappedDbRoles: ['BusinessAdmin']
    });
  });

  test('rejects CAP roles whose corresponding DB Role row does not exist or when DB catalogue is empty', () => {
    const clerk = new cds.User({ id: 'clerk1', roles: ['WarehouseClerk', 'Viewer'] });

    const missingOneDbRole = mapCapRolesToDbRoles(
      { user: clerk },
      { activeDbRoles: ['Viewer'] }
    );
    expect(missingOneDbRole.mappedDbRoles).toEqual(['Viewer']);
    expect(missingOneDbRole.rejectedClaims).toEqual([
      { claim: 'WarehouseClerk', reason: 'MISSING_DB_ROLE' }
    ]);

    const emptyCatalogue = mapCapRolesToDbRoles({ user: clerk }, { activeDbRoles: [] });
    expect(emptyCatalogue.trusted).toBe(false);
    expect(emptyCatalogue.reason).toBe('EMPTY_DB_ROLE_CATALOGUE');
    expect(emptyCatalogue.mappedDbRoles).toEqual([]);
  });
});
