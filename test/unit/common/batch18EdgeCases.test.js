'use strict';

const cds = require('@sap/cds');
const { registerHealth, extractUser, hasAdminRole } = require('../../../srv/common/health');
const {
  DESTINATION_NOT_CONFIGURED,
  S4HttpError,
  sapMessageOf,
  toS4HttpError,
  sapAuthFailureStatus,
  preserveSapError
} = require('../../../srv/integration/s4hana/S4HttpErrors');

describe('Batch 18: health.js & S4HttpErrors.js edge cases', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('health.js extractUser, hasAdminRole, startupLog warning, and diagnostics 500/502', async () => {
    // extractUser via cds.context.user and invalid Bearer token
    const origCtx = cds.context;
    cds.context = { user: { id: 'CTX_USER', _is_anonymous: false } };
    try {
      expect(extractUser({ headers: { authorization: 'Bearer invalid.jwt' } })).toEqual({ id: 'CTX_USER', _is_anonymous: false });
    } finally {
      cds.context = origCtx;
    }

    expect(hasAdminRole(null)).toBe(false);
    expect(hasAdminRole({ is: (r) => r === 'Admin' })).toBe(true);
    expect(hasAdminRole({ roles: ['Admin'] })).toBe(true);
    expect(hasAdminRole({})).toBe(false);

    const routes = {};
    const app = { get: (p, ...fns) => { routes[p] = fns.at(-1); } };
    const startupLog = { warn: jest.fn() };
    const diagnosticsRunner = jest.fn()
      .mockResolvedValueOnce({ overallStatus: 'FAILED' })
      .mockRejectedValueOnce(new Error('diag boom\nstack'));

    const origDb = cds.db;
    cds.db = null;
    try {
      registerHealth(app, {
        checks: { database: async () => 'UP', s4Destination: async () => 'CONFIGURED', rfcSdk: () => 'DOWN', sapSync: async () => 'FRESH' },
        diagnosticsRunner,
        startupLog
      });
      expect(startupLog.warn).toHaveBeenCalledWith(expect.stringContaining('SAP NW RFC SDK'));

      const makeRes = () => {
        const res = { code: null, body: null, set: () => res, status: (c) => { res.code = c; return res; }, json: (b) => { res.body = b; return res; } };
        return res;
      };

      const res502 = makeRes();
      await routes['/admin/diagnostics/sap']({ user: { id: 'A1', roles: ['Admin'] }, query: { includeServices: 'true', scope: 'user' } }, res502);
      expect(res502.code).toBe(502);

      const res500 = makeRes();
      await routes['/admin/diagnostics/sap']({ user: { id: 'A1', roles: ['Admin'] }, query: {} }, res500);
      expect(res500.code).toBe(500);
      expect(res500.body.error).toBe('DIAGNOSTIC_EXECUTION_ERROR');
    } finally {
      cds.db = origDb;
    }
  });

  test('S4HttpErrors covers V4 string message, passthrough, RFC_LOGON_FAILURE, and $sanitize:false', () => {
    expect(sapMessageOf({ error: { message: 'V4 plain msg', code: 'E4' } })).toEqual({ message: 'V4 plain msg', code: 'E4' });

    const existing = new S4HttpError('already', { status: 503 });
    expect(toS4HttpError(existing, 'GET', '/x')).toBe(existing);

    const strBodyErr = { response: { status: 500, data: 'Plain HTML error' } };
    expect(toS4HttpError(strBodyErr, 'POST', '/y').message).toContain('Plain HTML error');

    expect(sapAuthFailureStatus({ code: DESTINATION_NOT_CONFIGURED })).toBeNull();
    expect(sapAuthFailureStatus({ statusCode: 403 })).toBe(403);
    expect(sapAuthFailureStatus({ name: 'ABAPError', key: 'RFC_LOGON_FAILURE' })).toBe(401);

    const rawNoStatus = Object.assign(new Error('Keep me'), { $sanitize: false, sapOrigin: false, response: { status: 502 } });
    const preserved = preserveSapError(rawNoStatus, 'Ignored');
    expect(preserved).toBe(rawNoStatus);
    expect(preserved.status).toBe(502);
    expect(preserved.sapOrigin).toBe(true);
  });
});
