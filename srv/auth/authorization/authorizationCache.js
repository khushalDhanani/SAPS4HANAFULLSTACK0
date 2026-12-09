'use strict';

/**
 * Policy-versioned authorization cache wrapping srv/common/TtlCache.js.
 *
 * Keeps cached entries isolated per request context (via TtlCache) and prefixes every key with
 * the active policy version and principal identifier so policy changes invalidate safely.
 */

const TtlCache = require('../../common/TtlCache');
// Authorization data may be changed by another application instance. Keep the
// local cache window short so remote revocations and grants are observed quickly.
const AUTHORIZATION_CACHE_TTL_MS = 250;

class AuthorizationCache {
  /**
   * @param {object} [options]
   * @param {number} [options.defaultTtlMs=1000]
   * @param {number} [options.maxEntries=1000]
   */
  constructor({ defaultTtlMs = AUTHORIZATION_CACHE_TTL_MS, maxEntries = 1000 } = {}) {
    this._cache = new TtlCache({ defaultTtlMs, maxEntries });
    this._version = 1;
    this._principalEpochs = new Map();
  }

  get version() {
    return this._version;
  }

  get size() {
    return this._cache.size;
  }

  _principalEpoch(principalKey) {
    return this._principalEpochs.get(principalKey) || 0;
  }

  _buildKey(namespace, principalKey, key) {
    const ns = String(namespace || 'decision');
    const principal = String(principalKey || 'anonymous');
    const epoch = this._principalEpoch(principal);
    return `v${this._version}::p${epoch}::${ns}::${principal}::${String(key || '')}`;
  }

  get(namespace, principalKey, key) {
    return this._cache.get(this._buildKey(namespace, principalKey, key));
  }

  set(namespace, principalKey, key, value, ttlMs) {
    this._cache.set(this._buildKey(namespace, principalKey, key), value, ttlMs);
    return this;
  }

  async getOrSet(namespace, principalKey, key, fetchFn, ttlMs) {
    return this._cache.getOrSet(this._buildKey(namespace, principalKey, key), fetchFn, ttlMs);
  }

  /**
   * Invalidates cached entries for a single principal in O(1) by advancing its epoch.
   *
   * @param {string} principalKey
   * @returns {number}
   */
  invalidatePrincipal(principalKey) {
    const key = String(principalKey || 'anonymous');
    const next = this._principalEpoch(key) + 1;
    this._principalEpochs.set(key, next);
    return next;
  }

  /**
   * Bumps global policy version and clears underlying cache entries.
   *
   * @returns {number}
   */
  bumpVersion() {
    this._version += 1;
    this._cache.clear();
    return this._version;
  }

  clear() {
    this._cache.clear();
    this._principalEpochs.clear();
  }
}

let sharedAuthorizationCache = null;

/**
 * Returns the process-wide shared authorization cache so governance mutations (RoleRight, Right,
 * RightResource, RoleScope, UserScope) invalidate live CAP enforcement immediately.
 *
 * @returns {AuthorizationCache}
 */
function getSharedAuthorizationCache() {
  if (!sharedAuthorizationCache) {
    sharedAuthorizationCache = new AuthorizationCache();
  }
  return sharedAuthorizationCache;
}

/**
 * Resets cached entries and bumps policy version on the shared cache singleton cleanly
 * while preserving object identity across live CAP services.
 */
function resetSharedAuthorizationCache() {
  if (sharedAuthorizationCache) {
    sharedAuthorizationCache.bumpVersion();
    sharedAuthorizationCache.clear();
  }
}

module.exports = {
  AuthorizationCache,
  AUTHORIZATION_CACHE_TTL_MS,
  getSharedAuthorizationCache,
  resetSharedAuthorizationCache
};
