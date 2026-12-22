'use strict';

const cds = require('@sap/cds');
const { registerHealth, extractUser, hasAdminRole } = require('../../../srv/common/health');
const { applyBearerToken } = require('../../../srv/auth/localTokenUtil');

describe('srv/common/health helpers & diagnostics handler', () => {
    function makeRes() {
        const res = { statusCode: 200, headers: {}, body: null };
        res.set = (k, v) => { res.headers[k] = v; return res; };
        res.status = (code) => { res.statusCode = code; return res; };
        res.json = (payload) => { res.body = payload; return res; };
        return res;
    }

    test('hasAdminRole checks user.is() and user.roles array', () => {
        expect(hasAdminRole(null)).toBe(false);
        expect(hasAdminRole({ is: (r) => r === 'Admin' })).toBe(true);
        expect(hasAdminRole({ is: () => false })).toBe(false);
        expect(hasAdminRole({ roles: ['Viewer', 'Admin'] })).toBe(true);
        expect(hasAdminRole({ roles: ['Viewer'] })).toBe(false);
        expect(hasAdminRole({})).toBe(false);
    });

    test('extractUser resolves req.user, Bearer token, cds.context.user, or null', () => {
        expect(extractUser({ user: { id: 'u1' } })).toEqual({ id: 'u1' });

        const prevCtx = cds.context;
        cds.context = { user: { id: 'ctx-user' } };
        expect(extractUser({ user: { _is_anonymous: true }, headers: {} })).toEqual({ id: 'ctx-user' });
        cds.context = prevCtx;

        expect(extractUser({ headers: { authorization: 'Bearer invalid.token' } })).toBeNull();
    });

    test('a long run of blanks in the Authorization header is refused at once', () => {
        const authorization = `Bearer${'\t'.repeat(200000)}\n`;
        const started = Date.now();
        expect(extractUser({ headers: { authorization } })).toBeNull();
        applyBearerToken({ headers: { authorization } }, {}, () => {});
        expect(Date.now() - started).toBeLessThan(1000);
    });

    test('handleDiagnostics enforces auth, Admin role, and maps runner 200/502/500 responses', async () => {
        const routes = new Map();
        const app = { get: (p, ...fns) => routes.set(p, fns.at(-1)) };
        const runner = jest.fn();
        registerHealth(app, {
            includePublic: false,
            includeDiagnostics: true,
            diagnosticsRunner: runner,
            startupLog: null
        });
        const handler = routes.get('/admin/diagnostics/sap');

        // 1. Unauthenticated -> 401
        const res401 = makeRes();
        await handler({ headers: {}, query: {} }, res401);
        expect(res401.statusCode).toBe(401);
        expect(res401.body.error).toBe('AUTHENTICATION_REQUIRED');

        // 2. Non-Admin (with no cds.db) -> 403
        const prevDb = cds.db;
        cds.db = null;
        try {
            const res403 = makeRes();
            await handler({ user: { id: 'viewer', roles: ['Viewer'] }, headers: {}, query: {} }, res403);
            expect(res403.statusCode).toBe(403);

            // 3. Admin + includeServices=true + scope=user -> 200
            runner.mockResolvedValueOnce({ overallStatus: 'OK' });
            const res200 = makeRes();
            await handler({
                user: { id: 'adm', roles: ['Admin'] },
                headers: {},
                query: { channel: 'odata', includeServices: 'true', scope: 'user' }
            }, res200);
            expect(res200.statusCode).toBe(200);
            expect(runner).toHaveBeenCalledWith({
                channel: 'odata',
                user: 'adm',
                includeServices: true,
                odataOptions: {}
            });

            // 4. overallStatus === 'FAILED' -> 502 + default allowSystemCredentials
            runner.mockResolvedValueOnce({ overallStatus: 'FAILED' });
            const res502 = makeRes();
            await handler({
                user: { id: 'adm', roles: ['Admin'] },
                headers: {},
                query: { includeServices: 'true' }
            }, res502);
            expect(res502.statusCode).toBe(502);
            expect(runner).toHaveBeenLastCalledWith({
                channel: 'all',
                user: 'adm',
                includeServices: true,
                odataOptions: { allowSystemCredentials: true }
            });

            // 5. Runner throws -> 500
            runner.mockRejectedValueOnce(new Error('Runner crash\nstack'));
            const res500 = makeRes();
            await handler({ user: { id: 'adm', roles: ['Admin'] }, headers: {}, query: {} }, res500);
            expect(res500.statusCode).toBe(500);
            expect(res500.body).toEqual({ error: 'DIAGNOSTIC_EXECUTION_ERROR', message: 'Runner crash' });
        } finally {
            cds.db = prevDb;
        }
    });
});
