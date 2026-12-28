'use strict';

const LOG = require('../../../../common/logger')('outbound-delivery-adapter');
const { odataString, extractFilterParam } = require('../../../../common/filterUtils');
const { mapS4Error } = require('../../S4ErrorMapper');
const { sapAuthFailureStatus } = require('../../S4HttpErrors');
const { _parseODataV2Date } = require('./outboundDeliveryDateUtils');
const { currentCacheScope } = require('../../SapRequestContext');

const { plantScope, ownPlants, isPlantAllowed } = require('../../../../auth/scope');
const { isPattern } = require('../../../../auth/roleScope');

const APPROVAL_PAGE_SIZE = 1000;
// Customers per name request: keeps the URL short.
const NAMES_PER_REQUEST = 50;

class OutboundDeliveryOrdersDue {
  constructor(adapter) {
    this.adapter = adapter;
  }

  get client() {
    return this.adapter.client;
  }

  get servicePath() {
    return this.adapter.servicePath;
  }

  get cacheTtlMs() {
    return this.adapter.cacheTtlMs;
  }

  get _approvalCache() {
    return this.adapter._approvalCache;
  }

  set _approvalCache(val) {
    this.adapter._approvalCache = val;
  }

  /**
   * Reads sales orders due for delivery from C_SalesOrderDueForDeliveryVH.
   *
   * @param {Object|string} [query] - Query options, CAP request, or filter object
   * @param {Object} [options] - Optional execution overrides
   * @returns {Promise<Array<Object>>}
   */
  async getOrdersDueForDelivery(query = {}, options = {}) {
    try {
      let filterClauses = [];
      let top = null;
      let skip = null;

      // Resolve user context from options, query, or ambient CDS context
      const user = options.user ||
        query.user ||
        query.req?.user ||
        options.req?.user ||
        (query && typeof query.is === 'function' ? query : null) ||
        (typeof cds !== 'undefined' && cds?.context?.user) ||
        null;

      // Determine authorized plants from authenticated user (server-side, never from browser)
      let authorizedPlants = null;
      if (user) {
        authorizedPlants = plantScope(user);
      }

      // Extract requested plant from query or options
      let requestedPlant = options.plant ||
        query.plant ||
        query.Plant ||
        (query.req || query.query || query.data ? extractFilterParam(query, 'Plant') : null) ||
        null;
      if (requestedPlant) {
        requestedPlant = String(requestedPlant).trim().toUpperCase();
      }

      // Authenticated user plant derivation & tamper protection
      let resolvedPlant = null;
      if (user) {
        if (authorizedPlants !== null) {
          if (authorizedPlants.length === 0) {
            const err = new Error('User has no authorized plants. Access denied.');
            err.status = 403;
            err.statusCode = 403;
            throw err;
          }
          if (requestedPlant && !isPlantAllowed(requestedPlant, authorizedPlants)) {
            const err = new Error(`Plant '${requestedPlant}' is outside user's authorized plants: [${authorizedPlants.join(', ')}]. Access denied.`);
            err.status = 403;
            err.statusCode = 403;
            throw err;
          }
          resolvedPlant = requestedPlant || authorizedPlants.find((code) => !isPattern(code)) || null;
        } else {
          resolvedPlant = requestedPlant || ownPlants(user)[0] || null;
        }
      } else {
        resolvedPlant = requestedPlant;
      }

      if (!resolvedPlant) {
        const err = new Error('No plant resolved for orders due for delivery. Query failed closed.');
        err.status = 400;
        err.statusCode = 400;
        throw err;
      }

      if (typeof query === 'string') {
        const url = `${this.servicePath}/C_SalesOrderDueForDeliveryVH?${query}`;
        const res = await this.client.get(url, options);
        return this._formatOrderResults(res.data?.d?.results || res.data?.results || res.data?.value || []);
      }

      let sp = null;
      let so = null;

      if (query.req || query.query || query.data) {
        sp = extractFilterParam(query, 'ShippingPoint');
        so = extractFilterParam(query, 'SalesOrder');
      } else {
        sp = query.shippingPoint || query.ShippingPoint || null;
        so = query.salesOrder || query.SalesOrder || null;
        if (query.top || query.$top) top = Number(query.top || query.$top);
        if (query.skip || query.$skip) skip = Number(query.skip || query.$skip);
      }

      const isPlantScoped = authorizedPlants !== null;

      if (sp) {
        if (isPlantScoped) {
          await this.adapter.assertShippingPointInPlants(sp, requestedPlant ? [resolvedPlant] : authorizedPlants, options);
        }
        filterClauses.push(`ShippingPoint eq ${odataString(sp)}`);
      } else {
        const validPoints = isPlantScoped
          ? await this.adapter._shippingPointsInScope([resolvedPlant], options)
          : await this.adapter.getShippingPointsForPlant(resolvedPlant, options);
        if (validPoints.length === 1) {
          filterClauses.push(`ShippingPoint eq ${odataString(validPoints[0])}`);
        } else if (validPoints.length > 1) {
          const spOrs = validPoints.map(item => `ShippingPoint eq ${odataString(item)}`).join(' or ');
          filterClauses.push(`(${spOrs})`);
        }
      }

      if (so) {
        filterClauses.push(`SalesOrder eq ${odataString(so)}`);
      }

      const queryParts = [];
      if (filterClauses.length > 0) {
        queryParts.push(`$filter=${filterClauses.join(' and ')}`);
      }
      if (top > 0) {
        queryParts.push(`$top=${top}`);
      }
      if (skip > 0) {
        queryParts.push(`$skip=${skip}`);
      }

      const queryString = queryParts.join('&');
      const url = `${this.servicePath}/C_SalesOrderDueForDeliveryVH${queryString ? `?${queryString}` : ''}`;

      LOG.info(`Reading due orders from: ${url}`);
      const res = await this.client.get(url, options);
      const rawResults = res.data?.d?.results || res.data?.results || res.data?.value || [];

      let approvalMap = new Map();
      if (!options.skipApprovalCheck) {
        approvalMap = await this._fetchApprovalStatusMap(so, options);
      }
      return this._formatOrderResults(rawResults, approvalMap);
    } catch (err) {
      if (err.isScopeRefusal) throw err;
      const sapErr = mapS4Error(err);
      LOG.error(`Failed to read due orders (${sapErr.status}): ${sapErr.message}`);
      const error = new Error(sapErr.message);
      error.status = sapErr.status;
      error.statusCode = sapErr.status;
      error.sapOrigin = sapErr.sapOrigin;
      error.code = sapErr.code;
      error.details = sapErr.details;
      throw error;
    }
  }

