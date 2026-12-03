'use strict';

const { currentCacheScope } = require('../integration/s4hana/SapRequestContext');

/**
 * Lightweight, in-memory TTL (Time-To-Live) cache with LRU eviction and
 * in-flight promise coalescing to eliminate cache stampedes.
 * Keys are automatically scoped per user session so one user's cached SAP
 * data never serves another user.
 */
class TtlCache {
  /**
   * @param {Object} [options]
   * @param {number} [options.defaultTtlMs=60000] - Default TTL in milliseconds (default: 60s)
   * @param {number} [options.maxEntries=1000] - Maximum cache capacity before LRU eviction
   */
  constructor({ defaultTtlMs = 60000, maxEntries = 1000 } = {}) {
    this.defaultTtlMs = Math.max(1, Number(defaultTtlMs) || 60000);
    this.maxEntries = Math.max(1, Number(maxEntries) || 1000);
    this.map = new Map();
    this.inFlight = new Map();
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
    const ttl = Math.max(1, Number(ttlMs) || this.defaultTtlMs);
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
    return this.map.delete(sk);
  }

  /**
   * Clears all entries from the cache and active in-flight promises.
   */
  clear() {
    this.map.clear();
    this.inFlight.clear();
  }

  /**
   * Retrieves the value for a key from cache, or invokes fetchFn(), caches the result,
   * and returns it. If multiple callers request the same key concurrently while a fetch
   * is in progress, they share the single in-flight promise (coalescing).
   *
   * @param {string} key
   * @param {() => Promise<any>} fetchFn
   * @param {number|((val: any) => number)} [ttlMs]
   * @returns {Promise<any>}
   */
  async getOrSet(key, fetchFn, ttlMs) {
    const cached = this.get(key);
    if (cached !== undefined) {
      return cached;
    }

    const sk = this._scopedKey(key);
    if (this.inFlight.has(sk)) {
      return await this.inFlight.get(sk);
    }

    const promise = (async () => {
      try {
        const val = await fetchFn();
        if (val !== undefined) {
          const resolvedTtl = typeof ttlMs === 'function' ? ttlMs(val) : ttlMs;
          this.set(key, val, resolvedTtl);
        }
        return val;
      } finally {
        this.inFlight.delete(sk);
      }
    })();

    this.inFlight.set(sk, promise);
    return await promise;
  }
}

module.exports = TtlCache;
