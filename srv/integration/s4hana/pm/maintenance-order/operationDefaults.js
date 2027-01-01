'use strict';

const LOG = require('../../../../common/logger')('maintenance-order-op-defaults');
const { RfcClient } = require('../../RfcClient');

// Owner-confirmed defaults from live DS4 reads (docs/abap/system-metadata.md, 2026-12-29).
// Kept in the backend as a single source of truth so UI5 never duplicates or hardcodes business defaults.
const DEFAULT_CONTROL_KEY = 'PM01';
const DEFAULT_MATERIAL_GROUP = 'SERV';
const DEFAULT_COST_ELEMENT = '609000';
const DEFAULT_QUANTITY = 1;
const DEFAULT_TEXT_LINE_UNIT = 'NOS';
const DEFAULT_TEXT_LINE_GL_ACCOUNT = '609000';

// Verified in docs/abap/system-metadata.md (line 1949, read READ-ONLY on 2026-12-29).
// Live RFC/OData plant-to-purchasing-org table query (e.g. T024W) is not yet verified in this repo.
// Any plant outside this verified set returns '' so the user picks from SAP value help.
const PURCH_ORG_BY_PLANT = Object.freeze({
    1110: 'AE01',
    1120: 'AE01',
    1130: 'AE01',
    1140: 'AE01',
    1150: 'AE01',
    1160: 'AE01',
    2100: 'AS01',
    2120: 'AS01'
});

const text = (value) => String(value ?? '').trim();

/**
 * Calculates the next maintenance order operation number in steps of 10 (e.g. 0010, 0020, 0030).
 * @param {Array<{operation?: string}>} operations
 * @returns {string} 4-character zero-padded operation number
 */
function nextOperationNumber(operations = []) {
    const max = (Array.isArray(operations) ? operations : []).reduce((acc, op) => {
        const parsed = parseInt(op && op.operation, 10);
        return Number.isFinite(parsed) && parsed > acc ? parsed : acc;
    }, 0);
    return String(max + 10).padStart(4, '0');
}

/**
 * Returns the verified default purchasing organization for a plant, or '' when unknown.
 * @param {string} plant
 * @returns {string}
 */
function defaultPurchasingOrgForPlant(plant) {
    const key = text(plant).toUpperCase();
    return Object.prototype.hasOwnProperty.call(PURCH_ORG_BY_PLANT, key) ? PURCH_ORG_BY_PLANT[key] : '';
}

/**
 * Looks up a display name from an existing adapter search function without failing the defaults response.
 * @param {Function} searchFn
 * @param {string} code
 * @param {string} label
 * @returns {Promise<string>}
 */
async function safeLookupName(searchFn, code, label) {
    const target = text(code).toUpperCase();
    if (!target || typeof searchFn !== 'function') return '';
    try {
        const rows = await searchFn(target);
        const match = (Array.isArray(rows) ? rows : []).find((r) => text(r && r.code).toUpperCase() === target);
        return text(match && match.name);
    } catch (err) {
        LOG.warn(`Operation default name lookup skipped for ${label} (${target}): ${err?.message || err}`);
        return '';
    }
}

/**
 * Reads the company code currency from SAP customizing table T001-WAERS
 * (reusing the verified pattern from srv/common/BusinessConfigCustomizer.js).
 * Returns '' when unavailable so callers never assume a hardcoded currency.
 *
 * @param {object} adapter - MaintenanceOrderAdapter instance
 * @param {string} orderNo - maintenance order number
 * @param {string} plant - plant code (fallback for T001K lookup)
 * @returns {Promise<string>}
 */
async function resolveOrderCurrency(adapter, orderNo, plant) {
    const rfc = adapter?.rfc || (adapter?.client ? new RfcClient() : null);
    if (!rfc || typeof rfc.readTable !== 'function') return '';
    try {
        let bukrs = '';
        if (orderNo && typeof adapter._companyCodeOf === 'function') {
            try {
                bukrs = text(await adapter._companyCodeOf(orderNo)).toUpperCase();
            } catch (err) {
                LOG.warn(`Operation default company code lookup skipped, trying T001K fallback: ${err?.message || err}`);
            }
        }
        if (!bukrs && plant) {
            const p = text(plant).toUpperCase();
            if (/^[A-Za-z0-9_-]{1,4}$/.test(p)) {
                const t001k = await rfc.readTable('T001K', ['BWKEY', 'BUKRS'], [`BWKEY = '${p}'`], 1);
                bukrs = text(t001k?.[0]?.BUKRS).toUpperCase();
            }
        }
        if (!bukrs || !/^[A-Za-z0-9_-]{1,4}$/.test(bukrs)) return '';
        const t001 = await rfc.readTable('T001', ['BUKRS', 'WAERS'], [`BUKRS = '${bukrs}'`], 1);
        return text(t001?.[0]?.WAERS).toUpperCase();
    } catch (err) {
        LOG.warn(`Operation default currency lookup (T001K/T001) skipped: ${err?.message || err}`);
        return '';
    }
}

/**
 * Resolves the work center from the order header, falling back to the assigned equipment master data.
 * Never throws when the optional equipment lookup fails.
 *
 * @param {object} adapter - MaintenanceOrderAdapter instance
 * @param {object|null} order - MaintenanceOrderDetail returned by adapter.getDetail()
 * @param {string} plant - effective plant code
 * @returns {Promise<string>}
 */
