// PurchaseOrderAdapter for S/4HANA integration using S4HttpClient
const cds = require('@sap/cds');
const LOG = require('../../../../common/logger')('purchase-order-adapter');
const SessionContext = require('../../SessionContext');
const { S4HttpClient, unansweredWrite } = require('../../S4HttpClient');
const { runRemoteService, currentCacheScope } = require('../../SapRequestContext');
const s4Config = require('../../s4Config');
const TtlCache = require('../../../../common/TtlCache');
const { SAP_NOT_AUTHORIZED_MESSAGE } = require('../../S4ErrorMapper');

const DASHBOARD_METRIC_KEYS = [
  'totalCount',
  'supplierCount',
  'salesInquiryCount',
  'customerCount',
  'openSalesOrderCount',
  'totalSalesOrderCount',
  'warehouseCount',
  'ordersDueCount',
  'customerInvoiceCount',
  'customerReturnCount',
  'maintenanceOrderCount',
  'maintenanceNotificationCount'
];

const MASTER_DATA_METRIC_KEYS = new Set([
  'supplierCount',
  'customerCount',
  'warehouseCount'
]);

/**
 * Adapter class to encapsulate all communication with S/4HANA services
 * using the SAP Cloud SDK via S4HttpClient.
 *
 * Designed to be completely stateless to guarantee thread-safe concurrent execution
 * without CSRF token or session cookie collisions between parallel requests.
 */
class PurchaseOrderAdapter {
  constructor(options = {}) {
    this.client = options.client || new S4HttpClient();
    this.destinationName = this.client.destinationName;
    this.s4hana = null; // For read service
    this.s4hanaMaint = null; // For PO maintenance service
    this.metricsCache = new TtlCache({ defaultTtlMs: 30000, namespace: 'po-metrics', enableRedis: true }); // 30s TTL for aggregated dashboard
    this.masterDataCountCache = new TtlCache({ defaultTtlMs: 300000, namespace: 'po-master-counts', enableRedis: true }); // 5m TTL for master data counts
    this.paymentTermsCache = new TtlCache({ defaultTtlMs: 300000 }); // 5m TTL scoped per user/destination (stores Map, L1 only)
    this._requestGenerations = new Map();
  }

  /**
   * Acquires a ref-counted per-key generation handle so overlapping forceRefresh calls
   * cannot let an older request overwrite or delete a newer request's cached result.
   *
   * @param {string} key
   * @param {boolean} [bump=false]
   * @returns {{ isCurrent: () => boolean, release: () => void }}
   */
  _acquireGeneration(key, bump = false) {
    const entry = this._requestGenerations.get(key) || { gen: 0, active: 0 };
    entry.active += 1;
    if (bump) entry.gen += 1;
    this._requestGenerations.set(key, entry);
    const captured = entry.gen;
    let released = false;
    return {
      isCurrent: () => {
        const current = this._requestGenerations.get(key);
        return Boolean(current && current.gen === captured);
      },
      release: () => {
        if (released) return;
        released = true;
        const current = this._requestGenerations.get(key);
        if (!current) return;
        current.active -= 1;
        if (current.active <= 0) {
          this._requestGenerations.delete(key);
        }
      }
    };
  }

  /**
   * Resets internal metrics and lookup caches.
   */
  clearMetricsCache() {
    for (const entry of this._requestGenerations.values()) {
      entry.gen += 1;
    }
    this.metricsCache.invalidateAllAsync().catch(() => {});
    this.masterDataCountCache.invalidateAllAsync().catch(() => {});
    this.paymentTermsCache.clear();
  }

  /**
   * Retrieves the set of valid PaymentTerms defined in S/4HANA customizing (C_MM_PaymentTermValueHelp).
   * Cached with TTL and request scope to avoid repeated roundtrips.
   *
   * @param {Object} [options]
   * @returns {Promise<Set<string>|null>}
   */
  async getValidPaymentTerms(options = {}) {
    const scopeKey = `paymentTerms:${currentCacheScope()}`;
    const cached = !options.forceRefresh ? this.paymentTermsCache.get(scopeKey) : null;
    if (cached && cached.size > 0) {
      return cached;
    }
    try {
      const dest = options.destination || await this._getDestination(options);
      const executeFn = options.executeHttpRequest || this.client._execute;
      const rootUrl = (dest.url || '').replace(/\/sap\/opu\/odata\/.*$/, '');
      const res = await executeFn(dest, {
        method: 'get',
        url: `${rootUrl}/sap/opu/odata/sap/MM_PUR_PO_MAINT_V2_SRV/C_MM_PaymentTermValueHelp?$select=PaymentTerms&$format=json`,
        headers: {
          'Accept': 'application/json',
          ...(dest.headers || {}),
          ...(options.headers || {})
        }
      });
      const results = res.data?.d?.results || [];
      const termsSet = new Set(results.map(r => String(r.PaymentTerms || '').trim().toUpperCase()).filter(Boolean));
      if (termsSet.size > 0) {
        this.paymentTermsCache.set(scopeKey, termsSet);
        return termsSet;
      }
      return null;
    } catch (e) {
      LOG.warn('Could not fetch valid payment terms from S/4HANA:', e.message);
      return null;
    }
  }

