'use strict';

/**
 * Production-hardened Redis cache client built on @redis/client v6.
 *
 * Design guarantees:
 * - Graceful fallback: no cache operation rejects when Redis is down, restarting,
 *   timing out, returning OOM, or holding corrupted data.
 * - Circuit breaker (closed -> open -> half-open): fast-fails locally after
 *   consecutive transport/timeout errors so Redis outages never stall HTTP traffic.
 * - OOM isolation: Redis maxmemory OOM replies on SET are logged and counted without
 *   opening the circuit breaker for GET/DEL operations.
 * - Prototype-pollution defense: decoded JSON rejects/strips __proto__, constructor,
 *   and prototype keys.
 * - Stampede protection: concurrent getOrSet() calls for the same key share one fetch.
 * - Safe invalidation: O(1) namespace version bumps via atomic INCR; pattern cleanup
 *   uses bounded SCAN (never KEYS *).
 * - Zero timer leaks: every timeout handle is cleared in finally.
 */

const crypto = require('node:crypto');
const { redisCacheSettings } = require('./redisConfig');

const UNSAFE_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const DELETE_BATCH_SIZE = 500;
const SCAN_COUNT = 100;
const MAX_SCAN_DELETES = 5000;
const OOM_WARN_INTERVAL_MS = 30000;
const MAX_RECONNECT_DELAY_MS = 5000;
const BASE_RECONNECT_DELAY_MS = 100;
const MAX_KEY_LENGTH = 512;
const MAX_TTL_MS = 2147483647; // ~24.8 days: safe for Redis int64 PX/PEXPIRE and avoids exponential notation
const COMMANDS_QUEUE_MAX_LENGTH = 4000;
const BACKPRESSURE_WARN_INTERVAL_MS = 30000;

function _log() {
  return require('./logger')('redis-cache');
}

function _isOomError(err) {
  return Boolean(err && typeof err.message === 'string' && /\bOOM\b/i.test(err.message));
}

function _withTimeout(limitMs, promise) {
  let timer;
  const timeoutErr = new Error(`Redis command timed out after ${limitMs} ms`);
  timeoutErr.code = 'REDIS_TIMEOUT';
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(timeoutErr), limitMs);
    if (typeof timer.unref === 'function') timer.unref();
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

function _defaultReconnectStrategy(retries) {
  const exp = Math.min(retries, 6);
  const base = Math.min(MAX_RECONNECT_DELAY_MS, BASE_RECONNECT_DELAY_MS * (2 ** exp));
  const jitter = Math.floor(Math.random() * 100);
  return Math.min(MAX_RECONNECT_DELAY_MS, base + jitter);
}

/**
 * Checks whether a value can be safely round-tripped through JSON without losing type fidelity
 * (excludes Map, Set, Function, Symbol, RegExp, Date lossiness is allowed only for plain trees
 * containing primitives, arrays, and plain objects).
 */
