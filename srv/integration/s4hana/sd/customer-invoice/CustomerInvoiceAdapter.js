const LOG = require('../../../../common/logger')('customer-invoice-adapter');
const { S4HttpClient } = require('../../S4HttpClient');
const { sanitizeTransportOptions } = require('../../S4HttpUtils');
const { odataString, withoutLiterals } = require('../../../../common/filterUtils');
const { mapS4Error } = require('../../S4ErrorMapper');
const { searchFilter } = require('../../searchTerm');

const SERVICE_PATH = '/sap/opu/odata/sap/SD_CUSTOMER_INVOICES_MANAGE';
const ENTITY_SET = 'C_BillingDocument_F0797';
const DEFAULT_SD_CATEGORY = 'M'; // Standard Billing Document

/**
 * Parses an OData v2 /Date(ms)/ timestamp to ISO Date format (YYYY-MM-DD).
 *
 * @param {string|Date} dateVal
 * @returns {string|null}
 */
const { parseODataV2Date: _parseODataV2Date } = require('../../odataDateUtils');

/**
 * Normalizes a raw SAP C_BillingDocument_F0797 row to a clean domain object.
 *
 * @param {Object} row
 * @returns {Object}
 */
function _formatInvoiceRow(row) {
  if (!row) return null;
  return {
    BillingDocument: String(row.BillingDocument || '').trim(),
    BillingDocumentType: row.BillingDocumentType || '',
    BillingDocumentTypeName: row.BillingDocumentTypeName || '',
    SoldToParty: row.SoldToParty || '',
    SoldToPartyFullName: row.SoldToPartyFullName || row.SoldToPartyName || '',
    PayerParty: row.PayerParty || '',
    PayerPartyName: row.PayerPartyName || '',
    SDDocumentCategory: row.SDDocumentCategory || DEFAULT_SD_CATEGORY,
    AccountingTransferStatus: row.AccountingTransferStatus || '',
    AccountingDocument: row.AccountingDocument || '',
    FiscalYear: row.FiscalYear === '0000' ? '' : (row.FiscalYear || ''), // SAP's empty year
    CompanyCode: row.CompanyCode || '',
    SalesOrganization: row.SalesOrganization || '',
    DistributionChannel: row.DistributionChannel || '',
    Division: row.Division || '',
    TotalNetAmount: row.TotalNetAmount !== null && row.TotalNetAmount !== undefined ? Number(row.TotalNetAmount) : null,
    TaxAmount: row.TaxAmount !== null && row.TaxAmount !== undefined ? Number(row.TaxAmount) : null,
    TotalGrossAmount: row.TotalGrossAmount !== null && row.TotalGrossAmount !== undefined ? Number(row.TotalGrossAmount) : null,
    TransactionCurrency: row.TransactionCurrency || row.Currency || '',
    BillingDocumentDate: _parseODataV2Date(row.BillingDocumentDate),
    BillingDocumentIsCancelled: Boolean(row.BillingDocumentIsCancelled),
    CancelledBillingDocument: row.CancelledBillingDocument || ''
  };
}

/**
 * Sanitizes transport options to ensure incoming client headers (e.g. Authorization)
 * are not leaked to the S/4HANA destination, which requires its own configured credentials.
 *
 * @param {Object} options
 * @returns {Object}
 */
function _cleanOptions(options = {}) {
  if (!options) return {};
  if (typeof options.reject === 'function' || options.data !== undefined) {
    const ifMatch = options.headers?.['if-match'] || options.headers?.['If-Match'] ||
      options.req?.headers?.['if-match'] || options.req?.headers?.['If-Match'] ||
      options._?.req?.headers?.['if-match'] || options._?.req?.headers?.['If-Match'] ||
      options.data?.ETag || options.data?.etag;
    const res = {};
    if (ifMatch) {
      res.ifMatch = ifMatch;
      res.headers = { 'If-Match': ifMatch };
    }
    return res;
  }
  const clean = sanitizeTransportOptions(options, ['authorization', 'x-csrf-token', 'cookie']);
  const ifMatch = clean.ifMatch || clean.etag || clean.headers?.['if-match'] || clean.headers?.['If-Match'];
  if (ifMatch) {
    clean.ifMatch = ifMatch;
    clean.headers = { ...(clean.headers || {}), 'If-Match': ifMatch };
    delete clean.headers['if-match'];
  }
  return clean;
}

