'use strict';

/**
 * A user whose password SAP accepts but who may not read the Gateway service catalog (HTTP 403 on
 * /IWFND/CATALOGSERVICE, no Fiori/Gateway role) signs in, with the roles mapped from his SAP roles; it is not
 * counted as a failed attempt. A wrong password (401) is still refused.
 */

const { AuthServiceHandler, authAdapter, resetAuthEnv } = require('./authServiceHelper');
const sapSessionStore = require('../../../srv/auth/sapSessionStore');
const loginThrottle = require('../../../srv/auth/loginThrottle');

describe('Unit: AuthService - sign-in when SAP refuses only the catalog read (HTTP 403)', () => {
    let service;
    const originalEnv = { ...process.env };
    const login = (username) => service._handleLogin({ data: { username, password: 'made-up-own-sap-password' } });

    beforeEach(() => {
        service = new AuthServiceHandler();
        resetAuthEnv();
        process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
        process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
        process.env.APP_ALLOW_ANY_SAP_USER = 'true';
        service._fetchDetail = jest.fn().mockResolvedValue({ roles: [{ name: 'Z_SALES_GROUP_L1' }] });
    });

    afterEach(async () => {
        process.env = { ...originalEnv };
        jest.restoreAllMocks();
        await sapSessionStore.clearAll();
    });

    test('signs the user in with the SAP-mapped roles and records no failed attempt', async () => {
        const realCheck = authAdapter.validateCredentials.bind(authAdapter);
        jest.spyOn(authAdapter, 'validateCredentials').mockImplementation((u, p) => realCheck(u, p, {
            baseUrl: 'http://s4hana.example.corp:8000',
            client: '100',
            fetchFn: jest.fn().mockResolvedValueOnce({ ok: false, status: 403 })
        }));
        const recordFailure = jest.spyOn(loginThrottle, 'recordFailure');

        const res = await login('NOCATALOG');

        expect(res.authenticated).toBe(true);
        expect(service._fetchDetail).toHaveBeenCalled();
        expect(recordFailure).not.toHaveBeenCalled();
    });

    test('a wrong password (401) is still refused and counted', async () => {
        jest.spyOn(authAdapter, 'validateCredentials').mockResolvedValue({ authenticated: false, statusCode: 401, message: 'Invalid username or password.' });
        const recordFailure = jest.spyOn(loginThrottle, 'recordFailure');

        const res = await login('NOCATALOG');

        expect(res.authenticated).toBe(false);
        expect(recordFailure).toHaveBeenCalled();
    });
});
