'use strict';

const cds = require('@sap/cds');
const { BusinessConfigResolver } = require('../../../srv/common/BusinessConfigResolver');
const { AuthorizationCache, persistSharedAuthorizationVersion } = require('../../../srv/auth/authorization/authorizationCache');
const { setSharedRedisCacheForTests } = require('../../../srv/common/redisCache');

function fakeRedis() {
  const map = new Map();
  const epochs = new Map();
  let seq = 0;
  const epochOf = (ns) => {
    if (!epochs.has(ns)) epochs.set(ns, `e${seq += 1}`);
    return epochs.get(ns);
  };
  return {
    map,
    epochs,
    getNamespaceVersion: jest.fn(async (ns) => epochOf(ns)),
    get: jest.fn(async (key, opts) => {
      const ver = opts && opts.namespace ? (opts.namespaceVersion || epochOf(opts.namespace)) : null;
      const k = opts && opts.namespace ? `${opts.namespace}:${ver}:${key}` : key;
      return map.has(k)
        ? { hit: true, value: map.get(k), ...(ver ? { namespaceVersion: ver } : {}) }
        : { hit: false, ...(ver ? { namespaceVersion: ver } : {}) };
    }),
    set: jest.fn(async (key, val, _ttl, opts) => {
      const ver = opts && opts.namespace ? (opts.namespaceVersion || epochOf(opts.namespace)) : null;
      const k = opts && opts.namespace ? `${opts.namespace}:${ver}:${key}` : key;
      map.set(k, val);
      return true;
    }),
    del: jest.fn(async (key, opts) => {
      const ver = opts && opts.namespace ? epochOf(opts.namespace) : null;
      const k = opts && opts.namespace ? `${opts.namespace}:${ver}:${key}` : key;
      return map.delete(k);
    }),
    invalidateNamespace: jest.fn(async (ns) => {
      const next = `e${seq += 1}`;
      epochs.set(ns, next);
      return next;
    })
  };
}

