'use strict';

const { DDIC_LIMITS, BAPI_SEVERITY, FAILURE_SEVERITIES } = require('./constants');

const DEFAULT_REFOBJKEY = '00000000';

/**
 * Splits long text into 132-character BAPI2080_NOTFULLTXTI rows.
 *
 * @param {string} longText
 * @returns {Array<object>}
 */
function buildLongTextRows(longText) {
    const raw = String(longText || '').replace(/\r\n/g, '\n').trim();
    if (!raw) return [];

    const rows = [];
    for (const line of raw.split('\n')) {
        if (!line) {
            rows.push({ OBJTYPE: 'QMEL', OBJKEY: DEFAULT_REFOBJKEY, FORMAT_COL: '*', TEXT_LINE: '' });
            continue;
        }
        for (let i = 0; i < line.length; i += DDIC_LIMITS.TEXT_LINE) {
            rows.push({
                OBJTYPE: 'QMEL',
                OBJKEY: DEFAULT_REFOBJKEY,
                FORMAT_COL: i === 0 ? '*' : '',
                TEXT_LINE: line.slice(i, i + DDIC_LIMITS.TEXT_LINE)
            });
        }
    }
    return rows;
}

/**
 * Maps normalized application input to BAPI_ALM_NOTIF_CREATE import & table parameters.
 * Uses verified DDIC fields from BAPI2080_NOTHDRI and BAPI2080_NOT* structures.
 *
 * @param {object} input - validated input from validator.js
 * @returns {object}
 */
function mapCreateInputToBapi(input) {
    const header = {
        SHORT_TEXT: input.description
    };
    if (input.equipment) header.EQUIPMENT = input.equipment;
    if (input.functionalLocation) header.FUNCT_LOC = input.functionalLocation;
    if (input.priority) header.PRIORITY = input.priority;
    if (input.planningPlant) header.PLANPLANT = input.planningPlant;
    if (input.maintenancePlant) header.MAINTPLANT = input.maintenancePlant;
    if (input.plannerGroup) header.PLANGROUP = input.plannerGroup;
    if (input.workCenter) header.PM_WKCTR = input.workCenter;
    if (input.reportedBy) header.REPORTEDBY = input.reportedBy;
    if (input.malfunctionStartDate) header.STRMLFNDATE = input.malfunctionStartDate;
    if (input.malfunctionStartTime) header.STRMLFNTIME = input.malfunctionStartTime;
    if (input.breakdown) header.BREAKDOWN = 'X';

    const params = {
        NOTIF_TYPE: input.notificationType,
        NOTIFHEADER: header
    };

    if (input.externalNumber) params.EXTERNAL_NUMBER = input.externalNumber;
    if (input.orderId) params.ORDERID = input.orderId;
    if (input.taskDetermination) params.TASK_DETERMINATION = 'X';
    if (input.dontCheckMandatoryPartner) params.IV_DONT_CHK_MANDATORY_PARTNER = 'X';
    if (input.sender) params.SENDER = { LOG_SYSTEM: input.sender };

    const longTexts = buildLongTextRows(input.longText);
    if (longTexts.length > 0) params.LONGTEXTS = longTexts;

    if (input.items.length > 0) {
        params.NOTITEM = input.items.map((it, idx) => ({
            REFOBJECTKEY: it.refObjectKey || DEFAULT_REFOBJKEY,
            ITEM_KEY: it.itemKey || String(idx + 1).padStart(4, '0'),
            ITEM_SORT_NO: it.itemSortNo || String(idx + 1).padStart(4, '0'),
            DESCRIPT: String(it.description || '').slice(0, 40),
            ...(it.damageCodeGroup ? { D_CODEGRP: it.damageCodeGroup } : {}),
            ...(it.damageCode ? { D_CODE: it.damageCode } : {}),
            ...(it.objectPartCodeGroup ? { DL_CODEGRP: it.objectPartCodeGroup } : {}),
            ...(it.objectPartCode ? { DL_CODE: it.objectPartCode } : {}),
            ...(it.equipment ? { EQUIPMENT: it.equipment } : {}),
            ...(it.functionalLocation ? { FUNCT_LOC: it.functionalLocation } : {})
        }));
    }

    if (input.causes.length > 0) {
        params.NOTIFCAUS = input.causes.map((c, idx) => ({
            REFOBJECTKEY: c.refObjectKey || DEFAULT_REFOBJKEY,
            CAUSE_KEY: c.causeKey || String(idx + 1).padStart(4, '0'),
            CAUSE_SORT_NO: c.causeSortNo || String(idx + 1).padStart(4, '0'),
            ITEM_KEY: c.itemKey || '0001',
            CAUSETEXT: String(c.causeText || '').slice(0, 40),
            ...(c.causeCodeGroup ? { CAUSE_CODEGRP: c.causeCodeGroup } : {}),
            ...(c.causeCode ? { CAUSE_CODE: c.causeCode } : {})
        }));
    }

    if (input.activities.length > 0) {
        params.NOTIFACTV = input.activities.map((a, idx) => ({
            REFOBJECTKEY: a.refObjectKey || DEFAULT_REFOBJKEY,
            ACT_KEY: a.actKey || String(idx + 1).padStart(4, '0'),
            ACT_SORT_NO: a.actSortNo || String(idx + 1).padStart(4, '0'),
            ACTTEXT: String(a.actText || '').slice(0, 40),
            ...(a.actCodeGroup ? { ACT_CODEGRP: a.actCodeGroup } : {}),
            ...(a.actCode ? { ACT_CODE: a.actCode } : {})
        }));
    }

    if (input.tasks.length > 0) {
        params.NOTIFTASK = input.tasks.map((t, idx) => ({
            REFOBJECTKEY: t.refObjectKey || DEFAULT_REFOBJKEY,
            TASK_KEY: t.taskKey || String(idx + 1).padStart(4, '0'),
            TASK_SORT_NO: t.taskSortNo || String(idx + 1).padStart(4, '0'),
            TASK_TEXT: String(t.taskText || '').slice(0, 40),
            ...(t.taskCodeGroup ? { TASK_CODEGRP: t.taskCodeGroup } : {}),
            ...(t.taskCode ? { TASK_CODE: t.taskCode } : {}),
            ...(t.partnerRole ? { PARTN_ROLE: t.partnerRole } : {}),
            ...(t.partner ? { PARTNER: t.partner } : {})
        }));
    }

    if (input.partners.length > 0) {
        params.NOTIFPARTNR = input.partners.map((p) => ({
            REFOBJECTKEY: p.refObjectKey || DEFAULT_REFOBJKEY,
            PARTN_ROLE: String(p.partnerRole || '').trim(),
            PARTNER: String(p.partner || '').trim()
        }));
    }

    if (input.keyRelationships.length > 0) {
        params.KEY_RELATIONSHIPS = input.keyRelationships;
    }

    return params;
}

