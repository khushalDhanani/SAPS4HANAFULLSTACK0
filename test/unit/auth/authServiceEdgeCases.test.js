'use strict';

const cds = require('@sap/cds');

jest.mock('../../../srv/integration/s4hana/AuthAdapter', () => ({
  validateCredentials: jest.fn()
}));

jest.mock('../../../srv/auth/authorization/capEnforcer', () => ({
  userRoleAssignmentsEnforced: jest.fn(),
  prepareAuthorizationDatabase: jest.fn()
}));

jest.mock('../../../srv/authorization/userRoleSync', () => ({
  normalizePrincipalId: jest.fn((u) => String(u || '').trim().toUpperCase()),
  reconcileSapRolesAtSignIn: jest.fn(),
  readEffectiveUserRoles: jest.fn(),
  readSapUserDirectoryEntry: jest.fn(),
  isSapUserLifecycleBlocked: jest.fn()
}));

const authAdapter = require('../../../srv/integration/s4hana/AuthAdapter');
const capEnforcer = require('../../../srv/auth/authorization/capEnforcer');
const userRoleSync = require('../../../srv/authorization/userRoleSync');
const sessionCookie = require('../../../srv/auth/sessionCookie');
const AuthServiceHandler = require('../../../srv/auth-service');

async function buildService() {
  const svc = new AuthServiceHandler();
  const handlers = {};
  svc.on = jest.fn((event, fn) => {
    handlers[event] = fn;
  });
  // Prevent super.init() from needing a full CDS runtime
  jest.spyOn(cds.ApplicationService.prototype, 'init').mockResolvedValue();
  await svc.init();
  return { svc, handlers };
}

describe('srv/auth-service.js edge cases', () => {
  const origEnv = { ...process.env };
  const origDb = cds.db;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = {
      ...origEnv,
      NODE_ENV: 'test',
      APP_ROLE: '',
      ENABLE_DEV_TOKEN_ISSUER: 'true',
      LOCAL_AUTH_SECRET: 'test-secret-key-for-auth-service-edge-cases',
      LOGIN_PERF_DIAGNOSTICS: 'true',
      APP_ALLOW_ANY_SAP_USER: 'true',
      SAP_SESSION_SECRET: 'session-secret-key-for-auth-service-edge-cases'
    };
    cds.db = { run: jest.fn() };
    capEnforcer.userRoleAssignmentsEnforced.mockReturnValue(true);
    capEnforcer.prepareAuthorizationDatabase.mockResolvedValue();
    userRoleSync.reconcileSapRolesAtSignIn.mockResolvedValue();
    userRoleSync.readSapUserDirectoryEntry.mockResolvedValue(null);
    userRoleSync.isSapUserLifecycleBlocked.mockReturnValue(false);
    userRoleSync.readEffectiveUserRoles.mockResolvedValue(['Viewer']);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    process.env = { ...origEnv };
    cds.db = origDb;
  });

  function makeReq(username, password) {
    return {
      data: { username, password },
      http: {
        req: {
          ip: '127.0.0.1',
          headers: {
            'x-login-diagnostic-id': '11111111-1111-4111-8111-111111111111'
          }
        },
        res: {
          cookie: jest.fn(),
          setHeader: jest.fn(),
          getHeader: jest.fn()
        }
      },
      error: jest.fn((code, msg) => ({ code, msg }))
    };
  }

  test('login handler with diagnostics: explicit APP_USER_ROLES + DB role sync + session cookie', async () => {
    process.env.APP_USER_ROLES = JSON.stringify({ alice: ['SalesRepresentative'] });
    const { svc, handlers } = await buildService();
    svc._fetchDetail = jest.fn().mockResolvedValue({ roles: [{ role: 'Z_SD_USER' }] });
    svc._checkNotificationTypes = jest.fn().mockResolvedValue({ ok: true, types: ['M1'] });
    authAdapter.validateCredentials.mockResolvedValue({ authenticated: true, client: '220' });
    const cookieSpy = jest.spyOn(sessionCookie, 'setSessionCookie').mockImplementation(() => {});

    const res = await handlers.login(makeReq('alice', 'Secret123!'));

    expect(res.authenticated).toBe(true);
    expect(capEnforcer.prepareAuthorizationDatabase).toHaveBeenCalledWith(cds.db);
    expect(userRoleSync.reconcileSapRolesAtSignIn).toHaveBeenCalled();
    expect(userRoleSync.readEffectiveUserRoles).toHaveBeenCalled();
    expect(cookieSpy).toHaveBeenCalled();
  });

  test('login handler blocks lifecycle-blocked SAP user from directory', async () => {
    delete process.env.APP_USER_ROLES;
    const { svc, handlers } = await buildService();
    svc._fetchDetail = jest.fn().mockRejectedValue(new Error('RFC down'));
    authAdapter.validateCredentials.mockResolvedValue({ authenticated: true });
    userRoleSync.readSapUserDirectoryEntry.mockResolvedValue({ sapUser: 'BOB', accountStatus: 'LOCKED' });
    userRoleSync.isSapUserLifecycleBlocked.mockReturnValue(true);

    const res = await handlers.login(makeReq('bob', 'Secret123!'));
    expect(res.authenticated).toBe(false);
    expect(res.message).toMatch(/locked, expired, non-dialog, or deleted/);
  });

  test('login handler handles listed user without explicit override and SAP lookup failure under diagnostics', async () => {
    process.env.APP_ADMIN_USERS = 'carol';
    const { svc, handlers } = await buildService();
    svc._fetchDetail = jest.fn().mockRejectedValue(new Error('RFC unavailable'));
    svc._checkNotificationTypes = jest.fn().mockResolvedValue({ ok: false, types: [] });
    authAdapter.validateCredentials.mockResolvedValue({ authenticated: true });

    const res = await handlers.login(makeReq('carol', 'Secret123!'));
    expect(res.authenticated).toBe(true);
    expect(userRoleSync.readEffectiveUserRoles).toHaveBeenCalledWith(
      cds.db,
      'CAROL',
      expect.anything(),
      expect.any(Date),
      { excludeSources: ['SAP_SYNC'] }
    );

    delete process.env.APP_ADMIN_USERS;
    authAdapter.validateCredentials.mockResolvedValueOnce({ authenticated: false, statusCode: 401, message: 'Bad password' });
    const failRes = await handlers.login(makeReq('dave', 'Wrong123!'));
    expect(failRes.authenticated).toBe(false);
    expect(failRes.message).toBe('Bad password');
  });
});
