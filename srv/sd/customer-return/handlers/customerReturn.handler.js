const LOG = require('../../../common/logger')('customer-return');
const { withOptionalIdempotency } = require('../../../common/transactionAttempt');
const { _notSentToSap, _withoutPrice } = require('../../../integration/s4hana/sd/customer-return/customerReturnUtils');
const { throwIfTextMustShow } = require('../../../common/visibleError');
const { rejectWithSapError } = require('../../../common/sapRequestError');
const { sapAuthFailureStatus } = require('../../../integration/s4hana/S4HttpErrors');
const customerReturnAdapter = require('../../../integration/s4hana/sd/customer-return/CustomerReturnAdapter');
const { applyOrderBy, applyPaging, assertFilterSupported, extractFilterParam, pagingOf, rawFilterOf, withCount } = require('../../../common/filterUtils');

/** Reasons the request excludes (`ReturnsOrderReason ne '101'`), from CAP's parsed query or, over HTTP, the URL. */
function excludedReasonsOf(req, rawFilter) {
  const out = new Set([...rawFilter.matchAll(/ReturnsOrderReason\s+ne\s+'([^']*)'/gi)].map((m) => m[1].trim()));
  const where = req.query?.SELECT?.where;
  if (Array.isArray(where)) {
    where.forEach((t, i) => {
      const isField = t === 'ReturnsOrderReason' || t?.ref?.[0] === 'ReturnsOrderReason';
      if (isField && (where[i + 1] === '!=' || where[i + 1] === '<>') && where[i + 2] !== undefined) {
        out.add(String(where[i + 2]?.val ?? where[i + 2]).trim());
      }
    });
  }
  return [...out].filter(Boolean);
}

/**
 * Registers Customer Return business handlers on the CAP service.
 *
 * @param {import('@sap/cds').Service} srv
 */
function registerCustomerReturnHandlers(srv) {
  // 1. READ CustomerReturns: the exact-match filters go to SAP. The page goes to SAP too, unless a text search
  // is active: SAP refuses to filter SoldToPartyName (sap:filterable="false"), so the search runs here.
  // shortcut: a requested $orderby is sorted here too, on all returns (186 on 2026-12-18); send it to SAP once SAP is
  // proven to sort CustomerReturnDate, or when there are thousands of returns.
  srv.on('READ', 'CustomerReturns', async (req) => {
    try {
      const rawFilter = rawFilterOf(req);
      const criteria = {
        customerReturn: extractFilterParam(req, 'CustomerReturn'),
        customerReturnType: extractFilterParam(req, 'CustomerReturnType'),
        soldToParty: extractFilterParam(req, 'SoldToParty'),
        returnsOrderReason: extractFilterParam(req, 'ReturnsOrderReason'),
        referenceSDDocument: extractFilterParam(req, 'ReferenceSDDocument'),
        excludedReasons: excludedReasonsOf(req, rawFilter)
      };

      assertFilterSupported(req, {
        equals: ['CustomerReturn', 'CustomerReturnType', 'SoldToParty', 'ReturnsOrderReason', 'ReferenceSDDocument'],
        notEquals: { ReturnsOrderReason: true },
        contains: ['CustomerReturn', 'SoldToParty', 'SoldToPartyName', 'ReferenceSDDocument', 'ReturnsOrderReason', 'SDDocumentReasonText']
      });

      // Check search parameter: contains(...) in $filter or $search
      const containsMatches = [...rawFilter.matchAll(/contains\((?:tolower\()?([^,)]+)\)?,\s*['"]([^'"]+)['"]\)/gi)];
      const searchTerms = containsMatches.map(m => m[2].trim()).filter(Boolean);
      for (const s of req.query?.SELECT?.search || []) if (String(s?.val || '').trim()) searchTerms.push(String(s.val).trim());

      if (searchTerms.length === 0 && !req.query?.SELECT?.orderBy?.length) {
        const { top, skip } = pagingOf(req);
        const { results, count } = await customerReturnAdapter.getCustomerReturns({ criteria, top, skip });
        return withCount(results, count, req);
      }

      const { results } = await customerReturnAdapter.getCustomerReturns({ criteria });
      const filtered = searchTerms.length === 0 ? results : results.filter(r => {
        const haystack = `${r.CustomerReturn || ''} ${r.SoldToParty || ''} ${r.SoldToPartyName || ''} ${r.ReferenceSDDocument || ''} ${r.ReturnsOrderReason || ''} ${r.SDDocumentReasonText || ''}`.toLowerCase();
        return searchTerms.some(term => haystack.includes(term.toLowerCase()));
      });
      return applyPaging(applyOrderBy(filtered, req), req);
    } catch (err) {
      LOG.error('Failed to handle READ CustomerReturns', err);
      return rejectWithSapError(req, err, { fallbackStatus: 500, fallbackMessage: 'Failed to retrieve Customer Returns' });
    }
  });

  // 2. READ CustomerReturnItems
  srv.on('READ', 'CustomerReturnItems', async (req) => {
    try {
      const returnNumber = extractFilterParam(req, 'CustomerReturn') || req.params?.[0]?.CustomerReturn;
      if (!returnNumber) {
        return [];
      }

      const items = await customerReturnAdapter.getCustomerReturnItems(returnNumber);
      return applyPaging(items, req);
    } catch (err) {
      LOG.error('Failed to handle READ CustomerReturnItems', err);
      return rejectWithSapError(req, err, { fallbackStatus: 500, fallbackMessage: 'Failed to retrieve Customer Return Items' });
    }
  });

  // 3. getReturnMetrics
  srv.on('getReturnMetrics', async (req) => {
    try {
      // Only the fields the figures need: SAP sends all returns, but small rows.
      const { results, count } = await customerReturnAdapter.getCustomerReturns({ select: 'TotalNetAmount,ReturnsOrderReason,TransactionCurrency' });

      // Amounts are only added up within one currency: the returns are held in several (READ-ONLY check 2026-12-18).
      const byCurrency = new Map();
      let poorQualityCount = 0;
      let damagedTransitCount = 0;
      let otherReasonsCount = 0;

      for (const r of results) {
        const currency = String(r.TransactionCurrency || '').trim();
        const entry = byCurrency.get(currency) || { currency, amount: 0, returns: 0 };
        entry.returns++;
        if (r.TotalNetAmount) entry.amount += Number(r.TotalNetAmount);
        byCurrency.set(currency, entry);
        const reason = String(r.ReturnsOrderReason || '').trim();
        if (reason === '101') {
          poorQualityCount++;
        } else if (reason === '102') {
          damagedTransitCount++;
        } else {
          otherReasonsCount++;
        }
      }

      return {
        totalReturns: count || results.length,
        // Most returns first, so the main currency comes first.
        netValueByCurrency: [...byCurrency.values()]
          .map((e) => ({ ...e, amount: Math.round(e.amount * 100) / 100 }))
          .sort((a, b) => b.returns - a.returns || a.currency.localeCompare(b.currency)),
        poorQualityCount,
        damagedTransitCount,
        otherReasonsCount
      };
    } catch (err) {
      LOG.error('Failed to compute return metrics', err);
      return rejectWithSapError(req, err, { fallbackStatus: 500, fallbackMessage: 'Failed to calculate return metrics' });
    }
  });

  // 4. getReturnReasons
  srv.on('getReturnReasons', async (req) => {
    try {
      return await customerReturnAdapter.getReturnReasons();
    } catch (err) {
      LOG.error('Failed to retrieve return reasons', err);
      return rejectWithSapError(req, err, { fallbackStatus: 500, fallbackMessage: 'Failed to retrieve return reasons' });
    }
  });

  // 5. getCustomers
  srv.on('getCustomers', async (req) => {
    try {
      const search = req.data?.search;
      const top = req.data?.top;
      return await customerReturnAdapter.getCustomers({ search, top });
    } catch (err) {
      LOG.error('Failed to retrieve customers', err);
      return rejectWithSapError(req, err, { fallbackStatus: 500, fallbackMessage: 'Failed to retrieve customers' });
    }
  });

  // 6. getMaterials
  srv.on('getMaterials', async (req) => {
    try {
      const search = req.data?.search;
      const top = req.data?.top;
      return await customerReturnAdapter.getMaterials({ search, top });
    } catch (err) {
      LOG.error('Failed to retrieve materials', err);
      return rejectWithSapError(req, err, { fallbackStatus: 500, fallbackMessage: 'Failed to retrieve materials' });
    }
  });

  // 7. getPlants
  srv.on('getPlants', async (req) => {
    try {
      return await customerReturnAdapter.getPlants();
    } catch (err) {
      LOG.error('Failed to retrieve plants', err);
      return rejectWithSapError(req, err, { fallbackStatus: 500, fallbackMessage: 'Failed to retrieve plants' });
    }
  });

  // 8. getDocumentTypes
  srv.on('getDocumentTypes', async (req) => {
    try {
      const types = await customerReturnAdapter.getDocumentTypes();
      if (Array.isArray(types) && types.length > 0) {
        return types;
      }
      return [{ CustomerReturnType: 'ZRET', CustomerReturnType_Text: 'Sales Return Order' }];
    } catch (err) {
      if (err?.status === 401 || err?.status === 403 || sapAuthFailureStatus(err)) {
        return rejectWithSapError(req, err, { fallbackStatus: 403, fallbackMessage: 'Failed to retrieve document types' });
      }
      LOG.error('Failed to retrieve document types', err);
      return [{ CustomerReturnType: 'ZRET', CustomerReturnType_Text: 'Sales Return Order' }];
    }
  });

  // 9. getReferenceDocuments
  srv.on('getReferenceDocuments', async (req) => {
    try {
      const search = req.data?.search;
      const top = req.data?.top;
      const category = req.data?.category;
      return await customerReturnAdapter.getReferenceDocuments({ search, top, category });
    } catch (err) {
      LOG.error('Failed to retrieve reference documents', err);
      return rejectWithSapError(req, err, { fallbackStatus: 500, fallbackMessage: 'Failed to retrieve reference documents' });
    }
  });

  // 10. getReferenceItems
  srv.on('getReferenceItems', async (req) => {
    try {
      return await customerReturnAdapter.getReferenceItems(req.data);
    } catch (err) {
      LOG.error('Failed to retrieve the items of a reference document', err);
      return rejectWithSapError(req, err, { fallbackStatus: 500, fallbackMessage: 'Failed to retrieve the items of the reference document' });
    }
  });

  // 6. createCustomerReturn
  srv.on('createCustomerReturn', async (req) => {
    try {
      const {
        CustomerReturnType,
        SoldToParty,
        ReturnsOrderReason,
        ReferenceSDDocument,
        ReferenceSDDocumentCategory,
        SalesOrganization,
        DistributionChannel,
        OrganizationDivision,
        CustomerReturnDate,
        PurchaseOrderByCustomer,
        Items
      } = req.data;

      if (!SoldToParty) {
        return req.error(400, 'SoldToParty is mandatory to create a Customer Return.');
      }
      if (!ReturnsOrderReason) {
        return req.error(400, 'ReturnsOrderReason is mandatory to create a Customer Return.');
      }
      if (!String(PurchaseOrderByCustomer || '').trim()) {
        return req.error(400, 'PurchaseOrderByCustomer is mandatory to create a Customer Return.');
      }

      // Check user authorization
      const allowedRoles = ['SalesRepresentative', 'SalesRepresentativeNoBilling', 'SalesManager', 'Admin'];
      const hasRole = allowedRoles.some(r => req.user?.is(r));
      if (!hasRole) {
        return req.error(403, 'User not authorized to create Customer Returns in S/4HANA.');
      }

      const payload = {
        CustomerReturnType,
        SoldToParty,
        ReturnsOrderReason,
        ReferenceSDDocument,
        ReferenceSDDocumentCategory,
        SalesOrganization,
        DistributionChannel,
        OrganizationDivision,
        CustomerReturnDate,
        PurchaseOrderByCustomer,
        Items
      };

      // CUSTOMER_RETURN_ROUTE=rfc: BAPI_CUSTOMERRETURN_CREATE, which carries the order reason, reference document and storage location
      // (the default Lean Order route cannot). Opt-in until a live create has proven it; then it becomes the only route.
      const viaRfc = process.env.CUSTOMER_RETURN_ROUTE === 'rfc';
      const create = viaRfc ? customerReturnAdapter.createCustomerReturnViaRfc : customerReturnAdapter.createCustomerReturn;
      return await withOptionalIdempotency(req, {
        flow: 'SD_RET_CREATE',
        userId: req.user?.id,
        payload: req.data,
        log: LOG,
        run: () => create.call(customerReturnAdapter, payload),
        extractDocumentNumber: (result) => result?.CustomerReturn,
        formatReplay: (number) => ({
          CustomerReturn: number,
          CustomerReturnType,
          SoldToParty,
          NotSentToSap: viaRfc ? _withoutPrice(payload) : _notSentToSap(payload),
          Success: true,
          Message: `Customer Return ${number} was already created in SAP S/4HANA by this request.`
        })
      });
    } catch (err) {
      LOG.error('Failed to execute createCustomerReturn:', err.message);
      throwIfTextMustShow(err);
      const httpCode = (typeof err.status === 'number' && err.status >= 400 && err.status < 600)
        ? err.status
        : (typeof err.code === 'number' && err.code >= 400 && err.code < 600)
          ? err.code
          : (Number(err.code) >= 400 && Number(err.code) < 600)
            ? Number(err.code)
            : 400;
      const sapCode = require('../../../common/sapRequestError').sapErrorCode(err, httpCode);
      if (sapCode) {
        return rejectWithSapError(req, err, { status: httpCode, fallbackMessage: 'Failed to create Customer Return' });
      }
      if (typeof req.reject === 'function') {
        return req.reject(httpCode, err.message || 'Failed to create Customer Return');
      }
      return req.error(httpCode, err.message || 'Failed to create Customer Return');
    }
  });
}

module.exports = registerCustomerReturnHandlers;