// Invoice status rules, as SAP $filter (verified READ-ONLY 2026-12-18: same counts as the former in-memory rules).
const NOT_CANCELLED = "BillingDocumentIsCancelled eq false and AccountingTransferStatus ne 'E' and SDDocumentCategory ne 'N'";
const CANCELLED = "(BillingDocumentIsCancelled eq true or AccountingTransferStatus eq 'E' or SDDocumentCategory eq 'N')";
const OPEN = `${NOT_CANCELLED} and AccountingTransferStatus ne 'C' and AccountingTransferStatus ne 'H' and AccountingTransferStatus ne 'D'`;
const NOT_RELEVANT = `${NOT_CANCELLED} and AccountingTransferStatus eq 'D'`;
const TRANSFERRED = `${NOT_CANCELLED} and (AccountingTransferStatus eq 'C' or AccountingTransferStatus eq 'H')`;
// SAP substringof ignores case here; tolower() is refused (HTTP 400).
const TEXT_FIELDS = { BillingDocument: 10, SoldToParty: 10, SoldToPartyFullName: 80, BillingDocumentType: 4 };
const textMatch = (term) => searchFilter(term, TEXT_FIELDS);

/**
 * Builds the C_BillingDocument_F0797 $filter for a list query; '' when nothing narrows it.
 *
 * @param {Object} [criteria]
 * @param {string} [criteria.billingDocument] - exact number (SAP converts leading zeros)
 * @param {string} [criteria.accountingTransferStatus] - exact status
 * @param {'open'|'transferred'|'notRelevant'} [criteria.status] - open: not cancelled and not posted; transferred: posted,
 *   not cancelled; notRelevant: never posted (pro forma), not cancelled
 * @param {boolean} [criteria.cancelled]
 * @param {string[]} [criteria.anyText] - a row matches when one term is in one text field
 * @param {string[]} [criteria.allText] - a row matches when every term is in some text field
 * @returns {string}
 */
function invoiceFilter(criteria = {}) {
  const parts = [];
  if (criteria.billingDocument) parts.push(`BillingDocument eq ${odataString(criteria.billingDocument)}`);
  if (criteria.status === 'open') parts.push(OPEN);
  if (criteria.status === 'transferred') parts.push(TRANSFERRED);
  if (criteria.status === 'notRelevant') parts.push(NOT_RELEVANT);
  if (criteria.accountingTransferStatus) parts.push(`AccountingTransferStatus eq ${odataString(String(criteria.accountingTransferStatus).toUpperCase())}`);
  if (criteria.cancelled === true) parts.push(CANCELLED);
  if (criteria.cancelled === false) parts.push(NOT_CANCELLED);
  const any = (criteria.anyText || []).filter(Boolean);
  if (any.length) parts.push(`(${any.map(textMatch).join(' or ')})`);
  for (const term of (criteria.allText || []).filter(Boolean)) parts.push(textMatch(term));
  return parts.join(' and ');
}

class CustomerInvoiceAdapter {
  constructor(options = {}) {
    this.client = options.client || new S4HttpClient();
    this.servicePath = options.servicePath || SERVICE_PATH;
  }

