'use strict';

/**
 * Safely rolls back an open SAP BAPI LUW inside an RfcClient session without masking the primary error.
 *
 * @param {Function} call - RfcClient session call function
 * @param {object} [log] - Logger with .warn()
 */
async function safeRollback(call, log) {
    try {
        await call('BAPI_TRANSACTION_ROLLBACK', {});
    } catch (rbErr) {
        if (log && typeof log.warn === 'function') {
            log.warn('BAPI_TRANSACTION_ROLLBACK failed:', rbErr?.message || rbErr);
        }
    }
}

module.exports = { safeRollback };
