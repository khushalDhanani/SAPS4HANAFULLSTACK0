'use strict';

/**
 * Sales order types with one allowed currency. ZDOM = "Domestic Sales Order": INR only (owner decision 2026-12-21).
 * The form has the same rule in SalesOrderValidator.js (FIXED_CURRENCY); purchase orders use purchaseOrderRules.json.
 */
const FIXED_ORDER_CURRENCY = { ZDOM: 'INR' };

const fixedOrderCurrency = (orderType) => FIXED_ORDER_CURRENCY[String(orderType || '').trim().toUpperCase()] || '';

module.exports = { fixedOrderCurrency };
