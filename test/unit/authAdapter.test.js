const authAdapter = require('../../srv/integration/s4hana/AuthAdapter');
const connectivity = require('@sap-cloud-sdk/connectivity');

describe('Unit: AuthAdapter (S/4HANA Credential Validation)', () => {
    const originalEnvUrl = process.env.S4_DESTINATION_URL;
    const originalEnvClient = process.env.S4_CLIENT;
    const originalEnvSystem = process.env.S4_SYSTEM_NAME;

    beforeEach(() => {
        delete process.env.S4_SYSTEM_NAME;
        process.env.S4_CLIENT = '220';
        authAdapter.client.destinationName = '';
    });

    afterEach(() => {
        if (originalEnvUrl !== undefined) {
            process.env.S4_DESTINATION_URL = originalEnvUrl;
        } else {
            delete process.env.S4_DESTINATION_URL;
        }
        if (originalEnvClient !== undefined) {
            process.env.S4_CLIENT = originalEnvClient;
        } else {
            delete process.env.S4_CLIENT;
        }
        if (originalEnvSystem !== undefined) {
            process.env.S4_SYSTEM_NAME = originalEnvSystem;
        } else {
            delete process.env.S4_SYSTEM_NAME;
        }
        jest.restoreAllMocks();
    });

    describe('validateCredentials', () => {
        it('should return error when username is missing or empty', async () => {
            const res1 = await authAdapter.validateCredentials('', 'secret');
            expect(res1.authenticated).toBe(false);
            expect(res1.statusCode).toBe(400);
            expect(res1.message).toContain('Username is required');

            const res2 = await authAdapter.validateCredentials(null, 'secret');
            expect(res2.authenticated).toBe(false);
            expect(res2.statusCode).toBe(400);
        });

        it('should return error when password is missing or empty', async () => {
            const res1 = await authAdapter.validateCredentials('CB9980000001', '');
            expect(res1.authenticated).toBe(false);
            expect(res1.statusCode).toBe(400);
            expect(res1.message).toContain('Password is required');

            const res2 = await authAdapter.validateCredentials('CB9980000001', null);
            expect(res2.authenticated).toBe(false);
            expect(res2.statusCode).toBe(400);
        });

        it('should return 500 if destination URL cannot be resolved', async () => {
            jest.spyOn(authAdapter, '_getDestination').mockResolvedValueOnce(null);

            const res = await authAdapter.validateCredentials('CB9980000001', 'secret');
            expect(res.authenticated).toBe(false);
            expect(res.statusCode).toBe(500);
            expect(res.message).toContain('S/4HANA system is not configured');
        });

        it('should return authenticated: true when the read-only catalog GET with the caller credentials answers 200', async () => {
            const execute = jest.fn().mockResolvedValueOnce({ status: 200, data: {} });

            const res = await authAdapter.validateCredentials('cb9980000001', 'Welcome123!', {
                baseUrl: 'http://s4hana.example.corp:8000',
                client: '220',
                executeHttpRequest: execute
            });

            expect(res).toMatchObject({ authenticated: true, statusCode: 200, system: 'DEV - Client 220', client: '220' });
            expect(execute).toHaveBeenCalledTimes(1);
            const [destination, config] = execute.mock.calls[0];
            expect(destination).toMatchObject({ url: 'http://s4hana.example.corp:8000', username: 'cb9980000001', password: 'Welcome123!', authentication: 'BasicAuthentication' });
            expect(config.method).toBe('get');
            expect(config.url).toBe('/sap/opu/odata/IWFND/CATALOGSERVICE;v=2/ServiceCollection?$top=1&sap-client=220');
        });

        it('should return 401 when S/4 Gateway rejects credentials', async () => {
            const mockFetch = jest.fn().mockResolvedValueOnce({
                ok: false,
                status: 401
            });

            const res = await authAdapter.validateCredentials('baduser', 'wrongpass', {
                baseUrl: 'http://s4hana.example.corp:8000',
                fetchFn: mockFetch
            });

            expect(res.authenticated).toBe(false);
            expect(res.statusCode).toBe(401);
            expect(res.message).toContain('Invalid username or password');
        });

        it('accepts the sign-in when SAP logs the user on but refuses the catalog read (HTTP 403)', async () => {
            const mockFetch = jest.fn().mockResolvedValueOnce({
                ok: false,
                status: 403
            });

            const res = await authAdapter.validateCredentials('nocataloguser', 'pass', {
                baseUrl: 'http://s4hana.example.corp:8000',
                fetchFn: mockFetch
            });

            expect(res.authenticated).toBe(true);
            expect(res.statusCode).toBe(403);
            expect(res.catalogAuthorized).toBe(false);
            expect(res.client).toBe('220');
            expect(res.message).toBe('Authentication successful.');
        });

        describe('server-side log of the SAP answer (the user sees none of it)', () => {
            const LOG = require('../../srv/common/logger')('auth');
            let warn;
            let error;
            beforeEach(() => {
                warn = jest.spyOn(LOG, 'warn').mockImplementation(() => {});
                error = jest.spyOn(LOG, 'error').mockImplementation(() => {});
            });
            afterEach(() => jest.restoreAllMocks());
            const check = (fetchFn) => authAdapter.validateCredentials('JSmith', 'made-up-own-password', {
                baseUrl: 'http://s4hana.example.corp:8000', fetchFn
            });
            const logged = () => JSON.stringify([...warn.mock.calls, ...error.mock.calls]);

            it('logs HTTP 401 with the user name', async () => {
                const res = await check(jest.fn().mockResolvedValueOnce({ ok: false, status: 401 }));
                expect(warn).toHaveBeenCalledWith("S/4HANA sign-in check for 'jsmith': HTTP 401 (SAP did not accept the user name and password)");
                expect(res.message).toBe('Invalid username or password. S/4HANA logon failed (check credentials or SU01 lock status).');
            });

            it('logs HTTP 403 as a refused catalog read with the password accepted, not as 401', async () => {
                await check(jest.fn().mockResolvedValueOnce({ ok: false, status: 403 }));
                expect(warn).toHaveBeenCalledWith(expect.stringContaining("sign-in check for 'jsmith': HTTP 403 (password accepted"));
                expect(warn).toHaveBeenCalledWith(expect.stringContaining('/IWFND/CATALOGSERVICE'));
                expect(logged()).not.toContain('HTTP 401');
            });

            it('logs a network error with its code, and an unexpected status with its number', async () => {
                await check(jest.fn().mockRejectedValueOnce(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' })));
                expect(error).toHaveBeenCalledWith(
                    "S/4HANA connection error during the sign-in check for 'jsmith' (no HTTP answer, ECONNREFUSED):", 'connect ECONNREFUSED'
                );

                await check(jest.fn().mockResolvedValueOnce({ ok: false, status: 500 }));
                expect(error).toHaveBeenCalledWith("S/4HANA sign-in check for 'jsmith': unexpected HTTP 500");
            });

            it('never logs the password, and logs nothing for an accepted sign-in', async () => {
                for (const answer of [{ ok: false, status: 401 }, { ok: false, status: 403 }, { ok: false, status: 500 }]) {
                    await check(jest.fn().mockResolvedValueOnce(answer));
                }
                await check(jest.fn().mockRejectedValueOnce(new Error('socket hang up')));
                expect(logged()).not.toContain('made-up-own-password');

                warn.mockClear(); error.mockClear();
                const ok = await check(jest.fn().mockResolvedValueOnce({ ok: true, status: 200, data: {} }));
                expect(ok.authenticated).toBe(true);
                expect(warn).not.toHaveBeenCalled();
                expect(error).not.toHaveBeenCalled();
            });
        });

        it('should handle network connection failures with 503 Service Unavailable', async () => {
            const mockFetch = jest.fn().mockRejectedValueOnce(new Error('ECONNREFUSED'));

            const res = await authAdapter.validateCredentials('cb9980000001', 'pass', {
                baseUrl: 'http://s4hana.example.corp:8000',
                fetchFn: mockFetch
            });

            expect(res.authenticated).toBe(false);
            expect(res.statusCode).toBe(503);
            expect(res.message).toContain('Cannot connect to S/4HANA system');
        });

        it.each([
            ['the address is not on the certificate', "Hostname/IP does not match certificate's altnames: IP: 10.0.0.1 is not in the cert's list: "],
            ['the certificate is not trusted', 'self-signed certificate; if the root CA is installed locally, try running Node.js with --use-system-ca'],
            ['the certificate chain cannot be verified', 'unable to verify the first certificate']
        ])('names the certificate, not the network, when %s, and never shows the address', async (_name, message) => {
            const mockFetch = jest.fn().mockRejectedValueOnce(new Error(message));

            const res = await authAdapter.validateCredentials('cb9980000001', 'pass', {
                baseUrl: 'https://s4hana.example.corp:44300',
                fetchFn: mockFetch
            });

            expect(res).toMatchObject({ authenticated: false, statusCode: 503 });
            expect(res.message).toContain('certificate');
            expect(res.message).toContain('S4_DESTINATION_URL');
            expect(res.message).not.toContain('network connectivity');
            expect(res.message).not.toContain('10.0.0.1');
        });

        it('should handle unexpected HTTP error status from Gateway', async () => {
            const mockFetch = jest.fn().mockResolvedValueOnce({
                ok: false,
                status: 502
            });

            const res = await authAdapter.validateCredentials('cb9980000001', 'pass', {
                baseUrl: 'http://s4hana.example.corp:8000',
                fetchFn: mockFetch
            });

            expect(res.authenticated).toBe(false);
            expect(res.statusCode).toBe(502);
            expect(res.message).toContain('unexpected response (HTTP 502)');
        });

        it('should execute catalog query via SAP Cloud SDK executeHttpRequest', async () => {
            const mockExecuteHttp = jest.fn().mockResolvedValueOnce({
                status: 200,
                data: { d: { results: [{ ServiceUrl: '/sap/opu/odata/sap/C_PURCHASEORDER_FS_SRV' }] } }
            });

            const res = await authAdapter.validateCredentials('cb9980000001', 'Welcome123!', {
                baseUrl: 'https://s4hana-btp.corp:44300',
                client: '100',
                executeHttpRequest: mockExecuteHttp
            });

            expect(res.authenticated).toBe(true);
            expect(res.statusCode).toBe(200);
            expect(res.system).toBe('DEV - Client 100');
            expect(mockExecuteHttp).toHaveBeenCalledTimes(1);

            const [calledDest, calledConfig] = mockExecuteHttp.mock.calls[0];
            expect(calledDest.url).toBe('https://s4hana-btp.corp:44300');
            expect(calledDest.username).toBe('cb9980000001');
            expect(calledDest.password).toBe('Welcome123!');
            expect(calledDest.authentication).toBe('BasicAuthentication');
            expect(calledConfig.method).toBe('get');
            expect(calledConfig.url).toContain('sap-client=100');
        });

        it('resolves the SAP destination only once during credential validation', async () => {
            const destination = { url: 'https://s4hana.example.corp:44300/' };
            const resolveDestination = jest.fn().mockResolvedValue(destination);
            const execute = jest.fn().mockResolvedValue({ status: 200, data: {} });
            const adapter = new authAdapter.AuthAdapter({
                client: {
                    destinationName: 'S4HANA_TEST',
                    resolveDestination,
                    _execute: execute
                }
            });

            const result = await adapter.validateCredentials('KUSER', 'own-password', { client: '100' });

            expect(result.authenticated).toBe(true);
            expect(resolveDestination).toHaveBeenCalledTimes(1);
            expect(execute.mock.calls[0][0].url).toBe('https://s4hana.example.corp:44300');
        });

        it('should build system label dynamically from S4_SYSTEM_NAME and S4_CLIENT environment variables', async () => {
            process.env.S4_SYSTEM_NAME = 'S4HANA_DEV';
            process.env.S4_CLIENT = '300';
            const mockFetch = jest.fn().mockResolvedValueOnce({
                ok: true,
                status: 200
            });

            const res = await authAdapter.validateCredentials('cb9980000001', 'Welcome123!', {
                baseUrl: 'http://s4hana.example.corp:8000',
                fetchFn: mockFetch
            });

            expect(res.authenticated).toBe(true);
            expect(res.system).toBe('S4HANA_DEV - Client 300');
            expect(res.client).toBe('300');
        });

        it('should support options.systemName override', async () => {
            const mockFetch = jest.fn().mockResolvedValueOnce({
                ok: true,
                status: 200
            });

            const res = await authAdapter.validateCredentials('cb9980000001', 'Welcome123!', {
                baseUrl: 'http://s4hana.example.corp:8000',
                client: '100',
                systemName: 'PRD',
                fetchFn: mockFetch
            });

            expect(res.authenticated).toBe(true);
            expect(res.system).toBe('PRD - Client 100');
        });
    });

    describe('Destination Resolution', () => {
        it('should resolve base URL from process.env.S4_DESTINATION_URL and trim trailing slashes', async () => {
            process.env.S4_DESTINATION_URL = 'http://s4.example.test:8000///';
            const { url } = await authAdapter._getDestination();
            expect(url).toBe('http://s4.example.test:8000');
        });

        it('should resolve base URL from the registered destination when env is unset', async () => {
            delete process.env.S4_DESTINATION_URL;
            authAdapter.client.destinationName = 'S4HANA_DEST';
            jest.spyOn(connectivity, 'getDestination').mockResolvedValueOnce({
                url: 'https://my-btp-destination.corp:443/'
            });

            const { url } = await authAdapter._getDestination();
            expect(url).toBe('https://my-btp-destination.corp:443/');
        });

        it('should prioritize the registered destination over local environment variables', async () => {
            process.env.S4_DESTINATION_URL = 'http://local-env:8000';
            authAdapter.client.destinationName = 'S4HANA_DEST';
            jest.spyOn(connectivity, 'getDestination').mockResolvedValueOnce({
                url: 'https://btp-managed-destination.corp:443/'
            });

            const { url } = await authAdapter._getDestination();
            expect(url).toBe('https://btp-managed-destination.corp:443/');
        });
    });
});