/**
 * Classifies SAP BAPIRET2 messages into errors (E/A/X), warnings (W), and info/success (I/S).
 *
 * @param {Array<object>|object} returnParam
 * @returns {{ hasFailure: boolean, hasSystemAbort: boolean, errors: Array, warnings: Array, infos: Array, all: Array }}
 */
function classifyBapiReturn(returnParam) {
    const list = Array.isArray(returnParam) ? returnParam : (returnParam ? [returnParam] : []);
    const normalized = list
        .filter((m) => m && (m.TYPE || m.MESSAGE))
        .map((m) => ({
            type: String(m.TYPE || '').trim().toUpperCase(),
            id: String(m.ID || '').trim(),
            number: String(m.NUMBER || '').trim(),
            message: String(m.MESSAGE || '').trim(),
            v1: String(m.MESSAGE_V1 || '').trim(),
            v2: String(m.MESSAGE_V2 || '').trim(),
            v3: String(m.MESSAGE_V3 || '').trim(),
            v4: String(m.MESSAGE_V4 || '').trim(),
            field: String(m.FIELD || '').trim(),
            parameter: String(m.PARAMETER || '').trim()
        }));

    const errors = normalized.filter((m) => FAILURE_SEVERITIES.has(m.type));
    const warnings = normalized.filter((m) => m.type === BAPI_SEVERITY.WARNING);
    const infos = normalized.filter((m) => m.type === BAPI_SEVERITY.INFO || m.type === BAPI_SEVERITY.SUCCESS);

    return {
        hasFailure: errors.length > 0,
        hasSystemAbort: errors.some((m) => m.type === BAPI_SEVERITY.ABORT || m.type === BAPI_SEVERITY.EXIT),
        errors,
        warnings,
        infos,
        all: normalized
    };
}

/**
 * Maps BAPI2080_NOTHDRE export structure to clean domain fields.
 *
 * @param {object} hdr
 * @returns {object|null}
 */
function mapHeaderExportToDomain(hdr) {
    if (!hdr || !hdr.NOTIF_NO) return null;
    return {
        notificationNumber: String(hdr.NOTIF_NO).trim(),
        notificationType: String(hdr.NOTIF_TYPE || '').trim(),
        description: String(hdr.SHORT_TEXT || '').trim(),
        equipment: String(hdr.EQUIPMENT || '').trim(),
        functionalLocation: String(hdr.FUNCT_LOC || '').trim(),
        priority: String(hdr.PRIORITY || '').trim(),
        planningPlant: String(hdr.PLANPLANT || '').trim(),
        maintenancePlant: String(hdr.MAINTPLANT || '').trim(),
        orderId: String(hdr.ORDERID || '').trim(),
        createdDate: String(hdr.NOTIF_DATE || '').trim()
    };
}

module.exports = {
    buildLongTextRows,
    mapCreateInputToBapi,
    classifyBapiReturn,
    mapHeaderExportToDomain
};
