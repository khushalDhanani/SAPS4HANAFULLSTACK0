'use strict';

const { currentCacheScope } = require('../integration/s4hana/SapRequestContext');
const { getSharedRedisCache, isJsonSafe } = require('./redisCache');

/**
 * Two-tier TTL (Time-To-Live) cache with LRU eviction, in-flight promise coalescing
 * to eliminate cache stampedes, and optional shared Redis L2 backing.
 * Keys are automatically scoped per user session so one user's cached SAP
 * data never serves another user.
 */
class TtlCache {
  /**
   * @param {Object} [options]
   * @param {number} [options.defaultTtlMs=60000] - Default TTL in milliseconds (default: 60s)
   * @param {number} [options.maxEntries=1000] - Maximum cache capacity before LRU eviction
   * @param {string} [options.namespace=''] - Optional Redis L2 namespace (enables Redis when set and active)
   * @param {Object|null} [options.redis=null] - Optional explicit Redis cache client (injectable for tests)
   * @param {boolean} [options.enableRedis=false] - Explicitly opt into shared Redis L2 cache
   */
  constructor({ defaultTtlMs = 60000, maxEntries = 1000, namespace = '', redis = null, enableRedis = false } = {}) {
    this.defaultTtlMs = Math.max(1, Number(defaultTtlMs) || 60000);
    this.maxEntries = Math.max(1, Number(maxEntries) || 1000);
    this.namespace = typeof namespace === 'string' ? namespace.trim() : '';
    this._redis = redis || null;
    this._enableRedis = Boolean(enableRedis || redis);
    this._knownNsVersion = null;
    this._mutationEpoch = 0;
    this._localClearEpoch = 0;
    this._invalidationSeq = 0;
    this._pendingInvalidation = null;
    this.map = new Map();
    this.inFlight = new Map();
  }

  _l2() {
    if (!this._enableRedis || !this.namespace) return null;
    return this._redis || getSharedRedisCache();
  }

  _resolveTtl(ttlMs) {
    const parsed = Number(ttlMs);
    return Number.isFinite(parsed) && parsed > 0 ? Math.max(1, parsed) : this.defaultTtlMs;
  }

  _setEntry(sk, value, ttlMs) {
    const ttl = this._resolveTtl(ttlMs);
    const expiresAt = Date.now() + ttl;

    if (this.map.has(sk)) {
      this.map.delete(sk);
    } else if (this.map.size >= this.maxEntries) {
      // Evict oldest entry (first item in Map iterator)
      const oldestKey = this.map.keys().next().value;
      if (oldestKey !== undefined) {
        this.map.delete(oldestKey);
      }
    }

    this.map.set(sk, { value, expiresAt });
    return ttl;
  }

  async _syncNsVersion(l2, { create = false } = {}) {
    if (!l2 || typeof l2.getNamespaceVersion !== 'function') return null;
    const ver = await l2.getNamespaceVersion(this.namespace, { create });
    if (ver === null) return null;
    if (this._knownNsVersion !== null && ver !== this._knownNsVersion) {
      this.map.clear();
      this._mutationEpoch += 1;
    }
    this._knownNsVersion = ver;
    return ver;
  }

  _queueRemoteInvalidation(l2) {
    if (!l2) return Promise.resolve();
    const seq = (this._invalidationSeq += 1);
    const prior = this._pendingInvalidation || Promise.resolve();
    const run = prior
      .then(() => l2.invalidateNamespace(this.namespace))
      .then((nextVer) => {
        if (this._invalidationSeq === seq && nextVer !== null && nextVer !== undefined) {
          this._knownNsVersion = String(nextVer);
        }
        return nextVer;
      });
    const tracked = run
      .catch(() => {})
      .finally(() => {
        if (this._pendingInvalidation === tracked) this._pendingInvalidation = null;
      });
    this._pendingInvalidation = tracked;
    return run;
  }

  _scopedKey(key) {
    return `${currentCacheScope()}::${String(key)}`;
  }

  /**
   * Returns current number of active entries in cache.
   * @returns {number}
   */
  get size() {
    return this.map.size;
  }

  /**
   * Retrieves a cached value if present and not expired.
   *
   * @param {string} key
   * @returns {any} Value or undefined if not found or expired
   */
  get(key) {
    const sk = this._scopedKey(key);
    const entry = this.map.get(sk);
    if (!entry) return undefined;

    if (Date.now() > entry.expiresAt) {
      this.map.delete(sk);
      return undefined;
    }

    // Refresh insertion order for LRU behavior
    this.map.delete(sk);
    this.map.set(sk, entry);
    return entry.value;
  }

  /**
   * Stores a value in the cache with the given or default TTL.
   *
   * @param {string} key
   * @param {any} value
   * @param {number} [ttlMs] - Optional custom TTL in milliseconds
   * @returns {this}
   */
  set(key, value, ttlMs) {
    const sk = this._scopedKey(key);
    this.inFlight.delete(sk);
    this._mutationEpoch += 1;
    this._setEntry(sk, value, ttlMs);
    return this;
  }