function isJsonSafe(value, seen = new WeakSet()) {
  if (value === null || value === undefined) return value !== undefined;
  const type = typeof value;
  if (type === 'string' || type === 'boolean') return true;
  if (type === 'number') return Number.isFinite(value);
  if (type !== 'object') return false; // function, symbol, bigint
  if (seen.has(value)) return false; // circular reference
  if (Array.isArray(value)) {
    seen.add(value);
    try {
      for (let i = 0; i < value.length; i++) {
        if (!Object.prototype.hasOwnProperty.call(value, i) || !isJsonSafe(value[i], seen)) return false;
      }
      return true;
    } finally {
      seen.delete(value);
    }
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false; // Map, Set, Date, Buffer, class instances
  seen.add(value);
  try {
    for (const k of Object.keys(value)) {
      if (UNSAFE_JSON_KEYS.has(k)) return false;
      if (value[k] !== undefined && !isJsonSafe(value[k], seen)) return false;
    }
    return true;
  } finally {
    seen.delete(value);
  }
}

function _encodeJson(value, maxPayloadBytes) {
  if (!isJsonSafe(value)) return null;
  let raw;
  try {
    raw = JSON.stringify(value);
  } catch {
    return null;
  }
  if (typeof raw !== 'string') return null;
  if (Buffer.byteLength(raw, 'utf8') > maxPayloadBytes) return null;
  return raw;
}

function _sanitizeParsed(val) {
  if (!val || typeof val !== 'object') return val;
  if (Array.isArray(val)) return val.map(_sanitizeParsed);
  const clean = {};
  for (const key of Object.keys(val)) {
    if (UNSAFE_JSON_KEYS.has(key)) continue;
    clean[key] = _sanitizeParsed(val[key]);
  }
  return clean;
}

function _decodeJson(raw, maxPayloadBytes) {
  if (typeof raw !== 'string') return { ok: false };
  if (Buffer.byteLength(raw, 'utf8') > maxPayloadBytes) return { ok: false };
  try {
    const parsed = JSON.parse(raw, (key, val) => (UNSAFE_JSON_KEYS.has(key) ? undefined : val));
    return { ok: true, value: _sanitizeParsed(parsed) };
  } catch {
    return { ok: false };
  }
}

function _isQueueFullError(err) {
  return Boolean(err && typeof err.message === 'string' && /queue is full/i.test(err.message));
}

function _isValidKey(key) {
  return typeof key === 'string' && key.length > 0 && key.length <= MAX_KEY_LENGTH && !/[\0\r\n]/.test(key);
}

/**
 * Validates and bounds a cache key. Keys longer than MAX_KEY_LENGTH are hashed deterministically
 * so long adapter keys (URLs + session id + metric lists) never silently miss Redis.
 */
function _normalizeKey(key) {
  if (typeof key !== 'string' || key.length === 0 || /[\0\r\n]/.test(key)) return null;
  if (key.length <= MAX_KEY_LENGTH) return key;
  return `sha256:${crypto.createHash('sha256').update(key, 'utf8').digest('hex')}`;
}

function _normalizeTtlMs(ttlMs) {
  const numericTtl = Number(ttlMs);
  if (!Number.isFinite(numericTtl) || numericTtl <= 0) return null;
  return Math.min(MAX_TTL_MS, Math.ceil(numericTtl));
}

function _isValidNamespace(ns) {
  return _isValidKey(ns) && !ns.includes(':');
}

function _newEpoch() {
  return crypto.randomBytes(8).toString('hex');
}

/**
 * @param {object} settings - output of redisCacheSettings()
 * @param {object} [options]
 * @param {Function} [options.createClient] - injectable for tests
 * @param {() => number} [options.now] - clock in ms (injectable for tests)
 */
function createRedisCache(settings, { createClient = require('@redis/client').createClient, now = Date.now } = {}) {
  const {
    url,
    password,
    keyPrefix = 'saps4hana:cache:',
    connectTimeoutMs = 2000,
    commandTimeoutMs = 500,
    defaultTtlMs = 60000,
    maxPayloadBytes = 1048576,
    failureThreshold = 3,
    circuitResetMs = 15000
  } = settings;

  const clientOptions = {
    url,
    ...(password ? { password } : {}),
    disableOfflineQueue: true,
    commandsQueueMaxLength: COMMANDS_QUEUE_MAX_LENGTH,
    socket: {
      connectTimeout: connectTimeoutMs,
      noDelay: true,
      reconnectStrategy: _defaultReconnectStrategy
    }
  };

  const client = createClient(clientOptions);
  const inFlight = new Map();
  const nsVerInFlight = new Map();

  let reportedOutage = false;
  let lastOomWarnAt = null;
  let lastBackpressureWarnAt = null;
  let consecutiveFailures = 0;
  let circuitState = 'closed'; // 'closed' | 'open' | 'half-open'
  let circuitOpenedAt = 0;
  let halfOpenInFlight = false;
  let closed = false;

  const stats = {
    hits: 0,
    misses: 0,
    sets: 0,
    deletes: 0,
    errors: 0,
    timeouts: 0,
    oomErrors: 0,
    fallbacks: 0,
    skippedPayloads: 0,
    corruptEntries: 0,
    invalidations: 0,
    lastErrorAt: null
  };

  const _recordSuccess = () => {
    consecutiveFailures = 0;
    halfOpenInFlight = false;
    if (circuitState !== 'closed') {
      circuitState = 'closed';
      circuitOpenedAt = 0;
      _log().info('Redis cache circuit closed; connection healthy.');
    }
  };

  const _recordFailure = (op, err, { openImmediately = false } = {}) => {
    if (closed) return;
    stats.lastErrorAt = now();
    const message = err && err.message ? err.message : String(err);
    if (_isOomError(err)) {
      stats.oomErrors += 1;
      if (lastOomWarnAt === null || stats.lastErrorAt - lastOomWarnAt >= OOM_WARN_INTERVAL_MS) {
        lastOomWarnAt = stats.lastErrorAt;
        _log().warn(`Redis cache out of memory during ${op}; falling back gracefully.`);
      }
      // An OOM reply proves Redis is reachable; close a half-open probe so the circuit never deadlocks.
      if (circuitState === 'half-open') {
        _recordSuccess();
      }
      return;
    }
    if (_isQueueFullError(err)) {
      // Client command queue backpressure means a burst saturated the active socket; fall back
      // locally without blackholing the cache for circuitResetMs. Real stalls still trip via timeout.
      stats.errors += 1;
      if (lastBackpressureWarnAt === null || stats.lastErrorAt - lastBackpressureWarnAt >= BACKPRESSURE_WARN_INTERVAL_MS) {
        lastBackpressureWarnAt = stats.lastErrorAt;
        _log().warn(`Redis cache command queue full during ${op}; falling back locally.`);
      }
      return;
    }
    stats.errors += 1;
    if (err && err.code === 'REDIS_TIMEOUT') stats.timeouts += 1;
    consecutiveFailures += 1;
    halfOpenInFlight = false;
    if (openImmediately || circuitState === 'half-open' || consecutiveFailures >= failureThreshold) {
      if (circuitState !== 'open') {
        _log().warn(`Redis cache circuit opened after ${consecutiveFailures} failure(s) (${op}: ${message}).`);
      }
      circuitState = 'open';
      circuitOpenedAt = now();
    } else if (!reportedOutage) {
      _log().warn(`Redis cache ${op} failed: ${message}`);
    }
  };

  const _canAttempt = () => {
    if (closed) return false;
    if (circuitState === 'open') {
      if (now() - circuitOpenedAt >= circuitResetMs) {
        circuitState = 'half-open';
        halfOpenInFlight = true;
        return true;
      }
      return false;
    }
    if (circuitState === 'half-open') {
      if (halfOpenInFlight) return false;
      halfOpenInFlight = true;
      return true;
    }
    return true;
  };

  client.on('error', (err) => {
    if (closed) return;
    if (!reportedOutage) {
      _log().warn(`Redis cache unavailable; using local fallback: ${err && err.message ? err.message : 'connection error'}`);
      reportedOutage = true;
    }
    stats.lastErrorAt = now();
  });

  client.on('ready', () => {
    if (closed) return;
    if (reportedOutage) {
      _log().info('Redis cache connection restored.');
    }
    reportedOutage = false;
    _recordSuccess();
  });

  const _exec = async (op, fn) => {
    if (!_canAttempt()) {
      stats.fallbacks += 1;
      return { ok: false, skipped: true };
    }
    try {
      const result = await _withTimeout(commandTimeoutMs, fn());
      _recordSuccess();
      return { ok: true, result };
    } catch (err) {
      stats.fallbacks += 1;
      _recordFailure(op, err);
      return { ok: false, error: err };
    }
  };

  const _fullKey = (key) => `${keyPrefix}${key}`;
  const _nsVersionPrefix = `${keyPrefix}ns-ver:`;
  const _nsVersionKey = (namespace) => `${_nsVersionPrefix}${namespace}`;

  const _resolveNamespaceVersion = async (namespace, { create = true } = {}) => {
    if (!_isValidNamespace(namespace)) return null;
    const flightKey = `${namespace}:${create ? 'c' : 'r'}`;
    if (nsVerInFlight.has(flightKey)) return nsVerInFlight.get(flightKey);
    const verKey = _nsVersionKey(namespace);
    const promise = (async () => {
      try {
        const res = await _exec('getNamespaceVersion', () => client.get(verKey));
        if (!res.ok) return null;
        if (res.result !== null && res.result !== undefined && String(res.result) !== '') {
          return String(res.result);
        }
        if (!create) return null;
        // Initialize with a unique non-colliding epoch via NX so eviction/delete can never resurrect old keys.
        const initial = _newEpoch();
        const setRes = await _exec('initNamespaceVersion', () => client.set(verKey, initial, { condition: 'NX' }));
        if (!setRes.ok) return null;
        if (setRes.result === 'OK' || setRes.result === true) {
          return initial;
        }
        const reread = await _exec('getNamespaceVersion', () => client.get(verKey));
        if (!reread.ok || reread.result === null || reread.result === undefined || String(reread.result) === '') return null;
        return String(reread.result);
      } finally {
        if (nsVerInFlight.get(flightKey) === promise) nsVerInFlight.delete(flightKey);
      }
    })();
    nsVerInFlight.set(flightKey, promise);
    return promise;
  };

  return {
    keyPrefix,
    maxPayloadBytes,

    /** Connects with bounded wait; background reconnect continues if Redis is temporarily down. */
    async connect() {
      if (closed) return false;
      try {
        const connecting = Promise.resolve().then(() => (closed ? false : client.connect()));
        connecting.catch(() => {}); // handled via error event listener
        await _withTimeout(connectTimeoutMs, connecting);
        if (closed) return false;
        _recordSuccess();
        return true;
      } catch (err) {
        stats.fallbacks += 1;
        _recordFailure('connect', err, { openImmediately: Boolean(err && err.code === 'REDIS_TIMEOUT') });
        return false;
      }
    },

    /** Reads (or initializes when create=true) the active opaque epoch for a namespace. */
    getNamespaceVersion(namespace, { create = false } = {}) {
      return _resolveNamespaceVersion(namespace, { create });
    },

    /**
     * Reads a key from Redis. Returns `{ hit: true, value, ttlMs? }` or `{ hit: false }`.
     * Never confuses cached null/false/0/"" with a cache miss.
     */
    async get(key, { namespace = '', namespaceVersion = null } = {}) {
      const normKey = _normalizeKey(key);
      if (!normKey || (namespace && !_isValidNamespace(namespace))) return { hit: false };
      let nsVersion = null;
      let fullKey;
      if (namespace) {
        nsVersion = (typeof namespaceVersion === 'string' && namespaceVersion.length > 0)
          ? namespaceVersion
          : await _resolveNamespaceVersion(namespace, { create: true });
        if (nsVersion === null) {
          stats.misses += 1;
          return { hit: false };
        }
        fullKey = `${keyPrefix}ns:${namespace}:v${nsVersion}:${normKey}`;
      } else {
        fullKey = _fullKey(normKey);
      }
      const hasMulti = typeof client.multi === 'function';
      const res = await _exec('get', () => (hasMulti
        ? client.multi().get(fullKey).pTTL(fullKey).exec()
        : client.get(fullKey)));
      if (!res.ok) {
        stats.misses += 1;
        return { hit: false, ...(nsVersion !== null ? { namespaceVersion: nsVersion } : {}) };
      }
      const rawValue = hasMulti && Array.isArray(res.result) ? res.result[0] : res.result;
      const rawPttl = hasMulti && Array.isArray(res.result) ? Number(res.result[1]) : NaN;
      if (rawValue instanceof Error) {
        stats.errors += 1;
        stats.misses += 1;
        return { hit: false, ...(nsVersion !== null ? { namespaceVersion: nsVersion } : {}) };
      }
      if (rawValue === null || rawValue === undefined) {
        stats.misses += 1;
        return { hit: false, ...(nsVersion !== null ? { namespaceVersion: nsVersion } : {}) };
      }
      const decoded = _decodeJson(rawValue, maxPayloadBytes);
      if (!decoded.ok) {
        stats.corruptEntries += 1;
        stats.misses += 1;
        // Best-effort cleanup of corrupt entry.
        _exec('delCorrupt', () => client.del(fullKey)).catch(() => {});
        return { hit: false, ...(nsVersion !== null ? { namespaceVersion: nsVersion } : {}) };
      }
      stats.hits += 1;
      const ttlMs = Number.isFinite(rawPttl) && rawPttl > 0 ? rawPttl : undefined;
      return {
        hit: true,
        value: decoded.value,
        ...(ttlMs !== undefined ? { ttlMs } : {}),
        ...(nsVersion !== null ? { namespaceVersion: nsVersion } : {})
      };
    },

    /**
     * Writes a JSON-safe value with atomic PX TTL. Returns true if stored.
     */
    async set(key, value, ttlMs = defaultTtlMs, { namespace = '', namespaceVersion = null } = {}) {
      const normKey = _normalizeKey(key);
      if (!normKey || (namespace && !_isValidNamespace(namespace))) return false;
      const effectiveTtl = _normalizeTtlMs(ttlMs);
      if (effectiveTtl === null) return false;

      const encoded = _encodeJson(value, maxPayloadBytes);
      if (encoded === null) {
        stats.skippedPayloads += 1;
        return false;
      }
      let fullKey;
      if (namespace) {
        const ver = (typeof namespaceVersion === 'string' && namespaceVersion.length > 0)
          ? namespaceVersion
          : await _resolveNamespaceVersion(namespace, { create: true });
        if (ver === null) return false;
        fullKey = `${keyPrefix}ns:${namespace}:v${ver}:${normKey}`;
      } else {
        fullKey = _fullKey(normKey);
      }
      const res = await _exec('set', () => client.set(fullKey, encoded, { expiration: { type: 'PX', value: effectiveTtl } }));
      if (res.ok) {
        stats.sets += 1;
        return true;
      }
      return false;
    },

    /** Deletes a single key. Returns true if Redis accepted the delete. */
    async del(key, { namespace = '', namespaceVersion = null } = {}) {
      const normKey = _normalizeKey(key);
      if (!normKey || (namespace && !_isValidNamespace(namespace))) return false;
      let fullKey;
      if (namespace) {
        const ver = (typeof namespaceVersion === 'string' && namespaceVersion.length > 0)
          ? namespaceVersion
          : await _resolveNamespaceVersion(namespace, { create: false });
        if (ver === null) return false;
        fullKey = `${keyPrefix}ns:${namespace}:v${ver}:${normKey}`;
      } else {
        fullKey = _fullKey(normKey);
      }
      const res = await _exec('del', () => client.del(fullKey));
      if (res.ok) {
        stats.deletes += Number(res.result) || 0;
        return true;
      }
      return false;
    },

    /** Deletes many keys in bounded chunks to avoid blocking Redis. */
    async delMany(keys, { namespace = '' } = {}) {
      if (!Array.isArray(keys) || keys.length === 0) return 0;
      if (namespace && !_isValidNamespace(namespace)) return 0;
      const valid = [...new Set(keys.map(_normalizeKey).filter(Boolean))];
      if (valid.length === 0) return 0;
      let fullKeys;
      if (namespace) {
        const ver = await _resolveNamespaceVersion(namespace, { create: false });
        if (ver === null) return 0;
        fullKeys = valid.map((k) => `${keyPrefix}ns:${namespace}:v${ver}:${k}`);
      } else {
        fullKeys = valid.map((k) => _fullKey(k));
      }
      let deleted = 0;
      for (let i = 0; i < fullKeys.length; i += DELETE_BATCH_SIZE) {
        const batch = fullKeys.slice(i, i + DELETE_BATCH_SIZE);
        const res = await _exec('delMany', () => client.del(batch));
        if (res.ok) deleted += Number(res.result) || 0;
      }
      stats.deletes += deleted;
      return deleted;
    },

    /**
     * O(1) namespace invalidation via atomic SET to a new non-colliding random epoch.
     * All keys written under previous epochs become unreachable immediately and expire via TTL.
     */
    async invalidateNamespace(namespace) {
      if (!_isValidNamespace(namespace)) return null;
      nsVerInFlight.delete(`${namespace}:c`);
      nsVerInFlight.delete(`${namespace}:r`);
      const verKey = _nsVersionKey(namespace);
      const nextVer = _newEpoch();
      const res = await _exec('invalidateNamespace', () => client.set(verKey, nextVer));
      nsVerInFlight.delete(`${namespace}:c`);
      nsVerInFlight.delete(`${namespace}:r`);
      if (res.ok) {
        stats.invalidations += 1;
        return nextVer;
      }
      return null;
    },

    /**
     * Bounded SCAN-based pattern deletion (never uses blocking KEYS *).
     * Never deletes namespace-version metadata keys so invalidated entries cannot resurrect.
     */
    async invalidateByPattern(pattern) {
      if (!_isValidKey(pattern)) return 0;
      const match = _fullKey(pattern);
      let cursor = '0';
      let deleted = 0;
      let iterations = 0;
      const maxIterations = 1000;
      const toDelete = [];
      do {
        iterations += 1;
        const res = await _exec('scan', () => client.scan(cursor, { MATCH: match, COUNT: SCAN_COUNT }));
        if (!res.ok || !res.result) break;
        const page = res.result;
        cursor = String(page.cursor !== undefined ? page.cursor : '0');
        const keys = Array.isArray(page.keys) ? page.keys : [];
        for (const k of keys) {
          if (String(k).startsWith(_nsVersionPrefix)) continue;
          if (toDelete.length < MAX_SCAN_DELETES) toDelete.push(k);
        }
      } while (cursor !== '0' && toDelete.length < MAX_SCAN_DELETES && iterations < maxIterations);

      for (let i = 0; i < toDelete.length; i += DELETE_BATCH_SIZE) {
        const batch = toDelete.slice(i, i + DELETE_BATCH_SIZE);
        const delRes = await _exec('scanDel', () => client.del(batch));
        if (delRes.ok) deleted += Number(delRes.result) || 0;
      }
      if (deleted > 0) stats.invalidations += 1;
      stats.deletes += deleted;
      return deleted;
    },

    /**
     * Read-through cache with in-flight promise coalescing (stampede protection).
     * If Redis is unavailable, executes fetchFn once per concurrent key group and returns it.
     */
    async getOrSet(key, fetchFn, ttlMs = defaultTtlMs, { namespace = '' } = {}) {
      const normKey = _normalizeKey(key);
      if (!normKey || (namespace && !_isValidNamespace(namespace))) return fetchFn();

      const flightKey = `${namespace}::${normKey}`;
      if (inFlight.has(flightKey)) {
        return await inFlight.get(flightKey);
      }

      const promise = (async () => {
        try {
          const cached = await this.get(normKey, { namespace });
          if (cached.hit) return cached.value;
          const capturedVersion = cached.namespaceVersion !== undefined ? cached.namespaceVersion : null;
          const value = await fetchFn();
          // Never write a namespaced value when the epoch could not be pinned at miss time.
          if (value !== undefined && (!namespace || capturedVersion !== null)) {
            const resolvedTtl = typeof ttlMs === 'function' ? ttlMs(value) : ttlMs;
            await this.set(normKey, value, resolvedTtl, { namespace, namespaceVersion: capturedVersion });
          }
          return value;
        } finally {
          if (inFlight.get(flightKey) === promise) inFlight.delete(flightKey);
        }
      })();

      inFlight.set(flightKey, promise);
      return await promise;
    },

    /** Circuit-aware health ping bounded by commandTimeoutMs. Fast-fails DOWN while circuit is open. */
    async ping() {
      if (closed || !_canAttempt()) return 'DOWN';
      try {
        const reply = await _withTimeout(commandTimeoutMs, client.ping());
        if (String(reply).toUpperCase() === 'PONG') {
          _recordSuccess();
          return 'UP';
        }
        _recordFailure('ping', new Error('Unexpected PING reply'));
        return 'DOWN';
      } catch (err) {
        _recordFailure('ping', err);
        return 'DOWN';
      }
    },

    /** Health summary word without exposing connection strings or credentials. */
    healthStatus() {
      if (closed) return 'DOWN';
      if (circuitState === 'open') return 'DOWN';
      if (circuitState === 'half-open' || reportedOutage) return 'DEGRADED';
      if (client.isReady) return 'UP';
      return 'DEGRADED';
    },

    /** Returns non-sensitive runtime cache counters. */
    getStats() {
      return {
        status: this.healthStatus(),
        circuitState,
        isReady: Boolean(client.isReady),
        inFlight: inFlight.size,
        ...stats
      };
    },

    /** Cleanly destroys the underlying Redis socket so shutdown never hangs. */
    close() {
      closed = true;
      halfOpenInFlight = false;
      inFlight.clear();
      nsVerInFlight.clear();
      try {
        if (typeof client.destroy === 'function') client.destroy();
      } catch {
        // Ignore teardown errors during shutdown.
      }
    }
  };
}

let sharedRedisCache = null;

/** Initializes the process-wide shared Redis cache when REDIS_URL is configured. */
async function initSharedRedisCache(env = process.env, options = {}) {
  const settings = redisCacheSettings(env);
  if (!settings) {
    sharedRedisCache = null;
    return null;
  }
  if (sharedRedisCache) {
    sharedRedisCache.close();
  }
  const instance = createRedisCache(settings, options);
  sharedRedisCache = instance;
  await instance.connect();
  return instance;
}

/** Returns the active shared Redis cache singleton, or null when disabled. */
function getSharedRedisCache() {
  return sharedRedisCache;
}

/** Closes and clears the shared Redis cache singleton. */
function closeSharedRedisCache() {
  if (sharedRedisCache) {
    sharedRedisCache.close();
    sharedRedisCache = null;
  }
}

/** Test helper: sets a custom mock/instance or clears the singleton. */
function setSharedRedisCacheForTests(instance) {
  sharedRedisCache = instance || null;
}

module.exports = {
  createRedisCache,
  initSharedRedisCache,
  getSharedRedisCache,
  closeSharedRedisCache,
  setSharedRedisCacheForTests,
  isJsonSafe,
  DELETE_BATCH_SIZE,
  MAX_SCAN_DELETES
};