  /**
   * Queries customer billing documents from C_BillingDocument_F0797.
   *
   * @param {Object} [query] - Query options (top, skip, orderby, and filter: a raw $filter, or criteria: see invoiceFilter)
   * @param {Object} [options] - Transport options
   * @returns {Promise<{ results: Array<Object>, count: number }>}
   */
  async getBillingDocuments(query = {}, options = {}) {
    const transportOptions = _cleanOptions(options);
    const params = [];
    if (query.top !== undefined && query.top !== null) params.push(`$top=${Number(query.top)}`);
    if (query.skip !== undefined && query.skip !== null) params.push(`$skip=${Number(query.skip)}`);
    const filter = query.filter || invoiceFilter(query.criteria);
    if (filter) params.push(`$filter=${encodeURIComponent(filter)}`);
    if (query.orderby) params.push(`$orderby=${encodeURIComponent(query.orderby)}`);
    params.push('$inlinecount=allpages');

    const qs = params.length > 0 ? `?${params.join('&')}` : '';
    const url = `${this.servicePath}/${ENTITY_SET}${qs}`;
    LOG.info(`Fetching customer invoices: GET ${withoutLiterals(url)}`);

    let res;
    try {
      res = await this.client.get(url, transportOptions);
    } catch (err) {
      throw mapS4Error(err, 'getBillingDocuments');
    }

    const d = res.data?.d || {};
    const rows = d.results || (Array.isArray(d) ? d : []);
    const count = d.__count !== undefined ? parseInt(d.__count, 10) : rows.length;
    const formatted = rows.map(_formatInvoiceRow).filter(Boolean);

    return {
      results: formatted,
      count: isNaN(count) ? formatted.length : count
    };
  }

  /**
   * How many billing documents SAP holds for the criteria (no rows transferred).
   *
   * @param {Object} [criteria] - see invoiceFilter
   * @param {Object} [options] - Transport options
   * @returns {Promise<number>}
   */
  async countBillingDocuments(criteria = {}, options = {}) {
    const { count } = await this.getBillingDocuments({ top: 0, criteria }, options);
    return count;
  }

  /**
   * Retrieves single billing document by document number.
   *
   * @param {string} billingDocument
   * @param {Object} [options]
   * @returns {Promise<Object>}
   */
  async getBillingDocument(billingDocument, options = {}) {
    const transportOptions = _cleanOptions(options);
    const doc = String(billingDocument || '').trim();
    if (!doc) {
      const err = new Error('BillingDocument is required.');
      err.status = 400;
      throw err;
    }
    const url = `${this.servicePath}/${ENTITY_SET}('${doc}')`;
    LOG.info(`Fetching billing document details: GET ${url}`);

    let res;
    try {
      res = await this.client.get(url, transportOptions);
    } catch (err) {
      throw mapS4Error(err, 'getBillingDocument');
    }

    const d = res.data?.d || {};
    return _formatInvoiceRow(d);
  }