  /** Initialize the generic read service */
  async init() {
    if (!this.s4hana) {
      this.s4hana = await cds.connect.to('C_PURCHASEORDER_FS_SRV');
    }
  }

  /** Read data from FS service */
  async readFsData(query) {
    await this.init();
    try {
      return await runRemoteService(this.s4hana, query);
    } catch (error) {
      LOG.error('Error reading data from FS service:', error.message);
      throw error;
    }
  }

  /** Read data from Maintenance service (Value Helps) */
  async readMaintData(query) {
    if (!this.s4hanaMaint) {
      this.s4hanaMaint = await cds.connect.to('MM_PUR_PO_MAINT_V2_SRV');
    }
    try {
      return await runRemoteService(this.s4hanaMaint, query);
    } catch (error) {
      LOG.error('Error reading data from Maint service:', error.message);
      throw error;
    }
  }

  /**
   * Resolve destination for S/4HANA communication using the shared S4HttpClient.
   *
   * @param {Object} [options]
   */
  async _getDestination(options = {}) {
    const dest = await this.client.resolveDestination(options);
    if (!dest) {
      const destinationName = this.client.destinationName;
      throw new Error(`[PurchaseOrderAdapter] Destination '${destinationName}' not found and no local credentials configured in cds.env.`);
    }
    return dest;
  }

  /**
   * Creates a Purchase Order Draft in S/4HANA.
   * Produces an isolated, request-scoped SessionContext containing the session cookies and CSRF token.
   *
   * @param {Object} payload - Mapped S/4 Purchase Order payload
   * @param {Object} [options] - Optional overrides (destination, executeHttpRequest, etc.)
   * @returns {Promise<SessionContext>}
   */
  async createDraft(payload, options = {}) {
    const destination = options.destination || await this._getDestination(options);
    const servicePath = '/sap/opu/odata/sap/MM_PUR_PO_MAINT_V2_SRV';
    const basePath = (destination.url && destination.url.includes(servicePath)) ? '' : servicePath;
    const executeFn = options.executeHttpRequest || this.client._execute;

    const draftResp = await executeFn(destination, {
      method: 'post',
      url: `${basePath}/C_PurchaseOrderTP`,
      data: payload,
      headers: {
        'Accept': 'application/json',
        'Content-Type': 'application/json',
        ...(options.headers || {})
      }
    }, { fetchCsrfToken: options.fetchCsrfToken !== undefined ? options.fetchCsrfToken : true }); // a lost answer needs no "may have been saved" warning: a draft is not an order until it is activated

    const draftResult = draftResp.data;
    const draftData = draftResult.d || draftResult;
    const draftUUID = draftData.DraftUUID;
    if (!draftUUID) {
      throw new Error('DraftUUID not returned from draft creation');
    }

    // Wrap in request-isolated session context — zero state stored on the adapter singleton
    return SessionContext.fromResponse(draftResp, {
      draftUUID,
      draftData
    });
  }

