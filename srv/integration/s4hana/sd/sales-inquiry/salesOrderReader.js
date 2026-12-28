'use strict';

const cds = require('@sap/cds');
const { runRemoteService } = require('../../SapRequestContext');
const LOG = require('../../../../common/logger')('sales-order-reader');
const { fixedOrderCurrency } = require('../../../../common/fixedOrderCurrency');
const { todayYMD } = require('../../../../common/dateUtils');
const { preserveSapError } = require('../../S4HttpErrors');
const { fitSearchTerms } = require('../../searchTerm');
const {
  _cqnOrderByToOData,
  _cqnWhereToODataFilter
} = require('./salesInquiryODataHelper');

// SAP refuses a longer address (HTTP 414); 200 customer numbers were read without one on 2026-12-28.
const MAX_NAME_MATCHES = 200;

/** The contains(SoldToPartyName, ...) terms anywhere in a CQN where. */
const nameTerms = (where) => (where || []).flatMap((token) => {
  if (Array.isArray(token?.xpr)) return nameTerms(token.xpr);
  return token?.func === 'contains' && token.args?.[0]?.ref?.at(-1) === 'SoldToPartyName' ? [String(token.args[1]?.val ?? '')] : [];
});

/**
 * SAP refuses every filter on SoldToPartyName (HTTP 501). The customers that have orders are read instead, their names
 * are compared here, and the name condition becomes a list of customer numbers.
 */
async function searchByCustomerName(adapter, query, options) {
  // shortcut: customers of the newest 10,000 orders (993 exist on 2026-12-28); read page by page when SAP holds more.
  const orders = await getSalesOrders(adapter, {
    SELECT: { columns: [{ ref: ['SalesOrder'] }, { ref: ['SoldToParty'] }, { ref: ['SoldToPartyName'] }], limit: { rows: { val: 10000 } } }
  }, options);

  const replace = (token) => {
    if (Array.isArray(token?.xpr)) return { ...token, xpr: token.xpr.map(replace) };
    if (!nameTerms([token]).length) return token;
    const term = String(token.args[1]?.val ?? '').toLowerCase();
    const customers = [...new Set(orders.filter((o) => String(o.SoldToPartyName || '').toLowerCase().includes(term)).map((o) => o.SoldToParty))];
    if (customers.length > MAX_NAME_MATCHES) {
      throw Object.assign(new Error('Too many customers match this search. Enter more of the customer name.'), { status: 400 });
    }
    if (!customers.length) return { xpr: [{ ref: ['SalesOrder'] }, '=', { val: '' }] };
    return { xpr: customers.flatMap((c, i) => [...(i ? ['or'] : []), { ref: ['SoldToParty'] }, '=', { val: c }]) };
  };
  return { ...query, SELECT: { ...query.SELECT, where: query.SELECT.where.map(replace) } };
}

/**
 * Retrieves Sales Orders list from S/4HANA worklist service (SD_F1873_SO_WL_SRV).
 *
 * @param {Object} adapter - SalesInquiryAdapter instance
 * @param {Object} query - CAP query
 * @param {Object} [options]
 * @returns {Promise<Array<Object>>}
 */
