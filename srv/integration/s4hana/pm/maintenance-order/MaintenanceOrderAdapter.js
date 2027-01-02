'use strict';

const LOG = require('../../../../common/logger')('maintenance-order-adapter');
const { S4HttpClient } = require('../../S4HttpClient');
const { RfcClient } = require('../../RfcClient');
const { mapS4Error } = require('../../S4ErrorMapper');
const { odataString } = require('../../../../common/filterUtils');
const { searchFilter } = require('../../searchTerm');
const { orderStatusMatcher } = require('./orderStatusTable');
const TtlCache = require('../../../../common/TtlCache');
const { classifyBapiReturn } = require('../maintenance-notification/mapper');
const { translateBapiErrors } = require('../bapiErrorTranslator');
const { resolveFunctionalLocationInternal } = require('../resolveFunctionalLocation');
const { orderCreatorNames, searchSapUsers, isScheduled, plainNumber } = require('../creatorNames');
const gatePass = require('./gatePass');
const approval = require('./requisitionApproval');
const { serviceTables, searchServices } = require('./serviceLines');
const { deriveOperationDefaults, applyOperationInputDefaults, resolveWorkCenter, resolveOrderCurrency } = require('./operationDefaults');
const { deriveComponentDefaults, resolveMaterialDefaults, applyComponentInputDefaults } = require('./componentDefaults');

const SERVICE_PATH = '/sap/opu/odata/sap/API_MAINTENANCEORDER;v=2';
const ENTITY_SET = 'MaintenanceOrder';
// The status codes (REL, TECO, ...) are texts in the logon language, and the app compares the English ones.
const JSON_IN_ENGLISH = '$format=json&sap-language=EN';
const PLANT_VH_BASE = '/sap/opu/odata/sap/EAM_ORDER_MONITOR/I_Plant';
const PLANT_VH_URL = `${PLANT_VH_BASE}?$select=Plant,PlantName&$format=json`;
const WORK_CENTER_VH_BASE = '/sap/opu/odata/sap/EAM_ORDER_MONITOR/C_PMWorkCenterVH';
const ORDER_TYPE_VH_URL = '/sap/opu/odata/sap/EAM_ORDER_MONITOR/C_MaintOrderTypeVH?$top=100&$select=MaintenanceOrderType,MaintenanceOrderTypeName&$format=json';
const TECH_OBJECT_SERVICE = '/sap/opu/odata/sap/EAM_OBJPG_TECHNICALOBJECT_SRV/C_ObjPgTechnicalObject';
const NOTIF_VH_URL = '/sap/opu/odata/sap/API_MAINTNOTIFICATION/MaintenanceNotification';
const FL_BATCH_SIZE = 15;
const DEFAULT_TOP = 25;
// Owner-selected material types for PM Plant Materials value help (live T134T 2026-12-25: ZCON = Consumable Materials).
const PM_PLANT_MATERIAL_TYPES = Object.freeze(['ZCON']);

/**
 * RFC_READ_TABLE WHERE lines for "query contained in any of these fields", or null when no field can hold it.
 * SAP rejects a LIKE pattern longer than the field (live 2026-12-11: '%ANALYTICAL%' on T001L-LGORT, CHAR 4), so a
 * field is only compared when '%query%' fits its length (lengths read from SAP DDIC, READ-ONLY, same day).
 * One condition per line keeps every line within RFC_READ_TABLE's 72 characters.
 * @param {string} query - already upper-cased; compared against upper-case SAP fields only
 * @param {Array<[string, number]>} fields - [field name, field length]
 */
