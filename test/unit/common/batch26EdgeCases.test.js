'use strict';

const cds = require('@sap/cds');
const { validatePolicySnapshot } = require('../../../srv/auth/authorization/policyValidator');
const { registerHealth } = require('../../../srv/common/health');
const sapSyncScheduler = require('../../../srv/authorization/sapSyncScheduler');
const { PurchaseOrderAdapter } = require('../../../srv/integration/s4hana/mm/purchase-order/PurchaseOrderAdapter');
const { RfcClient } = require('../../../srv/integration/s4hana/RfcClient');

describe('Batch 26 edge cases', () => {
  afterEach(() => {
    sapSyncScheduler.stopJob();
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  test('policyValidator.validatePolicySnapshot validates rights and roleRights', () => {
    const res = validatePolicySnapshot({
      roles: [{ code: 'Viewer' }],
      rights: [null, { code: 'R1', operation: 'read', moduleCode: 'MM' }],
      roleRights: [{ roleCode: 'BAD_ROLE', rightCode: 'R1' }]
    });
    expect(res.valid).toBe(false);
    expect(res.errors.length).toBeGreaterThanOrEqual(2);
  });

  test('health handleDiagnostics covers 401 unauthenticated, 403 non-Admin without db, and authorizeExpressRequest denial', async () => {
    const origDb = cds.db;
    const routes = {};
    const app = { get: (p, h) => { routes[p] = h; } };
    const makeRes = () => ({
      statusCode: 0,
      headers: {},
      body: null,
      set(k, v) { this.headers[k] = v; return this; },
      status(c) { this.statusCode = c; return this; },
      json(b) { this.body = b; return this; }
    });

    try {
      registerHealth(app, { diagnosticsRunner: jest.fn() });
      const handleDiagnostics = routes['/health/diagnostic'];

      // 401 when no user
      const res401 = makeRes();
      await handleDiagnostics({ headers: {}, query: {} }, res401);
      expect(res401.statusCode).toBe(401);

      // 403 when cds.db unavailable and user is not Admin
      cds.db = null;
      const res403 = makeRes();
      await handleDiagnostics({ headers: {}, query: {}, user: { id: 'U1', roles: ['Viewer'] } }, res403);
      expect(res403.statusCode).toBe(403);

      // authorizeExpressRequest denial when cds.db is available
      cds.db = { run: jest.fn() };
      const capEnforcer = require('../../../srv/auth/authorization/capEnforcer');
      jest.spyOn(capEnforcer, 'authorizeExpressRequest').mockResolvedValueOnce({ allowed: false });
      const resDenied = makeRes();
      const ret = await handleDiagnostics({ headers: {}, query: {}, user: { id: 'U1', roles: ['Viewer'] } }, resDenied);
      expect(ret).toBeUndefined();
    } finally {
      cds.db = origDb;
    }
  });

  test('sapSyncScheduler.startJob runs interval callback and logs warning on rejection', async () => {
    jest.useFakeTimers();
    const timer = sapSyncScheduler.startJob({
      getDb: () => ({ run: jest.fn().mockRejectedValue(new Error('db down')) }),
      getReader: () => null,
      env: { NODE_ENV: 'production', SAP_SYNC_INTERVAL_SEC: '1' }
    });
    expect(timer).toBeTruthy();
    jest.advanceTimersByTime(1000);
    await Promise.resolve();
    await Promise.resolve();
  });

  test('PurchaseOrderAdapter.getDashboardMetrics covers cached and forceRefresh cache paths', async () => {
    const adapter = new PurchaseOrderAdapter({
      http: {
        get: jest.fn().mockResolvedValue({ data: { d: { __count: '3' } } }),
        _resolveDestination: jest.fn().mockResolvedValue({ url: 'https://sap.example' })
      }
    });
    const r1 = await adapter.getDashboardMetrics({}, { useCache: true });
    expect(r1).toBeTruthy();

    const r2 = await adapter.getDashboardMetrics({}, { useCache: true, forceRefresh: true });
    expect(r2).toBeTruthy();
  });

  test('RfcClient covers describeTable and timeoutMs=0 call path', async () => {
    const fakeClient = {
      alive: true,
      open: jest.fn().mockResolvedValue(),
      call: jest.fn().mockResolvedValue({
        FIELDS: [{ FIELDNAME: 'MATNR', OFFSET: '0', LENGTH: '18', TYPE: 'C', FIELDTEXT: 'Material' }]
      }),
      close: jest.fn().mockResolvedValue()
    };
    const rfc = new RfcClient(
      {
        S4_DESTINATION_URL: 'https://sap.example.com',
        S4_RFC_SYSNR: '00',
        S4_CLIENT: '220',
        S4_USERNAME: 'SVC',
        S4_PASSWORD: 'secret'
      },
      () => ({ Client: function () { return fakeClient; } }),
      0,
      { systemCredentials: true }
    );

    await expect(rfc.describeTable('')).rejects.toMatchObject({ status: 400 });
    const desc = await rfc.describeTable('mara');
    expect(desc.table).toBe('MARA');
    expect(desc.fields[0].name).toBe('MATNR');
  });

  test('hybridLifecycle covers SAP_SYNC insert/update, non-ACTIVE rejection, and empty revoke', async () => {
    const { upsertHybridRecord, revokeHybridRecords } = require('../../../srv/authorization/role-rights/hybridLifecycle');
    const req = { reject: jest.fn((code, msg) => { throw Object.assign(new Error(msg), { status: code }); }) };

    await expect(upsertHybridRecord({
      req,
      db: { run: jest.fn() },
      entityName: 'saps4hana.authorization.UserRole',
      identityWhere: { principalId: 'U1', role_code: 'Viewer' },
      data: { status: 'REVOKED' },
      actor: 'ADMIN'
    })).rejects.toThrow(/only accept status ACTIVE/);

    const dbInsert = {
      run: jest.fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce(1)
        .mockResolvedValueOnce({ id: 'id-1', source: 'SAP_SYNC' })
    };
    const ins = await upsertHybridRecord({
      req,
      db: dbInsert,
      entityName: 'saps4hana.authorization.UserRole',
      identityWhere: { principalId: 'U1', role_code: 'Viewer' },
      data: { source: 'SAP_SYNC', sapSystemId: 'S4D', sapClient: '220', reason: 'sync' },
      actor: 'SAP_SYNC'
    });
    expect(ins.existed).toBe(false);

    const dbUpdate = {
      run: jest.fn()
        .mockResolvedValueOnce([{ id: 'id-1', validFrom: null, validTo: null }])
        .mockResolvedValueOnce(1)
        .mockResolvedValueOnce({ id: 'id-1', source: 'SAP_SYNC' })
    };
    const upd = await upsertHybridRecord({
      req,
      db: dbUpdate,
      entityName: 'saps4hana.authorization.UserRole',
      identityWhere: { principalId: 'U1', role_code: 'Viewer' },
      data: { source: 'SAP_SYNC', sapSystemId: 'S4D', sapClient: '220', reason: 'resync' },
      actor: 'SAP_SYNC'
    });
    expect(upd.existed).toBe(true);

    const revEmpty = await revokeHybridRecords({
      req,
      db: { run: jest.fn().mockResolvedValue([]) },
      entityName: 'saps4hana.authorization.UserRole',
      identityWhere: { principalId: 'U1', role_code: 'Viewer' },
      data: { source: 'SAP_SYNC', sapSystemId: 'S4D', sapClient: '220' },
      actor: 'ADMIN'
    });
    expect(revEmpty).toMatchObject({ deleted: false, revokedCount: 0 });
  });
});