  /**
   * Releases a billing document to Financial Accounting via PostBillingDocumentToAccounting.
   * On success, reads back the updated document to confirm the generated AccountingDocument and FiscalYear.
   *
   * @param {Object} payload
   * @param {string} payload.billingDocument
   * @param {string} [payload.sdDocumentCategory='M']
   * @param {Object} [options]
   * @returns {Promise<{ BillingDocument: string, AccountingDocument: string, FiscalYear: string, AccountingTransferStatus: string, Success: boolean, Message: string }>}
   */
  async postBillingDocumentToAccounting({ billingDocument, sdDocumentCategory = DEFAULT_SD_CATEGORY }, options = {}) {
    const transportOptions = _cleanOptions(options);
    const doc = String(billingDocument || '').trim();
    const cat = String(sdDocumentCategory || DEFAULT_SD_CATEGORY).trim();
    if (!doc) {
      const err = new Error('BillingDocument is required to post to accounting.');
      err.status = 400;
      throw err;
    }

    const url = `${this.servicePath}/PostBillingDocumentToAccounting?BillingDocument=${odataString(doc)}&SDDocumentCategory=${odataString(cat)}`;
    LOG.info(`Releasing billing document to accounting: POST ${url}`);

    let res;
    try {
      res = await this.client.post(url, { data: {}, ...transportOptions });
    } catch (err) {
      // A 500 without a business reason arrives as "not confirmed"; SAP's own text is then in its cause.
      if ([err, err.cause].some((e) => e?.message?.includes('ASSERTION_FAILED'))) {
        const customErr = new Error(`SAP S/4HANA Gateway Runtime Error (ASSERTION_FAILED): The OData interface in SAP S/4HANA aborted execution because billing document ${doc} has an active Posting Block (Status A) or inconsistent buffer state. Please review and release the invoice in transaction VF02.`);
        customErr.status = 400;
        throw customErr;
      }
      throw mapS4Error(err, 'postBillingDocumentToAccounting');
    }

    const rows = res.data?.d?.results || res.data?.d || [];
    const results = Array.isArray(rows) ? rows : [rows];
    const errorObj = results.find(r => r && r.MessageType === 'E');
    if (errorObj) {
      let msg = errorObj.Message || `Release to accounting rejected by SAP for document ${doc}`;
      if (msg.includes('saved (error in account determination)')) {
        msg = `Document ${doc} saved (error in account determination). G/L Account Determination is missing in SAP (table VKOA). Please assign the required G/L revenue accounts in SAP.`;
      }
      const err = new Error(msg);
      err.status = 400;
      throw err;
    }

    // Direct readback from SAP: two-way communication waiting for SAP's actual status
    const MAX_READBACK_ATTEMPTS = 3;
    const POLL_DELAYS = [0, 800, 1500];
    let updated = null;

    for (let attempt = 0; attempt < MAX_READBACK_ATTEMPTS; attempt++) {
      if (POLL_DELAYS[attempt] > 0) {
        LOG.info(`Waiting ${POLL_DELAYS[attempt]}ms for SAP database commit before reading back document ${doc} (attempt ${attempt + 1}/${MAX_READBACK_ATTEMPTS})...`);
        await new Promise(resolve => setTimeout(resolve, POLL_DELAYS[attempt]));
      }
      try {
        updated = await this.getBillingDocument(doc, transportOptions);
        if (updated) {
          if (updated.AccountingDocument || updated.AccountingTransferStatus === 'C' || updated.AccountingTransferStatus === 'H') {
            break;
          }
          if (['D', 'E', 'A', 'B'].includes(updated.AccountingTransferStatus)) {
            break;
          }
        }
      } catch (readErr) {
        LOG.warn(`Readback attempt ${attempt + 1} for billing document ${doc} encountered non-critical issue: ${readErr.message}`);
      }
    }

    const acctDoc = updated?.AccountingDocument || '';
    const fiscalYear = updated?.FiscalYear || '';
    const transferStatus = updated?.AccountingTransferStatus || '';

    if (acctDoc || transferStatus === 'C' || transferStatus === 'H') {
      return {
        BillingDocument: doc,
        AccountingDocument: acctDoc,
        FiscalYear: fiscalYear,
        AccountingTransferStatus: transferStatus || 'C',
        Success: true,
        Message: acctDoc
          ? `Transferred to Accounting in SAP S/4HANA. Journal Entry: ${acctDoc}, Fiscal Year: ${fiscalYear}.`
          : 'Transferred to Accounting in SAP S/4HANA.'
      };
    }

    if (transferStatus === 'D') {
      const err = new Error(`Billing document ${doc} is a Pro Forma invoice (Status D) in SAP S/4HANA and is not relevant for financial accounting. SAP does not generate G/L documents.`);
      err.status = 400;
      throw err;
    }
    if (transferStatus === 'E') {
      const err = new Error(`Billing document ${doc} is cancelled (Status E) in SAP S/4HANA and cannot be released to accounting.`);
      err.status = 400;
      throw err;
    }
    if (transferStatus === 'B') {
      const err = new Error(`SAP S/4HANA rejected release: Account Determination Error (Status B) for document ${doc}. Maintain G/L accounts in table VKOA.`);
      err.status = 400;
      throw err;
    }
    if (transferStatus === 'A') {
      const err = new Error(`SAP S/4HANA rejected release: Posting Blocked (Status A) for document ${doc}. Remove posting block in billing header.`);
      err.status = 400;
      throw err;
    }

    const err = new Error(`No accounting document was created by SAP for billing document ${doc}. SAP transfer status is '${transferStatus || 'Interface Error'}'. Check pricing and tax configuration in VF02 / VFX3.`);
    err.status = 400;
    throw err;
  }

