'use strict';

/**
 * BusinessConfigResolver.js
 *
 * Resolves business-data values (SD org context, WM customizing) for a specific
 * plant/warehouse/storageLocation context at request time.
 *
 * Hardened enterprise security & performance discipline:
 *   - Overrides are accepted ONLY from trusted server-side context (trustedOverrides / isTrusted).
 *     Request body values can never tamper with business customizing.
 *   - Never reads business defaults from package.json or process.env.
 *   - Never falls back to silent defaults.
 *   - Per-key TTL cache (default 5 min), kept per SAP user session (currentCacheScope): the values are read with the
 *     signed-in user's own SAP credentials, so one user's read never answers another (audit 2026-12-04, L2).
 *   - Resolves dynamically per request/document in strict order:
 *       1. Trusted server-side overrides
 *       2. Cached valid entry (per plant/warehouse key)
 *       3. SAP customizing tables (T001L, T320 via RFC or customizer provider)
 *       4. Throw BusinessConfigError with actionable diagnostic message
 */

const { sapKey } = require('../integration/s4hana/sapKey');
const { currentCacheScope } = require('../integration/s4hana/SapRequestContext');
const { querySapCustomizing, applySapCustomizingData } = require('./BusinessConfigCustomizer');
const { extractTrustedOverrides } = require('./BusinessConfigOverrides');
const { getSharedRedisCache } = require('./redisCache');

const REDIS_NAMESPACE = 'business-config';

class BusinessConfigError extends Error {
  constructor(message) {
    super(message);
    this.name = 'BusinessConfigError';
  }
}

/**
 * Parses a CSV string into a trimmed, non-empty string array.
 * Returns [] if input is null/undefined/blank.
 */
function parseCsv(csv) {
  if (!csv || !String(csv).trim()) return [];
  return String(csv).split(',').map(v => v.trim()).filter(Boolean);
}

/**
 * Flow-specific required fields mappings.
 */
const FLOW_REQUIRED_FIELDS = Object.freeze({
  'delivery-no-ref': Object.freeze(['salesOrganization', 'distributionChannel', 'division']),
  'delivery':        Object.freeze(['salesOrganization', 'distributionChannel', 'division']),
  'sd':              Object.freeze([
    'salesOrganization', 'distributionChannel', 'division', 'currency',
    'orderType', 'inquiryType', 'conditionType',
    'shippingPoints', 'salesMaterialTypes'
  ])
});

/**
 * Standard required fields when full resolution is requested.
 */
const ALL_REQUIRED_FIELDS = FLOW_REQUIRED_FIELDS.sd;

class BusinessConfigResolver {
  /**
   * Flow-specific required field definitions.
   */
  static get FLOW_REQUIRED_FIELDS() {
    return FLOW_REQUIRED_FIELDS;
  }

  /**
   * @param {Object} [options]
   * @param {Function} [options.sapCustomizing] - Injectable async (context) => partialConfig | null
   * @param {Object} [options.rfc] - Optional RFC client for querying SAP customizing tables (T001L, T320)
   * @param {number} [options.ttlMs=300000] - Per-key TTL cache duration in milliseconds (default 5 minutes; 0 disables)
   */
  constructor(options = {}) {
    this._sapCustomizing = options.sapCustomizing || null;
    this._rfc = options.rfc || null;
    this._ttlMs = options.ttlMs !== undefined ? options.ttlMs : 300000;
    this._redis = options.redis || null;
    this._knownNsVersion = null;
    this._mutationEpoch = 0;
    this._invalidationSeq = 0;
    this._pendingInvalidation = null;
    this._cache = new Map();
    this.FLOW_REQUIRED_FIELDS = FLOW_REQUIRED_FIELDS;
  }

  _l2() {
    return this._redis || getSharedRedisCache();
  }

  async _syncNsVersion(l2, { create = false } = {}) {
    if (!l2 || typeof l2.getNamespaceVersion !== 'function') return null;
    const ver = await l2.getNamespaceVersion(REDIS_NAMESPACE, { create });
    if (ver === null) return null;
    if (this._knownNsVersion !== null && ver !== this._knownNsVersion) {
      this._cache.clear();
      this._mutationEpoch += 1;
    }
    this._knownNsVersion = ver;
    return ver;
  }

  _queueRemoteInvalidation() {
    const l2 = this._l2();
    if (!l2) return;
    const seq = (this._invalidationSeq += 1);
    const prior = this._pendingInvalidation || Promise.resolve();
    const pending = prior
      .then(() => l2.invalidateNamespace(REDIS_NAMESPACE))
      .then((nextVer) => {
        if (this._invalidationSeq === seq && nextVer !== null && nextVer !== undefined) {
          this._knownNsVersion = String(nextVer);
        }
      })
      .catch(() => {})
      .finally(() => {
        if (this._pendingInvalidation === pending) this._pendingInvalidation = null;
      });
    this._pendingInvalidation = pending;
  }