async function getSalesOrders(adapter, rawQuery, options = {}) {
  const fitted = fitSearchTerms(rawQuery);
  // Only a rewritten query is awaited: awaiting a CAP query itself would run it.
  const query = nameTerms(fitted?.SELECT?.where).length ? await searchByCustomerName(adapter, fitted, options) : fitted;
  await adapter.init();
  if (adapter.s4hanaSO) {
    try {
      const execQuery = cds.ql.SELECT.from('SD_F1873_SO_WL_SRV.C_SalesOrderWl_F1873');
      if (query?.SELECT?.columns) execQuery.columns(query.SELECT.columns);
      if (query?.SELECT?.where) execQuery.where(query.SELECT.where);
      if (query?.SELECT?.orderBy && query.SELECT.orderBy.length > 0) {
        execQuery.orderBy(query.SELECT.orderBy);
      } else {
        execQuery.orderBy('CreationDate desc', 'SalesOrder desc');
      }
      if (query?.SELECT?.limit) {
        const rows = query.SELECT.limit.rows?.val ?? query.SELECT.limit.rows ?? 50;
        const offset = query.SELECT.limit.offset?.val ?? query.SELECT.limit.offset ?? 0;
        execQuery.limit(rows, offset);
      } else {
        execQuery.limit(50);
      }
      if (query?.SELECT?.count) {
        execQuery.SELECT.count = true;
      }
      const res = await runRemoteService(adapter.s4hanaSO, execQuery);
      const list = Array.isArray(res) ? res : (res?.value || res?.d?.results || []);
      if (res?.$count !== undefined) {
        list.$count = res.$count;
      }
      return list;
    } catch (err) {
      LOG.warn('Fetching sales orders from SD_F1873_SO_WL_SRV via CDS failed, falling back to HTTP client:', err.message);
    }
  }

  try {
    const dest = options.destination || await adapter._getDestination(options);
    const executeFn = options.executeHttpRequest || adapter.client._execute;
    const bCount = !!query?.SELECT?.count;

    // 1. Pagination: honour limit.rows and limit.offset if specified
    const limitObj = query?.SELECT?.limit;
    let top = options.top;
    let skip = options.skip;

    if (limitObj) {
      if (limitObj.rows !== undefined) top = limitObj.rows?.val !== undefined ? Number(limitObj.rows.val) : Number(limitObj.rows);
      if (limitObj.offset !== undefined) skip = limitObj.offset?.val !== undefined ? Number(limitObj.offset.val) : Number(limitObj.offset);
    }
    if (top === undefined || top === null || isNaN(top)) {
      top = 50;
    }
    if (skip === undefined || skip === null || isNaN(skip)) {
      skip = 0;
    }

    // 2. Ordering: honour query.SELECT.orderBy if specified
    const orderByStr = options.orderBy || _cqnOrderByToOData(query?.SELECT?.orderBy) || 'CreationDate desc,SalesOrder desc';

    // 3. Filtering: honour user's filter and refuse to drop it
    // On a CAP query, query.where is the builder method, not a filter.
    const rawWhere = query?.SELECT ? query.SELECT.where : query?.where;
    const hasFilterRequirement = !!(options.filter || rawWhere);
    let filterStr = options.filter || '';
    if (!filterStr && rawWhere) {
      filterStr = _cqnWhereToODataFilter(rawWhere);
    }

    if (hasFilterRequirement && !filterStr) {
      const err = new Error('Cannot safely translate sales order query filter to OData HTTP fallback; refusing to return unfiltered results.');
      err.status = 500;
      throw err;
    }

    const queryParts = [];
    queryParts.push(`$top=${(top !== undefined && top !== null && !isNaN(top) && top > 0) ? top : 50}`);
    if (skip !== undefined && skip !== null && !isNaN(skip) && skip > 0) queryParts.push(`$skip=${skip}`);
    if (orderByStr) queryParts.push(`$orderby=${orderByStr}`);
    if (bCount) queryParts.push('$inlinecount=allpages');
    if (filterStr) queryParts.push(`$filter=${filterStr}`);

    const queryString = queryParts.join('&');
    const res = await executeFn(dest, {
      method: 'get',
      url: `/sap/opu/odata/sap/SD_F1873_SO_WL_SRV/C_SalesOrderWl_F1873${queryString ? `?${queryString}` : ''}`,
      headers: { 'Accept': 'application/json', ...(options.headers || {}) }
    });
    const rawResults = res.data?.d?.results || res.data?.value || [];
    const normalized = rawResults.map(item => {
      const copy = { ...item };
      ['CreationDate', 'SalesOrderDate', 'RequestedDeliveryDate', 'LastChangeDate'].forEach(dateField => {
        if (copy[dateField] && typeof copy[dateField] === 'string') {
          const match = copy[dateField].match(/\/Date\((\d+)\)\//);
          if (match) {
            copy[dateField] = new Date(Number(match[1])).toISOString().split('T')[0];
          }
        }
      });
      if (copy.LastChangeDateTime && typeof copy.LastChangeDateTime === 'string') {
        const match = copy.LastChangeDateTime.match(/\/Date\((\d+)([+-]\d+)?\)\//);
        if (match) {
          copy.LastChangeDateTime = new Date(Number(match[1])).toISOString();
        }
      }
      return copy;
    });
    const rawCount = res.data?.d?.__count ?? res.data?.['@odata.count'];
    if (rawCount !== undefined) {
      normalized.$count = Number(rawCount);
    }
    return normalized;
  } catch (httpErr) {
    LOG.error('Error reading sales orders from SD_F1873_SO_WL_SRV:', httpErr.message);
    throw preserveSapError(httpErr, `Sales orders cannot be read: ${httpErr.message}`, { fallbackStatus: 502 });
  }
}

/**
 * Retrieves single Sales Order details by ID directly from S/4HANA worklist service.
 *
 * @param {Object} adapter - SalesInquiryAdapter instance
 * @param {string|number} sId - Sales Order ID
 * @param {Object} [options]
 * @returns {Promise<Object|null>}
 */
async function getSalesOrder(adapter, sId, options = {}) {
  const sKey = String(sId).trim();
  await adapter.init();
  if (adapter.s4hanaSO) {
    try {
      const order = await runRemoteService(adapter.s4hanaSO,
        cds.ql.SELECT.one.from('SD_F1873_SO_WL_SRV.C_SalesOrderWl_F1873', so => {
          so('*');
          so.to_SalesDocumentItemWl('*');
        }).where({ SalesOrder: sKey })
      );
      if (order) return order;
    } catch (_err) {
      try {
        const order = await runRemoteService(adapter.s4hanaSO,
          cds.ql.SELECT.one.from('SD_F1873_SO_WL_SRV.C_SalesOrderWl_F1873').where({ SalesOrder: sKey })
        );
        if (order) return order;
      } catch (_innerErr) {
        LOG.warn('Fetching sales order via CDS failed, falling back to HTTP client:', _innerErr.message);
      }
    }
  }

  try {
    const dest = options.destination || await adapter._getDestination(options);
    const executeFn = options.executeHttpRequest || adapter.client._execute;
    const res = await executeFn(dest, {
      method: 'get',
      url: `/sap/opu/odata/sap/SD_F1873_SO_WL_SRV/C_SalesOrderWl_F1873(%27${sKey}%27)?$expand=to_SalesDocumentItemWl`,
      headers: { 'Accept': 'application/json', ...(options.headers || {}) }
    });
    return res.data?.d || res.data || null;
  } catch (httpErr) {
    if (httpErr.status === 404 || httpErr.statusCode === 404 || httpErr.response?.status === 404) return null;
    LOG.error(`Error reading sales order ${sKey} from SD_F1873_SO_WL_SRV:`, httpErr.message);
    throw preserveSapError(httpErr, `Sales order ${sKey} cannot be read: ${httpErr.message}`, { fallbackStatus: 502 });
  }
}

/**
 * Sales order creation defaults: domestic order type and today's date. The sales area comes from the customer and the
 * plant from the user, as in VA01; both stay empty here (owner decision 2026-12-21).
 *
 * @returns {Promise<Object>}
 */
async function getSalesOrderDefaults() {
  const today = todayYMD();
  const orderType = 'ZDOM';
  return {
    SalesOrderType: orderType,
    SalesOrganization: '',
    DistributionChannel: '',
    OrganizationDivision: '',
    Plant: '',
    RequestedDeliveryDate: '',
    SalesOrderDate: today,
    CreationDate: today,
    TransactionCurrency: fixedOrderCurrency(orderType),
    derived: true
  };
}

module.exports = {
  getSalesOrders,
  getSalesOrder,
  getSalesOrderDefaults
};
