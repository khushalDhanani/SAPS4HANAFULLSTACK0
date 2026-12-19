'use strict';

/**
 * reauthenticate gives a session restored after a server restart its SAP password again
 * (docs/deployment/saps4hana-session-loss-on-deploy-2026-12-19.md, Phase 1): only for the session's own user, checked
 * by SAP, under the failed sign-in limits of login, with no role lookup. getUserInfo tells the UI when it is needed.
 */

const { AuthServiceHandler, authAdapter, resetAuthEnv } = require('./authServiceHelper');
const sapSessionStore = require('../../../srv/auth/sapSessionStore');
const loginThrottle = require('../../../srv/auth/loginThrottle');

const PW = 'made-up-pw';

function restoredSession(username = 'jsmith', extra = {}) {
  const s = sapSessionStore.createSession({ username, password: PW, roles: ['Viewer'], ...extra });
  // As after a restart: the session is there, its password is not.
  sapSessionStore._sessions.get(s.sessionId).enc = null;
  return s.sessionId;
}

function request(sid, password) {
  const req = {
    data: { password },
    user: sid ? { id: 'JSMITH', sapSessionId: sid } : { _is_anonymous: true },
    http: { req: { ip: '10.0.0.1' } },
    error: jest.fn((status, message) => ({ status, message }))
  };
  return req;
}

describe('AuthService.reauthenticate', () => {
  let service;
  const originalEnv = { ...process.env };

  beforeEach(() => {
    resetAuthEnv();
    service = new AuthServiceHandler();
  });

  afterEach(async () => {
    process.env = { ...originalEnv };
    jest.restoreAllMocks();
    await sapSessionStore.clearAll();
  });

  test('SAP accepts the password of the session user: the session gets it back', async () => {
    const sid = restoredSession('jsmith', { sapClient: '200' });
    const check = jest.spyOn(authAdapter, 'validateCredentials').mockResolvedValue({ authenticated: true });

    const res = await service._handleReauthenticate(request(sid, PW));

    expect(res).toEqual({ authenticated: true, message: 'SAP password accepted.' });
    expect(check).toHaveBeenCalledWith('JSMITH', PW, { client: '200' });
    expect(sapSessionStore.getCredentials(sid)).toMatchObject({ username: 'JSMITH', password: PW });
  });

  test('a wrong password is refused, counted, and the session still has no password', async () => {
    const sid = restoredSession();
    jest.spyOn(authAdapter, 'validateCredentials').mockResolvedValue({ authenticated: false, statusCode: 401, message: 'Invalid username or password.' });
    const failure = jest.spyOn(loginThrottle, 'recordFailure');

    const res = await service._handleReauthenticate(request(sid, 'wrong'));

    expect(res).toEqual({ authenticated: false, message: 'Invalid username or password.' });
    expect(failure).toHaveBeenCalledWith('JSMITH', '10.0.0.1');
    expect(sapSessionStore.needsPassword(sid)).toBe(true);
  });

  test('SAP unreachable is not counted as a failed attempt', async () => {
    const sid = restoredSession();
    jest.spyOn(authAdapter, 'validateCredentials').mockResolvedValue({ authenticated: false, statusCode: 500, message: 'S/4HANA system is not configured.' });
    const failure = jest.spyOn(loginThrottle, 'recordFailure');

    await service._handleReauthenticate(request(sid, PW));

    expect(failure).not.toHaveBeenCalled();
  });

  test('a locked-out user is refused before SAP is asked', async () => {
    const sid = restoredSession();
    jest.spyOn(loginThrottle, 'check').mockReturnValue({ allowed: false, retryAfterSec: 600 });
    const check = jest.spyOn(authAdapter, 'validateCredentials');

    const res = await service._handleReauthenticate(request(sid, PW));

    expect(res).toEqual({ authenticated: false, message: 'Too many failed sign-in attempts. Try again in 10 minute(s).' });
    expect(check).not.toHaveBeenCalled();
  });

  test('the SAP connection password is refused and never sent to SAP', async () => {
    process.env.S4_PASSWORD = 'made-up-connection-pw';
    const sid = restoredSession();
    const check = jest.spyOn(authAdapter, 'validateCredentials');

    const res = await service._handleReauthenticate(request(sid, 'made-up-connection-pw'));

    expect(res.authenticated).toBe(false);
    expect(check).not.toHaveBeenCalled();
  });

  test('an empty password is refused without asking SAP', async () => {
    const sid = restoredSession();
    const check = jest.spyOn(authAdapter, 'validateCredentials');

    expect(await service._handleReauthenticate(request(sid, '  '))).toEqual({ authenticated: false, message: 'Password is required.' });
    expect(check).not.toHaveBeenCalled();
  });

  test('without a session the request is answered 401 and SAP is not asked', async () => {
    const check = jest.spyOn(authAdapter, 'validateCredentials');
    const req = request(null, PW);

    await service._handleReauthenticate(req);

    expect(req.error).toHaveBeenCalledWith(401, 'Your session has ended. Please sign in again.');
    expect(check).not.toHaveBeenCalled();
  });

  test('the user cannot be chosen: the password is always checked for the session user', async () => {
    const sid = restoredSession('jsmith');
    const check = jest.spyOn(authAdapter, 'validateCredentials').mockResolvedValue({ authenticated: true });
    const req = request(sid, PW);
    req.data.username = 'ADMIN';

    await service._handleReauthenticate(req);

    expect(check.mock.calls[0][0]).toBe('JSMITH');
  });

  test('a session that ended while SAP checked the password is answered 401', async () => {
    const sid = restoredSession();
    jest.spyOn(authAdapter, 'validateCredentials').mockImplementation(async () => {
      await sapSessionStore.destroySession(sid);
      return { authenticated: true };
    });
    const req = request(sid, PW);

    await service._handleReauthenticate(req);

    expect(req.error).toHaveBeenCalledWith(401, 'Your session has ended. Please sign in again.');
  });
});

describe('AuthService.getUserInfo reports sapPasswordRequired', () => {
  afterEach(() => sapSessionStore.clearAll());

  test('true for a restored session, false once the password is back', async () => {
    const service = new AuthServiceHandler();
    const sid = restoredSession();
    const req = { user: { id: 'JSMITH', sapSessionId: sid, roles: { Viewer: 1 }, attr: { logon_name: 'JSMITH' } } };

    expect((await service._handleGetUserInfo(req)).sapPasswordRequired).toBe(true);
    sapSessionStore.setPassword(sid, PW);
    expect((await service._handleGetUserInfo(req)).sapPasswordRequired).toBe(false);
  });
});
