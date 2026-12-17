'use strict';

const { odataString } = require('../../../common/filterUtils');

const TECH_OBJECT_SERVICE = '/sap/opu/odata/sap/EAM_OBJPG_TECHNICALOBJECT_SRV/C_ObjPgTechnicalObject';

/**
 * Resolves a human-readable SAP Functional Location label (e.g. "1110-P01-0")
 * to its internal SAP TPLNR key (e.g. "?0100000000000001034") for RFC BAPIs.
 * Returns the original value if empty, already internal ("?..."), or if lookup yields no match.
 */
async function resolveFunctionalLocationInternal(httpClient, flValue) {
    const raw = String(flValue || '').trim();
    if (!raw || raw.startsWith('?') || !httpClient || typeof httpClient.get !== 'function') {
        return raw;
    }
    try {
        const filter = `TechObjIsEquipOrFuncnlLoc eq 'EAMS_FL' and TechnicalObjectLabel eq ${odataString(raw)}`;
        const url = `${TECH_OBJECT_SERVICE}?$filter=${encodeURIComponent(filter)}&$select=TechnicalObject&$top=1&$format=json`;
        const res = await httpClient.get(url);
        const rows = res?.data?.d?.results || [];
        const internalKey = rows[0] && String(rows[0].TechnicalObject || '').trim();
        return internalKey || raw;
    } catch (_err) {
        return raw;
    }
}

module.exports = { resolveFunctionalLocationInternal };
