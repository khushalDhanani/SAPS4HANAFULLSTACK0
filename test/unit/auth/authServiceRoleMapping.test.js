'use strict';

const { AuthServiceHandler, authAdapter, resetAuthEnv, capabilityReaderFor } = require('./authServiceHelper');

describe('Unit: AuthService (CAP Authentication Handler) - Role Mapping & Proxy Trust', () => {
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

    it('refuses an unlisted user when APP_ALLOW_ANY_SAP_USER is false (default)', async () => {
        process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
        process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
        const validate = jest.spyOn(authAdapter, 'validateCredentials');

        const res = await service._handleLogin({
            data: { username: 'STRANGER', password: 'any-password' }
        });

        expect(res.authenticated).toBe(false);
        expect(validate).not.toHaveBeenCalled();
    });

    it('grants no SAP-derived role when SAP role lookup is unavailable', async () => {
        process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
        process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
        process.env.APP_ALLOW_ANY_SAP_USER = 'true';
        process.env.APP_USER_ROLE_SOURCE = 'mapped';
        process.env.APP_DEFAULT_ROLES = 'Viewer';

        jest.spyOn(authAdapter, 'validateCredentials').mockResolvedValueOnce({
            authenticated: true,
            message: 'Authentication successful.',
            system: 'DS4 - Client 220'
        });

        const res = await service._handleLogin({
            data: { username: 'NEWUSER', password: 'valid-sap-password' }
        });

        expect(res.authenticated).toBe(true);
        expect(res.scopes).toEqual([]);
        expect(res.scopes).not.toContain('$XSAPPNAME.Admin');
    });

    it('never grants Admin via APP_DEFAULT_ROLES even when misconfigured (blocked at parseDefaultRoles)', () => {
        const { parseDefaultRoles } = require('../../../srv/auth/appUsers');
        expect(() => parseDefaultRoles({ APP_DEFAULT_ROLES: 'Admin' })).toThrow(/Admin/);
    });

    it('refuses an unlisted user when SAP rejects them, even with APP_ALLOW_ANY_SAP_USER=true', async () => {
        process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
        process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
        process.env.APP_ALLOW_ANY_SAP_USER = 'true';

        jest.spyOn(authAdapter, 'validateCredentials').mockResolvedValueOnce({
            authenticated: false,
            statusCode: 401,
            message: 'Invalid username or password. S/4HANA logon failed.'
        });

        const res = await service._handleLogin({
            data: { username: 'BADUSER', password: 'wrong-password' }
        });

        expect(res.authenticated).toBe(false);
        expect(res.token).toBeUndefined();
    });

    it('grants no role (no Viewer fallback) when APP_ALLOW_ANY_SAP_USER=true and APP_DEFAULT_ROLES is unset', async () => {
        process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
        process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
        process.env.APP_ALLOW_ANY_SAP_USER = 'true';

        jest.spyOn(authAdapter, 'validateCredentials').mockResolvedValueOnce({
            authenticated: true,
            message: 'Authentication successful.',
            system: 'DS4 - Client 220'
        });

        const res = await service._handleLogin({
            data: { username: 'ANYUSER', password: 'valid-sap-password' }
        });

        expect(res.authenticated).toBe(true);
        expect(res.scopes).toEqual([]);
    });

    it('derives the roles from the SAP authorization data of the BAPI_USER_GET_DETAIL roles for APP_ALLOW_ANY_SAP_USER', async () => {
        process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
        process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
        process.env.APP_ALLOW_ANY_SAP_USER = 'true';

        jest.spyOn(authAdapter, 'validateCredentials').mockResolvedValueOnce({
            authenticated: true,
            message: 'Authentication successful.',
            system: 'DS4 - Client 220'
        });

        // Test fixture: YS_SALES_LEAD carries SalesManager authorization data (READ-ONLY capability reader).
        service._capabilityReader = capabilityReaderFor({ YS_SALES_LEAD: 'SalesManager' });
        service._fetchDetail = jest.fn().mockResolvedValue({
            roles: [{ name: 'YS_SALES_LEAD' }]
        });

        const res = await service._handleLogin({
            data: { username: 'SALES_REP_1', password: 'valid-password' }
        });

        expect(res.authenticated).toBe(true);
        expect(res.scopes).toEqual(['$XSAPPNAME.SalesManager']);
        expect(service._fetchDetail).toHaveBeenCalledWith('SALES_REP_1');
        expect(service._capabilityReader.readRoleCapabilitiesViaRfc).toHaveBeenCalledWith(['YS_SALES_LEAD']);
    });

    it('does not map a ZAPP_<ROLE> SAP role by prefix: without a role-map.json entry the user gets APP_DEFAULT_ROLES', async () => {
        process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
        process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
        process.env.APP_ALLOW_ANY_SAP_USER = 'true';

        jest.spyOn(authAdapter, 'validateCredentials').mockResolvedValueOnce({
            authenticated: true,
            message: 'Authentication successful.',
            system: 'DS4 - Client 220'
        });

        service._fetchDetail = jest.fn().mockResolvedValue({
            roles: [{ name: 'ZAPP_WarehouseClerk' }]
        });

        const res = await service._handleLogin({
            data: { username: 'PREFIX_USER', password: 'valid-password' }
        });

        expect(res.authenticated).toBe(true);
        expect(res.scopes).toEqual([]);
    });

    it('withholds APP_DEFAULT_ROLES when BAPI fails or throws', async () => {
        process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
        process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
        process.env.APP_ALLOW_ANY_SAP_USER = 'true';
        process.env.APP_USER_ROLE_SOURCE = 'mapped';
        process.env.APP_DEFAULT_ROLES = 'Viewer';

        jest.spyOn(authAdapter, 'validateCredentials').mockResolvedValueOnce({
            authenticated: true,
            message: 'Authentication successful.',
            system: 'DS4 - Client 220'
        });

        service._fetchDetail = jest.fn().mockRejectedValue(new Error('RFC connection timeout'));

        const res = await service._handleLogin({
            data: { username: 'SOME_USER', password: 'valid-password' }
        });

        expect(res.authenticated).toBe(true);
        expect(res.scopes).toEqual([]);
    });

    it('explicit entries in APP_USER_ROLES override SAP role mapping', async () => {
        process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
        process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
        process.env.APP_USER_ROLES = JSON.stringify({
            overridden_user: ['WarehouseClerk']
        });

        jest.spyOn(authAdapter, 'validateCredentials').mockResolvedValueOnce({
            authenticated: true,
            message: 'Authentication successful.',
            system: 'DS4 - Client 220'
        });

        service._fetchDetail = jest.fn().mockResolvedValue({
            roles: [{ name: 'ZAPP_SALESMANAGER' }]
        });

        const res = await service._handleLogin({
            data: { username: 'OVERRIDDEN_USER', password: 'valid-password' }
        });

        expect(res.authenticated).toBe(true);
        expect(res.scopes).toEqual(['$XSAPPNAME.WarehouseClerk']);
        expect(service._fetchDetail).not.toHaveBeenCalled();
    });

    it('warns once when sign-in requests come through a reverse proxy the app does not trust', async () => {
        process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
        process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
        const LOG = require('../../../srv/common/logger')('auth');
        const warn = jest.spyOn(LOG, 'warn').mockImplementation(() => {});
        const viaProxy = {
            data: { username: 'STRANGER', password: 'any-password' },
            http: { req: { ip: '172.18.0.5', headers: { 'x-forwarded-for': '10.20.30.40' }, app: { get: () => false } } }
        };

        await service._handleLogin(viaProxy);
        await service._handleLogin(viaProxy);

        const proxyWarnings = warn.mock.calls.filter(([text]) => String(text).includes('TRUST_PROXY_HOPS'));
        expect(proxyWarnings).toHaveLength(1);
    });

    it('a user in APP_ADMIN_USERS gets Admin, and nobody gets it from SAP roles or a role map', async () => {
        process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
        process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
        process.env.APP_ALLOW_ANY_SAP_USER = 'true';

        // role-map.json can no longer name Admin (loadRoleMap accepts only ["Viewer"]); SAP data never derives it.
        const sapRoleMapper = require('../../../srv/auth/sapRoleMapper');
        expect(() => sapRoleMapper.loadRoleMap('/fake/role-map.json', { readFileSync: () => '{"Z_SAP_SUPER": ["Admin", "Viewer"]}' }))
            .toThrow(/may only map to \["Viewer"\]/);
        service._capabilityReader = capabilityReaderFor({ Z_SAP_SUPER: 'SalesManager' });

        jest.spyOn(authAdapter, 'validateCredentials').mockResolvedValue({
            authenticated: true,
            message: 'Authentication successful.',
            system: 'DS4 - Client 220'
        });

        service._fetchDetail = jest.fn().mockResolvedValue({
            roles: [{ name: 'Z_SAP_SUPER' }]
        });

        // 1. Regular user: Admin stripped
        const res1 = await service._handleLogin({
            data: { username: 'REGULAR_USER', password: 'valid-password' }
        });
        expect(res1.authenticated).toBe(true);
        expect(res1.scopes).toEqual(['$XSAPPNAME.SalesManager']);
        expect(res1.scopes).not.toContain('$XSAPPNAME.Admin');

        // 2. Admin user listed in APP_ADMIN_USERS: Admin allowed
        process.env.APP_ADMIN_USERS = 'admin_user';
        const res2 = await service._handleLogin({
            data: { username: 'ADMIN_USER', password: 'valid-password' }
        });
        expect(res2.authenticated).toBe(true);
        expect(res2.scopes).toContain('$XSAPPNAME.Admin');
    });
});
