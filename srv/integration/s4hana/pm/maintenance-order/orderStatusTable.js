'use strict';

const LOG = require('../../../../common/logger')('maintenance-order-status');

// System statuses of an order in SAP table JEST (compared READ-ONLY with the status texts of all 57,732 orders, 2026-12-28).
const STATUS_IDS = Object.freeze({ REL: 'I0002', TECO: 'I0045', CLSD: 'I0046', LKD: 'I0043', DLFL: 'I0076' });
const ACTIVE = "INACT = ' '";

// Nearly every order is still "created", so for CRTD the few orders that no longer are get read instead.
const NOT_CREATED = [
    "( STAT = 'I0001' AND INACT = 'X'",
    ...['REL', 'TECO', 'CLSD', 'LKD'].map((code) => `OR STAT = '${STATUS_IDS[code]}' AND ${ACTIVE}`),
    ')'
];

/**
 * Tells which orders have a system status, without the status texts that SAP computes slowly. READ-ONLY.
 *
 * @param {{readTable: Function}} rfc - as the signed-in user
 * @param {string} status - status code, for example REL
 * @returns {Promise<((orderNumber: string) => boolean)|null>} null when the table cannot tell: another status, or no right to read it
 */
async function orderStatusMatcher(rfc, status) {
    const created = status === 'CRTD';
    if (!created && !Object.hasOwn(STATUS_IDS, status)) return null;
    try {
        const rows = await rfc.readTable('JEST', ['OBJNR'], [
            "OBJNR LIKE 'OR%' AND",
            ...(created ? NOT_CREATED : [`STAT = '${STATUS_IDS[status]}' AND ${ACTIVE}`])
        ]);
        const found = new Set(rows.map((row) => row.OBJNR.slice(2)));
        return (orderNumber) => found.has(orderNumber.padStart(12, '0')) !== created;
    } catch (err) {
        LOG.warn(`Order statuses not read from JEST, reading the status texts instead: ${err?.message || err}`);
        return null;
    }
}

module.exports = { orderStatusMatcher };
