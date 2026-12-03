'use strict';

/**
 * Verified PM Notification constants from live SAP S/4HANA (client 220):
 * - TQ80 (QMTYP = '01') + TQ80_T (SPRAS = 'E')
 * - T356_T (ARTPR = 'PM', SPRAS = 'E')
 * - BAPI2080_NOTHDRI / BAPI2080_NOTFULLTXTI DDIC field lengths
 */

const PM_NOTIFICATION_TYPES = Object.freeze({
    M1: 'Maintenance Request',
    M2: 'Malfunction Report',
    M3: 'Activity Report',
    BD: 'Breakdown Notification',
    CN: 'Calibration Notification',
    I1: 'Real Estate Notification',
    JC: 'Job Change Notification',
    OS: 'IHS Notification',
    PD: 'Predictive Notification',
    PR: 'Preventive Maintenance',
    SD: 'Shutdown Notification'
});

const PM_PRIORITIES = Object.freeze({
    '1': '1-Very high',
    '2': '2-High',
    '3': '3-Medium',
    '4': '4-Low'
});

const DDIC_LIMITS = Object.freeze({
    NOTIF_TYPE: 4,
    SHORT_TEXT: 40,
    EQUIPMENT: 18,
    FUNCT_LOC: 30,
    PRIORITY: 1,
    PLANPLANT: 4,
    MAINTPLANT: 4,
    PLANGROUP: 3,
    PM_WKCTR: 8,
    REPORTEDBY: 12,
    ORDERID: 12,
    EXTERNAL_NUMBER: 12,
    TEXT_LINE: 132
});

const BAPI_SEVERITY = Object.freeze({
    SUCCESS: 'S',
    INFO: 'I',
    WARNING: 'W',
    ERROR: 'E',
    ABORT: 'A',
    EXIT: 'X'
});

const FAILURE_SEVERITIES = new Set([BAPI_SEVERITY.ERROR, BAPI_SEVERITY.ABORT, BAPI_SEVERITY.EXIT]);

module.exports = {
    PM_NOTIFICATION_TYPES,
    PM_PRIORITIES,
    DDIC_LIMITS,
    BAPI_SEVERITY,
    FAILURE_SEVERITIES
};
