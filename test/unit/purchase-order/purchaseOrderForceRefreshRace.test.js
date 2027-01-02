'use strict';

const cds = require('@sap/cds');
const TtlCache = require('../../../srv/common/TtlCache');
const { setSharedRedisCacheForTests, createRedisCache } = require('../../../srv/common/redisCache');
const { PurchaseOrderAdapter } = require('../../../srv/integration/s4hana/mm/purchase-order/PurchaseOrderAdapter');

const DEST = { url: 'http://s4.example.invalid/sap/opu/odata/sap/C_PURCHASEORDER_FS_SRV' };

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeFakeRedis(initialEpochs = {}) {
  const store = new Map();
  const epochs = new Map(Object.entries(initialEpochs));
  let seq = 0;
  return {
    store,
    epochs,
    getNamespaceVersion: jest.fn(async (ns) => epochs.get(ns) || 'v0'),
    get: jest.fn(async (key, opts) => {
      const ver = opts.namespaceVersion || epochs.get(opts.namespace) || 'v0';
      const k = `${opts.namespace}:${ver}:${key}`;
      return store.has(k)
        ? { hit: true, value: store.get(k), ttlMs: 30000, namespaceVersion: ver }
        : { hit: false, namespaceVersion: ver };
    }),
    set: jest.fn(async (key, value, _ttl, opts) => {
      const ver = opts.namespaceVersion || epochs.get(opts.namespace) || 'v0';
      store.set(`${opts.namespace}:${ver}:${key}`, value);
      return true;
    }),
    del: jest.fn(async (key, opts) => {
      const ver = epochs.get(opts.namespace) || 'v0';
      store.delete(`${opts.namespace}:${ver}:${key}`);
      return 1;
    }),
    invalidateNamespace: jest.fn(async (ns) => {
      const next = `rot${seq += 1}`;
      epochs.set(ns, next);
      return next;
    })
  };
}

const flush = () => new Promise((r) => setImmediate(r));

