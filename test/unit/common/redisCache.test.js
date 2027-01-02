'use strict';

const { EventEmitter } = require('events');
const {
  createRedisCache,
  initSharedRedisCache,
  getSharedRedisCache,
  closeSharedRedisCache,
  setSharedRedisCacheForTests,
  isJsonSafe,
  DELETE_BATCH_SIZE
} = require('../../../srv/common/redisCache');

function fakeRedisClient({ withMulti = true } = {}) {
  const data = new Map();
  const ttls = new Map();
  const client = Object.assign(new EventEmitter(), {
    data,
    ttls,
    isOpen: true,
    isReady: true,
    connect: jest.fn(async () => {}),
    get: jest.fn(async (key) => (data.has(key) ? data.get(key) : null)),
    set: jest.fn(async (key, val, opts) => {
      if (opts && opts.condition === 'NX' && data.has(key)) return null;
      data.set(key, val);
      if (opts && opts.expiration && opts.expiration.type === 'PX') {
        ttls.set(key, opts.expiration.value);
      } else {
        ttls.delete(key);
      }
      return 'OK';
    }),
    del: jest.fn(async (keys) => {
      const list = Array.isArray(keys) ? keys : [keys];
      let removed = 0;
      for (const k of list) {
        ttls.delete(k);
        if (data.delete(k)) removed += 1;
      }
      return removed;
    }),
    scan: jest.fn(async (_cursor, opts) => {
      const re = new RegExp('^' + String(opts.MATCH || '*').replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');
      return { cursor: '0', keys: [...data.keys()].filter((k) => re.test(k)) };
    }),
    ping: jest.fn(async () => 'PONG'),
    destroy: jest.fn(function destroy() { this.isOpen = false; this.isReady = false; })
  });
  if (withMulti) {
    client.multi = jest.fn(() => {
      const ops = [];
      const chain = {
        get: (k) => { ops.push(['get', k]); return chain; },
        pTTL: (k) => { ops.push(['pTTL', k]); return chain; },
        exec: jest.fn(async () => {
          const out = [];
          for (const [op, k] of ops) {
            if (op === 'get') out.push(await client.get(k));
            if (op === 'pTTL') out.push(data.has(k) ? (ttls.has(k) ? ttls.get(k) : -1) : -2);
          }
          return out;
        })
      };
      return chain;
    });
  }
  return client;
}

describe('redisCache', () => {
  const settings = {
    url: 'redis://cache.example.invalid:6379',
    keyPrefix: 'test:',
    connectTimeoutMs: 200,
    commandTimeoutMs: 100,
    defaultTtlMs: 5000,
    maxPayloadBytes: 512,
    failureThreshold: 2,
    circuitResetMs: 1000
  };

  let logWarn;
  let logInfo;
  let client;
  let nowMs;

  beforeEach(() => {
    const logger = require('../../../srv/common/logger')('redis-cache');
    logWarn = jest.spyOn(logger, 'warn').mockImplementation(() => {});
    logInfo = jest.spyOn(logger, 'info').mockImplementation(() => {});
    client = fakeRedisClient();
    nowMs = 10000;
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
    closeSharedRedisCache();
  });

  test('isJsonSafe accepts plain JSON trees and shared DAG references, rejects Map/Set/circular/unsafe keys', () => {
    const shared = { x: 1 };
    expect(isJsonSafe({ a: shared, b: shared, n: null, ok: false, z: 0, s: '' })).toBe(true);
    expect(isJsonSafe(Object.assign(Object.create(null), { safe: true }))).toBe(true);
    expect(isJsonSafe(new Map())).toBe(false);
    expect(isJsonSafe(new Set())).toBe(false);
    expect(isJsonSafe(new Date())).toBe(false);
    expect(isJsonSafe(Buffer.from('x'))).toBe(false);
    expect(isJsonSafe(Infinity)).toBe(false);
    expect(isJsonSafe(undefined)).toBe(false);
    expect(isJsonSafe(() => {})).toBe(false);
    expect(isJsonSafe(JSON.parse('{"__proto__":{"polluted":true}}'))).toBe(false);
    const circular = {};
    circular.self = circular;
    expect(isJsonSafe(circular)).toBe(false);
    const arr = [];
    arr.push(arr);
    expect(isJsonSafe(arr)).toBe(false);
    expect(isJsonSafe([1, undefined, 3])).toBe(false);
    // eslint-disable-next-line no-sparse-arrays
    expect(isJsonSafe([1, , 3])).toBe(false);
  });

  test('round-trips falsy values without confusing hit with miss', async () => {
    const cache = createRedisCache(settings, { createClient: () => client, now: () => nowMs });
    for (const [k, v] of [['null', null], ['false', false], ['zero', 0], ['empty', ''], ['obj', { a: 1 }]]) {
      expect(await cache.set(k, v, 1234.2)).toBe(true);
      expect(await cache.get(k)).toEqual({ hit: true, value: v, ttlMs: 1235 });
    }
    expect(await cache.get('absent')).toEqual({ hit: false });
    expect(client.set).toHaveBeenCalledWith('test:null', 'null', { expiration: { type: 'PX', value: 1235 } });
    expect(cache.getStats()).toMatchObject({ hits: 5, misses: 1, sets: 5, status: 'UP' });
  });

  test('rejects invalid keys, invalid TTLs, oversized payloads, and non-JSON values', async () => {
    const cache = createRedisCache(settings, { createClient: () => client, now: () => nowMs });
    expect(await cache.get('')).toEqual({ hit: false });
    expect(await cache.get('bad\0key')).toEqual({ hit: false });
    expect(await cache.set('k', 'v', 0)).toBe(false);
    expect(await cache.set('k', 'v', Infinity)).toBe(false);
    expect(await cache.set('k', new Map(), 1000)).toBe(false);
    expect(await cache.set('k', 'x'.repeat(1000), 1000)).toBe(false);
    expect(await cache.del('')).toBe(false);
    expect(await cache.delMany(['', 'bad\nkey'])).toBe(0);
    expect(await cache.invalidateNamespace('')).toBeNull();
    expect(await cache.invalidateNamespace('bad:ns')).toBeNull();
    expect(await cache.invalidateNamespace('bad\r\nns')).toBeNull();
    expect(await cache.set('k', 'v', 1000, { namespace: 'bad:ns' })).toBe(false);
    expect(await cache.get('k', { namespace: 'bad\r\nns' })).toEqual({ hit: false });
    expect(await cache.del('k', { namespace: 'bad:ns' })).toBe(false);
    expect(await cache.delMany(['k'], { namespace: 'bad:ns' })).toBe(0);
    expect(await cache.getOrSet('k', async () => 'fallback', 1000, { namespace: 'bad:ns' })).toBe('fallback');
    expect(await cache.invalidateByPattern('')).toBe(0);
    expect(cache.getStats().skippedPayloads).toBe(2);
  });

  test('strips prototype pollution keys and recovers from corrupt JSON entries', async () => {
    const cache = createRedisCache(settings, { createClient: () => client, now: () => nowMs });
    client.data.set('test:polluted', '{"ok":true,"__proto__":{"evil":1},"constructor":{"x":2}}');
    const res = await cache.get('polluted');
    expect(res).toEqual({ hit: true, value: { ok: true } });
    expect(({}).evil).toBeUndefined();

    client.data.set('test:corrupt', '{not-json');
    expect(await cache.get('corrupt')).toEqual({ hit: false });
    expect(cache.getStats().corruptEntries).toBe(1);
    await Promise.resolve();
    expect(client.data.has('test:corrupt')).toBe(false);
  });

  test('O(1) namespace invalidation uses unique opaque epochs and pattern scan skips ns-ver keys', async () => {
    const cache = createRedisCache(settings, { createClient: () => client, now: () => nowMs });
    expect(await cache.set('item', { v: 1 }, 5000, { namespace: 'po' })).toBe(true);
    const first = await cache.get('item', { namespace: 'po' });
    expect(first).toMatchObject({ hit: true, value: { v: 1 }, ttlMs: 5000 });
    expect(typeof first.namespaceVersion).toBe('string');

    const rotated = await cache.invalidateNamespace('po');
    expect(rotated).toBeTruthy();
    expect(rotated).not.toBe(first.namespaceVersion);
    expect(await cache.get('item', { namespace: 'po' })).toMatchObject({ hit: false, namespaceVersion: rotated });

    // Pattern deletion must never wipe ns-ver:* metadata and resurrect v0 data.
    await cache.invalidateByPattern('*');
    expect(client.data.has('test:ns-ver:po')).toBe(true);
    expect(await cache.get('item', { namespace: 'po' })).toMatchObject({ hit: false, namespaceVersion: rotated });

    // Deleting ns-ver out-of-band also assigns a fresh epoch rather than falling back to '0'.
    client.data.delete('test:ns-ver:po');
    const afterEvict = await cache.get('item', { namespace: 'po' });
    expect(afterEvict).toMatchObject({ hit: false });
    expect(afterEvict.namespaceVersion).not.toBe(first.namespaceVersion);

    expect(await cache.set('item', { v: 2 }, 5000, { namespace: 'po' })).toBe(true);
    expect(await cache.get('item', { namespace: 'po' })).toMatchObject({ hit: true, value: { v: 2 } });
    expect(cache.getStats().invalidations).toBeGreaterThanOrEqual(1);
  });

  test('delMany chunks large deletions, del skips creating ns-ver, and invalidateByPattern uses bounded SCAN', async () => {
    const cache = createRedisCache(settings, { createClient: () => client, now: () => nowMs });
    expect(await cache.del('absent', { namespace: 'never-created' })).toBe(false);
    expect(client.data.has('test:ns-ver:never-created')).toBe(false);
    expect(await cache.delMany(['a', 'b'], { namespace: 'never-created' })).toBe(0);
    expect(client.data.has('test:ns-ver:never-created')).toBe(false);

    const keys = Array.from({ length: DELETE_BATCH_SIZE + 5 }, (_, i) => `k${i}`);
    for (const k of keys) await cache.set(k, true, 5000, { namespace: 'bulk' });
    expect(await cache.delMany(keys, { namespace: 'bulk' })).toBe(keys.length);
    expect(client.del).toHaveBeenCalledTimes(2);

    await cache.set('alpha:1', 1, 5000);
    await cache.set('alpha:2', 2, 5000);
    await cache.set('beta:1', 3, 5000);
    expect(await cache.invalidateByPattern('alpha:*')).toBe(2);
    expect(await cache.get('beta:1')).toEqual({ hit: true, value: 3, ttlMs: 5000 });
  });

  test('getOrSet coalesces concurrent misses and cleans up on error', async () => {
    const cache = createRedisCache(settings, { createClient: () => client, now: () => nowMs });
    let resolveFetch;
    const fetchFn = jest.fn(() => new Promise((r) => { resolveFetch = r; }));

    const p1 = cache.getOrSet('shared', fetchFn, () => 4000, { namespace: 'ns' });
    const p2 = cache.getOrSet('shared', fetchFn, () => 4000, { namespace: 'ns' });
    await new Promise((r) => setImmediate(r));
    resolveFetch({ count: 7 });

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual({ count: 7 });
    expect(r2).toEqual({ count: 7 });
    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(await cache.getOrSet('shared', fetchFn, 4000, { namespace: 'ns' })).toEqual({ count: 7 });
    expect(fetchFn).toHaveBeenCalledTimes(1);

    await expect(cache.getOrSet('err', async () => { throw new Error('boom'); })).rejects.toThrow('boom');
    expect(cache.getStats().inFlight).toBe(0);
    expect(await cache.getOrSet('err', async () => 'recovered')).toBe('recovered');
  });

  test('getOrSet pins namespaceVersion and skips L2 write if epoch could not be read', async () => {
    const cache = createRedisCache(settings, { createClient: () => client, now: () => nowMs });
    let resolveSlow;
    const race = cache.getOrSet('item', () => new Promise((r) => { resolveSlow = r; }), 5000, { namespace: 'race' });
    await new Promise((r) => setImmediate(r));
    const rotated = await cache.invalidateNamespace('race');
    expect(rotated).toBeTruthy();
    resolveSlow({ version: 'stale' });
    expect(await race).toEqual({ version: 'stale' });
    // Fresh namespace epoch must NOT contain the stale value written for previous epoch.
    expect(await cache.get('item', { namespace: 'race' })).toMatchObject({ hit: false, namespaceVersion: rotated });

    // Transient ns-ver failure at miss time must skip L2 write so a later invalidation cannot be poisoned.
    client.get.mockRejectedValueOnce(new Error('transient'));
    const unpinned = await cache.getOrSet('unpinned', async () => ({ v: 'origin' }), 5000, { namespace: 'unp' });
    expect(unpinned).toEqual({ v: 'origin' });
    expect(await cache.get('unpinned', { namespace: 'unp' })).toMatchObject({ hit: false });
  });

  test('circuit breaker limits half-open to a single probe and closes on OOM reply', async () => {
    const singleProbeClient = fakeRedisClient({ withMulti: false });
    const cache = createRedisCache(
      { ...settings, failureThreshold: 1, circuitResetMs: 500 },
      { createClient: () => singleProbeClient, now: () => nowMs }
    );
    singleProbeClient.get.mockRejectedValueOnce(new Error('down'));
    await cache.get('trip');
    expect(cache.getStats().circuitState).toBe('open');

    nowMs += 600;
    let releaseProbe;
    singleProbeClient.get.mockImplementation(() => new Promise((_r, rej) => { releaseProbe = () => rej(new Error('still down')); }));
    const probes = Array.from({ length: 10 }, (_, i) => cache.get(`p${i}`));
    await new Promise((r) => setImmediate(r));
    // Only 1 half-open probe executed while others fast-failed.
    expect(singleProbeClient.get).toHaveBeenCalledTimes(2);
    releaseProbe();
    await Promise.all(probes);
    expect(cache.getStats().circuitState).toBe('open');

    // Half-open probe hitting OOM proves Redis is alive and closes circuit without deadlock.
    nowMs += 600;
    singleProbeClient.set.mockRejectedValueOnce(new Error('OOM command not allowed'));
    expect(await cache.set('oom-probe', 1, 5000)).toBe(false);
    expect(cache.getStats().circuitState).toBe('closed');
    expect(cache.getStats().oomErrors).toBe(1);
    cache.close();
  });

  test('concurrent NX epoch initialization re-reads winning epoch and supports client without multi()', async () => {
    const noMulti = fakeRedisClient({ withMulti: false });
    noMulti.set.mockResolvedValueOnce(null); // lost NX race
    noMulti.get.mockResolvedValueOnce(null).mockResolvedValueOnce('winner-epoch');
    const cache = createRedisCache(settings, { createClient: () => noMulti, now: () => nowMs });
    expect(await cache.getNamespaceVersion('race-init', { create: true })).toBe('winner-epoch');
    noMulti.get.mockResolvedValueOnce('"plain"');
    expect(await cache.get('k')).toEqual({ hit: true, value: 'plain' });
    cache.close();
  });

  test('circuit breaker opens after threshold, fast-fails, transitions half-open, and recovers', async () => {
    const cache = createRedisCache(settings, { createClient: () => client, now: () => nowMs });
    client.get.mockRejectedValue(new Error('ECONNREFUSED'));

    expect(await cache.get('a')).toEqual({ hit: false });
    expect(cache.getStats().circuitState).toBe('closed');
    expect(await cache.get('b')).toEqual({ hit: false });
    expect(cache.getStats().circuitState).toBe('open');
    expect(cache.healthStatus()).toBe('DOWN');

    // Open: fast-fail without hitting client.get or client.ping again.
    expect(await cache.get('c')).toEqual({ hit: false });
    expect(client.get).toHaveBeenCalledTimes(2);
    client.ping.mockClear();
    expect(await cache.ping()).toBe('DOWN');
    expect(client.ping).not.toHaveBeenCalled();

    // After cooldown: half-open unexpected PING reply reopens immediately (no deadlock).
    nowMs += 1001;
    client.ping.mockResolvedValueOnce('LOADING');
    expect(await cache.ping()).toBe('DOWN');
    expect(cache.getStats().circuitState).toBe('open');

    // After second cooldown: half-open probe fails -> reopens immediately.
    nowMs += 1001;
    expect(await cache.get('d')).toEqual({ hit: false });
    expect(client.get).toHaveBeenCalledTimes(3);
    expect(cache.getStats().circuitState).toBe('open');

    // After third cooldown: probe succeeds -> closes.
    nowMs += 1001;
    client.multi.mockImplementationOnce(() => ({
      get: () => ({ pTTL: () => ({ exec: async () => ['"ok"', 4000] }) })
    }));
    expect(await cache.get('e')).toEqual({ hit: true, value: 'ok', ttlMs: 4000 });
    expect(cache.getStats().circuitState).toBe('closed');
    expect(logInfo).toHaveBeenCalledWith(expect.stringContaining('circuit closed'));
  });

  test('OOM replies on SET are tracked separately and do not open circuit breaker', async () => {
    const cache = createRedisCache(settings, { createClient: () => client, now: () => nowMs });
    client.set.mockRejectedValue(new Error("OOM command not allowed when used memory > 'maxmemory'"));

    expect(await cache.set('a', 1)).toBe(false);
    expect(await cache.set('b', 2)).toBe(false);
    expect(await cache.set('c', 3)).toBe(false);
    expect(cache.getStats()).toMatchObject({ oomErrors: 3, errors: 0, circuitState: 'closed' });
    expect(logWarn).toHaveBeenCalledTimes(1); // rate-limited OOM warning

    await cache.set('d', 4);
    expect(client.get).not.toHaveBeenCalled();
    expect(await cache.ping()).toBe('UP');
  });

  test('connect timeout opens circuit immediately; command timeout and non-Error failures resolve safely', async () => {
    jest.useFakeTimers();
    client.connect.mockImplementation(() => new Promise(() => {}));
    client.get.mockImplementation(() => new Promise(() => {}));
    const cache = createRedisCache(settings, { createClient: () => client, now: () => nowMs });
    const connPromise = cache.connect();
    await jest.advanceTimersByTimeAsync(200);
    expect(await connPromise).toBe(false);
    expect(cache.getStats()).toMatchObject({ circuitState: 'open', timeouts: 1 });
    expect(await cache.get('fast-fail')).toEqual({ hit: false });
    expect(client.get).not.toHaveBeenCalled();

    const slowCache = createRedisCache(settings, { createClient: () => client, now: () => nowMs });
    const getPromise = slowCache.get('slow');
    await jest.advanceTimersByTimeAsync(100);
    expect(await getPromise).toEqual({ hit: false });
    expect(jest.getTimerCount()).toBe(0);
    expect(slowCache.getStats().timeouts).toBe(1);

    jest.useRealTimers();
    client.connect.mockImplementationOnce(() => { throw null; });
    expect(await slowCache.connect()).toBe(false);
    client.get.mockRejectedValueOnce(undefined);
    expect(await slowCache.get('undef-err')).toEqual({ hit: false });
  });

  test('error/ready events update status and singleton lifecycle works cleanly', async () => {
    const cache = createRedisCache(settings, { createClient: () => client, now: () => nowMs });
    client.emit('error', new Error('ECONNRESET'));
    client.emit('error', new Error('ECONNRESET'));
    expect(cache.healthStatus()).toBe('DEGRADED');
    expect(logWarn).toHaveBeenCalledTimes(1);
    client.emit('ready');
    expect(cache.healthStatus()).toBe('UP');
    expect(logInfo).toHaveBeenCalledWith(expect.stringContaining('restored'));

    client.ping.mockResolvedValue('NOPE');
    expect(await cache.ping()).toBe('DOWN');
    client.ping.mockRejectedValue(new Error('closed'));
    expect(await cache.ping()).toBe('DOWN');
    cache.close();
    expect(await cache.ping()).toBe('DOWN');
    expect(cache.healthStatus()).toBe('DOWN');

    expect(await initSharedRedisCache({})).toBeNull();
    expect(getSharedRedisCache()).toBeNull();
    setSharedRedisCacheForTests(cache);
    expect(getSharedRedisCache()).toBe(cache);
    closeSharedRedisCache();
    expect(getSharedRedisCache()).toBeNull();

    const active = await initSharedRedisCache(
      { REDIS_URL: 'redis://cache.example.invalid:6379' },
      { createClient: () => fakeRedisClient() }
    );
    expect(active).not.toBeNull();
    expect(await active.ping()).toBe('UP');
    // Replacing an existing singleton closes the previous one cleanly.
    const replaced = await initSharedRedisCache(
      { REDIS_URL: 'redis://cache.example.invalid:6379' },
      { createClient: () => fakeRedisClient() }
    );
    expect(replaced).not.toBe(active);
    expect(active.healthStatus()).toBe('DOWN');
    closeSharedRedisCache();
  });

  test('reconnectStrategy caps backoff, del/delMany handle namespace errors, and close ignores destroy errors', async () => {
    let capturedOpts;
    const failing = fakeRedisClient();
    failing.destroy.mockImplementation(() => { throw new Error('already destroyed'); });
    const cache = createRedisCache(settings, {
      createClient: (opts) => { capturedOpts = opts; return failing; },
      now: () => nowMs
    });

    const d0 = capturedOpts.socket.reconnectStrategy(0);
    const d10 = capturedOpts.socket.reconnectStrategy(10);
    expect(d0).toBeGreaterThanOrEqual(100);
    expect(d0).toBeLessThanOrEqual(200);
    expect(d10).toBeLessThanOrEqual(5000);

    await cache.set('x', 1, 5000, { namespace: 'delns' });
    expect(await cache.del('x', { namespace: 'delns' })).toBe(true);
    expect(await cache.del('x', { namespace: 'delns' })).toBe(true);

    // Namespace version read failure short-circuits get/set/del/delMany cleanly.
    failing.get.mockRejectedValue(new Error('offline'));
    expect(await cache.get('x', { namespace: 'delns' })).toEqual({ hit: false });
    expect(await cache.set('x', 1, 5000, { namespace: 'delns' })).toBe(false);
    expect(await cache.del('x', { namespace: 'delns' })).toBe(false);
    expect(await cache.delMany(['x'], { namespace: 'delns' })).toBe(0);

    // Bounded SCAN error returns 0 cleanly.
    failing.scan.mockRejectedValue(new Error('offline'));
    expect(await cache.invalidateByPattern('a:*')).toBe(0);

    expect(() => cache.close()).not.toThrow();
  });

  test('hashes keys >512 chars, clamps huge TTLs, handles multi reply Errors, coalesces ns-ver, and isolates queue-full backpressure', async () => {
    const cache = createRedisCache(settings, { createClient: () => client, now: () => nowMs });
    const longKey = `sid:${'a'.repeat(64)}::https://s4.example.invalid/${'seg/'.repeat(130)}`;
    expect(longKey.length).toBeGreaterThan(512);
    expect(await cache.set(longKey, { ok: true }, 1e20, { namespace: 'longns' })).toBe(true);
    expect(client.set).toHaveBeenCalledWith(expect.stringMatching(/sha256:[a-f0-9]{64}$/), '{"ok":true}', { expiration: { type: 'PX', value: 2147483647 } });
    expect(await cache.get(longKey, { namespace: 'longns' })).toMatchObject({ hit: true, value: { ok: true } });
    expect(await cache.getOrSet(longKey, async () => ({ ok: false }), 5000, { namespace: 'longns' })).toEqual({ ok: true });
    expect(await cache.del(longKey, { namespace: 'longns' })).toBe(true);

    // Reply Error inside multi().exec() is treated as error, not corrupt entry deletion.
    client.multi.mockImplementationOnce(() => ({
      get: () => ({ pTTL: () => ({ exec: async () => [new Error('READONLY'), -1] }) })
    }));
    const beforeDel = client.del.mock.calls.length;
    expect(await cache.get('ro-key')).toEqual({ hit: false });
    expect(cache.getStats().corruptEntries).toBe(0);
    expect(client.del.mock.calls.length).toBe(beforeDel);

    // Concurrent getNamespaceVersion calls share one client.get request.
    let resolveVer;
    client.get.mockImplementationOnce(() => new Promise((r) => { resolveVer = r; }));
    const verReads = Promise.all([
      cache.getNamespaceVersion('coalns', { create: true }),
      cache.getNamespaceVersion('coalns', { create: true }),
      cache.getNamespaceVersion('coalns', { create: true })
    ]);
    await new Promise((r) => setImmediate(r));
    resolveVer('epoch-99');
    expect(await verReads).toEqual(['epoch-99', 'epoch-99', 'epoch-99']);

    // Queue-full backpressure falls back without opening circuit breaker; warning is rate-limited.
    client.get.mockRejectedValue(new Error('The queue is full'));
    logWarn.mockClear();
    for (let i = 0; i < 5; i++) expect(await cache.get(`q${i}`)).toEqual({ hit: false });
    expect(cache.getStats().circuitState).toBe('closed');
    expect(logWarn).toHaveBeenCalledTimes(1);

    // close() calls destroy even when isOpen is false (socket may still be tearing down).
    client.isOpen = false;
    cache.close();
    expect(client.destroy).toHaveBeenCalledTimes(1);
  });
});
