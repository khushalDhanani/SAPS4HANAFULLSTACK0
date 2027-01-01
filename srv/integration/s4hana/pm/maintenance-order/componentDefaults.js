'use strict';

const LOG = require('../../../../common/logger')('maintenance-order-comp-defaults');
const { RfcClient } = require('../../RfcClient');

// Verified live in DS4 via T418T (SPRAS = 'E'): L = Stock item, N = Non-stock item.
const DEFAULT_ITEM_CATEGORY = 'L';
const DEFAULT_QUANTITY = 1;

const text = (value) => String(value ?? '').trim();
const stripLeadingZeros = (value) => {
    const s = text(value);
    return /^\d+$/.test(s) ? (s.replace(/^0+/, '') || '0') : s;
};
const padMaterial = (value) => {
    const s = text(value).toUpperCase();
    return /^\d+$/.test(s) ? s.padStart(18, '0') : s;
};

/**
 * Picks the lowest numeric operation number from an order's operations list.
 * SAP OData does not guarantee operation ordering (e.g. 0050 may precede 0010).
 *
 * @param {Array<{operation?: string}>} operations
 * @returns {string}
 */
function firstOperationNumber(operations = []) {
    const list = (Array.isArray(operations) ? operations : [])
        .map((op) => ({ raw: text(op && op.operation), num: parseInt(op && op.operation, 10) }))
        .filter((item) => item.raw);
    if (!list.length) return '';
    list.sort((a, b) => {
        const aOk = Number.isFinite(a.num);
        const bOk = Number.isFinite(b.num);
        if (aOk && bOk) return a.num - b.num;
        if (aOk) return -1;
        if (bOk) return 1;
        return a.raw.localeCompare(b.raw);
    });
    return list[0].raw;
}

/**
 * Derives backend defaults for Add Component from the Maintenance Order header and operations.
 *
 * @param {object} adapter - MaintenanceOrderAdapter instance
 * @param {object} order - MaintenanceOrderDetail returned by adapter.getDetail()
 * @returns {Promise<object>} ComponentDefaults payload
 */
async function deriveComponentDefaults(adapter, order) {
    const plant = text(order?.maintenancePlant || order?.maintenancePlanningPlant).toUpperCase();
    let plantName = text(order?.plantName);
    if (!plantName && plant && typeof adapter?.searchPlants === 'function') {
        try {
            const rows = await adapter.searchPlants(plant);
            const match = (Array.isArray(rows) ? rows : []).find((r) => text(r?.code).toUpperCase() === plant);
            plantName = text(match?.name);
        } catch (err) {
            LOG.warn(`Component default plant name lookup skipped for ${plant}: ${err?.message || err}`);
        }
    }
    return {
        operation: firstOperationNumber(order?.operations),
        plant,
        plantName,
        requiredQuantity: DEFAULT_QUANTITY,
        itemCategory: DEFAULT_ITEM_CATEGORY
    };
}

/**
 * Reads material-master defaults for Add Component from SAP (READ-ONLY):
 * - MARA-MEINS -> base unit of measure
 * - MAKT-MAKTX -> English description
 * - MARC-LGPRO / MARC-LGFSB -> issue/external procurement storage location (when plant given; never guessed)
 * - T001L-LGOBE -> storage location description (when storage location found)
 * Never throws because optional enrichment failures must not block the dialog.
 *
 * @param {object} adapter - MaintenanceOrderAdapter instance
 * @param {string} product - material number
 * @param {string} [plant] - plant code
 * @returns {Promise<{product: string, description: string, unit: string, storageLocation: string, storageLocationName: string}>}
 */
