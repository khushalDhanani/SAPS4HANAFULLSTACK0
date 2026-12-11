'use strict';

const LOG = require('../../../../common/logger')('maintenance-order-adapter');
const { S4HttpClient } = require('../../S4HttpClient');
const { RfcClient } = require('../../RfcClient');
const { mapS4Error } = require('../../S4ErrorMapper');
const { odataString } = require('../../../../common/filterUtils');
const TtlCache = require('../../../../common/TtlCache');
const { classifyBapiReturn } = require('../maintenance-notification/mapper');

const SERVICE_PATH = '/sap/opu/odata/sap/API_MAINTENANCEORDER;v=2';
const ENTITY_SET = 'MaintenanceOrder';
const PLANT_VH_URL = '/sap/opu/odata/sap/EAM_ORDER_MONITOR/I_Plant?$select=Plant,PlantName&$format=json';
const ORDER_TYPE_VH_URL = '/sap/opu/odata/sap/EAM_ORDER_MONITOR/C_MaintOrderTypeVH?$top=100&$select=MaintenanceOrderType,MaintenanceOrderTypeName&$format=json';
const TECH_OBJECT_SERVICE = '/sap/opu/odata/sap/EAM_OBJPG_TECHNICALOBJECT_SRV/C_ObjPgTechnicalObject';
const FL_BATCH_SIZE = 15;
const DEFAULT_TOP = 25;
const MAX_TOP = 200;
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
function _parseODataV2Date(dateVal) {
    if (!dateVal) return '';
    if (typeof dateVal === 'string') {
        const match = dateVal.match(/\/Date\((\d+)(?:[+-]\d+)?\)\//);
        if (match) {
            const d = new Date(parseInt(match[1], 10));
            return d.toISOString().slice(0, 10);
        }
        if (/^\d{4}-\d{2}-\d{2}$/.test(dateVal)) return dateVal;
    }
    if (dateVal instanceof Date) {
        return dateVal.toISOString().slice(0, 10);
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
        maintenanceOrder: String(row.MaintenanceOrder || '').trim(),
        maintenanceOrderType: row.MaintenanceOrderType || '',
        maintenanceOrderTypeName: '',
        maintenanceOrderDesc: row.MaintenanceOrderDesc || '',
        maintenancePlan: row.MaintenancePlan || '',
        maintenanceNotification: row.MaintenanceNotification || '',
        maintenancePlanningPlant: planPlant,
        maintenancePlant: maintPlant,
        plantName: '',
        planningPlantDiff: (row.MaintenancePlant && planPlant && planPlant !== row.MaintenancePlant) ? planPlant : '',
        mainWorkCenter: row.MainWorkCenter || '',
        equipment: row.Equipment || '',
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
    if (params.searchQuery) {
        const q = odataString(params.searchQuery);
        parts.push(
            `(substringof(${q},MaintenanceOrderDesc) or substringof(${q},MaintenanceOrder) or substringof(${q},Equipment) or substringof(${q},EquipmentName))`
        );
    }

    return parts.join(' and ');
}

async function _safeRollback(call) {
    try {
        await call('BAPI_TRANSACTION_ROLLBACK', {});
    } catch (rbErr) {
        LOG.warn('BAPI_TRANSACTION_ROLLBACK failed:', rbErr?.message || rbErr);
    }
}

function _toAdapterError(err, context) {
    LOG.error(`${context}: ${err?.message || err}`);
    const mapped = mapS4Error(err);
    const status = (mapped.status && mapped.status !== 500) ? mapped.status : (err?.status || mapped.status || 502);
    const out = new Error(mapped.message || err?.message || 'SAP S/4HANA request failed');
    out.status = status;
    out.code = mapped.code || err?.code || 'S4_ERROR';
    out.sapOrigin = mapped.sapOrigin;
    if (err) out.cause = err;
    return out;
}

class MaintenanceOrderAdapter {
    constructor(options = {}) {
        this.client = options.client || new S4HttpClient();
        this.rfc = options.rfc || null; // created on first create(); tests inject a mock
        this.plantCache = new TtlCache({ defaultTtlMs: 10 * 60 * 1000, maxEntries: 5 });
        this.orderTypeCache = new TtlCache({ defaultTtlMs: 10 * 60 * 1000, maxEntries: 5 });
        this.flCache = new TtlCache({ defaultTtlMs: 10 * 60 * 1000, maxEntries: 1000 });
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
        const [plantMap, orderTypeMap, flMap] = await Promise.all([
            this._getPlantMap(),
            this._getOrderTypeMap(),
            flIds.length > 0 ? this._getFunctionalLocationMap(flIds) : Promise.resolve(new Map())
        ]);

        return items.map((item) => {
            const fl = flMap.get(item.functionalLocation);
            return {
                ...item,
                plantName: plantMap.get(item.maintenancePlant) || '',
                maintenanceOrderTypeName: orderTypeMap.get(item.maintenanceOrderType) || '',
                functionalLocationLabel: fl ? fl.label : '',
                functionalLocationName: fl ? fl.name : ''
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
        const filter = _buildFilter(params);

        const qsParts = [
            `$select=${SELECT_FIELDS}`,
            `$orderby=MaintOrderCreationDateTime desc`,
            `$top=${top}`,
            `$skip=${skip}`,
            `$inlinecount=allpages`,
            `$format=json`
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
        const priority = String(input.maintPriority || '').trim();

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
        if (priority) headerRow.PRIORITY = priority;

        const bapiPayload = {
            IT_METHODS: [
                { REFNUMBER: '000001', OBJECTTYPE: 'HEADER', METHOD: 'CREATE', OBJECTKEY: tempKey },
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
                    new Error(ret.errors.map((e) => e.message).filter(Boolean).join('; ') || 'SAP rejected the maintenance order (BAPI_ALM_ORDER_MAINTAIN).'),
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
            const url = `${SERVICE_PATH}/${ENTITY_SET}?$select=${SELECT_FIELDS}&$filter=${encodeURIComponent(`MaintenanceOrder eq ${odataString(orderNo)}`)}&$top=1&$format=json`;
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
}

module.exports = MaintenanceOrderAdapter;
module.exports.MaintenanceOrderAdapter = MaintenanceOrderAdapter;
module.exports._parseODataV2Date = _parseODataV2Date;
module.exports._parseODataV2DateTime = _parseODataV2DateTime;
module.exports._formatRow = _formatRow;
module.exports._buildFilter = _buildFilter;