  /**
   * Activates a Purchase Order Draft in S/4HANA using the request's isolated session context.
   *
   * @param {Object} draftData - Draft data containing DraftUUID and PurchaseOrder
   * @param {Object|SessionContext} [sessionContext] - Session cookie and CSRF token from draft creation
   * @param {Object} [options] - Optional overrides
   * @returns {Promise<Object>}
   */
  async activateDraft(draftData, sessionContext = {}, options = {}) {
    const destination = options.destination || await this._getDestination(options);
    const servicePath = '/sap/opu/odata/sap/MM_PUR_PO_MAINT_V2_SRV';
    const basePath = (destination.url && destination.url.includes(servicePath)) ? '' : servicePath;

    const poParam = draftData.PurchaseOrder || '';
    const draftUUID = draftData.DraftUUID;
    if (!draftUUID) {
      throw new Error('DraftUUID is required for activation');
    }

    const cookie = sessionContext.cookie;
    const token = sessionContext.token || sessionContext.csrfToken;
    const executeFn = options.executeHttpRequest || this.client._execute;

    const actResp = await executeFn(destination, {
      method: 'post',
      url: `${basePath}/C_PurchaseOrderTPActivation`,
      params: {
        PurchaseOrder: `'${poParam}'`,
        DraftUUID: `guid'${draftUUID}'`,
        IsActiveEntity: 'false',
        '$format': 'json'
      },
      headers: {
        'Accept': 'application/json',
        ...(cookie ? { 'Cookie': cookie } : {}),
        ...(token ? { 'X-CSRF-Token': token } : {})
      }
    }, { fetchCsrfToken: options.fetchCsrfToken !== undefined ? options.fetchCsrfToken : !token }).catch((err) => {
      throw unansweredWrite(err) || err;
    });

    const activationResult = actResp.data;
    return activationResult.d || activationResult;
  }

  /**
   * Create a Purchase Order using SAP Cloud SDK.
   * Performs draft creation followed by activation with automatic, per-request isolated session context.
   *
   * @param {Object} payload
   * @param {Object} [options]
   * @returns {Promise<Object>}
   */
  async createPurchaseOrder(payload, options = {}) {
    // 1. Create draft and capture request-isolated session context
    const session = await this.createDraft(payload, options);

    // 2. Activate draft within the exact same isolated session context
    return await this.activateDraft(session.draftData, session, options);
  }

