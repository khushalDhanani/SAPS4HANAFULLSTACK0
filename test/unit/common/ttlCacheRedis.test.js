'use strict';

const cds = require('@sap/cds');
const TtlCache = require('../../../srv/common/TtlCache');

function fakeL2() {
  const store = new Map();
  return {
    store,
    get: jest.fn(async (key, opts) => {
      const k = `${opts.namespace}:${key}`;
      return store.has(k) ? { hit: true, value: store.get(k) } : { hit: false };
    }),
    set: jest.fn(async (key, value, _ttl, opts) => {
      store.set(`${opts.namespace}:${key}`, value);
      return true;
    }),
    del: jest.fn(async (key, opts) => store.delete(`${opts.namespace}:${key}`)),
    invalidateNamespace: jest.fn(async (ns) => {
      for (const k of [...store.keys()]) {
        if (k.startsWith(`${ns}:`)) store.delete(k);
      }
      return '1';
    })
  };
}

describe('TtlCache with optional L2 Redis backing', () => {
  const origContext = cds.context;
  afterEach(() => { cds.context = origContext; });

  test('L1 hit avoids L2; L2 hit warms L1; deleteAsync & invalidateAllAsync clear both tiers', async () => {
    const l2 = fakeL2();
    const cacheA = new TtlCache({ namespace: 'test-ns', redis: l2, defaultTtlMs: 5000 });
    const cacheB = new TtlCache({ namespace: 'test-ns', redis: l2, defaultTtlMs: 5000 });

    cds.context = { user: { id: 'USERA' } };
    await cacheA.setAsync('k1', { count: 42 }, 5000);
    expect(l2.set).toHaveBeenCalledTimes(1);

    // Instance B misses L1, hits L2, warms L1
    expect(await cacheB.getAsync('k1')).toEqual({ count: 42 });
    expect(l2.get).toHaveBeenCalledTimes(1);
    expect(await cacheB.getAsync('k1')).toEqual({ count: 42 });
    expect(l2.get).toHaveBeenCalledTimes(1); // served from L1 now

    await cacheA.deleteAsync('k1');
    expect(l2.del).toHaveBeenCalledTimes(1);
    expect(await cacheA.getAsync('k1')).toBeUndefined();

    await cacheA.setAsync('k2', 'hello');
    await cacheA.invalidateAllAsync();
    expect(l2.invalidateNamespace).toHaveBeenCalledWith('test-ns');
    expect(await cacheB.getAsync('k2')).toBeUndefined();
  });

  test('keeps cached data isolated per user session across L2', async () => {
    const l2 = fakeL2();
    const cache = new TtlCache({ namespace: 'scoped-ns', redis: l2 });

    cds.context = { user: { id: 'ALICE' } };
    await cache.setAsync('summary', { owner: 'ALICE' });

    cds.context = { user: { id: 'BOB' } };
    expect(await cache.getAsync('summary')).toBeUndefined();
    await cache.setAsync('summary', { owner: 'BOB' });

    cds.context = { user: { id: 'ALICE' } };
    cache.clear();
    expect(await cache.getAsync('summary')).toEqual({ owner: 'ALICE' });
  });

  test('getOrSet reads through L2, skips non-JSON values (Map/Set), and falls back cleanly on L2 outage', async () => {
    const l2 = fakeL2();
    const cacheA = new TtlCache({ namespace: 'gos-ns', redis: l2 });
    const cacheB = new TtlCache({ namespace: 'gos-ns', redis: l2 });
    cds.context = { user: { id: 'USER1' } };

    const fetchJson = jest.fn(async () => ({ items: [1, 2, 3] }));
    expect(await cacheA.getOrSet('list', fetchJson, 5000)).toEqual({ items: [1, 2, 3] });
    expect(await cacheB.getOrSet('list', fetchJson, 5000)).toEqual({ items: [1, 2, 3] });
    expect(fetchJson).toHaveBeenCalledTimes(1);

    // Map is stored in L1 only and never sent to L2
    l2.set.mockClear();
    const mapVal = new Map([['a', 1]]);
    await cacheA.setAsync('map-key', mapVal);
    expect(l2.set).not.toHaveBeenCalled();
    expect(cacheA.get('map-key')).toBe(mapVal);

    // L2 returning miss with namespaceVersion pins the subsequent L2 write to that version
    l2.get.mockResolvedValue({ hit: false, namespaceVersion: '7' });
    const fallbackFetch = jest.fn(async () => 'from-origin');
    expect(await cacheB.getOrSet('fallback', fallbackFetch)).toBe('from-origin');
    expect(fallbackFetch).toHaveBeenCalledTimes(1);
    expect(l2.set).toHaveBeenCalledWith(expect.stringContaining('fallback'), 'from-origin', expect.any(Number), {
      namespace: 'gos-ns',
      namespaceVersion: '7'
    });
  });

  test('does not repopulate L1 or L2 when deleted or cleared during in-flight fetchFn', async () => {
    const l2 = fakeL2();
    const cache = new TtlCache({ namespace: 'inv-ns', redis: l2 });
    cds.context = { user: { id: 'USER1' } };
    let resolveSlow;
    const inflight = cache.getOrSet('item', () => new Promise((r) => { resolveSlow = r; }), 5000);
    await new Promise((r) => setImmediate(r));
    cache.delete('item');
    resolveSlow({ stale: true });
    expect(await inflight).toEqual({ stale: true });
    expect(cache.get('item')).toBeUndefined();
    expect(l2.set).not.toHaveBeenCalled();
  });

  test('syncs cross-instance invalidation, caps L1 TTL from L2 pTTL, guards set() vs inFlight, and ignores Infinity TTL', async () => {
    const store = new Map();
    const epochs = new Map([['sync-ns', 'e1']]);
    const l2 = {
      getNamespaceVersion: jest.fn(async (ns) => epochs.get(ns) || 'e1'),
      get: jest.fn(async (key, opts) => {
        const k = `${opts.namespace}:${epochs.get(opts.namespace)}:${key}`;
        return store.has(k) ? { hit: true, value: store.get(k).value, ttlMs: store.get(k).ttlMs, namespaceVersion: epochs.get(opts.namespace) } : { hit: false, namespaceVersion: epochs.get(opts.namespace) };
      }),
      set: jest.fn(async (key, value, ttlMs, opts) => {
        const ver = opts.namespaceVersion || epochs.get(opts.namespace);
        store.set(`${opts.namespace}:${ver}:${key}`, { value, ttlMs });
        return true;
      }),
      del: jest.fn(async () => true),
      invalidateNamespace: jest.fn(async (ns) => {
        const next = `${epochs.get(ns)}-next`;
        epochs.set(ns, next);
        return next;
      })
    };

    const cacheA = new TtlCache({ namespace: 'sync-ns', redis: l2, defaultTtlMs: 60000 });
    const cacheB = new TtlCache({ namespace: 'sync-ns', redis: l2, defaultTtlMs: 60000 });
    cds.context = { user: { id: 'USER1' } };

    await cacheA.setAsync('k', 'OLD', 60000);
    await cacheB.invalidateAllAsync();
    expect(await cacheA.getAsync('k')).toBeUndefined();

    // Remaining TTL from L2 is honored in L1 (never inflated to defaultTtlMs).
    await cacheA.setAsync('short', 'TEMP', 40);
    expect(await cacheB.getAsync('short')).toBe('TEMP');
    await new Promise((r) => setTimeout(r, 60));
    expect(cacheB.get('short')).toBeUndefined();

    // set() during in-flight getOrSet() is not overwritten by stale fetch result.
    let resolveSlow;
    const gos = cacheA.getOrSet('race', () => new Promise((r) => { resolveSlow = r; }), 5000);
    await new Promise((r) => setImmediate(r));
    await cacheA.setAsync('race', 'FRESH', 5000);
    resolveSlow('STALE');
    await gos;
    expect(await cacheA.getAsync('race')).toBe('FRESH');

    // getAsync() does not repopulate L1 after clear().
    let resolveL2;
    l2.get.mockImplementationOnce(() => new Promise((r) => { resolveL2 = r; }));
    const ga = cacheA.getAsync('after-clear');
    await new Promise((r) => setImmediate(r));
    cacheA.clear();
    resolveL2({ hit: true, value: 'STALE_L2', ttlMs: 5000, namespaceVersion: epochs.get('sync-ns') });
    await ga;
    expect(cacheA.get('after-clear')).toBeUndefined();

    // Infinity TTL falls back to defaultTtlMs in both L1 and L2.
    l2.set.mockClear();
    await cacheA.getOrSet('inf', async () => 'VAL', () => Infinity);
    expect(l2.set).toHaveBeenCalledWith(expect.stringContaining('inf'), 'VAL', 60000, expect.any(Object));

    // setAsync() retains value in L1 even when remote epoch rotated and L2 set fails (e.g. OOM).
    await cacheB.invalidateAllAsync();
    l2.set.mockResolvedValueOnce(false);
    await cacheA.setAsync('oom-after-rot', 'KEPT_L1', 5000);
    expect(cacheA.get('oom-after-rot')).toBe('KEPT_L1');

    // Local clear() while setAsync() awaits _syncNsVersion must not resurrect stale value.
    let resolveVer;
    l2.getNamespaceVersion.mockImplementationOnce(() => new Promise((r) => { resolveVer = r; }));
    const pendingSet = cacheA.setAsync('stale-set', 'OLD', 5000);
    await new Promise((r) => setImmediate(r));
    cacheA.clear();
    resolveVer(epochs.get('sync-ns'));
    await pendingSet;
    expect(cacheA.get('stale-set')).toBeUndefined();
  });

  test('serializes invalidateAllAsync so immediate reads, writes, deletes, and PurchaseOrderAdapter metrics wait for new epoch', async () => {
    const store = new Map();
    const epochs = new Map([['po-metrics', 'v1'], ['po-master-counts', 'v1'], ['ser-ns', 'v1']]);
    let seq = 1;
    const l2 = {
      getNamespaceVersion: jest.fn(async (ns) => epochs.get(ns) || 'v1'),
      get: jest.fn(async (key, opts) => {
        const ver = opts.namespaceVersion || epochs.get(opts.namespace);
        const k = `${opts.namespace}:${ver}:${key}`;
        return store.has(k)
          ? { hit: true, value: store.get(k), ttlMs: 30000, namespaceVersion: ver }
          : { hit: false, namespaceVersion: ver };
      }),
      set: jest.fn(async (key, value, _ttl, opts) => {
        const ver = opts.namespaceVersion || epochs.get(opts.namespace);
        store.set(`${opts.namespace}:${ver}:${key}`, value);
        return true;
      }),
      del: jest.fn(async (key, opts) => store.delete(`${opts.namespace}:${epochs.get(opts.namespace)}:${key}`)),
      invalidateNamespace: jest.fn(async (ns) => {
        const next = `v${seq += 1}`;
        epochs.set(ns, next);
        return next;
      })
    };

    const cache = new TtlCache({ namespace: 'ser-ns', redis: l2, defaultTtlMs: 30000 });
    cds.context = { user: { id: 'USER1' } };
    await cache.setAsync('k', 'OLD', 30000);

    // Delay invalidateNamespace so immediate getAsync/getOrSet/setAsync/deleteAsync overlap it.
    let releaseInv;
    l2.invalidateNamespace.mockImplementationOnce((ns) => new Promise((resolve) => {
      releaseInv = () => {
        const next = `v${seq += 1}`;
        epochs.set(ns, next);
        resolve(next);
      };
    }));
    const invPromise = cache.invalidateAllAsync();
    const readAfter = cache.getAsync('k');
    const gosAfter = cache.getOrSet('k', async () => 'FRESH', 30000);
    const setAfter = cache.setAsync('k2', 'NEW2', 30000);
    const delAfter = cache.deleteAsync('k3');
    await new Promise((r) => setImmediate(r));
    expect(l2.get).not.toHaveBeenCalled();
    releaseInv();
    await invPromise;
    expect(await readAfter).toBeUndefined();
    expect(await gosAfter).toBe('FRESH');
    await setAfter;
    await delAfter;
    expect(await cache.getAsync('k2')).toBe('NEW2');

    // Out-of-order concurrent invalidations execute strictly in sequence.
    const order = [];
    let releaseFirst;
    l2.invalidateNamespace
      .mockImplementationOnce((ns) => new Promise((resolve) => {
        order.push('start-1');
        releaseFirst = () => {
          order.push('end-1');
          epochs.set(ns, 'v-first');
          resolve('v-first');
        };
      }))
      .mockImplementationOnce(async (ns) => {
        order.push('start-2');
        await new Promise((r) => setTimeout(r, 15));
        epochs.set(ns, 'v-second');
        order.push('end-2');
        return 'v-second';
      });
    l2.getNamespaceVersion.mockImplementationOnce(async (ns) => {
      order.push('sync-ver');
      return epochs.get(ns) || 'v1';
    });
    const inv1 = cache.invalidateAllAsync();
    const chainedRead = cache.getAsync('k');
    const inv2 = cache.invalidateAllAsync();
    await new Promise((r) => setImmediate(r));
    expect(order).toEqual(['start-1']);
    releaseFirst();
    await Promise.all([inv1, inv2, chainedRead]);
    expect(order).toEqual(['start-1', 'end-1', 'start-2', 'end-2', 'sync-ver']);
    expect(cache._knownNsVersion).toBe('v-second');

    // Rejected invalidateNamespace surfaces to direct caller without poisoning subsequent operations.
    l2.invalidateNamespace.mockRejectedValueOnce(new Error('inv boom'));
    await expect(cache.invalidateAllAsync()).rejects.toThrow('inv boom');
    expect(cache._pendingInvalidation).toBeNull();
    await cache.setAsync('recovered', 'OK', 5000);
    expect(await cache.getAsync('recovered')).toBe('OK');

    // PurchaseOrderAdapter immediate getDashboardMetrics after fire-and-forget clearMetricsCache() reads fresh data.
    const { setSharedRedisCacheForTests } = require('../../../srv/common/redisCache');
    const { PurchaseOrderAdapter } = require('../../../srv/integration/s4hana/mm/purchase-order/PurchaseOrderAdapter');
    setSharedRedisCacheForTests(l2);
    try {
      const adapter = new PurchaseOrderAdapter();
      const dest = { url: 'http://s4.example.invalid/sap/opu/odata/sap/C_PURCHASEORDER_FS_SRV' };
      let n = 10;
      const exec = async () => ({ data: { d: { __count: String(n) } } });
      expect((await adapter.getDashboardMetrics({ destination: dest, executeHttpRequest: exec, useCache: true, metricKeys: ['totalCount'] })).totalCount).toBe(10);

      let releasePoInv;
      l2.invalidateNamespace.mockImplementationOnce((ns) => new Promise((resolve) => {
        releasePoInv = () => {
          epochs.set(ns, 'v-po-fresh');
          resolve('v-po-fresh');
        };
      }));
      n = 99;
      adapter.clearMetricsCache();
      const metricsPromise = adapter.getDashboardMetrics({ destination: dest, executeHttpRequest: exec, useCache: true, metricKeys: ['totalCount'] });
      await new Promise((r) => setImmediate(r));
      releasePoInv();
      expect((await metricsPromise).totalCount).toBe(99);
    } finally {
      setSharedRedisCacheForTests(null);
    }
  });
});
