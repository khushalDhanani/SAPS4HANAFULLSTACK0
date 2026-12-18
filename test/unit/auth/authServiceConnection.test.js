'use strict';

const { AuthServiceHandler, authAdapter, loginThrottle, resetAuthEnv } = require('./authServiceHelper');

describe('Unit: AuthService (CAP Authentication Handler) - Connection Security & Throttling', () => {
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

    describe.each(['[development]', '[test]'])('mocked users in the %s profile', (profile) => {
        const { cds: config } = require('../../../package.json');
        const MockedUsers = require('@sap/cds/lib/srv/middlewares/auth/mocked-users');
        const builtIn = { alice: {}, bob: {}, carol: {}, dave: {}, erin: {}, fred: {}, me: {}, yves: {}, '*': true };
        const users = () => MockedUsers({ users: { ...builtIn, ...JSON.parse(JSON.stringify(config.requires.auth[profile].users)) } });

        it.each(['alice', 'bob', 'carol', 'dave', 'eve', 'erin', 'fred', 'me', 'yves', 'any-other-name'])('refuses %s', (name) => {
            expect(users().verify(name, '').failed).toBeDefined();
        });

        it('names no user in the development profile; the test profile keeps only its khushal fixture', () => {
            // No user name in the development configuration (Admin comes from APP_ADMIN_USERS / APP_USERS_FILE only).
            const expected = profile === '[test]' ? ['khushal'] : [];
            expect(Object.entries(config.requires.auth[profile].users).filter(([, v]) => v !== false).map(([k]) => k)).toEqual(expected);
        });
    });

    it('should reject login for khushal when password is missing or wrong', async () => {
        jest.spyOn(authAdapter, 'validateCredentials').mockResolvedValue({ authenticated: false, message: 'Invalid username or password.' });
        process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
        process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
        process.env.LOCAL_DEV_PASSWORD = 'local-password';

        const req1 = { data: { username: 'khushal', password: '' } };
        const res1 = await service._handleLogin(req1);
        expect(res1.authenticated).toBe(false);
        expect(res1.message).toContain('Password is required');

        const req2 = { data: { username: 'khushal', password: 'wrongpassword' } };
        const res2 = await service._handleLogin(req2);
        expect(res2.authenticated).toBe(false);
        expect(res2.message).toContain('Invalid username or password');
    });

    it('parallel sign-ins for one user reach SAP at most LOGIN_MAX_FAILURES_PER_USER times', async () => {
        process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
        process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
        let answer;
        const sapAnswered = new Promise((resolve) => { answer = resolve; });
        const validate = jest.spyOn(authAdapter, 'validateCredentials').mockImplementation(async () => {
            await sapAnswered;
            return { authenticated: false, message: 'Invalid username or password.' };
        });

        const attempts = Array.from({ length: 10 }, () => service._handleLogin({ data: { username: 'khushal', password: 'wrongpassword' } }));
        await new Promise((resolve) => setImmediate(resolve));
        answer();
        const results = await Promise.all(attempts);

        expect(validate).toHaveBeenCalledTimes(3);
        expect(results.every((r) => r.authenticated === false)).toBe(true);
        expect(results.filter((r) => /Too many failed sign-in attempts/.test(r.message))).toHaveLength(7);
        // The held places are given back: the 3 recorded failures alone now block the user.
        expect(loginThrottle._pending.size).toBe(0);
        expect(loginThrottle.check('khushal', '').allowed).toBe(false);
    });

    it('gives the held place back when SAP throws, so the attempt does not count', async () => {
        process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
        process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
        jest.spyOn(authAdapter, 'validateCredentials').mockRejectedValue(new Error('connection reset'));
        await expect(service._handleLogin({ data: { username: 'khushal', password: 'pw' } })).rejects.toThrow('connection reset');
        expect(loginThrottle._pending.size).toBe(0);
        expect(loginThrottle.check('khushal', '').allowed).toBe(true);
    });

    it('never accepts the SAP connection password (S4_PASSWORD) as a login password', async () => {
        process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
        process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
        process.env.S4_USERNAME = 'SAPCONN';
        process.env.S4_PASSWORD = 'made-up-connection-password';
        process.env.LOCAL_DEV_PASSWORD = 'local-password';
        process.env.S4_CLIENT = '220';
        const validate = jest.spyOn(authAdapter, 'validateCredentials').mockResolvedValue({ authenticated: true });

        const res = await service._handleLogin({ data: { username: 'KHUSHAL', password: 'made-up-connection-password' } });
        expect(res.authenticated).toBe(false);
        expect(res.token).toBeUndefined();
        expect(res.message).toBe('Invalid username or password.');
        expect(validate).not.toHaveBeenCalled();

        const local = await service._handleLogin({ data: { username: 'TEST-CLERK-1120', password: 'local-password' } });
        expect(local.authenticated).toBe(true);
        expect(local.system).toBe('DEV - Client 220');
    });

    it.each([
        ['in no sign-in list', {}],
        ['listed in APP_USER_ROLES', { APP_USER_ROLES: '{"custom_dev_user":["Viewer"]}' }],
        ['with APP_ALLOW_ANY_SAP_USER on', { APP_ALLOW_ANY_SAP_USER: 'true' }],
        ['under cap-local with the local password', { APP_ROLE: 'cap-local', APP_USER_ROLES: '{"custom_dev_user":["Viewer"]}', LOCAL_DEV_PASSWORD: 'made-up-connection-password' }]
    ])('the SAP connection user (S4_USERNAME) can never sign in: %s', async (_case, env) => {
        process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
        process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
        process.env.S4_USERNAME = 'custom_dev_user';
        process.env.S4_PASSWORD = 'made-up-connection-password';
        Object.assign(process.env, env);
        const validate = jest.spyOn(authAdapter, 'validateCredentials').mockResolvedValue({ authenticated: true });

        for (const [username, password] of [
            ['CUSTOM_DEV_USER', 'made-up-connection-password'],
            ['custom_dev_user', 'made-up-connection-password'],
            ['Custom_Dev_User', 'any-other-password']
        ]) {
            loginThrottle.reset();
            const res = await service._handleLogin({ data: { username, password } });
            expect(res.authenticated).toBe(false);
            expect(res.token).toBeUndefined();
            expect(res.message).toBe('Invalid username or password.');
        }
        expect(validate).not.toHaveBeenCalled();
    });

    it('refuses the connection password for any other user in every branch, and counts the attempt', async () => {
        process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
        process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
        process.env.S4_USERNAME = 'SAPCONN';
        process.env.S4_PASSWORD = 'made-up-connection-password';
        const validate = jest.spyOn(authAdapter, 'validateCredentials').mockResolvedValue({ authenticated: true });
        const attempt = (username) => service._handleLogin({ data: { username, password: ' made-up-connection-password ' } });

        process.env.APP_USER_ROLES = '{"LISTED_USER":["Viewer"]}';
        expect((await attempt('LISTED_USER')).authenticated).toBe(false);
        process.env.APP_ALLOW_ANY_SAP_USER = 'true';
        expect((await attempt('UNLISTED_USER')).authenticated).toBe(false);
        process.env.APP_ROLE = 'cap-local';
        process.env.LOCAL_DEV_PASSWORD = 'made-up-connection-password';
        expect((await attempt('LISTED_USER')).authenticated).toBe(false);
        expect(validate).not.toHaveBeenCalled();

        delete process.env.APP_ROLE;
        await attempt('LISTED_USER');
        expect(loginThrottle.check('LISTED_USER', '').allowed).toBe(false);
    });

    it('stops asking SAP after three wrong passwords for a user, and a success clears the count', async () => {
        process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
        process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
        process.env.LOCAL_DEV_PASSWORD = 'local-password';
        const validate = jest.spyOn(authAdapter, 'validateCredentials').mockResolvedValue({
            authenticated: false, statusCode: 401, message: 'Invalid username or password.'
        });
        const attempt = (password) => service._handleLogin({ data: { username: 'test-clerk-1120', password } });

        await attempt('wrong-1');
        await attempt('wrong-2');
        expect((await attempt('local-password')).authenticated).toBe(true);

        await attempt('wrong-1');
        await attempt('wrong-2');
        await attempt('wrong-3');
        expect(validate).toHaveBeenCalledTimes(5);

        const blocked = await attempt('wrong-4');
        expect(blocked.authenticated).toBe(false);
        expect(blocked.message).toContain('Too many failed sign-in attempts');
        expect(validate).toHaveBeenCalledTimes(5);

        expect((await attempt('local-password')).authenticated).toBe(false);
    });

    it('does not count an unreachable SAP system as a failed attempt', async () => {
        process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
        process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
        const validate = jest.spyOn(authAdapter, 'validateCredentials').mockResolvedValue({
            authenticated: false, statusCode: 503, message: 'Cannot connect to S/4HANA system.'
        });

        for (let i = 0; i < 6; i++) await service._handleLogin({ data: { username: 'khushal', password: 'x' } });

        expect(validate).toHaveBeenCalledTimes(6);
    });

    it('refuses khushal with a wrong password and asks SAP, instead of accepting any password', async () => {
        process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
        process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
        process.env.LOCAL_DEV_PASSWORD = 'mock-password';
        process.env.S4_PASSWORD = 'real-password';
        const validate = jest.spyOn(authAdapter, 'validateCredentials').mockResolvedValue({
            authenticated: false,
            message: 'Invalid username or password.'
        });

        const res = await service._handleLogin({ data: { username: 'KHUSHAL', password: 'not-the-password' } });

        expect(res.authenticated).toBe(false);
        expect(res.token).toBeUndefined();
        expect(validate).toHaveBeenCalledWith('KHUSHAL', 'not-the-password');
    });

    it('should validate a user listed in APP_USER_ROLES against authAdapter and grant the listed roles', async () => {
        process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
        process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
        process.env.APP_USER_ROLES = JSON.stringify({ real_sap_user: ['Viewer'] });

        jest.spyOn(authAdapter, 'validateCredentials').mockResolvedValueOnce({
            authenticated: true,
            message: 'Authentication successful.',
            system: 'PRD - Client 220'
        });

        const req = {
            data: { username: 'REAL_SAP_USER', password: 'realpassword' }
        };

        const res = await service._handleLogin(req);
        expect(res.authenticated).toBe(true);
        expect(res.username).toBe('REAL_SAP_USER');
        expect(res.token).toBeDefined();
        expect(res.scopes).toEqual(['$XSAPPNAME.Viewer']);
        expect(authAdapter.validateCredentials).toHaveBeenCalledWith('REAL_SAP_USER', 'realpassword');
    });

    it('should build system label dynamically from S4_SYSTEM_NAME and S4_CLIENT in user profile and login', async () => {
        process.env.ENABLE_DEV_TOKEN_ISSUER = 'true';
        process.env.LOCAL_AUTH_SECRET = 'secret1234567890-padded-to-32-characters';
        process.env.S4_SYSTEM_NAME = 'S4HANA_DEV';
        process.env.S4_CLIENT = '300';
        process.env.LOCAL_DEV_PASSWORD = 'local-password';

        const req = {
            data: { username: 'test-clerk-1120', password: 'local-password' }
        };

        const res = await service._handleLogin(req);
        expect(res.system).toBe('S4HANA_DEV - Client 300');

        const infoRes = await service._handleGetUserInfo({
            user: { id: 'khushal', _is_anonymous: false, roles: ['Viewer'] }
        });
        expect(infoRes.system).toBe('S4HANA_DEV - Client 300');
    });
});
