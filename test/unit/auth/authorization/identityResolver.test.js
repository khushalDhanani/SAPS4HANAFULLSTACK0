'use strict';

const {
  PRINCIPAL_STATUS,
  resolvePrincipal,
  resolveIdentityContext
} = require('../../../../srv/auth/authorization/identityResolver');

describe('srv/auth/authorization/identityResolver', () => {
  const originalEnv = { ...process.env };

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  test('fails closed as unauthenticated for missing, anonymous, or marked-anonymous users', () => {
    expect(resolvePrincipal(null)).toEqual({
      principalId: null,
      principalSource: null,
      principalStatus: PRINCIPAL_STATUS.UNAUTHENTICATED
    });
    expect(resolvePrincipal({ user: { id: 'anonymous' } }).principalStatus).toBe(PRINCIPAL_STATUS.UNAUTHENTICATED);
    expect(resolvePrincipal({ user: { id: 'KHUSHAL', _is_anonymous: true } }).principalStatus).toBe(
      PRINCIPAL_STATUS.UNAUTHENTICATED
    );
  });

  test('never infers canonical principalId from mutable logon_name, email, or req.user.id', () => {
    const req = {
      user: {
        id: 'KHUSHAL',
        name: 'KHUSHAL',
        attr: {
          logon_name: 'KHUSHAL',
          email: 'khushal@example.com'
        }
      }
    };

    const res = resolveIdentityContext(req, { nodeEnv: 'production' });
    expect(res.authenticated).toBe(true);
    expect(res.runtimeIdentity).toBe('KHUSHAL');
    expect(res.principalId).toBeNull();
    expect(res.principalSource).toBeNull();
    expect(res.principalStatus).toBe(PRINCIPAL_STATUS.UNRESOLVED_CANONICAL_PRINCIPAL);
    expect(res.isProduction).toBe(true);
  });

  test('resolves canonical principalId from immutable XSUAA/OIDC claims or explicit mapper', () => {
    const reqUuid = {
      user: {
        id: 'sap-user',
        attr: { user_uuid: '  uuid-1234-abcd  ', logon_name: 'SAPUSER' }
      }
    };
    expect(resolvePrincipal(reqUuid)).toEqual({
      principalId: 'uuid-1234-abcd',
      principalSource: 'attr.user_uuid',
      principalStatus: PRINCIPAL_STATUS.RESOLVED
    });

    const reqXs = { user: { id: 'u', attr: { xs_user_id: 'xs-99' } } };
    expect(resolvePrincipal(reqXs)).toEqual({
      principalId: 'xs-99',
      principalSource: 'attr.xs_user_id',
      principalStatus: PRINCIPAL_STATUS.RESOLVED
    });

    const reqSub = { user: { id: 'u', attr: { sub: 'sub-77' } } };
    expect(resolvePrincipal(reqSub)).toEqual({
      principalId: 'sub-77',
      principalSource: 'attr.sub',
      principalStatus: PRINCIPAL_STATUS.RESOLVED
    });

    const custom = resolvePrincipal(
      { user: { id: 'KHUSHAL' } },
      { resolvePrincipalId: (r) => `SAP_DS4_220:${r.user.id}` }
    );
    expect(custom).toEqual({
      principalId: 'SAP_DS4_220:KHUSHAL',
      principalSource: 'customPrincipalMapper',
      principalStatus: PRINCIPAL_STATUS.RESOLVED
    });
  });

  test('ignores anonymous custom mapper outputs and returns null runtimeIdentity on production auth errors', () => {
    const customAnon = resolvePrincipal(
      { user: { id: 'user1' } },
      { resolvePrincipalId: () => 'anonymous' }
    );
    expect(customAnon.principalStatus).toBe(PRINCIPAL_STATUS.UNRESOLVED_CANONICAL_PRINCIPAL);

    const unauthProd = resolveIdentityContext(null, { nodeEnv: 'production' });
    expect(unauthProd).toEqual({
      authenticated: false,
      runtimeIdentity: null,
      principalId: null,
      principalSource: null,
      principalStatus: PRINCIPAL_STATUS.UNAUTHENTICATED,
      isProduction: true
    });
  });

  test('resolves attr.local_principal_id only in non-production and ignores it in production', () => {
    const reqLocal = {
      user: {
        id: 'naresh',
        attr: { logon_name: 'naresh', local_principal_id: 'naresh' }
      }
    };

    expect(resolvePrincipal(reqLocal, { nodeEnv: 'development' })).toEqual({
      principalId: 'NARESH',
      principalSource: 'attr.local_principal_id',
      principalStatus: PRINCIPAL_STATUS.RESOLVED
    });

    expect(resolvePrincipal(reqLocal, { nodeEnv: 'production' })).toEqual({
      principalId: null,
      principalSource: null,
      principalStatus: PRINCIPAL_STATUS.UNRESOLVED_CANONICAL_PRINCIPAL
    });
  });
});