async function resolveWorkCenter(adapter, order, plant) {
    const fromOrder = text(order?.mainWorkCenter).toUpperCase();
    if (fromOrder) return fromOrder;
    if (!order?.equipment || typeof adapter?.searchEquipment !== 'function') return '';
    try {
        const equipKey = text(order.equipment).replace(/^0+/, '');
        const rows = await adapter.searchEquipment(equipKey, plant);
        const match = (Array.isArray(rows) ? rows : []).find((r) => text(r?.code).replace(/^0+/, '') === equipKey);
        return match?.workCenter ? text(match.workCenter).toUpperCase() : '';
    } catch (err) {
        LOG.warn(`Operation default work center lookup from equipment skipped: ${err?.message || err}`);
        return '';
    }
}

/**
 * Derives defaults and display names for Add Operation from the Maintenance Order and SAP master data.
 * Never throws because of optional name/work-center/currency enrichment failures.
 *
 * @param {object} adapter - MaintenanceOrderAdapter instance
 * @param {object} order - MaintenanceOrderDetail returned by adapter.getDetail()
 * @returns {Promise<object>} OperationDefaults payload
 */
async function deriveOperationDefaults(adapter, order) {
    const orderNo = text(order?.maintenanceOrder).replace(/^0+/, '');
    const plant = text(order?.maintenancePlant || order?.maintenancePlanningPlant).toUpperCase();
    const workCenter = await resolveWorkCenter(adapter, order, plant);
    let plantName = text(order?.plantName);

    const purchasingOrganization = defaultPurchasingOrgForPlant(plant);
    const [resolvedPlantName, workCenterName, materialGroupName, purchasingOrgName, costElementName, currency] = await Promise.all([
        plantName ? Promise.resolve(plantName) : safeLookupName((q) => adapter.searchPlants(q), plant, 'plant'),
        safeLookupName((q) => adapter.searchWorkCenters(q, plant), workCenter, 'workCenter'),
        safeLookupName((q) => adapter.searchPurchasing('materialGroup', q), DEFAULT_MATERIAL_GROUP, 'materialGroup'),
        safeLookupName((q) => adapter.searchPurchasing('purchasingOrganization', q), purchasingOrganization, 'purchasingOrganization'),
        safeLookupName((q) => adapter.searchPurchasing('costElement', q), DEFAULT_COST_ELEMENT, 'costElement'),
        resolveOrderCurrency(adapter, orderNo, plant)
    ]);
    plantName = resolvedPlantName;

    return {
        operation: nextOperationNumber(order?.operations),
        controlKey: DEFAULT_CONTROL_KEY,
        workCenter,
        workCenterName,
        plant,
        plantName,
        materialGroup: DEFAULT_MATERIAL_GROUP,
        materialGroupName,
        purchasingOrganization,
        purchasingOrgName,
        costElement: DEFAULT_COST_ELEMENT,
        costElementName,
        quantity: DEFAULT_QUANTITY,
        currency,
        textLineUnit: DEFAULT_TEXT_LINE_UNIT,
        textLineGlAccount: DEFAULT_TEXT_LINE_GL_ACCOUNT
    };
}

/**
 * Resolves omitted (undefined) fields on addOperation input using order header & backend defaults.
 * Explicitly passed empty/invalid strings are preserved so validation rejects them as before.
 *
 * @param {object} input
 * @param {object|null} order
 * @param {{ currency?: string }} [derived] - SAP-derived values (e.g. T001-WAERS)
 * @returns {object}
 */
function applyOperationInputDefaults(input = {}, order = null, derived = {}) {
    const out = { ...input };
    const plantFromOrder = text(order?.maintenancePlant || order?.maintenancePlanningPlant).toUpperCase();
    const wcFromOrder = text(order?.mainWorkCenter).toUpperCase();

    if (out.operation === undefined && order) out.operation = nextOperationNumber(order.operations);
    if (out.controlKey === undefined) out.controlKey = DEFAULT_CONTROL_KEY;
    if (out.plant === undefined && plantFromOrder) out.plant = plantFromOrder;
    if (out.workCenter === undefined && wcFromOrder) out.workCenter = wcFromOrder;

    const effectiveControlKey = text(out.controlKey).toUpperCase();
    const effectivePlant = text(out.plant || plantFromOrder).toUpperCase();
    if (effectiveControlKey === 'PM02' || effectiveControlKey === 'PM03') {
        if (out.materialGroup === undefined) out.materialGroup = DEFAULT_MATERIAL_GROUP;
        if (out.purchasingOrganization === undefined) {
            const derivedOrg = defaultPurchasingOrgForPlant(effectivePlant);
            if (derivedOrg) out.purchasingOrganization = derivedOrg;
        }
    }
    if (effectiveControlKey === 'PM02') {
        if (out.costElement === undefined) out.costElement = DEFAULT_COST_ELEMENT;
        if (out.quantity === undefined) out.quantity = DEFAULT_QUANTITY;
        if (out.price !== undefined && out.price !== null && out.price !== '' && out.currency === undefined && derived.currency) {
            out.currency = text(derived.currency).toUpperCase();
        }
    }
    return out;
}

module.exports = {
    DEFAULT_CONTROL_KEY,
    DEFAULT_MATERIAL_GROUP,
    DEFAULT_COST_ELEMENT,
    DEFAULT_QUANTITY,
    DEFAULT_TEXT_LINE_UNIT,
    DEFAULT_TEXT_LINE_GL_ACCOUNT,
    nextOperationNumber,
    defaultPurchasingOrgForPlant,
    resolveWorkCenter,
    resolveOrderCurrency,
    deriveOperationDefaults,
    applyOperationInputDefaults
};
