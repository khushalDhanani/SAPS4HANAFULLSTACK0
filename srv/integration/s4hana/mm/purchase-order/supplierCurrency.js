'use strict';

const LOG = require('../../../../common/logger')('supplier-currency');
const { RfcClient } = require('../../RfcClient');
const { sapKey } = require('../../sapKey');

/**
 * Order currency of a vendor from the vendor master (READ-ONLY LFM1-WAERS), as in ME21N. Without a purchasing
 * organization only when all of the vendor's have the same currency. Returns '' when there is none or it cannot be read.
 */
async function getSupplierCurrency(supplier, purchasingOrganization, rfc = new RfcClient()) {
  try {
    const lifnr = sapKey(supplier, 'lifnr');
    const where = [`LIFNR = '${/^\d+$/.test(lifnr) ? lifnr.padStart(10, '0') : lifnr}'`];
    if (purchasingOrganization) where.push(`AND EKORG = '${sapKey(purchasingOrganization, 'ekorg')}'`);
    const rows = await rfc.readTable('LFM1', ['EKORG', 'WAERS'], where);
    const currencies = [...new Set((rows || []).map((r) => String(r.WAERS || '').trim()).filter(Boolean))];
    return currencies.length === 1 ? currencies[0] : '';
  } catch (e) {
    LOG.warn('Vendor currency could not be read from LFM1:', e.message);
    return '';
  }
}

module.exports = { getSupplierCurrency };
