'use strict';

/**
 * Sign-in runs the SAP check of the PM notification types for a MaintenanceUser who is not Admin, and stores the
 * result with the session; a failed check stores "none allowed" (fail closed) and does not block the sign-in.
 */

const { AuthServiceHandler, authAdapter, resetAuthEnv, FIXTURE_SAP_ROLES, capabilityReaderFor } = require('./authServiceHelper');
const sapSessionStore = require('../../../srv/auth/sapSessionStore');

describe('Unit: AuthService - PM notification types checked at sign-in', () => {
    let service;
    let createSession;
    const originalEnv = { ...process.env };

    const login = (username) => service._handleLogin({ data: { username, password: 'made-up-own-sap-password' } });
    const sapRoles = (...names) => { service._fetchDetail = jest.fn().mockResolvedValue({ roles: names.map((name) => ({ name })) }); };

    beforeEach(() => {
        service = new AuthServiceHandler();
        service._capabilityReader = capabilityReaderFor(FIXTURE_SAP_ROLES);
        resetAuthEnv();
        process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
        process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
        process.env.APP_ALLOW_ANY_SAP_USER = 'true';
        jest.spyOn(authAdapter, 'validateCredentials').mockResolvedValue({ authenticated: true, message: 'ok', system: 'DS4' });
        createSession = jest.spyOn(sapSessionStore, 'createSession');
    });

    afterEach(async () => {
        process.env = { ...originalEnv };
        jest.restoreAllMocks();
        await sapSessionStore.clearAll();
    });

    test('a MaintenanceUser gets the types SAP allows', async () => {
        sapRoles('Z_FX_PM');
        service._fetchNotificationTypes = jest.fn().mockResolvedValue(['BD', 'PD']);

        expect((await login('PMUSER')).authenticated).toBe(true);
        expect(service._fetchNotificationTypes).toHaveBeenCalledWith('PMUSER');
        expect(createSession).toHaveBeenCalledWith(expect.objectContaining({ pmNotificationTypes: { ok: true, types: ['BD', 'PD'] } }));
    });

    test('a failed check still signs the user in, with no type allowed, and logs a warning', async () => {
        sapRoles('Z_FX_PM');
        service._fetchNotificationTypes = jest.fn().mockRejectedValue(new Error('RFC_COMMUNICATION_FAILURE'));
        const LOG = require('../../../srv/common/logger')('auth');
        const warn = jest.spyOn(LOG, 'warn').mockImplementation(() => {});

        expect((await login('PMUSER')).authenticated).toBe(true);
        expect(createSession).toHaveBeenCalledWith(expect.objectContaining({ pmNotificationTypes: { ok: false, types: [] } }));
        expect(warn.mock.calls.some(([text]) => /PM notification types of 'pmuser' could not be checked/.test(text))).toBe(true);
    });

    test('no check for a user without MaintenanceUser, nor for Admin', async () => {
        sapRoles('Z_FX_SALES');
        service._fetchNotificationTypes = jest.fn();
        await login('SALESUSER');
        expect(createSession).toHaveBeenLastCalledWith(expect.objectContaining({ pmNotificationTypes: null }));

        process.env.APP_ADMIN_USERS = 'boss';
        sapRoles('Z_FX_PM');
        await login('BOSS');
        expect(createSession).toHaveBeenLastCalledWith(expect.objectContaining({ pmNotificationTypes: null }));
        expect(service._fetchNotificationTypes).not.toHaveBeenCalled();
    });
});