  /**
   * Fetches unapproved / in-approval sales order statuses from SD_F1873_SO_WL_SRV.
   * Caches results in-memory for `cacheTtlMs` (default 60s) to avoid extra SAP calls on worklist reads.
   */
  async _fetchApprovalStatusMap(so, options = {}) {
    const now = Date.now();
    // One cached map at a time, for the SAP user session that read it: another user's request reads SAP again.
    const scope = currentCacheScope();
    if (!so && !options.forceRefresh && this._approvalCache.scope === scope && (now - this._approvalCache.timestamp < this.cacheTtlMs)) {
      return this._approvalCache.map;
    }

    const map = new Map();
    try {
      let filter = "SalesDocApprovalStatus ne ''";
      if (so) {
        filter = `SalesOrder eq ${odataString(so)} and ${filter}`;
      }
      // Every page is read: an order left out would look free of approval, and so ready to deliver.
      for (let skip = 0, full = true; full; skip += APPROVAL_PAGE_SIZE) {
        const url = `/sap/opu/odata/sap/SD_F1873_SO_WL_SRV/C_SalesOrderWl_F1873?$select=SalesOrder,SalesDocApprovalStatus&$filter=${filter}&$orderby=SalesOrder&$top=${APPROVAL_PAGE_SIZE}${skip ? `&$skip=${skip}` : ''}`;
        const res = await this.client.get(url, options);
        const items = res.data?.d?.results || res.data?.results || res.data?.value || [];
        const before = map.size;
        items.forEach(item => {
          if (item.SalesOrder && item.SalesDocApprovalStatus) {
            map.set(item.SalesOrder, item.SalesDocApprovalStatus);
          }
        });
        full = items.length >= APPROVAL_PAGE_SIZE;
        if (full && map.size === before) throw new Error('SAP returned the same page of approval statuses again');
      }
      if (!so) {
        this._approvalCache = {
          timestamp: now,
          map,
          scope
        };
      }
      return map;
    } catch (err) {
      LOG.warn(`Could not fetch sales order approval status map: ${err.message}`);
      this._approvalCache = {
        timestamp: 0,
        map: new Map()
      };
      if (options.throwOnAuthError && sapAuthFailureStatus(err)) {
        throw err;
      }
      return null;
    }
  }

  /**
   * Sets ShipToPartyName on the given rows from I_Customer_VH of the same SAP service. A failed read leaves the names
   * empty: the worklist stays usable with the customer numbers.
   */
  async addShipToNames(rows, options = {}) {
    const customers = [...new Set(rows.map((r) => r.ShipToParty).filter(Boolean))];
    const names = new Map();
    try {
      for (let i = 0; i < customers.length; i += NAMES_PER_REQUEST) {
        const filter = customers.slice(i, i + NAMES_PER_REQUEST).map((c) => `Customer eq ${odataString(c)}`).join(' or ');
        const res = await this.client.get(`${this.servicePath}/I_Customer_VH?$select=Customer,CustomerName&$filter=${filter}`, options);
        (res.data?.d?.results || []).forEach((c) => names.set(c.Customer, c.CustomerName));
      }
    } catch (err) {
      LOG.warn(`Could not read ship-to party names: ${err.message}`);
    }
    rows.forEach((r) => { r.ShipToPartyName = names.get(r.ShipToParty) || ''; });
    return rows;
  }

  /**
   * Helper to format raw OData v2 C_SalesOrderDueForDeliveryVH records.
   */
  _formatOrderResults(rawResults, approvalStatusMap = new Map()) {
    const isUnknown = approvalStatusMap === null;
    return rawResults.map(r => {
      const approvalStatus = isUnknown
        ? 'unknown'
        : ((approvalStatusMap && typeof approvalStatusMap.get === 'function' ? approvalStatusMap.get(r.SalesOrder) : '') || '');
      const delivBlock = r.DelivBlockReasonForSchedLine || '';
      const isDeliverable = !delivBlock && approvalStatus !== 'unknown' && (approvalStatus === 'B' || !approvalStatus);
      return {
        SalesOrder: r.SalesOrder,
        SalesOrderItem: r.SalesOrderItem,
        ScheduleLine: r.ScheduleLine,
        ShippingPoint: r.ShippingPoint,
        DeliveryCreationDate: _parseODataV2Date(r.DeliveryCreationDate),
        DeliveryPriority: r.DeliveryPriority || '',
        Route: r.Route || '',
        ForwardingAgent: r.ForwardingAgent || '',
        GoodsIssueDate: _parseODataV2Date(r.GoodsIssueDate),
        ShipToParty: r.ShipToParty || '',
        DelivBlockReasonForSchedLine: delivBlock,
        SalesDocApprovalStatus: approvalStatus,
        IsDeliverable: isDeliverable
      };
    });
  }
}

module.exports = OutboundDeliveryOrdersDue;
