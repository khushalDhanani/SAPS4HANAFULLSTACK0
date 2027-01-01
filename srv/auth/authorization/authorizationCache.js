'use strict';

/**
 * Policy-versioned authorization cache wrapping srv/common/TtlCache.js.
 *
 * Keeps cached entries isolated per request context (via TtlCache) and prefixes every key with
 * the active policy version and principal identifier so policy changes invalidate safely.
 */

const TtlCache = require('../../common/TtlCache');
const cds = require('@sap/cds');
const crypto = require('node:crypto');
const LOG = require('../../common/logger')('authorization-cache');
// Authorization data may be changed by another application instance. Keep the
// local cache window short so remote revocations and grants are observed quickly.
const AUTHORIZATION_CACHE_TTL_MS = 250;
const SHARED_VERSION_POLICY_CODE = '__INTERNAL_AUTHZ_CACHE_VERSION__';

class AuthorizationCache {
  /**
   * @param {object} [options]
   * @param {number} [options.defaultTtlMs=250]
   * @param {number} [options.maxEntries=1000]
   */
  constructor({ defaultTtlMs = AUTHORIZATION_CACHE_TTL_MS, maxEntries = 1000, onInvalidation } = {}) {
    this._cache = new TtlCache({ defaultTtlMs, maxEntries });
    this._version = 1;
    this._principalEpochs = new Map();
    this._sharedVersion = null;
    this._onInvalidation = typeof onInvalidation === 'function'
      ? onInvalidation
      : (event) => LOG.info('AUTHZ_CACHE_INVALIDATED', event);
  }

  get version() {
    return this._version;
  }

  get size() {
    return this._cache.size;
  }

  get sharedVersion() {
    return this._sharedVersion;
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
  bumpVersion(reason = 'local-policy-change') {
    this._version += 1;
    this._cache.clear();
    this._notifyInvalidation(reason);
    return this._version;
  }

  _notifyInvalidation(reason) {
    try {
      this._onInvalidation({ reason, cacheVersion: this._version });
    } catch (error) {
      // Observability must never interrupt authorization or cache invalidation.
      LOG.warn('AUTHZ_CACHE_INVALIDATION_OBSERVER_FAILED', { message: error && error.message });
    }
  }

  /** Invalidates local entries when another instance changes the shared DB stamp. */
  syncSharedVersion(sharedVersion) {
    const next = sharedVersion === null || sharedVersion === undefined || sharedVersion === ''
      ? null
      : String(sharedVersion);
    if (next === this._sharedVersion) return false;
    this._sharedVersion = next;
    this.bumpVersion('shared-version-change');
    return true;
  }

  clear() {
    this._cache.clear();
    this._principalEpochs.clear();
  }
}

/**
 * Writes a new shared authorization stamp using the existing AuthorizationPolicy table.
 * PostgreSQL is the sole authoritative source for this single-row stamp (intentionally never cached
 * in Redis so revocations and concurrent admin updates cannot suffer DB-to-cache split-brain).
 */
async function persistSharedAuthorizationVersion(db, actor = 'SYSTEM') {
  if (!db || typeof db.run !== 'function') throw new Error('Authorization database unavailable for shared cache stamp');
  const { UPSERT } = cds.ql;
  const version = crypto.randomUUID();
  await db.run(UPSERT.into('saps4hana.authorization.AuthorizationPolicy').entries({
    code: SHARED_VERSION_POLICY_CODE,
    mode: 'enforce',
    active: true,
    version,
    description: 'Internal shared authorization cache version',
    updatedAt: new Date().toISOString(),
    updatedBy: String(actor || 'SYSTEM').slice(0, 255)
  }));
  return version;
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
  SHARED_VERSION_POLICY_CODE,
  persistSharedAuthorizationVersion,
  getSharedAuthorizationCache,
  resetSharedAuthorizationCache
};
