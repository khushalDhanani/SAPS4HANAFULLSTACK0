'use strict';

const LOG = require('../../../../common/logger')('supplier-currency');
const { odataString } = require('../../../../common/filterUtils');
const { S4HttpClient } = require('../../S4HttpClient');
const { sapKey } = require('../../sapKey');

/**
 * Order currency of a vendor from the vendor master (READ-ONLY, field LFM1-WAERS), as in ME21N. Without a purchasing
 * organization only when all of the vendor's have the same currency. Returns '' when there is none or it cannot be read.
 * Read through API_BUSINESS_PARTNER: most purchasing users may not read table LFM1 itself (SAP role check 2026-12-21).
 */
async function getSupplierCurrency(supplier, purchasingOrganization, client = new S4HttpClient()) {
  try {
    const filter = [`Supplier eq ${odataString(sapKey(supplier, 'lifnr').replace(/^0+(?=\d+$)/, ''))}`];
    if (purchasingOrganization) filter.push(`PurchasingOrganization eq ${odataString(sapKey(purchasingOrganization, 'ekorg'))}`);
    const res = await client.get('/sap/opu/odata/sap/API_BUSINESS_PARTNER/A_SupplierPurchasingOrg'
      + `?$select=PurchasingOrganization,PurchaseOrderCurrency&$filter=${encodeURIComponent(filter.join(' and '))}`);
    const rows = res?.data?.d?.results || [];
    const currencies = [...new Set(rows.map((r) => String(r.PurchaseOrderCurrency || '').trim()).filter(Boolean))];
    return currencies.length === 1 ? currencies[0] : '';
  } catch (e) {
    LOG.warn('Vendor currency could not be read from SAP:', e.message);
    return '';
  }
}

module.exports = { getSupplierCurrency };