describe('PurchaseOrderAdapter overlapping forceRefresh generation guard', () => {
  beforeEach(() => {
    cds.context = { user: { id: 'USER_A' } };
    setSharedRedisCacheForTests(null);
  });

  afterEach(() => {
    setSharedRedisCacheForTests(null);
    cds.context = undefined;
  });

  test('L1-only: older overlapping forceRefresh never overwrites newer metricsCache or masterDataCountCache', async () => {
    const adapter = new PurchaseOrderAdapter();
    const r1Po = deferred();
    const r1Sup = deferred();
    let callNum = 0;

    const exec = async (_d, cfg) => {
      if (cfg.url.includes('C_PurchaseOrderFs')) {
        callNum += 1;
        if (callNum === 1) return r1Po.promise;
        return { data: { d: { __count: '99' } } };
      }
      if (cfg.url.includes('C_MM_SupplierValueHelp')) {
        if (callNum === 1) return r1Sup.promise;
        return { data: { d: { __count: '42' } } };
      }
      throw new Error(`Unexpected URL: ${cfg.url}`);
    };

    const older = adapter.getDashboardMetrics({
      destination: DEST, executeHttpRequest: exec, useCache: true, forceRefresh: true,
      metricKeys: ['totalCount', 'supplierCount']
    });
    await flush();
    r1Po.resolve({ data: { d: { __count: '10' } } });
    await flush();

    // Newer forceRefresh starts and finishes before older's supplierCount resolves.
    const newer = await adapter.getDashboardMetrics({
      destination: DEST, executeHttpRequest: exec, useCache: true, forceRefresh: true,
      metricKeys: ['totalCount', 'supplierCount']
    });
    expect(newer).toMatchObject({ totalCount: 99, supplierCount: 42 });

    // Older resolves late with stale values: returns its own data, does not overwrite caches.
    r1Sup.resolve({ data: { d: { __count: '5' } } });
    const olderResult = await older;
    expect(olderResult).toMatchObject({ totalCount: 10, supplierCount: 5 });

    const cached = await adapter.getDashboardMetrics({
      destination: DEST, executeHttpRequest: exec, useCache: true,
      metricKeys: ['totalCount', 'supplierCount']
    });
    expect(cached).toMatchObject({ totalCount: 99, supplierCount: 42 });
    expect(await adapter.masterDataCountCache.getAsync('supplierCount')).toBe(42);
    expect(adapter._requestGenerations.size).toBe(0);
  });

  test('L1+L2 Redis: older overlapping forceRefresh never overwrites newer L1 or L2 entries', async () => {
    const l2 = makeFakeRedis({ 'po-metrics': 'm1', 'po-master-counts': 'c1' });
    setSharedRedisCacheForTests(l2);
    const adapterA = new PurchaseOrderAdapter();
    const adapterB = new PurchaseOrderAdapter();

    const r1Po = deferred();
    const r1Sup = deferred();
    let poCalls = 0;
    let supCalls = 0;

    const exec = async (_d, cfg) => {
      if (cfg.url.includes('C_PurchaseOrderFs')) {
        poCalls += 1;
        return poCalls === 1 ? r1Po.promise : { data: { d: { __count: '200' } } };
      }
      supCalls += 1;
      return supCalls === 1 ? r1Sup.promise : { data: { d: { __count: '88' } } };
    };

    const older = adapterA.getDashboardMetrics({
      destination: DEST, executeHttpRequest: exec, useCache: true, forceRefresh: true,
      metricKeys: ['totalCount', 'supplierCount']
    });
    await flush();
    r1Po.resolve({ data: { d: { __count: '11' } } });
    await flush();

    const newer = await adapterA.getDashboardMetrics({
      destination: DEST, executeHttpRequest: exec, useCache: true, forceRefresh: true,
      metricKeys: ['totalCount', 'supplierCount']
    });
    expect(newer).toMatchObject({ totalCount: 200, supplierCount: 88 });

    l2.set.mockClear();
    r1Sup.resolve({ data: { d: { __count: '7' } } });
    await older;
    expect(l2.set).not.toHaveBeenCalled();

    const fromB = await adapterB.getDashboardMetrics({
      destination: DEST, executeHttpRequest: exec, useCache: true,
      metricKeys: ['totalCount', 'supplierCount']
    });
    expect(fromB).toMatchObject({ totalCount: 200, supplierCount: 88 });
    expect(await adapterB.masterDataCountCache.getAsync('supplierCount')).toBe(88);
    expect(adapterA._requestGenerations.size).toBe(0);
    expect(adapterB._requestGenerations.size).toBe(0);
  });

  test('delayed deleteAsync on older forceRefresh skips l2.del after newer forceRefresh starts', async () => {
    const l2 = makeFakeRedis({ 'po-metrics': 'm1', 'po-master-counts': 'c1' });
    setSharedRedisCacheForTests(l2);
    const adapter = new PurchaseOrderAdapter();

    // Force _pendingInvalidation so older's deleteAsync waits before issuing l2.del.
    const invGate = deferred();
    l2.invalidateNamespace.mockImplementationOnce(() => invGate.promise);
    const invPromise = adapter.metricsCache.invalidateAllAsync();
    await flush();

    let execCount = 0;
    const exec = async () => {
      execCount += 1;
      return { data: { d: { __count: execCount === 1 ? '10' : '50' } } };
    };

    const older = adapter.getDashboardMetrics({
      destination: DEST, executeHttpRequest: exec, useCache: true, forceRefresh: true,
      metricKeys: ['totalCount']
    });
    await flush();
    const newer = adapter.getDashboardMetrics({
      destination: DEST, executeHttpRequest: exec, useCache: true, forceRefresh: true,
      metricKeys: ['totalCount']
    });
    await flush();

    l2.del.mockClear();
    invGate.resolve('m2');
    await Promise.all([invPromise, older, newer]);

    // Only newer request issues l2.del; older request must skip l2.del.
    expect(l2.del).toHaveBeenCalledTimes(1);
    const cached = await adapter.getDashboardMetrics({
      destination: DEST, executeHttpRequest: exec, useCache: true,
      metricKeys: ['totalCount']
    });
    expect(cached.totalCount).toBe(50);
    expect(adapter._requestGenerations.size).toBe(0);
  });

  test('mid-setAsync superseding during _syncNsVersion aborts older write without touching L1 or L2', async () => {
    const l2 = makeFakeRedis({ 'po-metrics': 'm1', 'po-master-counts': 'c1' });
    setSharedRedisCacheForTests(l2);
    const adapter = new PurchaseOrderAdapter();

    const syncGate = deferred();
    const origGetNs = l2.getNamespaceVersion.getMockImplementation();
    let intercepted = false;
    l2.getNamespaceVersion.mockImplementation(async (ns, opts) => {
      if (ns === 'po-metrics' && !intercepted) {
        // Let deleteAsync() and captureWriteEpoch() complete, block only setAsync()'s sync call.
        const count = l2.getNamespaceVersion.mock.calls.filter((c) => c[0] === 'po-metrics').length;
        if (count === 3) {
          intercepted = true;
          return syncGate.promise;
        }
      }
      return origGetNs(ns, opts);
    });

    let poCall = 0;
    const exec = async () => {
      poCall += 1;
      return { data: { d: { __count: poCall === 1 ? '12' : '77' } } };
    };

    const older = adapter.getDashboardMetrics({
      destination: DEST, executeHttpRequest: exec, useCache: true, forceRefresh: true,
      metricKeys: ['totalCount']
    });
    await flush();
    expect(intercepted).toBe(true);

    // Newer forceRefresh completes and caches 77 while older is suspended inside setAsync().
    const newer = await adapter.getDashboardMetrics({
      destination: DEST, executeHttpRequest: exec, useCache: true, forceRefresh: true,
      metricKeys: ['totalCount']
    });
    expect(newer.totalCount).toBe(77);

    l2.set.mockClear();
    syncGate.resolve('m1');
    await older;
    expect(l2.set).not.toHaveBeenCalled();

    const cached = await adapter.getDashboardMetrics({
      destination: DEST, executeHttpRequest: exec, useCache: true,
      metricKeys: ['totalCount']
    });
    expect(cached.totalCount).toBe(77);
    expect(adapter._requestGenerations.size).toBe(0);
  });

  test('slow non-forceRefresh supplierCount does not overwrite newer forceRefresh masterDataCountCache', async () => {
    const adapter = new PurchaseOrderAdapter();
    const slowSup = deferred();
    let supCalls = 0;

    const exec = async (_d, cfg) => {
      if (cfg.url.includes('C_PurchaseOrderFs')) return { data: { d: { __count: '30' } } };
      supCalls += 1;
      return supCalls === 1 ? slowSup.promise : { data: { d: { __count: '95' } } };
    };

    const normal = adapter.getDashboardMetrics({
      destination: DEST, executeHttpRequest: exec, useCache: true, forceRefresh: false,
      metricKeys: ['totalCount', 'supplierCount']
    });
    await flush();

    await adapter.getDashboardMetrics({
      destination: DEST, executeHttpRequest: exec, useCache: true, forceRefresh: true,
      metricKeys: ['totalCount', 'supplierCount']
    });

    slowSup.resolve({ data: { d: { __count: '1' } } });
    await normal;

    expect(await adapter.masterDataCountCache.getAsync('supplierCount')).toBe(95);
    expect(adapter._requestGenerations.size).toBe(0);
  });

  test('concurrent forceRefresh requests are isolated per user session and per metric key set', async () => {
    const adapter = new PurchaseOrderAdapter();
    const userAPo = deferred();
    const userAInq = deferred();

    cds.context = { user: { id: 'USER_A' } };
    const reqUserA = adapter.getDashboardMetrics({
      destination: DEST,
      executeHttpRequest: () => userAPo.promise,
      useCache: true, forceRefresh: true, metricKeys: ['totalCount']
    });
    const reqUserAOtherKey = adapter.getDashboardMetrics({
      destination: DEST,
      executeHttpRequest: () => userAInq.promise,
      useCache: true, forceRefresh: true, metricKeys: ['salesInquiryCount']
    });
    await flush();

    // User B forceRefresh must not suppress User A's writes.
    cds.context = { user: { id: 'USER_B' } };
    await adapter.getDashboardMetrics({
      destination: DEST,
      executeHttpRequest: async () => ({ data: { d: { __count: '999' } } }),
      useCache: true, forceRefresh: true, metricKeys: ['totalCount']
    });

    userAPo.resolve({ data: { d: { __count: '15' } } });
    userAInq.resolve({ data: { d: { __count: '25' } } });
    await Promise.all([reqUserA, reqUserAOtherKey]);

    cds.context = { user: { id: 'USER_A' } };
    const failExec = async () => { throw new Error('must hit cache'); };
    expect((await adapter.getDashboardMetrics({
      destination: DEST, executeHttpRequest: failExec, useCache: true, metricKeys: ['totalCount']
    })).totalCount).toBe(15);
    expect((await adapter.getDashboardMetrics({
      destination: DEST, executeHttpRequest: failExec, useCache: true, metricKeys: ['salesInquiryCount']
    })).salesInquiryCount).toBe(25);
    expect(adapter._requestGenerations.size).toBe(0);
  });

  test('clearMetricsCache bumps active generations and releases map entries even when requests throw', async () => {
    const adapter = new PurchaseOrderAdapter();
    const gate = deferred();
    const inflight = adapter.getDashboardMetrics({
      destination: DEST,
      executeHttpRequest: () => gate.promise,
      useCache: true, forceRefresh: true, metricKeys: ['totalCount']
    });
    await flush();
    expect(adapter._requestGenerations.size).toBe(1);

    adapter.clearMetricsCache();
    gate.resolve({ data: { d: { __count: '10' } } });
    await inflight;
    expect(adapter.metricsCache.size).toBe(0);
    expect(adapter._requestGenerations.size).toBe(0);

    // Thrown exception inside metricsCache.deleteAsync still releases acquired generation entries.
    const spy = jest.spyOn(adapter.metricsCache, 'deleteAsync').mockRejectedValueOnce(new Error('boom'));
    await expect(adapter.getDashboardMetrics({
      destination: DEST, executeHttpRequest: async () => ({ data: { d: { __count: '1' } } }),
      useCache: true, forceRefresh: true, metricKeys: ['totalCount', 'supplierCount']
    })).rejects.toThrow('boom');
    spy.mockRestore();
    expect(adapter._requestGenerations.size).toBe(0);
  });

  test('TtlCache setAsync and deleteAsync honor shouldWrite/shouldDelete without cancelling inFlight', async () => {
    const l2 = makeFakeRedis({ ns: 'v1' });
    const cache = new TtlCache({ namespace: 'ns', redis: l2, defaultTtlMs: 30000 });
    const active = Promise.resolve('live');
    cache.inFlight.set(cache._scopedKey('k'), active);

    await cache.setAsync('k', 'stale', 5000, { shouldWrite: () => false });
    expect(cache.get('k')).toBeUndefined();
    expect(l2.set).not.toHaveBeenCalled();
    expect(cache.inFlight.get(cache._scopedKey('k'))).toBe(active);

    cache.set('k', 'keep', 5000);
    expect(await cache.deleteAsync('k', { shouldDelete: () => false })).toBe(false);
    expect(cache.get('k')).toBe('keep');
    expect(l2.del).not.toHaveBeenCalled();

    // _acquireGeneration release is idempotent and handles already-deleted entry safely.
    const adapter = new PurchaseOrderAdapter();
    const h = adapter._acquireGeneration('temp-key', true);
    h.release();
    h.release();
    expect(adapter._requestGenerations.size).toBe(0);
    const h2 = adapter._acquireGeneration('temp-key-2', true);
    adapter._requestGenerations.delete('temp-key-2');
    expect(h2.isCurrent()).toBe(false);
    h2.release();
  });

  test('setAsync aborted mid-_syncNsVersion preserves live getOrSet inFlight entry (version mismatch and shouldWrite)', async () => {
    const l2 = makeFakeRedis({ ns: 'v1' });
    const cache = new TtlCache({ namespace: 'ns', redis: l2, defaultTtlMs: 30000 });

    // Case 1: namespaceVersion mismatch during _syncNsVersion must not kill a live getOrSet().
    const verGate = deferred();
    l2.getNamespaceVersion.mockImplementationOnce(() => verGate.promise);
    const staleWrite = cache.setAsync('item', 'STALE', 5000, {
      expectedClearEpoch: cache._localClearEpoch,
      namespaceVersion: 'v1',
      hasNamespaceVersion: true
    });
    await flush();
    // Remote epoch rotated to v2 before liveGos starts, so liveGos captures v2 while staleWrite is pinned to v1.
    l2.epochs.set('ns', 'v2');
    const fetchGate = deferred();
    const liveGos = cache.getOrSet('item', () => fetchGate.promise, 30000);
    await flush();
    verGate.resolve('v2');
    await staleWrite;
    expect(cache.inFlight.has(cache._scopedKey('item'))).toBe(true);
    l2.set.mockClear();
    fetchGate.resolve('FRESH_V2');
    expect(await liveGos).toBe('FRESH_V2');
    expect(cache.get('item')).toBe('FRESH_V2');
    expect(l2.set).toHaveBeenCalledTimes(1);

    // Case 2: shouldWrite flipping to false during _syncNsVersion must not kill a live getOrSet().
    let current = true;
    const verGate2 = deferred();
    l2.getNamespaceVersion.mockImplementationOnce(() => verGate2.promise);
    const staleWrite2 = cache.setAsync('item2', 'STALE2', 5000, {
      expectedClearEpoch: cache._localClearEpoch,
      shouldWrite: () => current
    });
    await flush();
    const fetchGate2 = deferred();
    const liveGos2 = cache.getOrSet('item2', () => fetchGate2.promise, 30000);
    await flush();
    current = false;
    verGate2.resolve('v2');
    await staleWrite2;
    expect(cache.inFlight.has(cache._scopedKey('item2'))).toBe(true);
    l2.set.mockClear();
    fetchGate2.resolve('FRESH2');
    expect(await liveGos2).toBe('FRESH2');
    expect(cache.get('item2')).toBe('FRESH2');
    expect(l2.set).toHaveBeenCalledTimes(1);
  });

  test('deleteAsync superseded during _syncNsVersion skips l2.del; redisCache.del with namespaceVersion avoids client.get', async () => {
    const l2 = makeFakeRedis({ 'po-metrics': 'm1', 'po-master-counts': 'c1' });
    setSharedRedisCacheForTests(l2);
    const adapter = new PurchaseOrderAdapter();

    const delVerGate = deferred();
    const origGetNs = l2.getNamespaceVersion.getMockImplementation();
    let intercepted = false;
    l2.getNamespaceVersion.mockImplementation(async (ns, opts) => {
      if (ns === 'po-metrics' && !intercepted) {
        intercepted = true;
        return delVerGate.promise;
      }
      return origGetNs(ns, opts);
    });

    // Newer runs first because older is still suspended inside deleteAsync(); return 99 for newer, 10 for older.
    let calls = 0;
    const exec = async () => {
      calls += 1;
      return { data: { d: { __count: calls === 1 ? '99' : '10' } } };
    };
    const older = adapter.getDashboardMetrics({
      destination: DEST, executeHttpRequest: exec, useCache: true, forceRefresh: true,
      metricKeys: ['totalCount']
    });
    await flush();
    expect(intercepted).toBe(true);
    expect(calls).toBe(0);

    // Newer forceRefresh completes and writes 99 to L1 and L2 while older is suspended before l2.del.
    const newer = await adapter.getDashboardMetrics({
      destination: DEST, executeHttpRequest: exec, useCache: true, forceRefresh: true,
      metricKeys: ['totalCount']
    });
    expect(newer.totalCount).toBe(99);

    l2.del.mockClear();
    l2.set.mockClear();
    delVerGate.resolve('m1');
    const olderRes = await older;
    expect(olderRes.totalCount).toBe(10);
    expect(l2.del).not.toHaveBeenCalled();
    expect(l2.set).not.toHaveBeenCalled();
    expect((await adapter.getDashboardMetrics({
      destination: DEST, executeHttpRequest: exec, useCache: true, metricKeys: ['totalCount']
    })).totalCount).toBe(99);

    // Real redisCache.del() with namespaceVersion builds fullKey directly without calling client.get().
    const client = {
      on: jest.fn(),
      connect: jest.fn(async () => {}),
      destroy: jest.fn(),
      get: jest.fn(async () => '9'),
      del: jest.fn(async () => 1)
    };
    const rc = createRedisCache({ url: 'redis://127.0.0.1:6379', keyPrefix: 'p:' }, { createClient: () => client });
    expect(await rc.del('k', { namespace: 'po-metrics', namespaceVersion: '9' })).toBe(true);
    expect(client.get).not.toHaveBeenCalled();
    expect(client.del).toHaveBeenCalledWith('p:ns:po-metrics:v9:k');
    rc.close();
  });
});