  /**
   * Checks whether a non-expired entry exists for the given key.
   *
   * @param {string} key
   * @returns {boolean}
   */
  has(key) {
    return this.get(key) !== undefined;
  }

  /**
   * Deletes a key from the cache and any active in-flight tracking.
   *
   * @param {string} key
   * @returns {boolean}
   */
  delete(key) {
    const sk = this._scopedKey(key);
    this.inFlight.delete(sk);
    this._mutationEpoch += 1;
    return this.map.delete(sk);
  }

  /**
   * Clears all entries from the cache and active in-flight promises.
   */
  clear() {
    this._mutationEpoch += 1;
    this._localClearEpoch += 1;
    this.map.clear();
    this.inFlight.clear();
  }

  /**
   * Retrieves a value from L1 memory (verifying L2 namespace epoch when available),
   * falling back to L2 Redis when enabled. Warms L1 using remaining Redis TTL.
   *
   * @param {string} key
   * @returns {Promise<any>}
   */
  async getAsync(key) {
    const l2 = this._l2();
    while (l2 && this._pendingInvalidation) await this._pendingInvalidation;
    const ver = l2 ? await this._syncNsVersion(l2, { create: false }) : null;
    const local = this.get(key);
    if (local !== undefined) return local;
    if (!l2) return undefined;
    const sk = this._scopedKey(key);
    const epoch = this._mutationEpoch;
    const remote = await l2.get(sk, {
      namespace: this.namespace,
      ...(ver !== null ? { namespaceVersion: ver } : {})
    });
    if (!remote || !remote.hit) return undefined;
    if (remote.namespaceVersion !== undefined && remote.namespaceVersion !== null) {
      if (this._knownNsVersion !== null && remote.namespaceVersion !== this._knownNsVersion) {
        this.map.clear();
        this._mutationEpoch += 1;
      }
      this._knownNsVersion = remote.namespaceVersion;
    }
    if (this._mutationEpoch === epoch) {
      const l1Ttl = Number.isFinite(remote.ttlMs) && remote.ttlMs > 0
        ? Math.min(this.defaultTtlMs, remote.ttlMs)
        : this.defaultTtlMs;
      this._setEntry(sk, remote.value, l1Ttl);
    }
    return remote.value;
  }

  /**
   * Captures the current local clear epoch and active remote namespace version (if Redis L2 is enabled)
   * so a later setAsync() can refuse to cache data fetched before a local or remote invalidation.
   *
   * @returns {Promise<{ expectedClearEpoch: number, namespaceVersion: string|null, hasNamespaceVersion: boolean }>}
   */
  async captureWriteEpoch() {
    const l2 = this._l2();
    while (l2 && this._pendingInvalidation) await this._pendingInvalidation;
    const supportsVersions = Boolean(l2 && typeof l2.getNamespaceVersion === 'function');
    const ver = supportsVersions ? await this._syncNsVersion(l2, { create: true }) : null;
    return {
      expectedClearEpoch: this._localClearEpoch,
      namespaceVersion: ver,
      hasNamespaceVersion: supportsVersions
    };
  }

  /**
   * Stores a value in L1 memory and mirrors JSON-safe values to L2 Redis when enabled.
   *
   * @param {string} key
   * @param {any} value
   * @param {number} [ttlMs]
   * @param {{ expectedClearEpoch?: number, namespaceVersion?: string|null, hasNamespaceVersion?: boolean, shouldWrite?: () => boolean }} [options]
   * @returns {Promise<this>}
   */
  async setAsync(key, value, ttlMs, options = {}) {
    const shouldWrite = options && typeof options.shouldWrite === 'function' ? options.shouldWrite : null;
    if (shouldWrite && !shouldWrite()) {
      return this;
    }
    const hasExpectedClear = Boolean(options && options.expectedClearEpoch !== undefined);
    if (hasExpectedClear && this._localClearEpoch !== options.expectedClearEpoch) {
      return this;
    }
    const ttl = this._resolveTtl(ttlMs);
    const l2 = this._l2();
    if (!l2 || !isJsonSafe(value)) {
      this.set(key, value, ttl);
      return this;
    }
    const sk = this._scopedKey(key);
    const clearEpoch = hasExpectedClear ? options.expectedClearEpoch : this._localClearEpoch;
    while (this._pendingInvalidation) await this._pendingInvalidation;
    if (this._localClearEpoch !== clearEpoch || (shouldWrite && !shouldWrite())) {
      return this;
    }
    const supportsVersions = typeof l2.getNamespaceVersion === 'function';
    const ver = await this._syncNsVersion(l2, { create: true });
    // If clear()/invalidateAllAsync() ran locally or a newer request superseded this write during sync, abort.
    if (this._localClearEpoch !== clearEpoch || (shouldWrite && !shouldWrite())) {
      return this;
    }
    // If caller pinned a remote namespace version before fetching, refuse to resurrect stale data on mismatch.
    if (options && options.hasNamespaceVersion && supportsVersions) {
      if (options.namespaceVersion === null) {
        this.set(key, value, ttl);
        return this;
      }
      if (ver !== options.namespaceVersion) {
        return this;
      }
    }
    // Write L1 after _syncNsVersion so a remote epoch change cannot wipe the value just stored.
    // this.set() also clears any in-flight getOrSet() promise only once this write is committed.
    this.set(key, value, ttl);
    await l2.set(sk, value, ttl, {
      namespace: this.namespace,
      ...(ver !== null ? { namespaceVersion: ver } : {})
    });
    return this;
  }