function containsWhere(query, fields) {
    const pattern = `%${query}%`;
    const fit = fields.filter(([, length]) => pattern.length <= length);
    if (!fit.length) return null;
    const escaped = pattern.replace(/'/g, "''");
    return fit.map(([name], i) => `${i === 0 ? 'AND (' : 'OR'} ${name} LIKE '${escaped}'${i === fit.length - 1 ? ' )' : ''}`);
}
const MAX_TOP = 200;
// Value helps for the purchasing data of an external operation: entity set, then code and name with their lengths.
const PURCHASING_VH_BASE = '/sap/opu/odata/sap/C_PURCHASEORDER_FS_SRV';
const PURCHASING_LISTS = new Map([
    ['materialGroup', ['I_MaterialGroup', { MaterialGroup: 9, MaterialGroup_Text: 20 }]],
    ['purchasingGroup', ['C_PurchasingGroupValueHelp', { PurchasingGroup: 3, PurchasingGroupName: 18 }]],
    ['purchasingOrganization', ['C_PurchasingOrgValueHelp', { PurchasingOrganization: 4, PurchasingOrganizationName: 20 }]],
    ['costElement', ['I_GLAccountStdVH', { GLAccount: 10, GLAccount_Text: 20 }]]
]);
// The supplier list of the purchase order screens. SAP keeps a supplier once per company code.
const SUPPLIER_VH = '/sap/opu/odata/sap/MM_PUR_PO_MAINT_V2_SRV/C_MM_SupplierValueHelp';
const SUPPLIER_FIELDS = Object.freeze({ Supplier: 10, SupplierName: 80, CityName: 40 });

/** Purchasing fields of an external services operation (PM03): quantity and unit are the same on every one in SAP, the values are in its lines. */
function _servicePurchasingFields(input) {
    const code = (value) => String(value ?? '').trim().toUpperCase();
    const fields = { MATL_GROUP: code(input.materialGroup), PUR_GROUP: code(input.purchasingGroup), PURCH_ORG: code(input.purchasingOrganization) };
    if (Object.values(fields).some((v) => !v)) {
        throw Object.assign(new Error('Material Group, Purchasing Group, and Purchasing Organization are required for external services.'), { status: 400, $sanitize: false });
    }
    const supplier = code(input.supplier);
    return { ...fields, QUANTITY: 1, BASE_UOM: 'LE', ...(supplier ? { VENDOR_NO: /^\d+$/.test(supplier) ? supplier.padStart(10, '0') : supplier } : {}) };
}

/**
 * Purchasing fields of BAPI_ALM_ORDER_OPERATION for an external operation. Without them SAP refuses it
 * ("Operation carried out externally: Enter material group", 2026-12-29).
 */
function _purchasingFields(input) {
    const refuse = (message) => { throw Object.assign(new Error(message), { status: 400, $sanitize: false }); };
    const code = (value) => String(value ?? '').trim().toUpperCase();
    const costElement = code(input.costElement);
    const quantity = Number(input.quantity);
    const fields = {
        MATL_GROUP: code(input.materialGroup),
        PUR_GROUP: code(input.purchasingGroup),
        PURCH_ORG: code(input.purchasingOrganization),
        COST_ELEMENT: /^\d+$/.test(costElement) ? costElement.padStart(10, '0') : costElement,
        QUANTITY: quantity,
        BASE_UOM: code(input.unit)
    };
    if (Object.values(fields).some((v) => !v) || !(quantity > 0)) {
        refuse('Material Group, Purchasing Group, Purchasing Organization, Cost Element, Unit, and a positive Quantity are required for an external operation.');
    }
    if (input.price === undefined || input.price === null || input.price === '') return fields;
    const price = Number(input.price);
    const currency = code(input.currency);
    if (!(price > 0) || Number(price.toFixed(2)) !== price || !currency) refuse('The price must be greater than 0, with at most two decimals, and needs a currency.');
    return { ...fields, PRICE: price.toFixed(2), PRICE_UNIT: 1, CURRENCY: currency };
}
const STATUS_SCAN_PAGE = 5000;
const STATUS_SCAN_PARALLEL = 4;
const ORDER_KEY_CHUNK = 50;
const PLAN_CREATOR_SENTINEL = '__PLAN__';
const CREATOR_FAST_NOTIF_LIMIT = 200;

function _joinFilters(...clauses) {
    return clauses.filter(Boolean).join(' and ');
}

function _sortOrdersDesc(rows) {
    const ts = (row) => Date.parse(_parseODataV2DateTime(row.MaintOrderCreationDateTime)) || 0;
    const key = (row) => String(row.MaintenanceOrder || '').trim().padStart(12, '0');
    return [...rows].sort((a, b) => (ts(b) - ts(a)) || key(b).localeCompare(key(a)));
}
const SELECT_FIELDS = [
    'MaintenanceOrder',
    'MaintenanceOrderType',
    'MaintenanceOrderDesc',
    'MaintenancePlan',
    'MaintenanceNotification',
    'MaintenancePlanningPlant',
    'MaintenancePlant',
    'MainWorkCenter',
    'Equipment',
    'EquipmentName',
    'FunctionalLocation',
    'MaintPriority',
    'SystemStatusText',
    'UserStatusText',
    'MaintOrdBasicStartDate',
    'MaintOrdBasicEndDate',
    'MaintOrderCreationDateTime',
    'CreatedByUser'
].join(',');

/**
 * Parses an OData V2 /Date(ms)/ or /Date(ms+offset)/ timestamp to YYYY-MM-DD.
 * Returns '' for null/undefined/unrecognised values.
 *
 * @param {string|Date|null|undefined} dateVal
 * @returns {string}
 */
const { parseODataV2Date: _sharedParseODataV2Date } = require('../../odataDateUtils');
const { safeRollback } = require('../bapiRollback');

function _parseODataV2Date(dateVal) {
    if (!dateVal) return '';
    if (typeof dateVal === 'string' && !dateVal.includes('/Date(')) {
        return /^\d{4}-\d{2}-\d{2}$/.test(dateVal) ? dateVal : '';
    }
    if (typeof dateVal === 'string' || dateVal instanceof Date) {
        return _sharedParseODataV2Date(dateVal) || '';
    }
    return '';
}

/**
 * Parses an OData V2 /Date(ms)/ or /Date(ms+offset)/ timestamp to an ISO-8601 UTC string.
 * Returns '' for null/undefined/unrecognised values.
 *
 * @param {string|Date|null|undefined} dateVal
 * @returns {string}
 */
function _parseODataV2DateTime(dateVal) {
    if (!dateVal) return '';
    if (typeof dateVal === 'string') {
        const match = dateVal.match(/\/Date\((\d+)(?:[+-]\d+)?\)\//);
        if (match) {
            return new Date(parseInt(match[1], 10)).toISOString();
        }
        const d = new Date(dateVal);
        if (!Number.isNaN(d.getTime())) return d.toISOString();
    }
    if (dateVal instanceof Date && !Number.isNaN(dateVal.getTime())) {
        return dateVal.toISOString();
    }
    return '';
}

function _stripNumericZeros(val) {
    const s = String(val || '').trim();
    if (/^\d+$/.test(s)) return s.replace(/^0+/, '') || '0';
    return s;
}

/**
 * Normalizes a raw SAP MaintenanceOrder row to a clean domain object.
 *
 * @param {Object} row
 * @returns {Object|null}
 */
function _formatRow(row) {
    if (!row) return null;
    const maintPlant = row.MaintenancePlant || row.MaintenancePlanningPlant || '';
    const planPlant = row.MaintenancePlanningPlant || '';
    return {
        maintenanceOrder: _stripNumericZeros(row.MaintenanceOrder),
        maintenanceOrderType: row.MaintenanceOrderType || '',
        maintenanceOrderTypeName: '',
        maintenanceOrderDesc: row.MaintenanceOrderDesc || '',
        maintenancePlan: _stripNumericZeros(row.MaintenancePlan),
        maintenanceNotification: _stripNumericZeros(row.MaintenanceNotification),
        maintenancePlanningPlant: planPlant,
        maintenancePlant: maintPlant,
        plantName: '',
        planningPlantDiff: (row.MaintenancePlant && planPlant && planPlant !== row.MaintenancePlant) ? planPlant : '',
        mainWorkCenter: row.MainWorkCenter || '',
        equipment: _stripNumericZeros(row.Equipment),
        equipmentName: row.EquipmentName || '',
        functionalLocation: row.FunctionalLocation || '',
        functionalLocationLabel: '',
        functionalLocationName: '',
        maintPriority: row.MaintPriority || '',
        systemStatusText: row.SystemStatusText || '',
        userStatusText: row.UserStatusText || '',
        maintOrdBasicStartDate: _parseODataV2Date(row.MaintOrdBasicStartDate),
        maintOrdBasicEndDate: _parseODataV2Date(row.MaintOrdBasicEndDate),
        maintOrderCreationDate: _parseODataV2Date(row.MaintOrderCreationDateTime),
        maintOrderCreationDateTime: _parseODataV2DateTime(row.MaintOrderCreationDateTime),
        createdByUser: row.CreatedByUser || ''
    };
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function _assertIsoDate(value, label) {
    const s = String(value || '').trim();
    if (!s) return '';
    if (!ISO_DATE_RE.test(s)) {
        throw Object.assign(new Error(`${label} must be in YYYY-MM-DD format.`), { status: 400, $sanitize: false });
    }
    const [y, m, d] = s.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() + 1 !== m || dt.getUTCDate() !== d) {
        throw Object.assign(new Error(`${label} is not a valid calendar date.`), { status: 400, $sanitize: false });
    }
    return s;
}

/**
 * Builds an OData V2 $filter expression from the provided filter parameters.
 * Only SAP-filterable fields are used; SystemStatusText / UserStatusText are excluded.
 *
 * @param {Object} params
 * @returns {string} $filter value, or '' if no filters
 */
function _buildFilter(params = {}) {
    const parts = [];

    if (params.plant) {
        parts.push(`MaintenancePlant eq ${odataString(params.plant)}`);
    }
    if (params.planningPlant) {
        parts.push(`MaintenancePlanningPlant eq ${odataString(params.planningPlant)}`);
    }
    if (params.mainWorkCenter) {
        parts.push(`MainWorkCenter eq ${odataString(params.mainWorkCenter)}`);
    }
    if (params.orderType) {
        parts.push(`MaintenanceOrderType eq ${odataString(params.orderType)}`);
    }
    if (params.priority) {
        parts.push(`MaintPriority eq ${odataString(params.priority)}`);
    }
    const dateFrom = _assertIsoDate(params.dateFrom, 'Date From');
    const dateTo = _assertIsoDate(params.dateTo, 'Date To');
    if (dateFrom && dateTo && dateFrom > dateTo) {
        throw Object.assign(new Error('Date From cannot be after Date To.'), { status: 400, $sanitize: false });
    }
    if (dateFrom) {
        parts.push(`MaintOrdBasicStartDate ge datetime'${dateFrom}T00:00:00'`);
    }
    if (dateTo) {
        parts.push(`MaintOrdBasicStartDate le datetime'${dateTo}T23:59:59'`);
    }
    if (params.searchQuery) {
        parts.push(searchFilter(String(params.searchQuery), { MaintenanceOrder: 12, MaintenanceOrderDesc: 40, Equipment: 18, EquipmentName: 40 }));
    }

    return parts.join(' and ');
}

const _safeRollback = (call) => safeRollback(call, LOG);

function _toAdapterError(err, context) {
    LOG.error(`${context}: ${err?.message || err}`);
    if (err?.$sanitize === false) return err; // its text must reach the user (srv/common/visibleError.js)
    const mapped = mapS4Error(err);
    const status = (mapped.status && mapped.status !== 500) ? mapped.status : (err?.status || mapped.status || 502);
    const out = new Error(mapped.message || err?.message || 'SAP S/4HANA request failed');
    out.status = status;
    out.code = mapped.code || err?.code || 'S4_ERROR';
    out.sapOrigin = mapped.sapOrigin;
    if (err) out.cause = err;
    return out;
}

function _splitStatusCodes(raw) {
    const seen = new Set();
    const out = [];
    String(raw || '').trim().split(/\s+/).forEach((tok) => {
        const code = tok.trim().toUpperCase();
        if (code && !seen.has(code)) {
            seen.add(code);
            out.push(code);
        }
    });
    return out;
}

// SAP short texts of the order statuses (TJ02T, READ-ONLY 2026-12-21): locked is LKD (I0043), deletion flag DLFL (I0076).
const STATUS_LIFECYCLE_ORDER = ['DLT', 'DLFL', 'LKD', 'CLSD', 'TECO', 'REL', 'CRTD'];

// In these statuses an order takes no component, released or not.
const NO_COMPONENT_STATUSES = ['DLT', 'DLFL', 'LKD', 'CLSD', 'TECO'];

function _statusStateForCode(code) {
    if (code === 'DLT' || code === 'DLFL' || code === 'LKD') return 'Error';
    if (code === 'TECO' || code === 'CLSD') return 'Success';
    if (code === 'REL') return 'Information';
    if (code === 'CRTD') return 'Warning';
    return 'None';
}

function _resolveStatusInfo(systemStatusText, userStatusText, sysMap, userMap) {
    const sysCodes = _splitStatusCodes(systemStatusText);
    const userCodes = _splitStatusCodes(userStatusText);

    if (sysCodes.length === 0 && userCodes.length === 0) {
        return {
            statusLabel: 'No Status',
            statusState: 'None',
            statusTooltip: 'No status maintained in SAP'
        };
    }

    const primarySys = STATUS_LIFECYCLE_ORDER.find((c) => sysCodes.includes(c)) || sysCodes[0] || '';
    const primaryCode = primarySys || userCodes[0];
    const primaryDesc = primarySys
        ? (sysMap.get(primarySys) || primarySys)
        : (userMap.get(primaryCode) || primaryCode);

    const sysEntries = sysCodes.map((c) => {
        const desc = sysMap.get(c);
        return desc ? `${desc} (${c})` : c;
    });
    const userEntries = userCodes.map((c) => {
        const desc = userMap.get(c);
        return desc ? `${desc} (${c})` : c;
    });

    const tooltipParts = [];
    if (sysEntries.length > 0) tooltipParts.push(`System Status: ${sysEntries.join(', ')}`);
    if (userEntries.length > 0) tooltipParts.push(`User Status: ${userEntries.join(', ')}`);
    const rawParts = [sysCodes.join(' '), userCodes.join(' ')].filter(Boolean).join(' | ');
    if (rawParts) tooltipParts.push(`SAP Codes: ${rawParts}`);

    return {
        statusLabel: primaryDesc,
        statusState: _statusStateForCode(primarySys),
        statusTooltip: tooltipParts.join('\n')
    };
}

class MaintenanceOrderAdapter {
    constructor(options = {}) {
        this.client = options.client || new S4HttpClient();
        this.rfc = options.rfc || null; // created on first create(); tests inject a mock
        this.plantCache = new TtlCache({ defaultTtlMs: 10 * 60 * 1000, maxEntries: 5 });
        this.orderTypeCache = new TtlCache({ defaultTtlMs: 10 * 60 * 1000, maxEntries: 5 });
        this.priorityCache = new TtlCache({ defaultTtlMs: 10 * 60 * 1000, maxEntries: 5 });
        this.flCache = new TtlCache({ defaultTtlMs: 10 * 60 * 1000, maxEntries: 1000 });
        this.statusScanCache = new TtlCache({ defaultTtlMs: 5 * 60 * 1000, maxEntries: 20 });
        this.creatorScanCache = new TtlCache({ defaultTtlMs: 5 * 60 * 1000, maxEntries: 20 });
        this.statusCache = new TtlCache({ defaultTtlMs: 30 * 60 * 1000, maxEntries: 5 });
        this.creatorCache = new TtlCache({ defaultTtlMs: 30 * 60 * 1000, maxEntries: 5000 });
    }

    async _getStatusMaps() {
        const cached = this.statusCache.get('statusMaps');
        if (cached) return cached;
        const sysMap = new Map();
        const userMap = new Map();
        try {
            const rfc = this.rfc || new RfcClient();
            // shortcut: shared status texts (customizing, not personal) read as the connection user and cached.
            const [tj02, tj30] = await Promise.all([
                rfc.call('RFC_READ_TABLE', {
                    QUERY_TABLE: 'TJ02T',
                    DELIMITER: '|',
                    FIELDS: [{ FIELDNAME: 'TXT04' }, { FIELDNAME: 'TXT30' }],
                    OPTIONS: [{ TEXT: "SPRAS = 'E'" }]
                }, { allowSystemCredentials: true }).catch(() => null),
                rfc.call('RFC_READ_TABLE', {
                    QUERY_TABLE: 'TJ30T',
                    DELIMITER: '|',
                    FIELDS: [{ FIELDNAME: 'TXT04' }, { FIELDNAME: 'TXT30' }],
                    OPTIONS: [{ TEXT: "SPRAS = 'E'" }]
                }, { allowSystemCredentials: true }).catch(() => null)
            ]);
            (tj02 && Array.isArray(tj02.DATA) ? tj02.DATA : []).forEach((row) => {
                const [codeRaw, textRaw] = String(row.WA || '').split('|');
                const code = String(codeRaw || '').trim().toUpperCase();
                const text = String(textRaw || '').trim();
                if (code && text && !sysMap.has(code)) sysMap.set(code, text);
            });
            (tj30 && Array.isArray(tj30.DATA) ? tj30.DATA : []).forEach((row) => {
                const [codeRaw, textRaw] = String(row.WA || '').split('|');
                const code = String(codeRaw || '').trim().toUpperCase();
                const text = String(textRaw || '').trim();
                if (code && text && !userMap.has(code)) userMap.set(code, text);
            });
            const result = { sysMap, userMap };
            if (tj02 && tj30 && (sysMap.size > 0 || userMap.size > 0)) this.statusCache.set('statusMaps', result);
            return result;
        } catch (err) {
            LOG.warn(`_getStatusMaps skipped: ${err?.message || err}`);
            return { sysMap, userMap };
        }
    }

    async _getPlantMap() {
        const cached = this.plantCache.get('plants');
        if (cached) return cached;
        try {
            const res = await this.client.get(PLANT_VH_URL);
            const rows = res?.data?.d?.results || [];
            const map = new Map();
            rows.forEach((r) => {
                if (r?.Plant) map.set(String(r.Plant).trim(), r.PlantName || '');
            });
            if (map.size > 0) this.plantCache.set('plants', map);
            return map;
        } catch (err) {
            LOG.warn(`_getPlantMap skipped: ${err?.message || err}`);
            return new Map();
        }
    }

    async _getOrderTypeMap() {
        const cached = this.orderTypeCache.get('orderTypes');
        if (cached) return cached;
        try {
            const res = await this.client.get(ORDER_TYPE_VH_URL);
            const rows = res?.data?.d?.results || [];
            const map = new Map();
            rows.forEach((r) => {
                if (r?.MaintenanceOrderType) {
                    map.set(String(r.MaintenanceOrderType).trim(), r.MaintenanceOrderTypeName || '');
                }
            });
            if (map.size > 0) this.orderTypeCache.set('orderTypes', map);
            return map;
        } catch (err) {
            LOG.warn(`_getOrderTypeMap skipped: ${err?.message || err}`);
            return new Map();
        }
    }

    async _getFunctionalLocationMap(rawIds) {
        const uniqueIds = [...new Set((rawIds || []).map((v) => String(v || '').trim()).filter(Boolean))];
        const map = new Map();
        const missing = [];

        uniqueIds.forEach((id) => {
            const hit = this.flCache.get(id);
            if (hit !== undefined) map.set(id, hit);
            else missing.push(id);
        });

        for (let i = 0; i < missing.length; i += FL_BATCH_SIZE) {
            const chunk = missing.slice(i, i + FL_BATCH_SIZE);
            const orExpr = chunk.map((id) => `TechnicalObject eq ${odataString(id)}`).join(' or ');
            const filter = `TechObjIsEquipOrFuncnlLoc eq 'EAMS_FL' and (${orExpr})`;
            const url = `${TECH_OBJECT_SERVICE}?$filter=${encodeURIComponent(filter)}&$select=TechnicalObject,TechnicalObjectLabel,TechnicalObjectDescription&$format=json`;
            try {
                const res = await this.client.get(url);
                const rows = res?.data?.d?.results || [];
                const resolvedKeys = new Set();
                rows.forEach((r) => {
                    const key = String(r?.TechnicalObject || '').trim();
                    if (!key) return;
                    const entry = {
                        label: r.TechnicalObjectLabel || key,
                        name: r.TechnicalObjectDescription || ''
                    };
                    this.flCache.set(key, entry);
                    map.set(key, entry);
                    resolvedKeys.add(key);
                });
                chunk.forEach((id) => {
                    if (!resolvedKeys.has(id)) {
                        const fallback = { label: id, name: '' };
                        this.flCache.set(id, fallback);
                        map.set(id, fallback);
                    }
                });
            } catch (err) {
                LOG.warn(`_getFunctionalLocationMap chunk skipped: ${err?.message || err}`);
            }
        }

        return map;
    }

    async _enrichRows(items) {
        if (!Array.isArray(items) || items.length === 0) return items;

        const flIds = items.map((item) => item.functionalLocation).filter(Boolean);
        const [plantMap, orderTypeMap, flMap, statusMaps, creatorNames] = await Promise.all([
            this._getPlantMap(),
            this._getOrderTypeMap(),
            flIds.length > 0 ? this._getFunctionalLocationMap(flIds) : Promise.resolve(new Map()),
            this._getStatusMaps(),
            orderCreatorNames({ rfc: this.rfc || new RfcClient(), client: this.client, cache: this.creatorCache }, items)
        ]);
        const sysMap = statusMaps?.sysMap || new Map();
        const userMap = statusMaps?.userMap || new Map();

        return items.map((item, i) => {
            const fl = flMap.get(item.functionalLocation);
            const statusInfo = _resolveStatusInfo(item.systemStatusText, item.userStatusText, sysMap, userMap);
            return {
                ...item,
                plantName: plantMap.get(item.maintenancePlant) || '',
                maintenanceOrderTypeName: orderTypeMap.get(item.maintenanceOrderType) || '',
                functionalLocationLabel: fl ? fl.label : '',
                functionalLocationName: fl ? fl.name : '',
                createdByName: creatorNames[i],
                statusLabel: statusInfo.statusLabel,
                statusState: statusInfo.statusState,
                statusTooltip: statusInfo.statusTooltip
            };
        });
    }

    /**
     * Queries maintenance orders from API_MAINTENANCEORDER;v=2.
     * READ-ONLY: no POST/PUT/PATCH/DELETE.
     *
     * @param {Object} [params]
     * @param {string} [params.plant]
     * @param {string} [params.planningPlant]
     * @param {string} [params.mainWorkCenter]
     * @param {string} [params.orderType]
     * @param {string} [params.priority]
     * @param {string} [params.searchQuery]
     * @param {number} [params.top=25]
     * @param {number} [params.skip=0]
     * @returns {Promise<{ totalCount: number, items: Array<Object> }>}
     */
    async list(params = {}) {
        const top = Math.max(1, Math.min(parseInt(params.top, 10) || DEFAULT_TOP, MAX_TOP));
        const skip = Math.max(0, parseInt(params.skip, 10) || 0);
        const statusFilter = String(params.status || '').trim().toUpperCase();
        const createdBy = String(params.createdBy || '').trim().toUpperCase();
        const filter = _buildFilter(params);
        if (createdBy) return this._listByCreator({ filter, status: statusFilter, createdBy, top, skip });
        if (statusFilter) return this._listByStatus({ filter, status: statusFilter, top, skip });

        const qsParts = [
            `$select=${SELECT_FIELDS}`,
            `$orderby=MaintOrderCreationDateTime desc`,
            `$top=${top}`,
            `$skip=${skip}`,
            `$inlinecount=allpages`,
            JSON_IN_ENGLISH
        ];
        if (filter) qsParts.push(`$filter=${encodeURIComponent(filter)}`);

        const url = `${SERVICE_PATH}/${ENTITY_SET}?${qsParts.join('&')}`;
        let res;
        try {
            res = await this.client.get(url);
        } catch (err) {
            throw _toAdapterError(err, 'list');
        }

        const d = res.data && res.data.d ? res.data.d : {};
        const results = Array.isArray(d.results) ? d.results : [];
        const parsedCount = d.__count !== undefined ? parseInt(d.__count, 10) : NaN;
        const totalCount = Number.isFinite(parsedCount) ? parsedCount : results.length;
        const formatted = results.map(_formatRow).filter(Boolean);
        const items = await this._enrichRows(formatted);

        return {
            totalCount,
            items
        };
    }

    async _readOrders(parts) {
        try {
            const res = await this.client.get(`${SERVICE_PATH}/${ENTITY_SET}?${parts.join('&')}&${JSON_IN_ENGLISH}`);
            return res?.data?.d || {};
        } catch (err) {
            throw _toAdapterError(err, 'list by status');
        }
    }

    async _readNotifications(parts) {
        try {
            const res = await this.client.get(`${NOTIF_VH_URL}?${parts.join('&')}&$format=json`);
            return res?.data?.d || {};
        } catch (err) {
            throw _toAdapterError(err, 'list by creator');
        }
    }

    async _scanPaged(readPage, errMessage) {
        const first = await readPage(0);
        const total = parseInt(first.__count, 10);
        const pages = [first.results || []];
        const pageCount = Math.ceil((Number.isFinite(total) ? total : 0) / STATUS_SCAN_PAGE);
        let next = 1;
        await Promise.all(Array.from({ length: STATUS_SCAN_PARALLEL }, async () => {
            while (next < pageCount) {
                const i = next++;
                pages[i] = (await readPage(i * STATUS_SCAN_PAGE)).results || [];
            }
        }));
        const rows = pages.flat();
        if (Number.isFinite(total) && !(rows.length >= total)) {
            throw Object.assign(new Error(errMessage), { status: 502, $sanitize: false });
        }
        return rows;
    }

    _scanOrderRows(orderFilter, selectFields) {
        return this._scanPaged((skip) => this._readOrders([
            `$select=${selectFields}`,
            `$orderby=${encodeURIComponent('MaintOrderCreationDateTime desc,MaintenanceOrder desc')}`,
            `$top=${STATUS_SCAN_PAGE}`,
            `$skip=${skip}`,
            '$inlinecount=allpages',
            ...(orderFilter ? [`$filter=${encodeURIComponent(orderFilter)}`] : [])
        ]), 'SAP did not return all maintenance orders for this filter. Try again.');
    }

    _scanNotificationRows(notifFilter, selectFields = 'MaintenanceNotification') {
        return this._scanPaged((skip) => this._readNotifications([
            `$select=${selectFields}`,
            `$top=${STATUS_SCAN_PAGE}`,
            `$skip=${skip}`,
            '$inlinecount=allpages',
            ...(notifFilter ? [`$filter=${encodeURIComponent(notifFilter)}`] : [])
        ]), 'SAP did not return all maintenance notifications for this creator. Try again.');
    }

    async _fetchOrdersByNumbers(numbers, top, skip) {
        const page = numbers.slice(skip, skip + top);
        const chunks = [];
        for (let i = 0; i < page.length; i += ORDER_KEY_CHUNK) chunks.push(page.slice(i, i + ORDER_KEY_CHUNK));
        const answers = await Promise.all(chunks.map((chunk) => this._readOrders([
            `$select=${SELECT_FIELDS}`,
            `$top=${chunk.length}`,
            `$filter=${encodeURIComponent(chunk.map((no) => `MaintenanceOrder eq ${odataString(no)}`).join(' or '))}`
        ])));
        const byNumber = new Map(answers.flatMap((d) => d.results || []).map((row) => [row.MaintenanceOrder, row]));
        const rows = page.map((no) => byNumber.get(no)).filter(Boolean).map(_formatRow);
        return { totalCount: numbers.length, items: await this._enrichRows(rows) };
    }

    async _fetchOrdersByNotifications(notifNumbers, orderFilter, selectFields) {
        const chunks = [];
        for (let i = 0; i < notifNumbers.length; i += ORDER_KEY_CHUNK) {
            chunks.push(notifNumbers.slice(i, i + ORDER_KEY_CHUNK));
        }
        const answers = await Promise.all(chunks.map((chunk) => {
            const notifExpr = `(${chunk.map((no) => `MaintenanceNotification eq ${odataString(no.padStart(12, '0'))}`).join(' or ')})`;
            return this._scanOrderRows(_joinFilters(orderFilter, notifExpr), selectFields);
        }));
        return answers.flat();
    }

    /**
     * The plants of many orders, read in groups. An order SAP does not return is missing from the rows.
     *
     * @param {string[]} orderNumbers without leading zeros
     * @returns {Promise<{rows: object[], refused: string[]}>} refused: orders of a group SAP answered with 403; read them singly
     */
    async readPlants(orderNumbers) {
        const rows = [];
        const refused = [];
        for (let i = 0; i < orderNumbers.length; i += ORDER_KEY_CHUNK) {
            const chunk = orderNumbers.slice(i, i + ORDER_KEY_CHUNK);
            try {
                const answer = await this._readOrders([
                    '$select=MaintenanceOrder,MaintenancePlanningPlant,MaintenancePlant',
                    `$top=${chunk.length}`,
                    `$filter=${encodeURIComponent(chunk.map((no) => `MaintenanceOrder eq ${odataString(no.padStart(12, '0'))}`).join(' or '))}`
                ]);
                rows.push(...(answer.results || []).map(_formatRow));
            } catch (err) {
                if (err.status !== 403) throw err;
                refused.push(...chunk);
            }
        }
        return { rows, refused };
    }

    /**
     * SAP cannot filter orders by status, so the numbers of all orders matching the other filters are read and
     * compared here. The matching numbers are kept for the next pages; the first page always reads them again.
     */
    async _listByStatus({ filter, status, top, skip }) {
        const key = JSON.stringify([filter, status]);
        if (skip === 0) this.statusScanCache.delete(key);
        const numbers = await this.statusScanCache.getOrSet(key, () => this._scanStatus(filter, status));
        return this._fetchOrdersByNumbers(numbers, top, skip);
    }

    /** Numbers of all orders with the status, newest first. An incomplete read is an error, not a shorter list. */
    async _scanStatus(filter, status) {
        const matches = await orderStatusMatcher(this.rfc || new RfcClient(), status);
        // SAP needs about 6 of 7 seconds per page for the status texts (live 2026-12-28).
        const rows = await this._scanOrderRows(
            filter,
            `MaintenanceOrder${matches ? '' : ',SystemStatusText,UserStatusText'}`
        );
        return [...new Set(rows
            .filter((row) => (matches
                ? matches(row.MaintenanceOrder)
                : _splitStatusCodes(`${row.SystemStatusText || ''} ${row.UserStatusText || ''}`).includes(status)))
            .map((row) => row.MaintenanceOrder))];
    }

    /**
     * Filters orders by the same effective creator shown in the Created By column:
     * direct orders (CreatedByUser), scheduled IP10* orders via linked notification creator,
     * or __PLAN__ for scheduled orders with no known creator user.
     */
    async _listByCreator({ filter, status, createdBy, top, skip }) {
        const key = JSON.stringify([filter, status, createdBy]);
        if (skip === 0) this.creatorScanCache.delete(key);
        const numbers = await this.creatorScanCache.getOrSet(key, () => this._scanCreator(filter, status, createdBy));
        return this._fetchOrdersByNumbers(numbers, top, skip);
    }

    async _scanCreator(filter, status, createdBy) {
        const matchesStatus = status ? await orderStatusMatcher(this.rfc || new RfcClient(), status) : null;
        const needStatusText = Boolean(status && !matchesStatus);
        const keepStatus = (row) => !status || (matchesStatus
            ? matchesStatus(row.MaintenanceOrder)
            : _splitStatusCodes(`${row.SystemStatusText || ''} ${row.UserStatusText || ''}`).includes(status));
        const selectBase = `MaintenanceOrder,CreatedByUser,MaintenanceNotification,MaintOrderCreationDateTime${needStatusText ? ',SystemStatusText,UserStatusText' : ''}`;

        if (createdBy === PLAN_CREATOR_SENTINEL) {
            const [noNotifRows, unusualNotifs] = await Promise.all([
                this._scanOrderRows(_joinFilters(filter, "MaintenanceNotification eq ''"), selectBase),
                this._scanNotificationRows("CreatedByUser eq '' or startswith(CreatedByUser,'IP')", 'MaintenanceNotification,CreatedByUser')
            ]);
            const planNotifs = unusualNotifs
                .filter((n) => !String(n.CreatedByUser || '').trim() || isScheduled(n.CreatedByUser))
                .map((n) => String(n.MaintenanceNotification || '').trim())
                .filter(Boolean);
            const notifOrderRows = planNotifs.length
                ? await this._fetchOrdersByNotifications(planNotifs, filter, selectBase)
                : [];
            const matched = [...noNotifRows, ...notifOrderRows]
                .filter((row) => isScheduled(row.CreatedByUser) && keepStatus(row));
            return [...new Set(_sortOrdersDesc(matched).map((row) => row.MaintenanceOrder))];
        }

        const notifFilter = `CreatedByUser eq ${odataString(createdBy)}`;
        const firstNotif = await this._readNotifications([
            '$select=MaintenanceNotification',
            `$top=${CREATOR_FAST_NOTIF_LIMIT}`,
            '$inlinecount=allpages',
            `$filter=${encodeURIComponent(notifFilter)}`
        ]);
        const notifResults = Array.isArray(firstNotif.results) ? firstNotif.results : [];
        const notifTotal = parseInt(firstNotif.__count, 10);
        if (Number.isFinite(notifTotal) && notifResults.length < Math.min(notifTotal, CREATOR_FAST_NOTIF_LIMIT)) {
            throw Object.assign(new Error('SAP did not return all maintenance notifications for this creator. Try again.'), { status: 502, $sanitize: false });
        }

        // Fast path when the user owns few notifications (avoids scanning all ~58k orders).
        if (!status && Number.isFinite(notifTotal) && notifTotal <= CREATOR_FAST_NOTIF_LIMIT) {
            const notifNos = notifResults.map((n) => String(n.MaintenanceNotification || '').trim()).filter(Boolean);
            const [directRows, linkedRows] = await Promise.all([
                this._scanOrderRows(_joinFilters(filter, `CreatedByUser eq ${odataString(createdBy)}`), selectBase),
                notifNos.length ? this._fetchOrdersByNotifications(notifNos, filter, selectBase) : Promise.resolve([])
            ]);
            const matched = [...directRows, ...linkedRows.filter((row) => isScheduled(row.CreatedByUser))];
            return [...new Set(_sortOrdersDesc(matched).map((row) => row.MaintenanceOrder))];
        }

        // Full scan path for high-volume creators (e.g. scheduling job user) or combined status + creator filters.
        const [notifRows, orderRows] = await Promise.all([
            this._scanNotificationRows(notifFilter, 'MaintenanceNotification'),
            this._scanOrderRows(filter, selectBase)
        ]);
        const notifSet = new Set(notifRows.map((n) => plainNumber(n.MaintenanceNotification)).filter(Boolean));
        return [...new Set(orderRows
            .filter((row) => {
                if (!keepStatus(row)) return false;
                const owner = String(row.CreatedByUser || '').trim().toUpperCase();
                return owner === createdBy || (isScheduled(row.CreatedByUser) && notifSet.has(plainNumber(row.MaintenanceNotification)));
            })
            .map((row) => row.MaintenanceOrder))];
    }

    /** Searches SAP Users (READ-ONLY) via BAPI_USER_GETLIST for Created By filter value help. */
    async searchUsers(query = '') {
        return searchSapUsers(this.rfc || new RfcClient(), this.creatorCache, query);
    }

    /**
     * Returns the total count of maintenance orders in SAP (for the KPI tile).
     * Uses $top=1&$inlinecount=allpages to avoid fetching all data.
     *
     * @returns {Promise<{ totalCount: number }>}
     */
    async getMetrics() {
        const url = `${SERVICE_PATH}/${ENTITY_SET}?$top=1&$inlinecount=allpages&$format=json`;
        let res;
        try {
            res = await this.client.get(url);
        } catch (err) {
            throw _toAdapterError(err, 'getMetrics');
        }

        const d = res.data && res.data.d ? res.data.d : {};
        const parsedCount = d.__count !== undefined ? parseInt(d.__count, 10) : NaN;
        const totalCount = Number.isFinite(parsedCount) ? parsedCount : 0;
        return { totalCount };
    }

    /**
     * Reads full Maintenance Order detail (header + operations + components) from API_MAINTENANCEORDER;v=2.
     */
    async getDetail(maintenanceOrder) {
        const orderNo = String(maintenanceOrder || '').trim().replace(/^0+/, '');
        if (!orderNo) {
            throw Object.assign(new Error('Maintenance Order number is required.'), { status: 400, $sanitize: false });
        }
        const safeKey = encodeURIComponent(orderNo.replace(/'/g, "''"));
        const url = `${SERVICE_PATH}/${ENTITY_SET}('${safeKey}')?$expand=to_MaintenanceOrderOperation/to_MaintOrderOpComponent_2&${JSON_IN_ENGLISH}`;
        const notFound = () => Object.assign(new Error(`Maintenance Order ${orderNo} not found.`), { status: 404, $sanitize: false });
        let res;
        try {
            res = await this.client.get(url);
        } catch (err) {
            const error = _toAdapterError(err, 'getDetail');
            // SAP also answers 404 when the service itself is not active; that text must stay.
            throw error.status === 404 && /resource not found/i.test(error.message) ? notFound() : error;
        }
        const raw = res && res.data && res.data.d ? res.data.d : null;
        if (!raw || !raw.MaintenanceOrder) {
            throw notFound();
        }
        const formatted = _formatRow(raw);
        const [enriched] = await this._enrichRows([formatted]);
        const rawOps = (raw.to_MaintenanceOrderOperation && Array.isArray(raw.to_MaintenanceOrderOperation.results))
            ? raw.to_MaintenanceOrderOperation.results
            : [];
        const ops = rawOps.map((op) => ({
            operation: String(op.MaintenanceOrderOperation || '').trim(),
            subOperation: String(op.MaintenanceOrderSubOperation || '').trim(),
            controlKey: String(op.OperationControlKey || '').trim(),
            workCenter: String(op.WorkCenter || '').trim(),
            plant: String(op.Plant || '').trim(),
            description: String(op.OperationDescription || '').trim(),
            duration: op.MaintOrderOperationDuration !== undefined ? `${op.MaintOrderOperationDuration} ${op.MaintOrdOperationDurationUnit || ''}`.trim() : '',
            actualWork: op.ActualWorkQuantity !== undefined ? String(op.ActualWorkQuantity).trim() : '',
            status: String(op.SystemStatusText || '').trim(),
            purchaseRequisition: String(op.PurchaseRequisition || '').trim(),
            purchaseRequisitionItem: String(op.PurchaseRequisitionItem || '').trim()
        }));
        const components = rawOps.flatMap((op) => {
            const list = (op.to_MaintOrderOpComponent_2 && Array.isArray(op.to_MaintOrderOpComponent_2.results))
                ? op.to_MaintOrderOpComponent_2.results
                : [];
            return list.map((c) => ({
                operation: String(c.MaintenanceOrderOperation || op.MaintenanceOrderOperation || '').trim(),
                component: String(c.MaintenanceOrderComponent || '').trim(),
                product: String(c.Product || '').trim(),
                description: String(c.MaintOrdOperationComponentText || '').trim(),
                requiredQuantity: c.MaintOrdOpCompRequiredQuantity !== undefined ? `${c.MaintOrdOpCompRequiredQuantity} ${c.BaseUnit || ''}`.trim() : '',
                withdrawnQuantity: c.QuantityWithdrawnInBaseUnit !== undefined ? `${c.QuantityWithdrawnInBaseUnit} ${c.BaseUnit || ''}`.trim() : '',
                plant: String(c.Plant || '').trim(),
                storageLocation: String(c.StorageLocation || '').trim(),
                itemCategory: String(c.MaintComponentItemCategory || '').trim(),
                reservation: String(c.Reservation || '').trim(),
                price: c.MaintOrderOpComponentPrice !== undefined ? `${c.MaintOrderOpComponentPrice} ${c.MaintOrdOpComponentCurrency || ''}`.trim() : '',
                purchaseRequisition: String(c.PurchaseRequisition || '').trim(),
                purchaseRequisitionItem: String(c.PurchaseRequisitionItem || '').trim()
            }));
        });
        const statusCodes = _splitStatusCodes(formatted.systemStatusText);
        const isReleased = statusCodes.includes('REL');
        return approval.addApprovalStatus(this.client, {
            ...enriched,
            isReleased,
            componentsAllowed: isReleased && !NO_COMPONENT_STATUSES.some((code) => statusCodes.includes(code)),
            costCenter: _stripNumericZeros(raw.CostCenter),
            controllingArea: String(raw.ControllingArea || '').trim(),
            operations: ops,
            components
        });
    }

    /**
     * Priorities of priority type PM, as the signed-in user. Every order in SAP has that type, also where its order
     * type names none (AFIH-ARTPR, 20,000 orders read READ-ONLY on 2026-12-25). Empty when SAP refuses the read.
     */
    async _getPriorities() {
        const cached = this.priorityCache.get('PM');
        if (cached) return cached;
        try {
            const rows = await (this.rfc || new RfcClient()).readTable('T356_T', ['PRIOK', 'PRIOKX'], ["SPRAS = 'E' AND ARTPR = 'PM'"]);
            const priorities = rows
                .filter((r) => r.PRIOK)
                .map((r) => ({ code: r.PRIOK, name: r.PRIOKX.startsWith(`${r.PRIOK}-`) ? r.PRIOKX.slice(r.PRIOK.length + 1) : r.PRIOKX }))
                .sort((a, b) => a.code.localeCompare(b.code));
            if (priorities.length > 0) this.priorityCache.set('PM', priorities);
            return priorities;
        } catch (err) {
            LOG.warn(`_getPriorities skipped: ${err?.message || err}`);
            return [];
        }
    }

    /** Order type SAP customizing (TQ80) names for each PM notification type. A failed read only costs the proposal. */
    async _getNotificationOrderTypes() {
        const cached = this.orderTypeCache.get('byNotificationType');
        if (cached) return cached;
        try {
            const rows = await (this.rfc || new RfcClient()).readTable('TQ80', ['QMART', 'AUART'], ["QMTYP = '01'"]);
            const map = new Map(rows.map((r) => [String(r.QMART || '').trim(), String(r.AUART || '').trim()]));
            if (map.size > 0) this.orderTypeCache.set('byNotificationType', map);
            return map;
        } catch (err) {
            LOG.warn(`_getNotificationOrderTypes skipped: ${err?.message || err}`);
            return new Map();
        }
    }

    /**
     * Returns order types (filtered by T399X scheduling parameters when plant is provided)
     * and SAP's priorities for Create Maintenance Order value helps.
     */
    async getValueHelps(plant = '') {
        const orderTypeMap = await this._getOrderTypeMap();
        let orderTypes = Array.from(orderTypeMap.entries()).map(([code, name]) => ({ code, name }));

        const p = String(plant || '').trim().toUpperCase();
        if (p && /^[A-Za-z0-9_-]{1,4}$/.test(p)) {
            try {
                const { RfcClient } = require('../../RfcClient');
                const rfc = this.rfc || new RfcClient();
                // shortcut: order types per plant (customizing, not personal) read as the connection user.
                const res = await rfc.call('RFC_READ_TABLE', {
                    QUERY_TABLE: 'T399X',
                    DELIMITER: '|',
                    FIELDS: [{ FIELDNAME: 'AUART' }],
                    OPTIONS: [{ TEXT: `WERKS = '${p}'` }]
                }, { allowSystemCredentials: true });
                const allowed = new Set(
                    (res && Array.isArray(res.DATA) ? res.DATA : [])
                        .map((row) => String(row.WA || '').trim().toUpperCase())
                        .filter(Boolean)
                );
                if (allowed.size > 0) {
                    orderTypes = orderTypes.filter((t) => allowed.has(String(t.code || '').trim().toUpperCase()));
                }
            } catch (err) {
                LOG.warn(`getValueHelps T399X filter skipped for plant ${p}: ${err?.message || err}`);
            }
        }

        const priorities = await this._getPriorities();
        const statusMaps = await this._getStatusMaps();
        const sysMap = statusMaps?.sysMap || new Map();
        const statusOptions = ['CRTD', 'REL', 'TECO', 'CLSD', 'LKD', 'DLFL'].map((code) => ({
            code,
            name: sysMap.get(code) || code
        }));
        return { orderTypes, priorities, statusOptions };
    }

    /**
     * Searches SAP Plants (READ-ONLY) via EAM_ORDER_MONITOR/I_Plant.
     */
    async searchPlants(query = '') {
        const q = String(query || '').trim();
        const parts = ['$select=Plant,PlantName', '$top=25', '$format=json'];
        if (q) {
            parts.push(`$filter=${encodeURIComponent(searchFilter(q, { Plant: 4, PlantName: 30 }))}`);
        }
        const res = await this.client.get(`${PLANT_VH_BASE}?${parts.join('&')}`);
        return (res?.data?.d?.results || []).map((r) => ({
            code: String(r.Plant || '').trim(),
            name: String(r.PlantName || '').trim()
        })).filter((r) => r.code);
    }

    /**
     * Searches SAP PM Work Centers (READ-ONLY) via EAM_ORDER_MONITOR/C_PMWorkCenterVH.
     */
    async searchWorkCenters(query = '', plant = '') {
        const q = String(query || '').trim();
        const p = String(plant || '').trim().toUpperCase();
        const filters = [];
        if (p) filters.push(`Plant eq ${odataString(p)}`);
        if (q) {
            filters.push(searchFilter(q, { WorkCenter: 8, WorkCenter_Text: 40 }));
        }
        const parts = ['$select=WorkCenter,WorkCenter_Text,Plant', '$top=25', '$format=json'];
        if (filters.length) parts.push(`$filter=${encodeURIComponent(filters.join(' and '))}`);
        const res = await this.client.get(`${WORK_CENTER_VH_BASE}?${parts.join('&')}`);
        return (res?.data?.d?.results || []).map((r) => ({
            code: String(r.WorkCenter || '').trim(),
            name: String(r.WorkCenter_Text || '').trim(),
            plant: String(r.Plant || '').trim()
        })).filter((r) => r.code);
    }

    /**
     * Searches one list for the purchasing data of an external operation (READ-ONLY), as the signed-in SAP user.
     * @param {string} field - key of PURCHASING_LISTS, 'supplier' or 'service'
     */
    async searchPurchasing(field, query = '') {
        if (field === 'supplier') return this._searchSuppliers(query);
        if (field === 'service') return searchServices(this.rfc || new RfcClient(), query);
        const list = PURCHASING_LISTS.get(field);
        if (!list) throw Object.assign(new Error('Unknown purchasing list.'), { status: 400, $sanitize: false });
        const [set, lengths] = list;
        const [code, name] = Object.keys(lengths);
        const q = String(query || '').trim();
        const filter = q ? `&$filter=${encodeURIComponent(searchFilter(q, lengths))}` : '';
        const res = await this.client.get(`${PURCHASING_VH_BASE}/${set}?$select=${code},${name}&$top=100${filter}&$format=json`);
        // Only a cost element has padding zeros (purchasing group 001 is a code of its own), and it comes once per company code.
        const shown = (value) => (field === 'costElement' ? _stripNumericZeros(value) : String(value || '').trim());
        const byCode = new Map((res?.data?.d?.results || []).map((r) => [shown(r[code]), String(r[name] || '').trim()]));
        return [...byCode].filter(([c]) => c).map(([c, n]) => ({ code: c, name: n }));
    }

    /** Suppliers whose number, name or city contains the text, with the city beside the name to tell equal names apart. */
    async _searchSuppliers(query) {
        const q = String(query || '').trim();
        // SAP may tell capital from small letters in names, so the usual ways of writing the text are all asked for.
        const lower = q.toLowerCase();
        const terms = [...new Set([q, q.toUpperCase(), lower.replace(/(^|\s)\S/g, (c) => c.toUpperCase())])];
        const filter = q ? `&$filter=${encodeURIComponent(terms.map((t) => searchFilter(t, SUPPLIER_FIELDS)).join(' or '))}` : '';
        const res = await this.client.get(`${SUPPLIER_VH}?$select=${Object.keys(SUPPLIER_FIELDS).join(',')}&$top=100${filter}&$format=json`);
        const text = (value) => String(value || '').trim();
        const byCode = new Map((res?.data?.d?.results || []).map((r) => [_stripNumericZeros(r.Supplier), [text(r.SupplierName), text(r.CityName)].filter(Boolean).join(', ')]));
        return [...byCode].filter(([code]) => code).map(([code, name]) => ({ code, name: name.slice(0, 100) }));
    }

    /**
     * Searches SAP Equipment (READ-ONLY) via EAM_OBJPG_TECHNICALOBJECT_SRV/C_ObjPgTechnicalObject.
     */
    async searchEquipment(query = '', plant = '') {
        const q = String(query || '').trim();
        const p = String(plant || '').trim().toUpperCase();
        let filter = "TechObjIsEquipOrFuncnlLoc eq 'EAMS_EQUI'";
        if (p) {
            const safePlant = odataString(p);
            filter += ` and (MaintenancePlant eq ${safePlant} or MaintenancePlanningPlant eq ${safePlant})`;
        }
        if (q) {
            filter += ` and ${searchFilter(q, { TechnicalObjectLabel: 40, Equipment: 18, TechnicalObjectDescription: 40 })}`;
        }
        const select = 'Equipment,TechnicalObjectLabel,TechnicalObjectDescription,MaintenancePlant,MaintenancePlanningPlant,MainWorkCenter,MainWorkCenterPlant,SuperiorTechnicalObjectLabel,SuperiorObjIsEquipOrFuncnlLoc,SuperiorTechnicalObjectName';
        const url = `${TECH_OBJECT_SERVICE}?$filter=${encodeURIComponent(filter)}&$select=${select}&$top=25&$format=json`;
        const res = await this.client.get(url);
        return (res?.data?.d?.results || []).map((r) => ({
            code: String(r.Equipment || r.TechnicalObjectLabel || '').trim(),
            name: String(r.TechnicalObjectDescription || '').trim(),
            plant: String(r.MaintenancePlant || r.MaintenancePlanningPlant || '').trim(),
            planningPlant: String(r.MaintenancePlanningPlant || '').trim(),
            workCenter: String(r.MainWorkCenter || '').trim(),
            workCenterPlant: String(r.MainWorkCenterPlant || '').trim(),
            functionalLocation: r.SuperiorObjIsEquipOrFuncnlLoc === 'EAMS_FL' ? String(r.SuperiorTechnicalObjectLabel || '').trim() : '',
            functionalLocationName: r.SuperiorObjIsEquipOrFuncnlLoc === 'EAMS_FL' ? String(r.SuperiorTechnicalObjectName || '').trim() : ''
        })).filter((r) => r.code);
    }

    /**
     * Searches SAP Functional Locations (READ-ONLY) via EAM_OBJPG_TECHNICALOBJECT_SRV/C_ObjPgTechnicalObject.
     */
    async searchFunctionalLocations(query = '', plant = '') {
        const q = String(query || '').trim();
        const p = String(plant || '').trim().toUpperCase();
        let filter = "TechObjIsEquipOrFuncnlLoc eq 'EAMS_FL'";
        if (p) {
            const safePlant = odataString(p);
            filter += ` and (MaintenancePlant eq ${safePlant} or MaintenancePlanningPlant eq ${safePlant})`;
        }
        if (q) {
            filter += ` and ${searchFilter(q, { TechnicalObjectLabel: 40, TechnicalObjectDescription: 40, TechnicalObject: 40 })}`;
        }
        const url = `${TECH_OBJECT_SERVICE}?$filter=${encodeURIComponent(filter)}&$select=TechnicalObject,TechnicalObjectLabel,TechnicalObjectDescription,MaintenancePlant&$top=25&$format=json`;
        const res = await this.client.get(url);
        return (res?.data?.d?.results || []).map((r) => ({
            code: String(r.TechnicalObjectLabel || r.TechnicalObject || '').trim(),
            name: String(r.TechnicalObjectDescription || '').trim(),
            plant: String(r.MaintenancePlant || '').trim()
        })).filter((r) => r.code);
    }

    /**
     * Searches SAP Maintenance Notifications (READ-ONLY) via API_MAINTNOTIFICATION/MaintenanceNotification
     * so Create Maintenance Order can auto-fill fields from an IW21 notification.
     */
    async searchNotifications(query = '') {
        const q = String(query || '').trim();
        const select = [
            'MaintenanceNotification',
            'NotificationType',
            'NotificationText',
            'TechnicalObjectLabel',
            'FunctionalLocationLabelName',
            'MaintenancePlanningPlant',
            'MainWorkCenter',
            'MainWorkCenterPlant',
            'MaintPriority'
        ].join(',');
        const parts = [`$select=${select}`, '$orderby=CreationDate desc,CreationTime desc', '$top=25', '$format=json'];
        if (q) {
            parts.push(`$filter=${encodeURIComponent(searchFilter(q, { MaintenanceNotification: 12, NotificationText: 40 }))}`);
        }
        const [res, orderTypes] = await Promise.all([this.client.get(`${NOTIF_VH_URL}?${parts.join('&')}`), this._getNotificationOrderTypes()]);
        return (res?.data?.d?.results || []).map((r) => {
            const rawCode = String(r.MaintenanceNotification || '').trim();
            const code = /^\d+$/.test(rawCode) ? rawCode.replace(/^0+/, '') : rawCode;
            return {
                code,
                notificationType: String(r.NotificationType || '').trim(),
                orderType: orderTypes.get(String(r.NotificationType || '').trim()) || '',
                name: String(r.NotificationText || '').trim(),
                plant: String(r.MaintenancePlanningPlant || '').trim(),
                equipment: String(r.TechnicalObjectLabel || '').trim(),
                functionalLocation: String(r.FunctionalLocationLabelName || '').trim(),
                workCenter: String(r.MainWorkCenter || '').trim(),
                workCenterPlant: String(r.MainWorkCenterPlant || '').trim(),
                priority: String(r.MaintPriority || '').trim()
            };
        }).filter((r) => r.code);
    }

    /**
     * Builds RFC_READ_TABLE `MATNR IN (...)` lines keeping every line <= 72 chars.
     */
    _matnrInWhere(matnrs) {
        const lines = ['MATNR IN ('];
        matnrs.forEach((m, idx) => {
            const escaped = String(m || '').trim().replace(/'/g, "''");
            lines.push(`'${escaped}'${idx < matnrs.length - 1 ? ',' : ' )'}`);
        });
        return lines;
    }

    /**
     * Enriches raw 18-char MATNR codes with MAKT description (SPRAS = 'E') and MARA base unit (MEINS).
     */
    async _enrichMaterials(rfc, matnrs, existingTextMap = new Map()) {
        const textMap = new Map(existingTextMap);
        const unitMap = new Map();
        const unique = [...new Set(matnrs.map((m) => String(m || '').trim()).filter(Boolean))];
        for (let i = 0; i < unique.length; i += 25) {
            const chunk = unique.slice(i, i + 25);
            const missingText = chunk.filter((m) => !textMap.has(m));
            if (missingText.length) {
                try {
                    const maktRows = await rfc.readTable('MAKT', ['MATNR', 'MAKTX'], ["SPRAS = 'E'", 'AND ' + this._matnrInWhere(missingText)[0], ...this._matnrInWhere(missingText).slice(1)], missingText.length);
                    for (const r of maktRows) {
                        const key = String(r.MATNR || '').trim();
                        if (key && r.MAKTX) textMap.set(key, String(r.MAKTX).trim());
                    }
                } catch (err) {
                    LOG.warn(`searchMaterials MAKT lookup skipped: ${err?.message || err}`);
                }
            }
            try {
                const maraRows = await rfc.readTable('MARA', ['MATNR', 'MEINS'], this._matnrInWhere(chunk), chunk.length);
                for (const mr of maraRows) {
                    const key = String(mr.MATNR || '').trim();
                    const meins = String(mr.MEINS || '').trim();
                    if (key && meins) unitMap.set(key, meins);
                }
            } catch (err) {
                LOG.warn(`searchMaterials MARA UoM lookup skipped: ${err?.message || err}`);
            }
        }
        return { textMap, unitMap };
    }

    /**
     * Collects materials directly linked to a Maintenance Order:
     *   1. Existing order components / reservations (RESB, excluding deleted lines)
     *   2. Equipment BOM (EQST -> STPO)
     *   3. Functional Location BOM (TPST -> STPO)
     * Returns deduplicated array of { code, name, plant, unit, source } filtered by query.
     */
    async _searchOrderLinkedMaterials(rfc, q, plant, orderNo) {
        const orderPad = /^\d+$/.test(orderNo) ? orderNo.padStart(12, '0') : orderNo;
        const found = new Map(); // matnr -> { matnr, plant, source, name }
        const addMat = (rawMat, matPlant, source, name = '') => {
            const mat = String(rawMat || '').trim();
            if (!mat) return;
            const matnr = /^\d+$/.test(mat) ? mat.padStart(18, '0') : mat;
            if (!found.has(matnr)) {
                found.set(matnr, { matnr, plant: String(matPlant || plant || '').trim(), source, name: String(name || '').trim() });
            }
        };

        // 1. Existing reservations / components from RESB
        try {
            const resbRows = await rfc.readTable('RESB', ['MATNR', 'WERKS', 'XLOEK'], [`AUFNR = '${orderPad.replace(/'/g, "''")}'`], 100);
            for (const r of resbRows) {
                if (String(r.XLOEK || '').trim()) continue;
                addMat(r.MATNR, r.WERKS, 'Order component');
            }
        } catch (err) {
            LOG.warn(`searchMaterials RESB lookup skipped for order ${orderNo}: ${err?.message || err}`);
        }

        // 2. Read order header (equipment, functionalLocation, and backup components)
        let equipment = '';
        let functionalLocation = '';
        try {
            const detail = await this.getDetail(orderNo);
            equipment = String(detail?.equipment || '').trim();
            functionalLocation = String(detail?.functionalLocation || '').trim();
            for (const c of (detail?.components || [])) {
                addMat(c.product, c.plant, 'Order component', c.description);
            }
        } catch (err) {
            if (err?.status === 401) throw err;
            LOG.warn(`searchMaterials order detail lookup skipped for ${orderNo}: ${err?.message || err}`);
        }

        // 3. Equipment BOM (EQST -> STPO) and Functional Location BOM (TPST -> STPO)
        const bomLinks = [];
        if (equipment) {
            const eqPad = /^\d+$/.test(equipment) ? equipment.padStart(18, '0') : equipment;
            try {
                const eqst = await rfc.readTable('EQST', ['STLNR'], [`EQUNR = '${eqPad.replace(/'/g, "''")}'`], 20);
                for (const r of eqst) {
                    const stlnr = String(r.STLNR || '').trim();
                    if (stlnr) bomLinks.push({ stlnr, source: 'Equipment BOM' });
                }
            } catch (err) {
                LOG.warn(`searchMaterials EQST lookup skipped for ${equipment}: ${err?.message || err}`);
            }
        }
        if (functionalLocation) {
            try {
                const tpst = await rfc.readTable('TPST', ['STLNR'], [`TPLNR = '${functionalLocation.replace(/'/g, "''")}'`], 20);
                for (const r of tpst) {
                    const stlnr = String(r.STLNR || '').trim();
                    if (stlnr) bomLinks.push({ stlnr, source: 'FL BOM' });
                }
            } catch (err) {
                LOG.warn(`searchMaterials TPST lookup skipped for ${functionalLocation}: ${err?.message || err}`);
            }
        }
        for (const { stlnr, source } of bomLinks) {
            try {
                const stpo = await rfc.readTable('STPO', ['IDNRK'], [`STLNR = '${stlnr.replace(/'/g, "''")}'`], 100);
                for (const r of stpo) {
                    addMat(r.IDNRK, plant, source);
                }
            } catch (err) {
                LOG.warn(`searchMaterials STPO lookup skipped for BOM ${stlnr}: ${err?.message || err}`);
            }
        }

        if (!found.size) return [];
        const entries = [...found.values()];
        const existingTextMap = new Map(entries.filter((e) => e.name).map((e) => [e.matnr, e.name]));
        const { textMap, unitMap } = await this._enrichMaterials(rfc, entries.map((e) => e.matnr), existingTextMap);

        return entries
            .map((e) => {
                const code = /^\d+$/.test(e.matnr) ? e.matnr.replace(/^0+/, '') : e.matnr;
                const name = textMap.get(e.matnr) || e.name || '';
                const unit = unitMap.get(e.matnr);
                const item = { code, name, plant: e.plant, source: e.source };
                if (unit) item.unit = unit;
                return item;
            })
            .filter((r) => r.code && (!q || r.code.toUpperCase().includes(q) || r.name.toUpperCase().includes(q)))
            .slice(0, 25);
    }

    /**
     * Searches the materials of a plant (MARC, not deletion-flagged) with a type in PM_PLANT_MATERIAL_TYPES. RFC_READ_TABLE
     * reads one table at a time, so the lists are read whole and the 25 are cut after all conditions
     * (live 2026-12-29: 9,812 materials of the type, 13,451 in plant 1110, single reads of at most 0.8 s).
     */
    async _searchPlantMaterials(rfc, q, plant) {
        const match = q && containsWhere(q, [['MATNR', 40], ['MAKTG', 40]]);
        const numbers = async (table, where) => (await rfc.readTable(table, ['MATNR'], where)).map((r) => String(r.MATNR || '').trim()).filter(Boolean);
        // One after the other: with an outdated password, parallel reads would each count as a failed sign-in in SAP.
        const ofType = await numbers('MARA', PM_PLANT_MATERIAL_TYPES.map((type, i) => `${i ? 'OR ' : ''}MTART = '${type}'`));
        const inPlant = await numbers('MARC', [`WERKS = '${plant}'`, "AND LVORM = ' '"]);
        const byText = match ? await numbers('MAKT', ["SPRAS = 'E'", ...match]) : [];
        const here = new Set(inPlant);
        const named = new Set(byText);
        // MAKT has no row for a material without an English text, so the number is compared here.
        const shown = ofType.filter((matnr) => here.has(matnr) && (!q || matnr.includes(q) || named.has(matnr))).slice(0, 25);
        const { textMap, unitMap } = await this._enrichMaterials(rfc, shown);
        return shown.map((matnr) => {
            const code = /^\d+$/.test(matnr) ? matnr.replace(/^0+/, '') : matnr;
            const item = { code, name: textMap.get(matnr) || '', plant, source: `Plant ${plant}` };
            const unit = unitMap.get(matnr);
            if (unit) item.unit = unit;
            return item;
        });
    }

    /**
     * Searches SAP Materials (READ-ONLY) as the signed-in SAP user.
     * - When `scope === 'ORDER'` (or omitted with `maintenanceOrder`): returns existing order components/reservations
     *   (RESB) and Equipment/FL BOM items (EQST/TPST -> STPO).
     * - When `scope === 'PLANT'` (or `plant` provided without `maintenanceOrder`): returns materials extended to
     *   that plant (MARC, not deletion-flagged) enriched with MAKT/MARA. Without a plant it is refused.
     * - With no `plant` and no `maintenanceOrder`: falls back to legacy global MAKT search for backward compatibility.
     */
    async searchMaterials(query = '', plant = '', maintenanceOrder = '', scope = '') {
        const q = String(query || '').trim().toUpperCase();
        const rawPlant = String(plant || '').trim().toUpperCase();
        if (rawPlant && !/^[A-Za-z0-9_-]{1,4}$/.test(rawPlant)) {
            throw Object.assign(new Error('Invalid plant code format.'), { status: 400, $sanitize: false });
        }
        const orderNo = String(maintenanceOrder || '').trim().replace(/^0+/, '');
        const mode = String(scope || '').trim().toUpperCase() || (orderNo ? 'ORDER' : (rawPlant ? 'PLANT' : ''));
        const rfc = this.rfc || new RfcClient();

        if (mode === 'ORDER' && orderNo) {
            return this._searchOrderLinkedMaterials(rfc, q, rawPlant, orderNo);
        }
        if (mode === 'PLANT') {
            if (!rawPlant) throw Object.assign(new Error('Select a plant before searching plant materials.'), { status: 400, $sanitize: false });
            return rfc.withSharedConnection((shared) => this._searchPlantMaterials(shared, q, rawPlant));
        }

        const where = ["SPRAS = 'E'"];
        if (q) {
            // MAKTG: SAP's upper-case copy of MAKTX for searching, so a description search ignores case.
            const match = containsWhere(q, [['MATNR', 40], ['MAKTG', 40]]);
            if (!match) return [];
            where.push(...match);
        }
        // As the signed-in SAP user: SAP's table authorization decides what the user may see.
        const rows = await rfc.readTable('MAKT', ['MATNR', 'MAKTX'], where, 25);
        const unitMap = new Map();
        const matnrs = rows.map((r) => String(r.MATNR || '').trim()).filter(Boolean);
        if (matnrs.length) {
            try {
                // Keep every OPTIONS line <= 72 chars for RFC_READ_TABLE.
                const maraRows = await rfc.readTable('MARA', ['MATNR', 'MEINS'], this._matnrInWhere(matnrs), matnrs.length);
                for (const mr of maraRows) {
                    const key = String(mr.MATNR || '').trim();
                    const meins = String(mr.MEINS || '').trim();
                    if (key && meins) unitMap.set(key, meins);
                }
            } catch (err) {
                LOG.warn(`searchMaterials MARA UoM lookup skipped: ${err?.message || err}`);
            }
        }
        return rows.map((row) => {
            const trimmed = row.MATNR;
            const code = /^\d+$/.test(trimmed) ? trimmed.replace(/^0+/, '') : trimmed;
            const unit = unitMap.get(String(trimmed || '').trim());
            return unit ? { code, name: row.MAKTX, unit } : { code, name: row.MAKTX };
        }).filter((r) => r.code);
    }

    /**
     * Searches SAP Storage Locations (READ-ONLY) via RFC_READ_TABLE on T001L.
     */
    async searchStorageLocations(query = '', plant = '') {
        const q = String(query || '').trim().toUpperCase();
        const rawPlant = String(plant || '').trim().toUpperCase();
        if (rawPlant && !/^[A-Za-z0-9_-]{1,4}$/.test(rawPlant)) {
            throw Object.assign(new Error('Invalid plant code format.'), { status: 400, $sanitize: false });
        }
        const p = rawPlant;
        const rfc = this.rfc || new RfcClient();
        // T001L has no upper-case description field, so the match runs here, case-insensitively, on the plant's rows
        // (live 2026-12-11: at most 72 per plant, 719 in total).
        // shortcut: reads at most 1000 rows; matches beyond them are missed. Push the match into SAP if T001L grows past that.
        const rows = await rfc.readTable('T001L', ['LGORT', 'LGOBE'], p ? [`WERKS = '${p}'`] : [], 1000);
        return rows
            .map((row) => ({ code: row.LGORT, name: row.LGOBE }))
            .filter((r) => r.code && (!q || r.code.toUpperCase().includes(q) || r.name.toUpperCase().includes(q)))
            .slice(0, 25);
    }

    /**
     * Searches SAP Cost Centers (READ-ONLY) via RFC_READ_TABLE on CSKT (SPRAS = 'E').
     */
    async searchCostCenters(query = '', controllingArea = '') {
        const q = String(query || '').trim().toUpperCase();
        const kokrs = String(controllingArea || '').trim().toUpperCase();
        if (!kokrs) {
            throw Object.assign(new Error('Controlling area is required.'), { status: 400, $sanitize: false });
        }
        if (!/^[A-Za-z0-9_-]{1,4}$/.test(kokrs)) {
            throw Object.assign(new Error('Invalid controlling area format.'), { status: 400, $sanitize: false });
        }
        const rfc = this.rfc || new RfcClient();
        const where = [`SPRAS = 'E' AND KOKRS = '${kokrs}'`];
        if (q) {
            // MCTXT: SAP's upper-case search term for the name (live 2026-12-11: KTEXT upper-cased in every row read).
            const match = containsWhere(q, [['KOSTL', 10], ['MCTXT', 20]]);
            if (!match) return [];
            where.push(...match);
        }
        // As the signed-in SAP user.
        const rows = await rfc.readTable('CSKT', ['KOSTL', 'KTEXT'], where, 25);
        return rows.map((row) => {
            const trimmed = row.KOSTL;
            const code = /^\d+$/.test(trimmed) ? trimmed.replace(/^0+/, '') : trimmed;
            return { code, name: row.KTEXT };
        }).filter((r) => r.code);
    }

    /**
     * Creates a maintenance order in SAP S/4HANA, as the signed-in user, in one RFC session:
     * BAPI_ALM_ORDER_MAINTAIN (header + one operation + SAVE) -> BAPI_TRANSACTION_COMMIT (WAIT = 'X'),
     * rolled back on any BAPI error. The order is then read back through API_MAINTENANCEORDER; only a
     * read-back order is reported as created.
     *
     * @param {object} input - CreateMaintenanceOrderInput (srv/pm/maintenance-order/service.cds)
     * @returns {Promise<object>} the read-back MaintenanceOrderItem
     */
    async create(input = {}) {
        const orderType = String(input.maintenanceOrderType || '').trim().toUpperCase();
        const desc = String(input.maintenanceOrderDesc || '').trim();
        const planningPlant = String(input.maintenancePlanningPlant || '').trim().toUpperCase();
        const maintPlant = String(input.maintenancePlant || planningPlant).trim().toUpperCase();
        const workCenter = String(input.mainWorkCenter || '').trim().toUpperCase();
        const equipment = String(input.equipment || '').trim();
        const functionalLocation = String(input.functionalLocation || '').trim();
        const priority = String(input.maintPriority || '').trim();
        const notifNo = String(input.maintenanceNotification || '').trim();

        if (!orderType || !desc || !planningPlant || !workCenter) {
            throw Object.assign(new Error('Order Type, Description, Planning Plant, and Main Work Center are required.'), { status: 400, $sanitize: false });
        }

        const tempKey = '%00000000001';
        const headerRow = {
            ORDERID: tempKey,
            ORDER_TYPE: orderType,
            PLANPLANT: planningPlant,
            PLANT: maintPlant,
            MN_WK_CTR: workCenter,
            SHORT_TEXT: desc.slice(0, 40)
        };
        if (equipment) headerRow.EQUIPMENT = /^\d+$/.test(equipment) ? equipment.padStart(18, '0') : equipment;
        if (functionalLocation) headerRow.FUNCT_LOC = await resolveFunctionalLocationInternal(this.client, functionalLocation);
        if (priority) headerRow.PRIORITY = priority;
        // SAP ignores IT_HEADER-NOTIF_NO on CREATE (live read 2026-12-15: 5 of 5 orders unlinked). The link needs method
        // CREATETONOTIF with the notification number in positions 13-24 of OBJECTKEY (BAPI documentation, IT_METHODS).
        const notifKey = /^\d+$/.test(notifNo) ? notifNo.padStart(12, '0') : notifNo;

        const bapiPayload = {
            IT_METHODS: [
                { REFNUMBER: '000001', OBJECTTYPE: 'HEADER', METHOD: notifNo ? 'CREATETONOTIF' : 'CREATE', OBJECTKEY: `${tempKey}${notifKey}` },
                { REFNUMBER: '000001', OBJECTTYPE: 'OPERATION', METHOD: 'CREATE', OBJECTKEY: `${tempKey}0010` },
                { REFNUMBER: '000001', OBJECTTYPE: '', METHOD: 'SAVE', OBJECTKEY: tempKey }
            ],
            IT_HEADER: [headerRow],
            IT_OPERATION: [{ ACTIVITY: '0010', WORK_CNTR: workCenter, PLANT: maintPlant, DESCRIPTION: desc.slice(0, 40) }]
        };

        const rfc = this.rfc || new RfcClient();
        // Kept outside the session: a timeout after SAVE must still name the order SAP may have saved.
        let committing = '';
        const unconfirmed = (orderNo, cause) => Object.assign(
            new Error(`SAP created maintenance order ${orderNo.replace(/^0+/, '')}, but the commit got no answer, so it is NOT confirmed. Check it in SAP before creating it again.`),
            { status: 504, code: 'SAP_WRITE_NOT_CONFIRMED', $sanitize: false, maintenanceOrder: orderNo, cause }
        );
        const orderNo = await rfc.session(async (call) => {
            const res = await call('BAPI_ALM_ORDER_MAINTAIN', bapiPayload);
            const ret = classifyBapiReturn(res && res.RETURN);
            if (ret.hasFailure) {
                await _safeRollback(call);
                throw Object.assign(
                    new Error(translateBapiErrors(ret, { fallback: 'SAP rejected the maintenance order (BAPI_ALM_ORDER_MAINTAIN).', log: LOG, context: 'createOrder' })),
                    { status: 400, code: 'SAP_BAPI_ERROR', $sanitize: false, sapMessages: ret.all }
                );
            }
            const numbers = Array.isArray(res && res.ET_NUMBERS) ? res.ET_NUMBERS : [];
            const newNo = String((numbers[0] && numbers[0].AUFNR_NEW) || '').trim();
            if (!newNo || newNo.startsWith('%')) {
                await _safeRollback(call);
                throw Object.assign(
                    new Error('BAPI_ALM_ORDER_MAINTAIN returned no order number; nothing was saved.'),
                    { status: 502, code: 'SAP_MISSING_ORDER_NO', sapMessages: ret.all }
                );
            }
            committing = newNo;
            const commitRes = await call('BAPI_TRANSACTION_COMMIT', { WAIT: 'X' });
            if (classifyBapiReturn(commitRes && commitRes.RETURN).hasFailure) throw unconfirmed(newNo);
            return newNo;
        }).catch((err) => {
            if (committing && !err.maintenanceOrder) throw unconfirmed(committing, err);
            throw err;
        });

        let row = null;
        try {
            const url = `${SERVICE_PATH}/${ENTITY_SET}?$select=${SELECT_FIELDS}&$filter=${encodeURIComponent(`MaintenanceOrder eq ${odataString(orderNo)}`)}&$top=1&${JSON_IN_ENGLISH}`;
            const res = await this.client.get(url);
            const results = res && res.data && res.data.d && Array.isArray(res.data.d.results) ? res.data.d.results : [];
            row = results.length ? _formatRow(results[0]) : null;
        } catch (err) {
            LOG.warn(`Maintenance order ${orderNo} committed; read-back failed: ${err && err.message}`);
        }
        if (!row) {
            throw Object.assign(
                new Error(`Maintenance order ${orderNo.replace(/^0+/, '')} was committed, but SAP did not return it on read-back. Check it in SAP before creating it again.`),
                { status: 502, code: 'SAP_READBACK_UNCONFIRMED', $sanitize: false, maintenanceOrder: orderNo }
            );
        }
        const [enriched] = await this._enrichRows([row]);
        return enriched || row;
    }

    /** The changed order, read back. SAP has saved the change here, so a failed read must not look like a failed change. */
    async _readBackChanged(orderNo) {
        try {
            return await this.getDetail(orderNo);
        } catch (err) {
            throw Object.assign(
                new Error(`SAP saved the change to maintenance order ${orderNo}, but the order could not be reloaded. Check it in SAP before making the change again.`),
                { status: 502, code: 'SAP_READBACK_UNCONFIRMED', $sanitize: false, maintenanceOrder: orderNo, cause: err }
            );
        }
    }

    async _maintainAndRefresh(orderNo, bapiPayload) {
        const rfc = this.rfc || new RfcClient();
        // Kept outside the session: a session timeout during the commit must be reported as unconfirmed too.
        let committing = false;
        await rfc.session(async (call) => {
            const res = await call('BAPI_ALM_ORDER_MAINTAIN', bapiPayload);
            const ret = classifyBapiReturn(res && res.RETURN);
            if (ret.hasFailure) {
                await _safeRollback(call);
                throw Object.assign(
                    new Error(translateBapiErrors(ret, { fallback: 'SAP rejected BAPI_ALM_ORDER_MAINTAIN.', log: LOG, context: `maintainOrder (${orderNo})` })),
                    { status: 400, code: 'SAP_BAPI_ERROR', $sanitize: false, sapMessages: ret.all }
                );
            }
            committing = true;
            const commitRes = await call('BAPI_TRANSACTION_COMMIT', { WAIT: 'X' });
            if (classifyBapiReturn(commitRes && commitRes.RETURN).hasFailure) throw new Error('BAPI_TRANSACTION_COMMIT failed.');
        }, { timeoutMs: Math.max(rfc.timeoutMs || 0, 90000) }).catch((err) => {
            if (!committing) throw err;
            throw Object.assign(
                new Error(`SAP did not confirm saving the change to maintenance order ${orderNo}, so it is NOT confirmed. Check it in SAP before trying again.`),
                { status: 504, code: 'SAP_WRITE_NOT_CONFIRMED', $sanitize: false, maintenanceOrder: orderNo, cause: err }
            );
        });
        return this._readBackChanged(orderNo);
    }

    /**
     * Derives backend defaults and display names for Add Operation from the order and SAP master data.
     */
    async getOperationDefaults(maintenanceOrder) {
        const order = await this.getDetail(maintenanceOrder);
        return deriveOperationDefaults(this, order);
    }

    /**
     * Adds an operation to an existing maintenance order via BAPI_ALM_ORDER_MAINTAIN.
     * Derives omitted (undefined) fields from the order header and backend defaults before validation.
     */
    async addOperation(input = {}) {
        const orderNo = String(input.maintenanceOrder || '').trim().replace(/^0+/, '');
        if (!orderNo) {
            throw Object.assign(new Error('Order, Operation, Control Key, Work Center, Plant, and Description are required.'), { status: 400, $sanitize: false });
        }
        const needsOrder = input.operation === undefined || input.workCenter === undefined || input.plant === undefined;
        const order = needsOrder ? await this.getDetail(orderNo) : null;
        const effectivePlant = String(input.plant || order?.maintenancePlant || order?.maintenancePlanningPlant || '').trim().toUpperCase();
        const orderWithWc = (input.workCenter === undefined && order && !String(order.mainWorkCenter || '').trim())
            ? { ...order, mainWorkCenter: await resolveWorkCenter(this, order, effectivePlant) }
            : order;
        const effectiveKey = String(input.controlKey ?? 'PM01').trim().toUpperCase();
        const needsCurrency = effectiveKey === 'PM02' && input.price !== undefined && input.price !== null && input.price !== '' && input.currency === undefined;
        const currency = needsCurrency
            ? await resolveOrderCurrency(this, orderNo, effectivePlant)
            : '';
        const resolved = applyOperationInputDefaults(input, orderWithWc, { currency });

        const operation = String(resolved.operation || '').trim();
        const activity = operation.padStart(4, '0');
        const workCenter = String(resolved.workCenter || '').trim().toUpperCase();
        const plant = String(resolved.plant || '').trim().toUpperCase();
        const controlKey = String(resolved.controlKey || '').trim().toUpperCase();
        const description = String(resolved.description || '').trim();

        if (!orderNo || !operation || !controlKey || !workCenter || !plant || !description) {
            throw Object.assign(new Error('Order, Operation, Control Key, Work Center, Plant, and Description are required.'), { status: 400, $sanitize: false });
        }

        const orderKey = /^\d+$/.test(orderNo) ? orderNo.padStart(12, '0') : orderNo;
        const services = controlKey === 'PM03' ? serviceTables(resolved.serviceLines, orderKey, activity) : null;
        const bapiPayload = {
            IT_METHODS: [
                { REFNUMBER: '000001', OBJECTTYPE: 'OPERATION', METHOD: 'CREATE', OBJECTKEY: `${orderKey}${activity}` },
                ...(services ? services.methods : []),
                { REFNUMBER: '000001', OBJECTTYPE: '', METHOD: 'SAVE', OBJECTKEY: orderKey }
            ],
            IT_OPERATION: [
                {
                    ACTIVITY: activity,
                    CONTROL_KEY: controlKey,
                    WORK_CNTR: workCenter,
                    PLANT: plant,
                    DESCRIPTION: description.slice(0, 40),
                    ...(controlKey === 'PM02' ? _purchasingFields(resolved) : {}),
                    ...(services ? _servicePurchasingFields(resolved) : {})
                }
            ],
            ...(services ? services.tables : {})
        };
        return this._maintainAndRefresh(orderNo, bapiPayload);
    }

    /**
     * Derives backend defaults for Add Component from the order header and sorted operations.
     */
    async getComponentDefaults(maintenanceOrder) {
        const order = await this.getDetail(maintenanceOrder);
        return deriveComponentDefaults(this, order);
    }

    /**
     * Derives material-master defaults (unit, description, issue storage location) for Add Component.
     */
    async getMaterialDefaults(product, plant = '') {
        return resolveMaterialDefaults(this, product, plant);
    }

    /**
     * Adds a material component to an existing maintenance order operation via BAPI_ALM_ORDER_MAINTAIN.
     * Derives omitted (undefined) fields from the order header and material master before validation.
     */
    async addComponent(input = {}) {
        const orderNo = String(input.maintenanceOrder || '').trim().replace(/^0+/, '');
        if (!orderNo) {
            throw Object.assign(new Error('Order, Operation, Material, positive Quantity, Unit, Plant, and Item Category are required.'), { status: 400, $sanitize: false });
        }
        const needsOrder = input.operation === undefined || input.plant === undefined;
        const order = needsOrder ? await this.getDetail(orderNo) : null;
        const effectivePlant = String(input.plant || order?.maintenancePlant || order?.maintenancePlanningPlant || '').trim().toUpperCase();
        const needsMaterial = Boolean(input.product) && (input.unit === undefined || input.storageLocation === undefined);
        const materialDefaults = needsMaterial ? await resolveMaterialDefaults(this, input.product, effectivePlant) : {};
        const resolved = applyComponentInputDefaults(input, order, materialDefaults);

        const operation = String(resolved.operation || '').trim();
        const activity = operation.padStart(4, '0');
        const material = String(resolved.product || '').trim().toUpperCase();
        const qty = Number(resolved.requiredQuantity);
        const uom = String(resolved.unit || '').trim().toUpperCase();
        const plant = String(resolved.plant || '').trim().toUpperCase();
        const storageLocation = String(resolved.storageLocation || '').trim().toUpperCase();
        const itemCategory = String(resolved.itemCategory || '').trim().toUpperCase();

        if (!orderNo || !operation || !material || !Number.isFinite(qty) || qty <= 0 || !uom || !plant || !itemCategory) {
            throw Object.assign(new Error('Order, Operation, Material, positive Quantity, Unit, Plant, and Item Category are required.'), { status: 400, $sanitize: false });
        }

        const orderKey = /^\d+$/.test(orderNo) ? orderNo.padStart(12, '0') : orderNo;
        const matKey = /^\d+$/.test(material) ? material.padStart(18, '0') : material;
        const compRow = {
            ACTIVITY: activity,
            MATERIAL: matKey,
            REQUIREMENT_QUANTITY: qty,
            REQUIREMENT_QUANTITY_UNIT: uom,
            PLANT: plant,
            ITEM_CAT: itemCategory
        };
        if (storageLocation) compRow.STGE_LOC = storageLocation;

        const bapiPayload = {
            IT_METHODS: [
                { REFNUMBER: '000001', OBJECTTYPE: 'COMPONENT', METHOD: 'CREATE', OBJECTKEY: orderKey },
                { REFNUMBER: '000001', OBJECTTYPE: '', METHOD: 'SAVE', OBJECTKEY: orderKey }
            ],
            IT_COMPONENT: [compRow]
        };
        return this._maintainAndRefresh(orderNo, bapiPayload);
    }

    /** READ-ONLY: what a gate pass request would send, for an order from getDetail. See gatePass.js. */
    async readGatePass(order) {
        return gatePass.readGatePass(this.rfc || new RfcClient(), order);
    }

    /** Creates the 301 reservation for a gate pass. See gatePass.js. */
    async createGatePass(maintenanceOrder, request, input) {
        return gatePass.createGatePass(this.rfc || new RfcClient(), maintenanceOrder, request, input);
    }

    /** READ-ONLY: external operations waiting for approval, with the name of the purchasing group. See requisitionApproval.js. */
    async listPendingRequisitions() {
        try {
            const rows = await approval.listPending(this.client);
            const names = rows.length ? await this.searchPurchasing('purchasingGroup').catch((err) => {
                LOG.warn(`Names of the purchasing groups not read: ${err?.message || err}`);
                return [];
            }) : [];
            const byCode = new Map(names.map((n) => [n.code, n.name]));
            return rows.map((row) => ({ ...row, purchasingGroupName: byCode.get(row.purchasingGroup) || '' }));
        } catch (err) {
            throw _toAdapterError(err, 'listPendingRequisitions');
        }
    }

    /** READ-ONLY: one requisition as it is in SAP now. */
    async readRequisition(purchaseRequisition) {
        return approval.readRequisition(this.client, purchaseRequisition).catch((err) => { throw _toAdapterError(err, 'readRequisition'); });
    }

    /** Releases a requisition in SAP. */
    async approveRequisition(purchaseRequisition) {
        return approval.approve(this.client, this.rfc || new RfcClient(), purchaseRequisition);
    }

    currentSapUser() {
        return approval.currentSapUser();
    }

    async _callOrderFunctionImport(maintenanceOrder, functionImport, contextLabel, extraQuery = '') {
        const orderNo = String(maintenanceOrder || '').trim().replace(/^0+/, '');
        if (!orderNo) {
            throw Object.assign(new Error('Maintenance Order number is required.'), { status: 400, $sanitize: false });
        }
        const safeKey = encodeURIComponent(`'${orderNo.replace(/'/g, "''")}'`);
        const url = `${SERVICE_PATH}/${functionImport}?MaintenanceOrder=${safeKey}${extraQuery}&$format=json`;
        try {
            await this.client.post(url, {});
        } catch (err) {
            throw _toAdapterError(err, contextLabel);
        }
        return this._readBackChanged(orderNo);
    }

    /** Releases a maintenance order in SAP via API_MAINTENANCEORDER;v=2/ReleaseMaintenanceOrder. */
    async releaseOrder(maintenanceOrder) {
        return this._callOrderFunctionImport(maintenanceOrder, 'ReleaseMaintenanceOrder', 'releaseOrder');
    }

    /** Schedules a maintenance order in SAP via API_MAINTENANCEORDER;v=2/ScheduleMaintenanceOrder. */
    async scheduleOrder(maintenanceOrder) {
        return this._callOrderFunctionImport(maintenanceOrder, 'ScheduleMaintenanceOrder', 'scheduleOrder');
    }

    /**
     * Technically completes (TECO) a maintenance order via API_MAINTENANCEORDER;v=2/SetMaintOrdToTechCompleted.
     * A linked notification is completed with it, as IW32 does here; SAP only does so when asked (live $metadata, 2026-12-15).
     */
    async tecoOrder(maintenanceOrder) {
        const linked = String(maintenanceOrder || '').trim() && (await this.getDetail(maintenanceOrder)).maintenanceNotification;
        return this._callOrderFunctionImport(maintenanceOrder, 'SetMaintOrdToTechCompleted', 'tecoOrder',
            linked ? '&AssignedMaintNotifIsToBeClosed=true' : '');
    }

    /** Company code of the order in SAP. Plants belong to different company codes, so it is never assumed. */
    async _companyCodeOf(orderNo) {
        const safeKey = encodeURIComponent(orderNo.replace(/'/g, "''"));
        let res;
        try {
            res = await this.client.get(`${SERVICE_PATH}/${ENTITY_SET}('${safeKey}')?$select=MaintenanceOrder,CompanyCode&$format=json`);
        } catch (err) {
            throw _toAdapterError(err, 'companyCodeOf');
        }
        const companyCode = String(res?.data?.d?.CompanyCode || '').trim().toUpperCase();
        if (!companyCode) {
            throw Object.assign(new Error(`SAP returned no company code for maintenance order ${orderNo}, so the cost center was not saved.`), { status: 502, $sanitize: false });
        }
        return companyCode;
    }

    /**
     * Maintains Cost Center (Header Account Assignment) and 100% Cost Center Settlement Rule
     * on an existing Maintenance Order via BAPI_ALM_ORDER_MAINTAIN.
     */
    async maintainAccountAssignment(input = {}) {
        const orderNo = String(input.maintenanceOrder || '').trim().replace(/^0+/, '');
        const costCenter = String(input.costCenter || '').trim().toUpperCase();
        if (!orderNo || !costCenter) {
            throw Object.assign(new Error('Maintenance Order and Cost Center are required.'), { status: 400, $sanitize: false });
        }
        const orderKey = /^\d+$/.test(orderNo) ? orderNo.padStart(12, '0') : orderNo;
        const ccKey = /^\d+$/.test(costCenter) ? costCenter.padStart(10, '0') : costCenter;
        const compCode = await this._companyCodeOf(orderNo);
        const bapiPayload = {
            IT_METHODS: [
                { REFNUMBER: '000001', OBJECTTYPE: 'HEADER', METHOD: 'CHANGE', OBJECTKEY: orderKey },
                { REFNUMBER: '000001', OBJECTTYPE: 'SRULE', METHOD: 'CREATE', OBJECTKEY: orderKey },
                { REFNUMBER: '000001', OBJECTTYPE: '', METHOD: 'SAVE', OBJECTKEY: orderKey }
            ],
            IT_HEADER: [{ ORDERID: orderKey, LOC_COMP_CODE: compCode, COSTCENTER: ccKey }],
            IT_HEADER_UP: [{ ORDERID: orderKey, LOC_COMP_CODE: 'X', COSTCENTER: 'X' }],
            IT_SRULE: [{
                SETTL_TYPE: 'FUL',
                PERCENTAGE: 100,
                COSTCENTER: ccKey,
                COMP_CODE: compCode
            }],
            IT_SRULE_UP: [{
                SETTL_TYPE: 'X',
                PERCENTAGE: 'X',
                COSTCENTER: 'X',
                COMP_CODE: 'X'
            }]
        };
        return this._maintainAndRefresh(orderNo, bapiPayload);
    }
}

module.exports = MaintenanceOrderAdapter;
module.exports.MaintenanceOrderAdapter = MaintenanceOrderAdapter;
module.exports._parseODataV2Date = _parseODataV2Date;
module.exports._parseODataV2DateTime = _parseODataV2DateTime;
module.exports._formatRow = _formatRow;
module.exports._buildFilter = _buildFilter;
module.exports.PLAN_CREATOR_SENTINEL = PLAN_CREATOR_SENTINEL;
