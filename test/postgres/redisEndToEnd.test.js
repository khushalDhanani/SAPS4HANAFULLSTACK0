'use strict';

/**
 * Real Valkey/Redis end-to-end tests: caching, TTL expiration, O(1) namespace invalidation,
 * bounded SCAN invalidation, stampede/concurrency coalescing, cross-instance isolation,
 * OOM (noeviction) & eviction (volatile-lru), downtime, pause/timeout, restart recovery,
 * and corrupt-data recovery.
 */

const cds = require('@sap/cds');
const { redisCacheSettings } = require('../../srv/common/redisConfig');
const { createRedisCache, setSharedRedisCacheForTests } = require('../../srv/common/redisCache');
const TtlCache = require('../../srv/common/TtlCache');
const { BusinessConfigResolver } = require('../../srv/common/BusinessConfigResolver');
const { PurchaseOrderAdapter } = require('../../srv/integration/s4hana/mm/purchase-order/PurchaseOrderAdapter');
const { createSessionPasswordStore } = require('../../srv/auth/sessionPasswordStore');
const { startRedisCacheServer } = require('../support/redisCacheServer');
const crypto = require('node:crypto');

describe('Redis/Valkey end-to-end & failure injection', () => {
  const origContext = cds.context;
  afterEach(() => { cds.context = origContext; });

  test('caching, TTL expiration, O(1) namespace invalidation, bounded SCAN, and stampede coalescing', async () => {
    const server = startRedisCacheServer({ maxMemory: '32mb', policy: 'allkeys-lru' });
    let cacheA;
    let cacheB;
    try {
      await server.waitReady();
      const cfg = redisCacheSettings({
        REDIS_URL: server.url,
        REDIS_PASSWORD: server.password,
        REDIS_KEY_PREFIX: 'e2e:',
        REDIS_COMMAND_TIMEOUT_MS: '500'
      });
      cacheA = createRedisCache(cfg);
      cacheB = createRedisCache(cfg);
      expect(await cacheA.connect()).toBe(true);
      expect(await cacheB.connect()).toBe(true);
      expect(await cacheA.ping()).toBe('UP');

      // Basic set/get + falsy values + cross-instance visibility
      for (const [k, v] of [['null', null], ['false', false], ['zero', 0], ['empty', ''], ['obj', { po: '4500001234' }]]) {
        expect(await cacheA.set(k, v, 5000)).toBe(true);
        expect(await cacheB.get(k)).toMatchObject({ hit: true, value: v });
      }

      // Real TTL expiration + remaining ttlMs reported from Redis pTTL
      expect(await cacheA.set('ephemeral', 'temp', 150)).toBe(true);
      const ephHit = await cacheB.get('ephemeral');
      expect(ephHit).toMatchObject({ hit: true, value: 'temp' });
      expect(ephHit.ttlMs).toBeGreaterThan(0);
      expect(ephHit.ttlMs).toBeLessThanOrEqual(150);
      await new Promise((r) => setTimeout(r, 220));
      expect(await cacheB.get('ephemeral')).toEqual({ hit: false });

      // Cross-instance O(1) namespace invalidation via unique opaque epoch
      expect(await cacheA.set('item', { v: 1 }, 5000, { namespace: 'po-metrics' })).toBe(true);
      const beforeInv = await cacheB.get('item', { namespace: 'po-metrics' });
      expect(beforeInv).toMatchObject({ hit: true, value: { v: 1 } });
      const nextEpoch = await cacheA.invalidateNamespace('po-metrics');
      expect(nextEpoch).toBeTruthy();
      expect(nextEpoch).not.toBe(beforeInv.namespaceVersion);
      expect(await cacheB.get('item', { namespace: 'po-metrics' })).toMatchObject({ hit: false, namespaceVersion: nextEpoch });

      // Bounded SCAN pattern invalidation preserves ns-ver metadata so stale entries never resurrect
      await Promise.all([
        cacheA.set('scan:1', 1, 5000),
        cacheA.set('scan:2', 2, 5000),
        cacheA.set('keep:1', 3, 5000)
      ]);
      expect(await cacheB.invalidateByPattern('scan:*')).toBe(2);
      expect(await cacheA.get('keep:1')).toMatchObject({ hit: true, value: 3 });
      await cacheB.invalidateByPattern('*');
      expect(await cacheB.get('item', { namespace: 'po-metrics' })).toMatchObject({ hit: false, namespaceVersion: nextEpoch });

      // Deleting ns-ver directly also cannot resurrect invalidated v0 data
      server.cli('DEL', 'e2e:ns-ver:po-metrics');
      expect(await cacheB.get('item', { namespace: 'po-metrics' })).toMatchObject({ hit: false });

      // High-concurrency stampede coalescing (50 simultaneous callers -> 1 fetch)
      let calls = 0;
      const results = await Promise.all(Array.from({ length: 50 }, () => cacheA.getOrSet(
        'hot-key',
        async () => {
          calls += 1;
          await new Promise((r) => setTimeout(r, 50));
          return { computed: calls };
        },
        5000,
        { namespace: 'stampede' }
      )));
      expect(calls).toBe(1);
      expect(results.every((r) => r.computed === 1)).toBe(true);

      // Per-user isolation across TtlCache + BusinessConfigResolver
      const ttlA = new TtlCache({ namespace: 'user-scope', redis: cacheA });
      const ttlB = new TtlCache({ namespace: 'user-scope', redis: cacheB });
      cds.context = { user: { id: 'USER_A' } };
      await ttlA.setAsync('secret', { owner: 'A' }, 5000);
      cds.context = { user: { id: 'USER_B' } };
      expect(await ttlB.getAsync('secret')).toBeUndefined();
      cds.context = { user: { id: 'USER_A' } };
      expect(await ttlB.getAsync('secret')).toEqual({ owner: 'A' });

      const customizer = jest.fn(async () => ({ salesOrganization: '1000', distributionChannel: '10', division: '00' }));
      const bcrA = new BusinessConfigResolver({ sapCustomizing: customizer, redis: cacheA });
      const bcrB = new BusinessConfigResolver({ sapCustomizing: customizer, redis: cacheB });
      expect(await bcrA.resolve({ plant: '1120', flow: 'delivery' })).toEqual(await bcrB.resolve({ plant: '1120', flow: 'delivery' }));
      expect(customizer).toHaveBeenCalledTimes(1);

      // Cross-instance TtlCache invalidation clears L1 & L2 hit preserves remaining TTL
      await ttlA.setAsync('exp-sync', 'short', 150);
      expect(await ttlB.getAsync('exp-sync')).toBe('short');
      await new Promise((r) => setTimeout(r, 220));
      expect(await ttlB.getAsync('exp-sync')).toBeUndefined();
      await ttlA.setAsync('inv-sync', 'old', 60000);
      await ttlB.invalidateAllAsync();
      expect(await ttlA.getAsync('inv-sync')).toBeUndefined();

      // PurchaseOrderAdapter forceRefresh updates L2 Redis for other instances
      setSharedRedisCacheForTests(cacheA);
      try {
        const poA = new PurchaseOrderAdapter();
        const poB = new PurchaseOrderAdapter();
        let n = 10;
        const dest = { url: 'http://s4.example.invalid/sap/opu/odata/sap/C_PURCHASEORDER_FS_SRV' };
        const exec = async () => ({ data: { d: { __count: String(n) } } });
        const m1 = await poA.getDashboardMetrics({ destination: dest, executeHttpRequest: exec, useCache: true, metricKeys: ['totalCount'] });
        n = 25;
        const mRefreshed = await poA.getDashboardMetrics({ destination: dest, executeHttpRequest: exec, useCache: true, forceRefresh: true, metricKeys: ['totalCount'] });
        const mOther = await poB.getDashboardMetrics({ destination: dest, executeHttpRequest: exec, useCache: true, metricKeys: ['totalCount'] });
        expect(m1.totalCount).toBe(10);
        expect(mRefreshed.totalCount).toBe(25);
        expect(mOther.totalCount).toBe(25);
      } finally {
        setSharedRedisCacheForTests(null);
      }

      // Corrupt raw value in Redis recovered cleanly without throwing
      server.cli('SET', 'e2e:corrupt-raw', '{bad-json');
      expect(await cacheA.get('corrupt-raw')).toMatchObject({ hit: false });
      expect(cacheA.getStats().corruptEntries).toBe(1);

      // Stale-write-after-invalidate race against real Valkey: version 1 stays clean
      let resolveSlow;
      const racePromise = cacheA.getOrSet('race-item', () => new Promise((r) => { resolveSlow = r; }), 10000, { namespace: 'racens' });
      await new Promise((r) => setTimeout(r, 30));
      await cacheB.invalidateNamespace('racens');
      resolveSlow({ version: 'STALE_V1' });
      await racePromise;
      expect(await cacheB.get('race-item', { namespace: 'racens' })).toMatchObject({ hit: false });

      // Long keys (>512 chars), huge TTL clamping, and 1000 mixed concurrent ops with 0 queue errors
      const longKey = `sid:${'a'.repeat(64)}::https://s4.example.invalid/${'segment/'.repeat(70)}:metrics`;
      expect(await cacheA.set(longKey, { ok: true }, 1e20, { namespace: 'longns' })).toBe(true);
      expect(await cacheB.get(longKey, { namespace: 'longns' })).toMatchObject({ hit: true, value: { ok: true } });
      const errBefore = cacheA.getStats().errors;
      const burst = [];
      for (let i = 0; i < 1000; i++) {
        if (i % 5 === 0) burst.push(cacheA.set(`b:${i % 40}`, { i }, 5000, { namespace: 'burstns' }));
        else if (i % 100 === 3) burst.push(cacheA.invalidateNamespace('burstns'));
        else burst.push(cacheA.get(`b:${i % 40}`, { namespace: 'burstns' }));
      }
      await Promise.all(burst);
      expect(cacheA.getStats().errors).toBe(errBefore);
      expect(cacheA.getStats().circuitState).toBe('closed');
    } finally {
      if (cacheA) cacheA.close();
      if (cacheB) cacheB.close();
      server.stop();
    }
  });

  test('pause timeout, circuit breaker open/recover, restart, and stopped server fallback', async () => {
    const server = startRedisCacheServer({ maxMemory: '32mb', policy: 'allkeys-lru' });
    let cache;
    try {
      await server.waitReady();
      cache = createRedisCache(redisCacheSettings({
        REDIS_URL: server.url,
        REDIS_PASSWORD: server.password,
        REDIS_KEY_PREFIX: 'fail:',
        REDIS_COMMAND_TIMEOUT_MS: '200',
        REDIS_FAILURE_THRESHOLD: '2',
        REDIS_CIRCUIT_RESET_MS: '600'
      }));
      expect(await cache.connect()).toBe(true);
      expect(await cache.set('k', 'alive', 10000)).toBe(true);

      // Freeze container: commands time out fast and open circuit breaker
      server.pause();
      const t0 = Date.now();
      expect(await cache.get('k')).toEqual({ hit: false });
      expect(await cache.get('k')).toEqual({ hit: false });
      expect(Date.now() - t0).toBeLessThan(1500);
      expect(cache.getStats().circuitState).toBe('open');

      // While open: fast-fail in < 20ms
      const tFast = Date.now();
      expect(await cache.get('k')).toEqual({ hit: false });
      expect(Date.now() - tFast).toBeLessThan(50);

      // Unpause & wait past circuit reset -> recovers automatically
      server.unpause();
      await new Promise((r) => setTimeout(r, 700));
      expect(await cache.get('k')).toMatchObject({ hit: true, value: 'alive' });
      expect(cache.getStats().circuitState).toBe('closed');

      // After restart: data clears (memory-only), client reconnects & recovers
      server.restart();
      await server.waitReady();
      await new Promise((r) => setTimeout(r, 800));
      expect(await cache.ping()).toBe('UP');
      expect(await cache.get('k')).toEqual({ hit: false }); // memory-only lost on restart
      expect(await cache.set('after-restart', 'ok', 5000)).toBe(true);
      expect(await cache.get('after-restart')).toMatchObject({ hit: true, value: 'ok' });

      // Stop container completely: app continues gracefully via fallback
      server.stop();
      const val = await cache.getOrSet('fallback-key', async () => 'from-origin', 5000);
      expect(val).toBe('from-origin');
      expect(await cache.ping()).toBe('DOWN');
    } finally {
      if (cache) cache.close();
      server.stop();
    }
  });

  test('memory exhaustion: noeviction OOM handled safely without tripping circuit; volatile-lru evicts old TTL keys while preserving ns-ver metadata', async () => {
    const oomServer = startRedisCacheServer({ maxMemory: '1mb', policy: 'noeviction' });
    let cache;
    let pwStore;
    try {
      await oomServer.waitReady();
      cache = createRedisCache(redisCacheSettings({
        REDIS_URL: oomServer.url,
        REDIS_PASSWORD: oomServer.password,
        REDIS_KEY_PREFIX: 'oom:',
        REDIS_MAX_PAYLOAD_BYTES: '131072'
      }));
      expect(await cache.connect()).toBe(true);

      // Fill 1mb Valkey with ~64KB payloads until OOM triggers
      const payload = 'X'.repeat(65536);
      for (let i = 0; i < 30; i++) {
        await cache.set(`blob:${i}`, payload, 60000);
      }
      const stats = cache.getStats();
      expect(stats.oomErrors).toBeGreaterThan(0);
      // Circuit stays closed despite OOM replies on SET
      expect(stats.circuitState).toBe('closed');
      expect(await cache.ping()).toBe('UP');

      // Password store also survives OOM cleanly without rejecting
      pwStore = createSessionPasswordStore({
        key: crypto.randomBytes(32),
        password: oomServer.password,
        url: oomServer.url
      });
      await pwStore.connect();
      await pwStore.save('a'.repeat(64), 'TESTUSER', 'fake-pw-not-secret', 60000);
      expect(pwStore.getStats().oomErrors).toBeGreaterThanOrEqual(1);
    } finally {
      if (pwStore) pwStore.close();
      if (cache) cache.close();
      oomServer.stop();
    }

    // volatile-lru evicts TTL'd data keys smoothly with 0 OOM errors while retaining no-TTL ns-ver metadata
    const lruServer = startRedisCacheServer({ maxMemory: '2mb', policy: 'volatile-lru' });
    let lruCache;
    try {
      await lruServer.waitReady();
      lruCache = createRedisCache(redisCacheSettings({
        REDIS_URL: lruServer.url,
        REDIS_PASSWORD: lruServer.password,
        REDIS_KEY_PREFIX: 'lru:',
        REDIS_MAX_PAYLOAD_BYTES: '131072'
      }));
      expect(await lruCache.connect()).toBe(true);
      expect(await lruCache.set('stale', 'v0', 60000, { namespace: 'biz' })).toBe(true);
      const rotated = await lruCache.invalidateNamespace('biz');
      const payload = 'Y'.repeat(65536);
      for (let i = 0; i < 40; i++) {
        expect(await lruCache.set(`blob:${i}`, payload, 60000)).toBe(true);
      }
      expect(lruCache.getStats().oomErrors).toBe(0);
      expect(await lruCache.get('blob:0')).toEqual({ hit: false }); // evicted
      expect((await lruCache.get('blob:39')).hit).toBe(true); // newest retained
      expect(await lruCache.get('stale', { namespace: 'biz' })).toMatchObject({ hit: false, namespaceVersion: rotated });
      expect(lruServer.cli('GET', 'lru:ns-ver:biz')).toBe(rotated);
    } finally {
      if (lruCache) lruCache.close();
      lruServer.stop();
    }
  });
});
