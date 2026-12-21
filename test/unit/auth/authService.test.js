'use strict';

const { AuthServiceHandler, authAdapter, loginThrottle, resetAuthEnv } = require('./authServiceHelper');
const cds = require('@sap/cds');
const sapSessionStore = require('../../../srv/auth/sapSessionStore');
const sessionCookie = require('../../../srv/auth/sessionCookie');

describe('Unit: AuthService (CAP Authentication Handler) - Profile & Local Dev Login', () => {
    let service;
    const originalEnv = { ...process.env };

    beforeEach(() => {
        service = new AuthServiceHandler();
        resetAuthEnv();
    });

    afterEach(() => {
        process.env = { ...originalEnv };
        jest.restoreAllMocks();
    });

    describe('getUserInfo', () => {
        it('should return unauthenticated when req.user is null or anonymous', async () => {
            const res1 = await service._handleGetUserInfo({ user: null });
            expect(res1).toEqual(expect.objectContaining({
                authenticated: false,
                message: 'Unauthenticated'
            }));

            const res2 = await service._handleGetUserInfo({ user: { _is_anonymous: true } });
            expect(res2).toEqual(expect.objectContaining({
                authenticated: false,
                message: 'Unauthenticated'
            }));
        });

        it('should return authenticated user profile and mapped scopes for XSUAA user', async () => {
            const req = {
                user: {
                    id: 'CB9980000001',
                    _is_anonymous: false,
                    roles: ['PurchasingManager', 'Viewer'],
                    token: 'xsuaa.jwt.token'
                }
            };
            const res = await service._handleGetUserInfo(req);
            expect(res).toEqual(expect.objectContaining({
                authenticated: true,
                username: 'CB9980000001',
                avatarInitials: 'CB',
                token: 'xsuaa.jwt.token',
                scopes: ['$XSAPPNAME.PurchasingManager', '$XSAPPNAME.Viewer']
            }));
        });

        it('should handle role objects (e.g. from cds.User internal roles map)', async () => {
            const req = {
                user: {
                    id: 'jdoe',
                    attr: { logon_name: 'john.doe' },
                    _is_anonymous: false,
                    roles: { PurchasingManager: 1, Viewer: 1 }
                }
            };
            const res = await service._handleGetUserInfo(req);
            expect(res.authenticated).toBe(true);
            expect(res.username).toBe('john.doe');
            expect(res.avatarInitials).toBe('JO');
            expect(res.scopes).toEqual(expect.arrayContaining(['$XSAPPNAME.PurchasingManager', '$XSAPPNAME.Viewer']));
        });

        it('falls back to the CAP identity if the shared identity resolver throws', async () => {
            const user = { id: 'fallback-user', roles: { Viewer: true } };
            let attrReads = 0;
            Object.defineProperty(user, 'attr', {
                get() {
                    attrReads += 1;
                    if (attrReads === 1) throw new Error('malformed identity attributes');
                    return { logon_name: 'legacy-logon' };
                }
            });

            const res = await service._handleGetUserInfo({ user });
            expect(res).toEqual(expect.objectContaining({ username: 'legacy-logon', scopes: ['$XSAPPNAME.Viewer'] }));
        });
    });

    describe('service lifecycle handlers', () => {
        it('caches the PM notification adapter after init when its authorization check is requested', async () => {
            const MaintenanceNotificationAdapter = require('../../../srv/integration/s4hana/pm/maintenance-notification/MaintenanceNotificationAdapter');
            const getAuthorizedTypes = jest.spyOn(MaintenanceNotificationAdapter.prototype, 'getAuthorizedNotificationTypes').mockResolvedValue(['M1']);
            jest.spyOn(cds.ApplicationService.prototype, 'init').mockResolvedValue();

            await service.init();
            await expect(service._fetchNotificationTypes('PMUSER')).resolves.toEqual(['M1']);
            await expect(service._fetchNotificationTypes('PMUSER')).resolves.toEqual(['M1']);
            expect(getAuthorizedTypes).toHaveBeenCalledTimes(2);
            expect(service._pmAdapter).toBeDefined();
        });

        it('destroys a session and clears the cookie on logout, while a request without a session is harmless', async () => {
            const destroy = jest.spyOn(sapSessionStore, 'destroySession').mockResolvedValue();
            const clear = jest.spyOn(sessionCookie, 'clearSessionCookie').mockImplementation(() => {});
            const response = {};
            const user = await service._handleLogout({ user: { sapSessionId: 'session-from-user' }, http: { req: {}, res: response } });

            expect(user).toEqual({ authenticated: false, message: 'Signed out successfully.' });
            expect(destroy).toHaveBeenCalledWith('session-from-user', { mustDelete: true });
            expect(clear).toHaveBeenCalledWith({}, response);

            await service._handleLogout({ user: {}, http: { req: {}, res: null } });
            expect(destroy).toHaveBeenCalledTimes(1);
            expect(clear).toHaveBeenCalledTimes(1);
        });
    });

    describe('login (Custom Login Restrictions & Local Dev Mode)', () => {
        it('requires a username and a non-empty password before attempting authentication', async () => {
            process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
            process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
            const validate = jest.spyOn(authAdapter, 'validateCredentials');

            await expect(service._handleLogin({ data: { username: '  ', password: 'secret' } })).resolves.toEqual({
                authenticated: false,
                message: 'Username is required.'
            });
            await expect(service._handleLogin({ data: { username: 'khushal', password: '   ' } })).resolves.toEqual({
                authenticated: false,
                message: 'Password is required.'
            });
            expect(validate).not.toHaveBeenCalled();
        });

        it('returns a safe authentication failure when SAP username normalization rejects the input', async () => {
            process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
            process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
            delete process.env.JEST_WORKER_ID;
            const normalize = jest.spyOn(sapSessionStore, 'normalizeSapUsername').mockImplementation(() => {
                throw new Error('Invalid SAP username format');
            });
            const validate = jest.spyOn(authAdapter, 'validateCredentials');

            await expect(service._handleLogin({ data: { username: 'bad user', password: 'own-password' } })).resolves.toEqual({
                authenticated: false,
                message: 'Invalid SAP username format'
            });
            expect(normalize).toHaveBeenCalledWith('bad user');
            expect(validate).not.toHaveBeenCalled();
        });

        it('sends the normalized uppercase SAP username to the credential adapter in a non-test login', async () => {
            process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
            process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
            process.env.APP_USER_ROLES = JSON.stringify({ case_user: ['Viewer'] });
            process.env.NODE_ENV = 'development';
            delete process.env.JEST_WORKER_ID;
            const validate = jest.spyOn(authAdapter, 'validateCredentials').mockResolvedValue({
                authenticated: false,
                statusCode: 401,
                message: 'Invalid username or password.'
            });

            const result = await service._handleLogin({ data: { username: 'case_user', password: 'own-password' } });

            expect(result.authenticated).toBe(false);
            expect(validate).toHaveBeenCalledWith('CASE_USER', 'own-password');
        });

        it.each([
            ['test-clerk-1120', 'local-password', true, ''],
            ['khushal', 'local-password', false, 'without the Admin role'],
            ['khushal', 'wrong-password', false, 'Invalid local credentials'],
            ['another-user', 'local-password', false, 'Invalid local credentials'],
            ['khushal', 'sap-password', false, 'Invalid username or password.']
        ])('isolated local login for %s with %s authenticates=%s without SAP fallback', async (username, password, authenticated, message) => {
            process.env.APP_ROLE = 'cap-local';
            process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
            process.env.LOCAL_AUTH_SECRET = 'local-test-signing-secret-at-least-32-characters';
            process.env.LOCAL_DEV_PASSWORD = 'local-password';
            process.env.S4_PASSWORD = 'sap-password';
            const sap = jest.spyOn(authAdapter, 'validateCredentials').mockRejectedValue(new Error('SAP must not be called'));
            const result = await service._handleLogin({ data: { username, password } });
            expect(result.authenticated).toBe(authenticated);
            expect(sap).not.toHaveBeenCalled();
            if (authenticated) expect(result.token).toEqual(expect.any(String));
            else {
                expect(result.token).toBeUndefined();
                expect(result.message).toContain(message);
            }
        });

        it('should reject with 403 in production environment', async () => {
            process.env.NODE_ENV = 'production';
            process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
            process.env.LOCAL_AUTH_SECRET = 'secret';

            const req = {
                data: { username: 'khushal', password: 'password' },
                error: jest.fn((status, msg) => {
                    const err = new Error(msg);
                    err.status = status;
                    throw err;
                })
            };

            await expect(service._handleLogin(req)).rejects.toThrow(/disabled in deployed environments/i);
            expect(req.error).toHaveBeenCalledWith(403, expect.stringContaining('SAP BTP XSUAA Single Sign-On'));
        });

        it('should reject with 403 when dev token issuer is not enabled', async () => {
            delete process.env.ENABLE_DEV_TOKEN_ISSUER;
            delete process.env.LOCAL_AUTH_SECRET;

            const req = {
                data: { username: 'khushal', password: 'password' },
                error: jest.fn((status, msg) => {
                    const err = new Error(msg);
                    err.status = status;
                    throw err;
                })
            };

            await expect(service._handleLogin(req)).rejects.toThrow(/disabled in deployed environments/i);
            expect(req.error).toHaveBeenCalledWith(403, expect.stringContaining('SAP BTP XSUAA Single Sign-On'));
        });

        it('should allow dev login for a listed user without Admin with the local password and keep the configured roles', async () => {
            process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
            process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
            process.env.LOCAL_DEV_PASSWORD = 'local-password';
            const sap = jest.spyOn(authAdapter, 'validateCredentials').mockRejectedValue(new Error('SAP must not be called'));

            const res = await service._handleLogin({ data: { username: 'test-clerk-1120', password: 'local-password' } });
            expect(res.authenticated).toBe(true);
            expect(res.username).toBe('test-clerk-1120');
            expect(typeof res.token).toBe('string');
            expect(res.scopes).toEqual(['$XSAPPNAME.Viewer', '$XSAPPNAME.WarehouseClerk']);
            expect(sap).not.toHaveBeenCalled();
        });

        it.each([
            ['khushal (package.json user)', 'khushal', {}],
            ['a user given Admin in APP_USER_ROLES', 'MADMIN', { APP_USER_ROLES: '{"MADMIN":["Viewer","Admin"]}' }],
            ['under cap-local', 'MADMIN', { APP_ROLE: 'cap-local', APP_USER_ROLES: '{"MADMIN":["Admin"]}' }]
        ])('never accepts LOCAL_DEV_PASSWORD for a user holding Admin: %s', async (_case, username, env) => {
            process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
            process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
            process.env.LOCAL_DEV_PASSWORD = 'local-password';
            Object.assign(process.env, env);
            const sap = jest.spyOn(authAdapter, 'validateCredentials').mockResolvedValue({ authenticated: true });

            const res = await service._handleLogin({ data: { username, password: 'local-password' } });
            expect(res.authenticated).toBe(false);
            expect(res.token).toBeUndefined();
            expect(sap).not.toHaveBeenCalled();
        });

        it.each(['test', 'staging', 'qa', ''])('LOCAL_DEV_PASSWORD is not a password when NODE_ENV is "%s" (and not cap-local)', async (nodeEnv) => {
            process.env.NODE_ENV = nodeEnv;
            process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
            process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
            process.env.LOCAL_DEV_PASSWORD = 'local-password';
            const sap = jest.spyOn(authAdapter, 'validateCredentials').mockResolvedValue({ authenticated: false, statusCode: 401 });

            const res = await service._handleLogin({ data: { username: 'test-clerk-1120', password: 'local-password' } });
            expect(res.authenticated).toBe(false);
            expect(res.token).toBeUndefined();
            expect(sap).toHaveBeenCalledWith('test-clerk-1120', 'local-password');

            process.env.APP_ROLE = 'cap-local';
            loginThrottle.reset();
            expect((await service._handleLogin({ data: { username: 'test-clerk-1120', password: 'local-password' } })).authenticated).toBe(true);
        });

        it('compares the local password exactly, including upper and lower case', async () => {
            process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
            process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
            process.env.LOCAL_DEV_PASSWORD = 'Local-Password';
            const validate = jest.spyOn(authAdapter, 'validateCredentials').mockResolvedValue({ authenticated: false });

            const wrongCase = await service._handleLogin({ data: { username: 'test-clerk-1120', password: 'local-password' } });
            expect(wrongCase.authenticated).toBe(false);
            expect(validate).toHaveBeenCalledTimes(1);

            const exact = await service._handleLogin({ data: { username: 'test-clerk-1120', password: 'Local-Password' } });
            expect(exact.authenticated).toBe(true);
        });

        it('allows a whitelisted second user to log in under cap-local with LOCAL_DEV_PASSWORD and grants configured roles', async () => {
            process.env.APP_ROLE = 'cap-local';
            process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
            process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
            process.env.LOCAL_DEV_PASSWORD = 'local-password';
            process.env.APP_USER_ROLES = JSON.stringify({ jdoe: ['Viewer', 'SalesManager'] });
            const sap = jest.spyOn(authAdapter, 'validateCredentials').mockRejectedValue(new Error('SAP must not be called'));

            const res = await service._handleLogin({ data: { username: 'JDOE', password: 'local-password' } });

            expect(res.authenticated).toBe(true);
            expect(res.username).toBe('JDOE');
            expect(res.scopes).toEqual(expect.arrayContaining(['$XSAPPNAME.Viewer', '$XSAPPNAME.SalesManager']));
            expect(res.token).toEqual(expect.any(String));
            expect(sap).not.toHaveBeenCalled();
        });

        it('refuses a non-whitelisted user under cap-local even with LOCAL_DEV_PASSWORD', async () => {
            process.env.APP_ROLE = 'cap-local';
            process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
            process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
            process.env.LOCAL_DEV_PASSWORD = 'local-password';
            process.env.APP_USER_ROLES = JSON.stringify({ jdoe: ['Viewer'] });
            const sap = jest.spyOn(authAdapter, 'validateCredentials').mockRejectedValue(new Error('SAP must not be called'));

            const res = await service._handleLogin({ data: { username: 'stranger', password: 'local-password' } });

            expect(res.authenticated).toBe(false);
            expect(res.token).toBeUndefined();
            expect(res.message).toContain('Invalid local credentials');
            expect(sap).not.toHaveBeenCalled();
        });

        it('locks out a cap-local user after three failed sign-in attempts', async () => {
            process.env.APP_ROLE = 'cap-local';
            process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
            process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
            process.env.LOCAL_DEV_PASSWORD = 'local-password';
            process.env.APP_USER_ROLES = JSON.stringify({ jdoe: ['Viewer'] });

            const attempt = (password) => service._handleLogin({ data: { username: 'jdoe', password } });

            expect((await attempt('wrong-1')).authenticated).toBe(false);
            expect((await attempt('wrong-2')).authenticated).toBe(false);
            expect((await attempt('wrong-3')).authenticated).toBe(false);

            const blocked = await attempt('local-password');
            expect(blocked.authenticated).toBe(false);
            expect(blocked.message).toContain('Too many failed sign-in attempts');
        });

        it.each(['alice', 'bob', 'carol', 'dave', 'eve', 'erin', 'fred', 'me', 'yves'])('%s is not a listed user: refused without asking SAP', async (name) => {
            process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
            process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
            process.env.LOCAL_DEV_PASSWORD = 'local-password';
            const validate = jest.spyOn(authAdapter, 'validateCredentials').mockResolvedValue({ authenticated: true });

            const res = await service._handleLogin({ data: { username: name, password: 'local-password' } });

            expect(res.authenticated).toBe(false);
            expect(res.token).toBeUndefined();
            expect(res.message).toBe('Invalid username or password.');
            expect(validate).not.toHaveBeenCalled();
        });
    });
});