  /**
   * Generates a per-key cache identifier, scoped to the current SAP user session.
   * @private
   */
  _getCacheKey(plant, warehouse, fields, flow = '') {
    const pl = plant || '*';
    const wh = warehouse || '*';
    const f = Array.isArray(fields) && fields.length > 0 ? fields.slice().sort().join(',') : 'ALL';
    return `${currentCacheScope()}::${pl}|${wh}|${flow || '*'}|${f}`;
  }

  /**
   * Invalidate cached entries.
   * @param {string} [plant]
   * @param {string} [warehouse]
   */
  invalidate(plant, warehouse) {
    this._mutationEpoch += 1;
    const pl = plant ? String(plant).trim() : '';
    const wh = warehouse ? String(warehouse).trim() : '';

    if (!pl && !wh) {
      this._cache.clear();
      this._queueRemoteInvalidation();
      return;
    }

    for (const [key, entry] of this._cache.entries()) {
      const matchPlant = !pl || entry.plant === pl;
      const matchWh = !wh || entry.warehouse === wh;
      if (matchPlant && matchWh) {
        this._cache.delete(key);
      }
    }
    // Rotate namespace epoch because other users/instances may hold entries for this plant/warehouse.
    this._queueRemoteInvalidation();
  }

  /** Clears the entire TTL cache. */
  clearCache() {
    this._mutationEpoch += 1;
    this._cache.clear();
    this._queueRemoteInvalidation();
  }

  /** Returns number of active cache keys. */
  getCacheSize() {
    return this._cache.size;
  }

  /** Returns raw cache entry for testing. */
  getCacheEntry(plant, warehouse, fields, flow = '') {
    const key = this._getCacheKey(plant, warehouse, fields, flow);
    return this._cache.get(key) || null;
  }

  /**
   * Query SAP customizing tables via RFC or customizer provider.
   * @private
   */
  async _querySapCustomizing(context) {
    return querySapCustomizing(context, this._sapCustomizing, this._rfc);
  }

  /**
   * Resolves business configuration.
   *
   * @param {Object} context
   * @param {string} [context.warehouse]       - WM Warehouse (e.g. 'W01')
   * @param {string} [context.warehouseNumber] - Alias for warehouse
   * @param {string} [context.plant]           - SAP Plant (WERKS, e.g. '1120')
   * @param {string} [context.storageLocation] - Storage Location (LGORT, e.g. 'CS01')
   * @param {Array<string>} [context.fields]   - Specific required fields; defaults to all standard fields
   * @param {Object} [context.trustedOverrides] - Explicit trusted overrides from verified server-side context
   * @param {boolean} [context.isTrusted]      - Flag declaring context is trusted server-side (enables context.overrides)
   * @param {boolean} [context.trustedContext]  - Alias for isTrusted
   * @param {Object} [context.overrides]       - Overrides evaluated ONLY when isTrusted/trustedContext is true
   * @returns {Promise<Object>}
   * @throws {BusinessConfigError} if a required field cannot be resolved
   */
  async resolve(context = {}) {
    const keyOf = (value, field, label) => {
      const v = String(value || '').trim();
      if (!v) return '';
      try { return sapKey(v, field); } catch (e) {
        throw new BusinessConfigError(`BusinessConfigResolver rejected ${label} '${v.slice(0, 20)}': ${e.message}`);
      }
    };
    const warehouse = keyOf(context.warehouse || context.warehouseNumber || context.lgnum, 'lgnum', 'warehouse');
    const plant = keyOf(context.plant || context.werks, 'plant', 'plant');
    const storageLocation = keyOf(context.storageLocation || context.lgort, 'lgort', 'storage location');

    const flow = context.flow ? String(context.flow).toLowerCase().trim() : '';
    const requiredFields = Array.isArray(context.fields) && context.fields.length > 0
      ? context.fields
      : (flow && FLOW_REQUIRED_FIELDS[flow])
        ? FLOW_REQUIRED_FIELDS[flow]
        : ALL_REQUIRED_FIELDS;

    const result = {
      plant: plant || '',
      warehouse: warehouse || '',
      warehouseNumber: warehouse || '',
      storageLocation: storageLocation || ''
    };

    // ─── Step 1: Trusted Server-Side Overrides (Tamper Protection) ───────────
    const overrides = extractTrustedOverrides(context, result, parseCsv);

    let missing = requiredFields.filter(f => result[f] === undefined);

    // If completely satisfied by trusted overrides, return immediately (no cache pollution)
    if (missing.length === 0) {
      result.salesOrg = result.salesOrganization;
      result.distChannel = result.distributionChannel;
      result.materialTypes = result.salesMaterialTypes;
      return result;
    }

    // ─── Step 2: Per-Key TTL Cache Check ─────────────────────────────────────
    const cacheKey = this._getCacheKey(plant, warehouse, requiredFields, flow);
    const hasOverrides = Object.keys(overrides).length > 0;

    const l2 = this._l2();
    let resolveEpoch = this._mutationEpoch;
    let capturedVersion = null;
    if (!hasOverrides && this._ttlMs > 0) {
      while (this._pendingInvalidation) await this._pendingInvalidation;
      const invSeqBeforeSync = this._invalidationSeq;
      const ver = l2 ? await this._syncNsVersion(l2, { create: true }) : null;
      // Refresh resolveEpoch after pending invalidations and remote epoch sync unless a local invalidation started mid-sync.
      if (!this._pendingInvalidation && this._invalidationSeq === invSeqBeforeSync) {
        resolveEpoch = this._mutationEpoch;
      }
      capturedVersion = ver;
      const cached = this._cache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        return JSON.parse(JSON.stringify(cached.value));
      }
      if (l2) {
        const remote = await l2.get(cacheKey, {
          namespace: REDIS_NAMESPACE,
          ...(ver !== null ? { namespaceVersion: ver } : {})
        });
        if (remote && remote.hit && remote.value && typeof remote.value === 'object') {
          if (this._mutationEpoch === resolveEpoch) {
            const ttl = Number.isFinite(remote.ttlMs) && remote.ttlMs > 0
              ? Math.min(this._ttlMs, remote.ttlMs)
              : this._ttlMs;
            this._cache.set(cacheKey, {
              value: JSON.parse(JSON.stringify(remote.value)),
              expiresAt: Date.now() + ttl,
              plant: remote.value.plant || plant,
              warehouse: remote.value.warehouse || warehouse
            });
          }
          return JSON.parse(JSON.stringify(remote.value));
        }
        if (remote && remote.namespaceVersion !== undefined && remote.namespaceVersion !== null) {
          capturedVersion = String(remote.namespaceVersion);
        }
      }
    }

