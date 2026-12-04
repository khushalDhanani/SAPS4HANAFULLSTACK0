'use strict';

/**
 * The password reaches SAP and the per-user session exactly as typed: leading or trailing spaces are never
 * trimmed, because SAP decides whether they belong to the password. An empty or all-blank password is refused
 * without asking SAP.
 */

const { AuthServiceHandler, authAdapter, resetAuthEnv } = require('./authServiceHelper');
const sapSessionStore = require('../../../srv/auth/sapSessionStore');

const PASSWORD_WITH_SPACES = '  made-up pw  ';

describe('AuthAdapter.validateCredentials sends the password as typed', () => {
    test('the Basic credentials carry the untrimmed password', async () => {
        const execute = jest.fn().mockResolvedValue({ status: 200, data: {} });
        const res = await authAdapter.validateCredentials('jsmith', PASSWORD_WITH_SPACES, {
            baseUrl: 'http://s4hana.example.corp:8000', client: '100', destination: {}, executeHttpRequest: execute
        });

        expect(res.authenticated).toBe(true);
        expect(execute.mock.calls[0][0]).toEqual(expect.objectContaining({ username: 'jsmith', password: PASSWORD_WITH_SPACES }));
    });

    test('an all-blank password is refused without calling SAP', async () => {
        const execute = jest.fn();
        const res = await authAdapter.validateCredentials('jsmith', '   ', {
            baseUrl: 'http://s4hana.example.corp:8000', client: '100', destination: {}, executeHttpRequest: execute
        });

        expect(res).toMatchObject({ authenticated: false, statusCode: 400 });
        expect(execute).not.toHaveBeenCalled();
    });
});

describe('Unit: AuthService - the password is not trimmed on its way to SAP and the session', () => {
    let service;
    const originalEnv = { ...process.env };

    beforeEach(() => {
        service = new AuthServiceHandler();
        resetAuthEnv();
        process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
        process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
        process.env.APP_ALLOW_ANY_SAP_USER = 'true';
        service._fetchDetail = jest.fn().mockResolvedValue({ roles: [] });
    });

    afterEach(async () => {
        process.env = { ...originalEnv };
        jest.restoreAllMocks();
        await sapSessionStore.clearAll();
    });

    test('SAP and the session get the password as typed', async () => {
        const check = jest.spyOn(authAdapter, 'validateCredentials').mockResolvedValue({ authenticated: true, message: 'ok', system: 'DS4' });
        const createSession = jest.spyOn(sapSessionStore, 'createSession');

        const res = await service._handleLogin({ data: { username: 'spaceuser', password: PASSWORD_WITH_SPACES } });

        expect(res.authenticated).toBe(true);
        expect(check).toHaveBeenCalledWith('spaceuser', PASSWORD_WITH_SPACES);
        expect(createSession).toHaveBeenCalledWith(expect.objectContaining({ password: PASSWORD_WITH_SPACES }));
    });

    test('an all-blank password is refused before SAP is asked', async () => {
        const check = jest.spyOn(authAdapter, 'validateCredentials');

        const res = await service._handleLogin({ data: { username: 'spaceuser', password: '   ' } });

        expect(res).toEqual({ authenticated: false, message: 'Password is required.' });
        expect(check).not.toHaveBeenCalled();
    });

    test('the SAP connection password is still refused when typed with surrounding spaces', async () => {
        process.env.S4_PASSWORD = 'made-up-connection-pw';
        const check = jest.spyOn(authAdapter, 'validateCredentials');

        const res = await service._handleLogin({ data: { username: 'spaceuser', password: ' made-up-connection-pw ' } });

        expect(res.authenticated).toBe(false);
        expect(check).not.toHaveBeenCalled();
    });
});