async function resolveMaterialDefaults(adapter, product, plant = '') {
    const cleanCode = stripLeadingZeros(product).toUpperCase();
    const empty = { product: cleanCode, description: '', unit: '', storageLocation: '', storageLocationName: '' };
    if (!cleanCode) return empty;
    const rfc = adapter?.rfc || (adapter?.client ? new RfcClient() : null);
    if (!rfc || typeof rfc.readTable !== 'function') return empty;

    const matKey = padMaterial(cleanCode).replace(/'/g, "''");
    const cleanPlant = text(plant).toUpperCase();
    const safePlant = /^[A-Za-z0-9_-]{1,4}$/.test(cleanPlant) ? cleanPlant : '';

    let unit = '';
    let description = '';
    let storageLocation = '';
    let storageLocationName = '';

    try {
        const maraRows = await rfc.readTable('MARA', ['MATNR', 'MEINS'], [`MATNR = '${matKey}'`], 1);
        unit = text(maraRows?.[0]?.MEINS).toUpperCase();
    } catch (err) {
        LOG.warn(`Component default MARA unit lookup skipped for ${cleanCode}: ${err?.message || err}`);
    }

    try {
        const maktRows = await rfc.readTable('MAKT', ['MATNR', 'MAKTX'], [`SPRAS = 'E' AND MATNR = '${matKey}'`], 1);
        description = text(maktRows?.[0]?.MAKTX);
    } catch (err) {
        LOG.warn(`Component default MAKT text lookup skipped for ${cleanCode}: ${err?.message || err}`);
    }

    if (safePlant) {
        try {
            const marcRows = await rfc.readTable('MARC', ['MATNR', 'WERKS', 'LGPRO', 'LGFSB'], [`MATNR = '${matKey}' AND WERKS = '${safePlant}'`], 1);
            const row = marcRows?.[0];
            storageLocation = text(row?.LGPRO || row?.LGFSB).toUpperCase();
        } catch (err) {
            LOG.warn(`Component default MARC storage location lookup skipped for ${cleanCode}/${safePlant}: ${err?.message || err}`);
        }
    }

    if (safePlant && storageLocation && /^[A-Za-z0-9_-]{1,4}$/.test(storageLocation)) {
        try {
            const slocRows = await rfc.readTable('T001L', ['LGORT', 'LGOBE'], [`WERKS = '${safePlant}' AND LGORT = '${storageLocation}'`], 1);
            storageLocationName = text(slocRows?.[0]?.LGOBE);
        } catch (err) {
            LOG.warn(`Component default T001L name lookup skipped for ${safePlant}/${storageLocation}: ${err?.message || err}`);
        }
    }

    return { product: cleanCode, description, unit, storageLocation, storageLocationName };
}

/**
 * Fills omitted (undefined) fields on addComponent input using order header & material-master defaults.
 * Explicitly passed empty/invalid values are preserved so validation rejects them.
 *
 * @param {object} input
 * @param {object|null} order
 * @param {{unit?: string, storageLocation?: string}} [materialDefaults]
 * @returns {object}
 */
function applyComponentInputDefaults(input = {}, order = null, materialDefaults = {}) {
    const out = { ...input };
    const plantFromOrder = text(order?.maintenancePlant || order?.maintenancePlanningPlant).toUpperCase();
    if (out.operation === undefined && order) out.operation = firstOperationNumber(order.operations);
    if (out.plant === undefined && plantFromOrder) out.plant = plantFromOrder;
    if (out.requiredQuantity === undefined) out.requiredQuantity = DEFAULT_QUANTITY;
    if (out.itemCategory === undefined) out.itemCategory = DEFAULT_ITEM_CATEGORY;
    if (out.unit === undefined && materialDefaults.unit) out.unit = text(materialDefaults.unit).toUpperCase();
    if (out.storageLocation === undefined && materialDefaults.storageLocation) {
        out.storageLocation = text(materialDefaults.storageLocation).toUpperCase();
    }
    return out;
}

module.exports = {
    DEFAULT_ITEM_CATEGORY,
    DEFAULT_QUANTITY,
    firstOperationNumber,
    deriveComponentDefaults,
    resolveMaterialDefaults,
    applyComponentInputDefaults
};