    // ─── Step 3: SAP Customizing ──────────────────────────────────────────────
    let sapReadErrors = [];
    if (missing.length > 0) {
      const sapData = await this._querySapCustomizing({
        plant,
        warehouse,
        storageLocation,
        rfc: context.rfc,
        sapCustomizing: context.sapCustomizing
      });

      if (sapData) {
        if (Array.isArray(sapData.sapReadErrors)) sapReadErrors = sapData.sapReadErrors;
        applySapCustomizingData(sapData, result, parseCsv);
      }

      missing = requiredFields.filter(f => result[f] === undefined);
    }

    // Fail closed: without a plant or warehouse there is no key to look anything up by.
    if (!(result.plant || plant) && !(result.warehouse || warehouse)) {
      throw new BusinessConfigError(
        `BusinessConfigResolver cannot resolve [${missing.join(', ')}]: neither plant nor warehouse could be determined` +
        (sapReadErrors.length ? ` (SAP reads failed: ${sapReadErrors.join('; ')})` : '') + '.'
      );
    }

    // ─── Step 4: Throw if required fields remain unresolved ───────────────────
    if (missing.length > 0) {
      const loc = `Plant=${result.plant || plant || '(none)'}, Warehouse=${result.warehouse || warehouse || '(none)'}, StorageLocation=${storageLocation || '(none)'}`;
      throw new BusinessConfigError(
        `BusinessConfigResolver could not resolve required business config fields [${missing.join(', ')}] for ${loc}. ` +
        `Maintain the values in SAP customizing.` +
        (sapReadErrors.length ? ` SAP reads failed: ${sapReadErrors.join('; ')}.` : '')
      );
    }

    // Map convenient aliases
    result.salesOrg = result.salesOrganization;
    result.distChannel = result.distributionChannel;
    result.materialTypes = result.salesMaterialTypes;

    // Cache the resolved authentic configuration (if no request overrides were applied)
    if (!hasOverrides && this._ttlMs > 0 && this._mutationEpoch === resolveEpoch) {
      const copy = JSON.parse(JSON.stringify(result));
      this._cache.set(cacheKey, {
        value: copy,
        expiresAt: Date.now() + this._ttlMs,
        plant: result.plant || plant,
        warehouse: result.warehouse || warehouse
      });
      const supportsVersions = l2 && typeof l2.getNamespaceVersion === 'function';
      if (l2 && (!supportsVersions || capturedVersion !== null)) {
        await l2.set(cacheKey, copy, this._ttlMs, {
          namespace: REDIS_NAMESPACE,
          ...(capturedVersion !== null ? { namespaceVersion: capturedVersion } : {})
        });
      }
    }

    return result;
  }
}

// Singleton export with class constructors attached
const instance = new BusinessConfigResolver();
instance.BusinessConfigResolver = BusinessConfigResolver;
instance.BusinessConfigError = BusinessConfigError;
instance.parseCsv = parseCsv;
module.exports = instance;