  /**
   * Dashboard counts, each read live from its SAP S/4HANA OData service in parallel.
   *
   * A count is a number only when SAP returned it. When a service call fails, or the response carries
   * no count, the metric is null and its key is listed in `unavailable`: nothing is defaulted, sampled
   * or extrapolated, so the dashboard can show "not available" instead of a figure that looks live.
   *
   * Only the metrics in `options.metricKeys` (when given) are read: the caller passes the metrics of the modules
   * the user may read in the app, so no SAP call is made for a module the app does not grant. Every metric gets a
   * `status` entry: `ok`, `no_count`, `sap_unauthorized` (401), `sap_forbidden` (403), `error`, `skipped` (after a
   * 401) or `not_permitted` (no app read right; listed in `notPermitted`, never fetched).
   *
   * @param {Object} [options]
   * @param {string[]} [options.metricKeys] - metrics the caller may see; all when omitted
   * @returns {Promise<Object>} One entry per metric (number | null) plus `unavailable`, `notPermitted`, `status`
   * @throws when the S/4HANA destination cannot be resolved
   */
  async getDashboardMetrics(options = {}) {
    const dest = options.destination || await this._getDestination(options);
    const executeFn = options.executeHttpRequest || this.client._execute;
    const rootUrl = (dest.url || '').replace(/\/sap\/opu\/odata\/.*$/, '');

    // By default, caching is enabled unless a custom executeHttpRequest was supplied (unit tests) or useCache is false
    const useCache = options.useCache ?? !options.executeHttpRequest;
    const allowedKeys = Array.isArray(options.metricKeys)
      ? new Set(options.metricKeys.filter((k) => DASHBOARD_METRIC_KEYS.includes(k)))
      : null;
    // TtlCache already isolates entries per user session; the key adds the permitted metric set.
    const cacheKey = `${rootUrl}:${dest.url || ''}:${allowedKeys ? [...allowedKeys].sort().join(',') : '*'}`;
    const isForceRefresh = Boolean(options.forceRefresh);
    const activeKeys = DASHBOARD_METRIC_KEYS.filter((key) => !allowedKeys || allowedKeys.has(key));

    // Capture per-key generations synchronously before any await so overlapping forceRefresh calls
    // strictly order cache writes/deletes by request start order without leaking map entries.
    const metricsHandle = this._acquireGeneration(`metrics:${this.metricsCache._scopedKey(cacheKey)}`, isForceRefresh);
    const masterHandles = new Map();
    for (const key of activeKeys) {
      if (MASTER_DATA_METRIC_KEYS.has(key)) {
        masterHandles.set(key, this._acquireGeneration(`master:${this.masterDataCountCache._scopedKey(key)}`, isForceRefresh));
      }
    }

    try {
      if (isForceRefresh) {
        await this.metricsCache.deleteAsync(cacheKey, { shouldDelete: metricsHandle.isCurrent });
      }

      const fetchMetrics = async () => {
        const reqHeaders = {
          'Accept': 'application/json',
          ...(dest.headers || {}),
          ...(options.headers || {})
        };

        const toCount = (value) => {
          if (value === null || value === undefined || String(value).trim() === '') return null;
          const n = Number(String(value).trim());
          return Number.isInteger(n) && n >= 0 ? n : null;
        };

        let lastError = null;
        let authFailed = false;
        let allFailuresForbidden = true;
        const status = {};

        // OData V2 $inlinecount (d.__count) or V4 @odata.count; null when SAP returned no count.
        const fetchCount = async (serviceRelPath, key) => {
          if (authFailed) {
            status[key] = 'skipped';
            return null;
          }
          try {
            const res = await executeFn(dest, { method: 'get', url: `${rootUrl}${serviceRelPath}`, headers: reqHeaders });
            const data = res && res.data;
            const count = toCount(data?.d?.__count ?? data?.['@odata.count']);
            status[key] = count === null ? 'no_count' : 'ok';
            return count;
          } catch (err) {
            lastError = err.message || String(err);
            const httpStatus = err.response?.status || err.status;
            if (httpStatus !== 403) allFailuresForbidden = false;
            status[key] = httpStatus === 403 ? 'sap_forbidden' : 'error';
            if (httpStatus === 401 || String(lastError).includes('401')) {
              authFailed = true;
              status[key] = 'sap_unauthorized';
            }
            LOG.warn(`Dashboard metric unavailable (${serviceRelPath.split('?')[0]}): ${err.message}`);
            return null;
          }
        };

        const sources = {
          totalCount: () => fetchCount('/sap/opu/odata/sap/C_PURCHASEORDER_FS_SRV/C_PurchaseOrderFs?$inlinecount=allpages&$top=1&$select=PurchaseOrder', 'totalCount'),
          supplierCount: () => fetchCount('/sap/opu/odata/sap/MM_PUR_PO_MAINT_V2_SRV/C_MM_SupplierValueHelp?$inlinecount=allpages&$top=1', 'supplierCount'),
          salesInquiryCount: () => fetchCount('/sap/opu/odata/sap/SD_F2370_INQY_WL_SRV/C_InquiryWL_F2370?$inlinecount=allpages&$top=1', 'salesInquiryCount'),
          customerCount: () => fetchCount('/sap/opu/odata/sap/SD_F2370_INQY_WL_SRV/I_Customer_VH?$inlinecount=allpages&$top=1', 'customerCount'),
          openSalesOrderCount: () => fetchCount("/sap/opu/odata/sap/SD_F1873_SO_WL_SRV/C_SalesOrderWl_F1873?$inlinecount=allpages&$top=1&$filter=OverallSDProcessStatus ne 'C'", 'openSalesOrderCount'),
          totalSalesOrderCount: () => fetchCount('/sap/opu/odata/sap/SD_F1873_SO_WL_SRV/C_SalesOrderWl_F1873?$inlinecount=allpages&$top=1', 'totalSalesOrderCount'),
          warehouseCount: () => fetchCount('/sap/opu/odata/sap/API_WAREHOUSE/Warehouse?$inlinecount=allpages&$top=1', 'warehouseCount'),
          ordersDueCount: () => fetchCount('/sap/opu/odata/sap/LE_SHP_QC_DLVREF_SRV/C_DelivWthRefQuickCreate?$inlinecount=allpages&$top=1', 'ordersDueCount'),
          customerInvoiceCount: () => fetchCount('/sap/opu/odata/sap/SD_CUSTOMER_INVOICES_MANAGE/C_BillingDocument_F0797?$inlinecount=allpages&$top=1', 'customerInvoiceCount'),
          customerReturnCount: () => fetchCount('/sap/opu/odata/sap/SD_F2651_CRT_CREATE_SRV/C_CustomerReturnOPg?$inlinecount=allpages&$top=1', 'customerReturnCount'),
          maintenanceOrderCount: () => fetchCount('/sap/opu/odata/sap/API_MAINTENANCEORDER;v=2/MaintenanceOrder?$inlinecount=allpages&$top=1&$select=MaintenanceOrder', 'maintenanceOrderCount'),
          maintenanceNotificationCount: () => fetchCount('/sap/opu/odata/sap/API_MAINTNOTIFICATION/MaintenanceNotification?$inlinecount=allpages&$top=1&$select=MaintenanceNotification', 'maintenanceNotificationCount')
        };

        const notPermitted = Object.keys(sources).filter((key) => allowedKeys && !allowedKeys.has(key));
        const keys = Object.keys(sources).filter((key) => !allowedKeys || allowedKeys.has(key));
        for (const key of notPermitted) status[key] = 'not_permitted';
        if (keys.length === 0) {
          const none = Object.fromEntries(notPermitted.map((key) => [key, null]));
          return { ...none, unavailable: [], notPermitted, status, asOf: new Date().toISOString() };
        }

        // Probe totalCount first to verify backend authentication & reachability before firing remaining queries.
        // If S/4HANA returns 401 Unauthorized, authFailed is set and the remaining queries
        // immediately return null without making HTTP calls, preventing SU01 user locks and needless gateway load.
        const firstKey = keys[0]; // 'totalCount' when the PO metric is permitted
        const firstValue = await sources[firstKey]();

        const masterEpoch = useCache ? await this.masterDataCountCache.captureWriteEpoch() : null;
        const otherKeys = keys.slice(1);
        const otherValues = await Promise.all(otherKeys.map(async (key) => {
          if (authFailed) {
            status[key] = 'skipped';
            return null;
          }
          if (useCache && MASTER_DATA_METRIC_KEYS.has(key)) {
            if (!isForceRefresh) {
              const cachedCount = await this.masterDataCountCache.getAsync(key);
              if (cachedCount !== undefined) {
                status[key] = 'ok';
                return cachedCount;
              }
            }
            const val = await sources[key]();
            if (val !== null) {
              const masterHandle = masterHandles.get(key);
              if (masterHandle.isCurrent()) {
                await this.masterDataCountCache.setAsync(key, val, undefined, {
                  ...masterEpoch,
                  shouldWrite: masterHandle.isCurrent
                });
              }
            }
            return val;
          }
          return await sources[key]();
        }));

        const values = [firstValue, ...otherValues];

        const metrics = {};
        const unavailable = [];
        keys.forEach((key, i) => {
          metrics[key] = values[i];
          if (values[i] === null) unavailable.push(key);
        });
        for (const key of notPermitted) metrics[key] = null;
        metrics.unavailable = unavailable;
        metrics.notPermitted = notPermitted;
        metrics.status = status;
        // When these figures were read from SAP. A cached answer keeps its original asOf, so the screen can say how old it is.
        metrics.asOf = new Date().toISOString();
        if (unavailable.length === keys.length && lastError) {
          if (lastError.includes('401')) {
            metrics.error = `SAP S/4HANA backend logon rejected (HTTP 401 Unauthorized): Check credentials or SU01 lock status for configured user on system ${s4Config.getSystemName()} client ${s4Config.getClient()}.`;
          } else if (allFailuresForbidden) {
            metrics.error = SAP_NOT_AUTHORIZED_MESSAGE;
          } else {
            metrics.error = `SAP S/4HANA backend unavailable: ${lastError}`;
          }
        }

        return metrics;
      };

      const totalMetricsCount = allowedKeys ? allowedKeys.size : DASHBOARD_METRIC_KEYS.length;

      if (useCache && !isForceRefresh) {
        return await this.metricsCache.getOrSet(
          cacheKey,
          fetchMetrics,
          (metrics) => (metrics?.unavailable?.length === totalMetricsCount ? (options.negativeTtlMs || 15000) : (options.ttlMs || 30000))
        );
      }

      const metricsEpoch = useCache ? await this.metricsCache.captureWriteEpoch() : null;
      const result = await fetchMetrics();
      if (useCache && metricsHandle.isCurrent()) {
        const ttl = result?.unavailable?.length === totalMetricsCount ? (options.negativeTtlMs || 15000) : (options.ttlMs || 30000);
        await this.metricsCache.setAsync(cacheKey, result, ttl, {
          ...metricsEpoch,
          shouldWrite: metricsHandle.isCurrent
        });
      }
      return result;
    } finally {
      metricsHandle.release();
      for (const handle of masterHandles.values()) handle.release();
    }
  }
}

const defaultAdapter = new PurchaseOrderAdapter();
defaultAdapter.PurchaseOrderAdapter = PurchaseOrderAdapter;
defaultAdapter.SessionContext = SessionContext;

module.exports = defaultAdapter;