  /**
   * Deletes a key from both L1 memory and L2 Redis (when enabled).
   *
   * @param {string} key
   * @param {{ shouldDelete?: () => boolean }} [options]
   * @returns {Promise<boolean>}
   */
  async deleteAsync(key, options = {}) {
    const shouldDelete = options && typeof options.shouldDelete === 'function' ? options.shouldDelete : null;
    if (shouldDelete && !shouldDelete()) {
      return false;
    }
    const removed = this.delete(key);
    const l2 = this._l2();
    if (l2) {
      while (this._pendingInvalidation) await this._pendingInvalidation;
      if (shouldDelete && !shouldDelete()) {
        return removed;
      }
      const ver = typeof l2.getNamespaceVersion === 'function'
        ? await this._syncNsVersion(l2, { create: false })
        : null;
      if (shouldDelete && !shouldDelete()) {
        return removed;
      }
      await l2.del(this._scopedKey(key), {
        namespace: this.namespace,
        ...(ver !== null ? { namespaceVersion: ver } : {})
      });
    }
    return removed;
  }

  /**
   * Invalidates the entire L1 cache and bumps the L2 Redis namespace epoch in O(1).
   * Remote rotations are serialized via _pendingInvalidation so callers immediately after
   * a fire-and-forget invalidation wait for the new epoch instead of reading stale data.
   */
  async invalidateAllAsync() {
    this.clear();
    const l2 = this._l2();
    if (l2) {
      await this._queueRemoteInvalidation(l2);
    }
  }

  /**
   * Retrieves the value for a key from L1 (or L2 Redis when enabled), or invokes fetchFn(),
   * caches the result, and returns it. Concurrent callers share one in-flight promise (coalescing).
   *
   * @param {string} key
   * @param {() => Promise<any>} fetchFn
   * @param {number|((val: any) => number)} [ttlMs]
   * @returns {Promise<any>}
   */
  async getOrSet(key, fetchFn, ttlMs) {
    const sk = this._scopedKey(key);
    const l2 = this._l2();

    if (!l2) {
      const cached = this.get(key);
      if (cached !== undefined) return cached;
    }

    if (this.inFlight.has(sk)) {
      return await this.inFlight.get(sk);
    }

    const promise = (async () => {
      try {
        let ver = null;
        if (l2) {
          while (this._pendingInvalidation) await this._pendingInvalidation;
          ver = await this._syncNsVersion(l2, { create: true });
          const local = this.get(key);
          if (local !== undefined) return local;
        }
        let capturedVersion = ver;
        if (l2) {
          const remote = await l2.get(sk, {
            namespace: this.namespace,
            ...(ver !== null ? { namespaceVersion: ver } : {})
          });
          if (remote && remote.hit) {
            if (this.inFlight.get(sk) === promise) {
              const l1Ttl = Number.isFinite(remote.ttlMs) && remote.ttlMs > 0
                ? Math.min(this.defaultTtlMs, remote.ttlMs)
                : this.defaultTtlMs;
              this._setEntry(sk, remote.value, l1Ttl);
            }
            return remote.value;
          }
          if (remote && remote.namespaceVersion !== undefined) {
            capturedVersion = remote.namespaceVersion;
          }
        }
        const val = await fetchFn();
        // Do not repopulate L1/L2 if this key or cache was mutated/invalidated while fetchFn ran.
        if (val !== undefined && this.inFlight.get(sk) === promise) {
          const resolvedTtl = typeof ttlMs === 'function' ? ttlMs(val) : ttlMs;
          const numericTtl = this._resolveTtl(resolvedTtl);
          const supportsVersions = l2 && typeof l2.getNamespaceVersion === 'function';
          const nsStillCurrent = !supportsVersions
            || capturedVersion === null
            || this._knownNsVersion === capturedVersion;
          if (nsStillCurrent) {
            this._setEntry(sk, val, numericTtl);
            if (l2 && isJsonSafe(val) && (!supportsVersions || capturedVersion !== null)) {
              await l2.set(sk, val, numericTtl, { namespace: this.namespace, namespaceVersion: capturedVersion });
            }
          }
        }
        return val;
      } finally {
        if (this.inFlight.get(sk) === promise) this.inFlight.delete(sk);
      }
    })();

    this.inFlight.set(sk, promise);
    return await promise;
  }
}

module.exports = TtlCache;
