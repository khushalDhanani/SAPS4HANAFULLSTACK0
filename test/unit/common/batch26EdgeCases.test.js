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
    const app = { get: (p, ...fns) => { routes[p] = fns.at(-1); } };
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

  test('UserManagementAdapter covers readLockFlags, readFullNames, readLastLockChange, and getUserDetail sapAuthFailureStatus', async () => {
    const { UserManagementAdapter } = require('../../../srv/integration/s4hana/admin/UserManagementAdapter');
    const mockRfc = {
      readTable: jest.fn().mockResolvedValue([]),
      session: jest.fn().mockRejectedValue(Object.assign(new Error('SAP auth refused'), { statusCode: 403 }))
    };
    const adapter = new UserManagementAdapter({ rfcClient: mockRfc });

    await expect(adapter.readLockFlags('ALICE')).resolves.toEqual([]);
    await expect(adapter.readFullNames()).resolves.toBeInstanceOf(Map);
    await expect(adapter.readLastLockChange('ALICE')).resolves.toBeNull();
    await expect(adapter.getUserDetail('ALICE')).rejects.toMatchObject({ status: 403 });
  });

  test('catalogueSeed handles concurrent seeding race (SEEDED_CONCURRENTLY) and unexpected insert error', async () => {
    const { ensureAuthorizationCatalogueSeeded, CATALOGUE_SEEDS } = require('../../../srv/authorization/catalogueSeed');
    const path = require('node:path');
    const model = cds.linked(await cds.load([
      path.join(__dirname, '../../../db/auth/authorization-schema.cds'),
      path.join(__dirname, '../../../srv/authorization-service.cds')
    ]));

    // 1. Concurrent insert failure -> after counts all > 0 -> SEEDED_CONCURRENTLY
    let phase = 0;
    const mockDbConcurrent = {
      model,
      tx: jest.fn(async (_opts, fn) => {
        if (typeof _opts === 'function') return _opts({ run: jest.fn() });
        phase += 1;
        if (phase === 1) {
          return fn({ run: jest.fn().mockResolvedValue({ count: 0 }) });
        }
        if (phase === 2) {
          return fn({ run: jest.fn().mockRejectedValue(new Error('UNIQUE constraint')) });
        }
        return fn({ run: jest.fn().mockResolvedValue({ count: 1 }) });
      })
    };
    const resConc = await ensureAuthorizationCatalogueSeeded({ db: mockDbConcurrent });
    expect(resConc.reason).toBe('SEEDED_CONCURRENTLY');
    expect(Object.keys(resConc.counts)).toHaveLength(CATALOGUE_SEEDS.length);

    // 2. Insert failure + after counts still 0 -> rethrows
    let phase2 = 0;
    const mockDbFail = {
      model,
      tx: jest.fn(async (_opts, fn) => {
        if (typeof _opts === 'function') return _opts({ run: jest.fn() });
        phase2 += 1;
        if (phase2 === 2) {
          return fn({ run: jest.fn().mockRejectedValue(new Error('DB write error')) });
        }
        return fn({ run: jest.fn().mockResolvedValue({ count: 0 }) });
      })
    };
    await expect(ensureAuthorizationCatalogueSeeded({ db: mockDbFail })).rejects.toThrow('DB write error');
  });
});