  /**
   * Cancels a billing document via CancelBillingDocument.
   * SAP generates an official reversal document (e.g. Type S1) and returns FunctionImportResult.
   * Waits for SAP's actual status and confirms cancellation via readback.
   *
   * @param {Object} payload
   * @param {string} payload.billingDocument
   * @param {string} [payload.sdDocumentCategory='M']
   * @param {Object} [options]
   * @returns {Promise<{ BillingDocument: string, CancellationDocument: string, BillingDocumentIsCancelled: boolean, AccountingTransferStatus: string, Success: boolean, Message: string }>}
   */
  async cancelBillingDocument({ billingDocument, sdDocumentCategory = DEFAULT_SD_CATEGORY }, options = {}) {
    const transportOptions = _cleanOptions(options);
    const doc = String(billingDocument || '').trim();
    const cat = String(sdDocumentCategory || DEFAULT_SD_CATEGORY).trim();
    if (!doc) {
      const err = new Error('BillingDocument is required to cancel billing document.');
      err.status = 400;
      throw err;
    }

    const url = `${this.servicePath}/CancelBillingDocument?BillingDocument=${odataString(doc)}&SDDocumentCategory=${odataString(cat)}`;
    LOG.info(`Cancelling billing document: POST ${url}`);

    let res;
    try {
      res = await this.client.post(url, { data: {}, ...transportOptions });
    } catch (err) {
      throw mapS4Error(err, 'cancelBillingDocument');
    }

    const rows = res.data?.d?.results || res.data?.d || [];
    const results = Array.isArray(rows) ? rows : [rows];
    const errorObj = results.find(r => r && r.MessageType === 'E');
    if (errorObj) {
      const err = new Error(errorObj.Message || `Cancellation rejected by SAP for document ${doc}`);
      err.status = 400;
      throw err;
    }

    const item = results.find(r => r && r.BillingDocument && r.MessageType !== 'E') || results[0] || {};
    const cancelDoc = String(item.BillingDocument || '').trim();

    // Direct readback from SAP: two-way communication waiting for SAP's actual cancellation status
    const MAX_CANCEL_ATTEMPTS = 3;
    const CANCEL_DELAYS = [0, 800, 1500];
    let confirmed = null;

    for (let attempt = 0; attempt < MAX_CANCEL_ATTEMPTS; attempt++) {
      if (CANCEL_DELAYS[attempt] > 0) {
        LOG.info(`Waiting ${CANCEL_DELAYS[attempt]}ms for SAP database commit before reading back cancelled document ${doc}...`);
        await new Promise(resolve => setTimeout(resolve, CANCEL_DELAYS[attempt]));
      }
      try {
        const updated = await this.getBillingDocument(doc, transportOptions);
        if (updated && (updated.BillingDocumentIsCancelled || updated.AccountingTransferStatus === 'E')) {
          confirmed = updated;
          break;
        }
      } catch (readErr) {
        LOG.warn(`Readback of cancelled document ${doc} attempt ${attempt + 1} failed: ${readErr.message}`);
      }
    }

    if (!confirmed) {
      const reversal = cancelDoc ? ` (reversal document ${cancelDoc})` : '';
      const err = new Error(`SAP accepted the cancellation of billing document ${doc}${reversal}, but reading it back did not show it as cancelled, so it is NOT confirmed. Check it in SAP before trying again.`);
      err.status = 502;
      err.$sanitize = false; // CAP hides 5xx text in production; the user needs this text to avoid acting on a wrong result
      throw err;
    }

    const reversalDoc = cancelDoc || confirmed.CancelledBillingDocument || '';

    return {
      BillingDocument: doc,
      CancellationDocument: reversalDoc,
      BillingDocumentIsCancelled: true,
      AccountingTransferStatus: confirmed.AccountingTransferStatus || 'E',
      Success: true,
      Message: reversalDoc
        ? `Billing document ${doc} successfully cancelled in SAP S/4HANA. Reversal document: ${reversalDoc}.`
        : `Billing document ${doc} successfully cancelled in SAP S/4HANA.`
    };
  }
}

module.exports = new CustomerInvoiceAdapter();
module.exports.CustomerInvoiceAdapter = CustomerInvoiceAdapter;
module.exports._formatInvoiceRow = _formatInvoiceRow;
module.exports.invoiceFilter = invoiceFilter;
module.exports._parseODataV2Date = _parseODataV2Date;
