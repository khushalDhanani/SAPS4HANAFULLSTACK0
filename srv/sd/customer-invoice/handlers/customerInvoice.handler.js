const LOG = require('../../../common/logger')('customer-invoice');
const { throwIfTextMustShow } = require('../../../common/visibleError');
const customerInvoiceAdapter = require('../../../integration/s4hana/sd/customer-invoice/CustomerInvoiceAdapter');
const { assertFilterSupported, extractFilterParam, pagingOf, rawFilterOf, withCount } = require('../../../common/filterUtils');
const { rejectWithSapError } = require('../../../common/sapRequestError');
const { rowInWriteScope } = require('../../../auth/authorization/capEnforcer');

const OUT_OF_SCOPE = 'Access denied by authorization scope';

/**
 * Registers Customer Invoice business handlers on the CAP service.
 *
 * @param {import('@sap/cds').Service} srv
 */
function registerCustomerInvoiceHandlers(srv) {
  // 1. READ CustomerInvoices: the filter and the page go to SAP, which returns only the rows asked for.
  srv.on('READ', 'CustomerInvoices', async (req) => {
    try {
      const where = req.query?.SELECT?.where;
      const rawFilter = rawFilterOf(req);
      const criteria = {};

      const billingDocParam = extractFilterParam(req, 'BillingDocument');
      if (billingDocParam) criteria.billingDocument = billingDocParam;

      // AccountingTransferStatus: check for NE 'C' (Pending) or explicit EQ
      const hasAcctStatusNE = rawFilter.includes("AccountingTransferStatus ne 'C'") || rawFilter.includes('AccountingTransferStatus ne "C"') ||
        (Array.isArray(where) && where.some((t, idx) => (t === 'AccountingTransferStatus' || (t?.ref && t.ref[0] === 'AccountingTransferStatus')) && (where[idx + 1] === '!=' || where[idx + 1] === '<>') && (where[idx + 2]?.val === 'C' || where[idx + 2] === 'C')));
      const acctStatusParam = extractFilterParam(req, 'AccountingTransferStatus');
      if (hasAcctStatusNE) criteria.status = 'open';
      else if (acctStatusParam !== null && acctStatusParam !== undefined) criteria.accountingTransferStatus = acctStatusParam;

      // BillingDocumentIsCancelled
      const isCancelledParam = extractFilterParam(req, 'BillingDocumentIsCancelled');
      if (isCancelledParam !== null && isCancelledParam !== undefined) criteria.cancelled = String(isCancelledParam).toLowerCase() === 'true';
      else if (rawFilter.includes('BillingDocumentIsCancelled eq true')) criteria.cancelled = true;
      else if (rawFilter.includes('BillingDocumentIsCancelled eq false')) criteria.cancelled = false;

      // Search: contains(...) in $filter (any term) and $search (every term)
      const containsMatches = [...rawFilter.matchAll(/contains\((?:tolower\()?([^,)]+)\)?,\s*['"]([^'"]+)['"]\)/gi)];
      criteria.anyText = [...new Set(containsMatches.map(m => m[2].trim()).filter(Boolean))];
      criteria.allText = (req.query?.SELECT?.search || []).map(s => String(s.val || '').trim()).filter(Boolean);

      assertFilterSupported(req, {
        equals: ['BillingDocument', 'AccountingTransferStatus', 'BillingDocumentIsCancelled'],
        notEquals: { AccountingTransferStatus: ['C'] },
        contains: ['BillingDocument', 'SoldToParty', 'SoldToPartyFullName', 'BillingDocumentType']
      });

      const { top, skip } = pagingOf(req);
      const { results, count } = await customerInvoiceAdapter.getBillingDocuments({
        criteria, top, skip, orderby: 'BillingDocumentDate desc,BillingDocument desc'
      });
      return withCount(results, count, req);
    } catch (err) {
      LOG.error(`Failed to read customer invoices: ${err.message}`);
      return rejectWithSapError(req, err, { fallbackStatus: 500 });
    }
  });

  // 2. Function getInvoiceMetrics: five SAP counts, no rows transferred.
  srv.on('getInvoiceMetrics', async (req) => {
    try {
      const [totalInvoices, pendingAccountingCount, transferredCount, cancelledCount, notRelevantCount] = await Promise.all([
        customerInvoiceAdapter.countBillingDocuments({}),
        customerInvoiceAdapter.countBillingDocuments({ status: 'open' }),
        customerInvoiceAdapter.countBillingDocuments({ status: 'transferred' }),
        customerInvoiceAdapter.countBillingDocuments({ cancelled: true }),
        customerInvoiceAdapter.countBillingDocuments({ status: 'notRelevant' })
      ]);

      return {
        totalInvoices,
        pendingAccountingCount,
        transferredCount,
        cancelledCount,
        notRelevantCount
      };
    } catch (err) {
      LOG.error(`Failed to get invoice metrics: ${err.message}`);
      return rejectWithSapError(req, err, { fallbackStatus: 500 });
    }
  });

  // 3. Action releaseInvoiceToAccounting
  srv.on('releaseInvoiceToAccounting', async (req) => {
    const { BillingDocument } = req.data || {};
    const doc = String(BillingDocument || '').trim();

    if (!doc) {
      return req.error(400, 'BillingDocument is required to release invoice to accounting.');
    }

    try {
      // Check current invoice status to guard against redundant release
      const current = await customerInvoiceAdapter.getBillingDocument(doc);
      // The action carries only the document number, so the document's own sales org decides (gap G-SD3).
      if (!rowInWriteScope({ srv, req, row: current })) return req.error(403, OUT_OF_SCOPE);
      if (current?.BillingDocumentIsCancelled || current?.AccountingTransferStatus === 'E' || current?.SDDocumentCategory === 'N') {
        return req.error(400, `Cannot release cancelled billing document ${doc} to accounting.`);
      }
      if (current?.AccountingTransferStatus === 'D') {
        return req.error(400, `Billing document ${doc} is a Pro Forma Invoice (Status D) and is not relevant for financial accounting.`);
      }
      if (current?.AccountingTransferStatus === 'A') {
        return req.error(400, `Billing document ${doc} has an active Posting Block in SAP S/4HANA (Status A). The posting block must be removed in SAP (transaction VF02) before it can be released to accounting.`);
      }
      if (current?.AccountingTransferStatus === 'C' && current?.AccountingDocument) {
        return {
          BillingDocument: doc,
          AccountingDocument: current.AccountingDocument,
          FiscalYear: current.FiscalYear || '',
          AccountingTransferStatus: 'C',
          Success: true,
          Message: `Billing document ${doc} is already released to accounting (Document ${current.AccountingDocument}).`
        };
      }

      return await customerInvoiceAdapter.postBillingDocumentToAccounting({ billingDocument: doc }, req);
    } catch (err) {
      LOG.error(`releaseInvoiceToAccounting failed for ${doc}: ${err.message}`);
      throwIfTextMustShow(err);
      return rejectWithSapError(req, err, { fallbackStatus: 500 });
    }
  });

  // 4. Action cancelBillingDocument
  srv.on('cancelBillingDocument', async (req) => {
    const { BillingDocument } = req.data || {};
    const doc = String(BillingDocument || '').trim();

    if (!doc) {
      return req.error(400, 'BillingDocument is required to cancel billing document.');
    }

    try {
      const current = await customerInvoiceAdapter.getBillingDocument(doc);
      if (!rowInWriteScope({ srv, req, row: current })) return req.error(403, OUT_OF_SCOPE);
      if (current?.BillingDocumentIsCancelled || current?.AccountingTransferStatus === 'E' || current?.SDDocumentCategory === 'N') {
        return req.error(400, `Billing document ${doc} is already cancelled.`);
      }

      return await customerInvoiceAdapter.cancelBillingDocument({ billingDocument: doc }, req);
    } catch (err) {
      LOG.error(`cancelBillingDocument failed for ${doc}: ${err.message}`);
      throwIfTextMustShow(err);
      return rejectWithSapError(req, err, { fallbackStatus: 500 });
    }
  });
}

module.exports = registerCustomerInvoiceHandlers;