describe('BusinessConfigResolver and AuthorizationCache with Redis', () => {
  const origContext = cds.context;
  afterEach(() => {
    cds.context = origContext;
    setSharedRedisCacheForTests(null);
  });

  test('BusinessConfigResolver shares resolved config via Redis, isolates per user, and invalidates across users', async () => {
    const redis = fakeRedis();
    const customizer = jest.fn(async () => ({
      salesOrganization: '1000',
      distributionChannel: '10',
      division: '00'
    }));
    const resolverA = new BusinessConfigResolver({ sapCustomizing: customizer, redis });
    const resolverB = new BusinessConfigResolver({ sapCustomizing: customizer, redis });

    cds.context = { user: { id: 'USER1' } };
    const r1 = await resolverA.resolve({ plant: '1120', flow: 'delivery' });
    const r2 = await resolverB.resolve({ plant: '1120', flow: 'delivery' });
    expect(r1).toEqual(r2);
    expect(customizer).toHaveBeenCalledTimes(1);

    // Different user does NOT receive USER1's cached config
    cds.context = { user: { id: 'USER2' } };
    await resolverB.resolve({ plant: '1120', flow: 'delivery' });
    expect(customizer).toHaveBeenCalledTimes(2);

    // Plant invalidation rotates namespace epoch so BOTH users and instances invalidate
    cds.context = { user: { id: 'USER1' } };
    resolverA.invalidate('1120');
    await Promise.resolve();
    expect(redis.invalidateNamespace).toHaveBeenCalledWith('business-config');
    cds.context = { user: { id: 'USER2' } };
    await resolverB.resolve({ plant: '1120', flow: 'delivery' });
    expect(customizer).toHaveBeenCalledTimes(3);

    resolverA.clearCache();
    await Promise.resolve();
    expect(redis.invalidateNamespace).toHaveBeenCalledTimes(2);

    // In-flight resolve during invalidate() does not repopulate L1 or new epoch in L2.
    let resolveSlow;
    const slowRes = new BusinessConfigResolver({
      sapCustomizing: () => new Promise((r) => { resolveSlow = r; }),
      redis
    });
    const p = slowRes.resolve({ plant: '1120', flow: 'delivery' });
    await new Promise((r) => setImmediate(r));
    slowRes.invalidate('1120');
    resolveSlow({ salesOrganization: '9999', distributionChannel: '99', division: '99' });
    await p;
    expect(slowRes.getCacheSize()).toBe(0);

    // Immediate resolve() after invalidate() awaits pending remote epoch rotation instead of serving stale Redis entry.
    let seq = 0;
    const seqCustom = jest.fn(async () => ({ salesOrganization: `200${seq += 1}`, distributionChannel: '10', division: '00' }));
    const seqRes = new BusinessConfigResolver({ sapCustomizing: seqCustom, redis });
    expect((await seqRes.resolve({ plant: '1120', flow: 'delivery' })).salesOrganization).toBe('2001');
    const origInv = redis.invalidateNamespace.getMockImplementation();
    redis.invalidateNamespace.mockImplementationOnce(async (ns) => {
      await new Promise((r) => setTimeout(r, 25));
      return origInv ? origInv(ns) : `e-delayed`;
    });
    seqRes.invalidate('1120');
    expect((await seqRes.resolve({ plant: '1120', flow: 'delivery' })).salesOrganization).toBe('2002');
    expect(seqCustom).toHaveBeenCalledTimes(2);
  });

  test('in-flight resolve never writes stale customizing to L2 after invalidate (even when invalidateNamespace fails or L2 lacks versions)', async () => {
    // Case 1: invalidateNamespace fails while resolve() is in flight.
    const versionedL2 = fakeRedis();
    versionedL2.invalidateNamespace.mockRejectedValueOnce(new Error('redis down'));
    let resolveSlowA;
    const resolverA = new BusinessConfigResolver({
      sapCustomizing: () => new Promise((r) => { resolveSlowA = r; }),
      redis: versionedL2
    });
    cds.context = { user: { id: 'USER1' } };
    const inflightA = resolverA.resolve({ plant: '1120', flow: 'delivery' });
    await new Promise((r) => setImmediate(r));
    resolverA.invalidate('1120');
    versionedL2.set.mockClear();
    resolveSlowA({ salesOrganization: '9999', distributionChannel: '99', division: '99' });
    expect((await inflightA).salesOrganization).toBe('9999');
    expect(resolverA.getCacheSize()).toBe(0);
    expect(versionedL2.set).not.toHaveBeenCalled();

    // Case 2: injected L2 without getNamespaceVersion during clearCache() / invalidate().
    const unversionedL2 = {
      get: jest.fn(async () => ({ hit: false })),
      set: jest.fn(async () => true),
      invalidateNamespace: jest.fn(async () => null)
    };
    let resolveSlowB;
    const resolverB = new BusinessConfigResolver({
      sapCustomizing: () => new Promise((r) => { resolveSlowB = r; }),
      redis: unversionedL2
    });
    const inflightB = resolverB.resolve({ plant: '1120', flow: 'delivery' });
    await new Promise((r) => setImmediate(r));
    resolverB.clearCache();
    resolveSlowB({ salesOrganization: '8888', distributionChannel: '88', division: '88' });
    expect((await inflightB).salesOrganization).toBe('8888');
    expect(resolverB.getCacheSize()).toBe(0);
    expect(unversionedL2.set).not.toHaveBeenCalled();

    // Case 3: chained invalidate() queued while resolve() awaits the first invalidation.
    const chainL2 = fakeRedis();
    const order = [];
    let releaseInv1;
    chainL2.invalidateNamespace
      .mockImplementationOnce((ns) => new Promise((resolve) => {
        order.push('start-1');
        releaseInv1 = () => {
          order.push('end-1');
          chainL2.epochs.set(ns, 'c1');
          resolve('c1');
        };
      }))
      .mockImplementationOnce(async (ns) => {
        order.push('start-2');
        await new Promise((r) => setTimeout(r, 15));
        chainL2.epochs.set(ns, 'c2');
        order.push('end-2');
        return 'c2';
      });
    chainL2.getNamespaceVersion.mockImplementationOnce(async (ns) => {
      order.push('sync-ver');
      return chainL2.epochs.get(ns) || 'c0';
    });
    const resolverC = new BusinessConfigResolver({
      sapCustomizing: async () => ({ salesOrganization: '3000', distributionChannel: '10', division: '00' }),
      redis: chainL2
    });
    resolverC.invalidate('1120');
    const chainedResolve = resolverC.resolve({ plant: '1120', flow: 'delivery' });
    resolverC.invalidate('1120');
    await new Promise((r) => setImmediate(r));
    expect(order).toEqual(['start-1']);
    releaseInv1();
    expect((await chainedResolve).salesOrganization).toBe('3000');
    expect(order).toEqual(['start-1', 'end-1', 'start-2', 'end-2', 'sync-ver']);

    // Case 4: cross-process rotation synced by an unrelated resolve() prevents stale in-flight resolve() from poisoning L1.
    const rotL2 = fakeRedis();
    let releasePlantA;
    let plantACount = 0;
    const resolverD = new BusinessConfigResolver({
      sapCustomizing: async ({ plant }) => {
        if (plant === '1120') {
          plantACount += 1;
          if (plantACount === 1) {
            return await new Promise((resolve) => {
              releasePlantA = () => resolve({ salesOrganization: 'OLD1', distributionChannel: '10', division: '00' });
            });
          }
          return { salesOrganization: 'NEW2', distributionChannel: '10', division: '00' };
        }
        return { salesOrganization: '3000', distributionChannel: '10', division: '00' };
      },
      redis: rotL2
    });
    const inFlightA = resolverD.resolve({ plant: '1120', flow: 'delivery' });
    await new Promise((r) => setImmediate(r));
    await rotL2.invalidateNamespace('business-config');
    rotL2.set.mockClear();
    await resolverD.resolve({ plant: '1130', flow: 'delivery' }); // syncs _knownNsVersion & caches fresh post-rotation config
    expect(rotL2.set).toHaveBeenCalledTimes(1);
    releasePlantA();
    expect((await inFlightA).salesOrganization).toBe('OLD1');
    expect((await resolverD.resolve({ plant: '1120', flow: 'delivery' })).salesOrganization).toBe('NEW2');
    expect(plantACount).toBe(2);
    // Repeated resolve hits cached NEW2 without re-querying SAP.
    expect((await resolverD.resolve({ plant: '1120', flow: 'delivery' })).salesOrganization).toBe('NEW2');
    expect(plantACount).toBe(2);

    // Case 5: local invalidate() starting during _syncNsVersion prevents resolveEpoch refresh so pre-clear data is not cached.
    const midSyncL2 = fakeRedis();
    let releaseSync;
    const resolverE = new BusinessConfigResolver({
      sapCustomizing: async () => ({ salesOrganization: 'MID1', distributionChannel: '10', division: '00' }),
      redis: midSyncL2
    });
    midSyncL2.getNamespaceVersion.mockImplementationOnce(() => new Promise((resolve) => {
      releaseSync = () => resolve('stale-ver');
    }));
    const midResolve = resolverE.resolve({ plant: '1120', flow: 'delivery' });
    await new Promise((r) => setImmediate(r));
    resolverE.invalidate('1120');
    midSyncL2.set.mockClear();
    releaseSync();
    expect((await midResolve).salesOrganization).toBe('MID1');
    expect(resolverE.getCacheSize()).toBe(0);
    expect(midSyncL2.set).not.toHaveBeenCalled();
  });

  test('AuthorizationCache does not mirror shared policy version to Redis (zero split-brain)', async () => {
    const redis = fakeRedis();
    setSharedRedisCacheForTests(redis);
    const db = { run: jest.fn(async () => {}) };

    const version = await persistSharedAuthorizationVersion(db, 'ADMIN1');
    expect(db.run).toHaveBeenCalledTimes(1);
    expect(redis.invalidateNamespace).not.toHaveBeenCalled();
    expect(redis.set).not.toHaveBeenCalled();
    expect(redis.get).not.toHaveBeenCalled();
    expect(redis.del).not.toHaveBeenCalled();

    // Cache invalidation works identically via DB stamp
    const cache = new AuthorizationCache();
    expect(cache.syncSharedVersion(version)).toBe(true);
    expect(cache.syncSharedVersion(version)).toBe(false);
  });
});
