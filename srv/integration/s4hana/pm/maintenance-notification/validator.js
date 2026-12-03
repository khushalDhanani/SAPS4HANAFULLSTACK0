'use strict';

const { PM_NOTIFICATION_TYPES, PM_PRIORITIES, DDIC_LIMITS } = require('./constants');

function _cleanStr(val) {
    return val === undefined || val === null ? '' : String(val).trim();
}

function _validationError(message, field) {
    return Object.assign(new Error(message), {
        status: 400,
        code: 'VALIDATION_ERROR',
        field
    });
}

function _validateIsoDate(value, field) {
    if (!value) return '';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
        throw _validationError(`${field} must be in YYYY-MM-DD format`, field);
    }
    const [y, m, d] = value.split('-').map(Number);
    const dt = new Date(Date.UTC(y, m - 1, d));
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() + 1 !== m || dt.getUTCDate() !== d) {
        throw _validationError(`${field} is not a valid calendar date`, field);
    }
    return value.replace(/-/g, '');
}

function _validateTime(value, field) {
    if (!value) return '';
    if (!/^\d{2}:\d{2}:\d{2}$/.test(value)) {
        throw _validationError(`${field} must be in HH:MM:SS format`, field);
    }
    const [hh, mm, ss] = value.split(':').map(Number);
    if (hh > 23 || mm > 59 || ss > 59) {
        throw _validationError(`${field} is not a valid time (00:00:00 - 23:59:59)`, field);
    }
    return value.replace(/:/g, '');
}

/**
 * Validates PM notification creation payload against verified SAP PM rules, DDIC field limits,
 * and optional configurable mandatory fields (`PM_NOTIF_REQUIRED_FIELDS` or `options.requiredFields`).
 * Scope: PM only (rejects CS or unknown notification types).
 * Does NOT assume both equipment and functionalLocation must be supplied.
 *
 * @param {object} input
 * @param {object} [options]
 * @param {string[]} [options.requiredFields]
 * @returns {object} normalized input
 */
function validateCreateNotification(input, options = {}) {
    if (!input || typeof input !== 'object') {
        throw _validationError('Request payload is required', 'payload');
    }

    const notificationType = _cleanStr(input.notificationType).toUpperCase();
    if (!notificationType) {
        throw _validationError('notificationType is required', 'notificationType');
    }
    if (!Object.prototype.hasOwnProperty.call(PM_NOTIFICATION_TYPES, notificationType)) {
        throw _validationError(
            `Unsupported PM notificationType '${notificationType}'. Allowed PM types: ${Object.keys(PM_NOTIFICATION_TYPES).join(', ')}`,
            'notificationType'
        );
    }

    const description = _cleanStr(input.description);
    if (!description) {
        throw _validationError('description is required', 'description');
    }
    if (description.length > DDIC_LIMITS.SHORT_TEXT) {
        throw _validationError(
            `description exceeds SAP SHORT_TEXT limit of ${DDIC_LIMITS.SHORT_TEXT} characters`,
            'description'
        );
    }

    const equipment = _cleanStr(input.equipment).toUpperCase();
    if (equipment.length > DDIC_LIMITS.EQUIPMENT) {
        throw _validationError(`equipment exceeds ${DDIC_LIMITS.EQUIPMENT} characters`, 'equipment');
    }

    const functionalLocation = _cleanStr(input.functionalLocation).toUpperCase();
    if (functionalLocation.length > DDIC_LIMITS.FUNCT_LOC) {
        throw _validationError(`functionalLocation exceeds ${DDIC_LIMITS.FUNCT_LOC} characters`, 'functionalLocation');
    }

    const priority = _cleanStr(input.priority);
    if (priority && !Object.prototype.hasOwnProperty.call(PM_PRIORITIES, priority)) {
        throw _validationError(
            `Invalid priority '${priority}'. Allowed PM priorities: ${Object.keys(PM_PRIORITIES).join(', ')}`,
            'priority'
        );
    }

    const plant = _cleanStr(input.plant).toUpperCase();
    const planningPlant = _cleanStr(input.planningPlant).toUpperCase() || plant;
    const maintenancePlant = _cleanStr(input.maintenancePlant).toUpperCase() || plant;
    if (!planningPlant && !maintenancePlant) {
        throw _validationError('plant (planningPlant / maintenancePlant) is required', 'plant');
    }
    if (planningPlant.length > DDIC_LIMITS.PLANPLANT) {
        throw _validationError(`planningPlant exceeds ${DDIC_LIMITS.PLANPLANT} characters`, 'planningPlant');
    }
    if (maintenancePlant.length > DDIC_LIMITS.MAINTPLANT) {
        throw _validationError(`maintenancePlant exceeds ${DDIC_LIMITS.MAINTPLANT} characters`, 'maintenancePlant');
    }
    if (!equipment && !functionalLocation) {
        throw _validationError('Either equipment or functionalLocation is required', 'equipment');
    }

    const plannerGroup = _cleanStr(input.plannerGroup).toUpperCase();
    if (plannerGroup.length > DDIC_LIMITS.PLANGROUP) {
        throw _validationError(`plannerGroup exceeds ${DDIC_LIMITS.PLANGROUP} characters`, 'plannerGroup');
    }

    const workCenter = _cleanStr(input.workCenter).toUpperCase();
    if (workCenter.length > DDIC_LIMITS.PM_WKCTR) {
        throw _validationError(`workCenter exceeds ${DDIC_LIMITS.PM_WKCTR} characters`, 'workCenter');
    }

    const reportedBy = _cleanStr(input.reportedBy).toUpperCase();
    if (reportedBy.length > DDIC_LIMITS.REPORTEDBY) {
        throw _validationError(`reportedBy exceeds ${DDIC_LIMITS.REPORTEDBY} characters`, 'reportedBy');
    }

    const orderId = _cleanStr(input.orderId).toUpperCase();
    if (orderId.length > DDIC_LIMITS.ORDERID) {
        throw _validationError(`orderId exceeds ${DDIC_LIMITS.ORDERID} characters`, 'orderId');
    }

    const externalNumber = _cleanStr(input.externalNumber).toUpperCase();
    if (externalNumber.length > DDIC_LIMITS.EXTERNAL_NUMBER) {
        throw _validationError(`externalNumber exceeds ${DDIC_LIMITS.EXTERNAL_NUMBER} characters`, 'externalNumber');
    }

    const malfunctionStartDate = _validateIsoDate(_cleanStr(input.malfunctionStartDate), 'malfunctionStartDate');
    const malfunctionStartTime = _validateTime(_cleanStr(input.malfunctionStartTime), 'malfunctionStartTime');

    for (const tableKey of ['items', 'causes', 'activities', 'tasks', 'partners', 'keyRelationships']) {
        if (input[tableKey] !== undefined && !Array.isArray(input[tableKey])) {
            throw _validationError(`${tableKey} must be an array`, tableKey);
        }
    }

    const normalized = {
        requestKey: _cleanStr(input.requestKey),
        notificationType,
        description,
        equipment,
        functionalLocation,
        priority,
        plant,
        planningPlant,
        maintenancePlant,
        plannerGroup,
        workCenter,
        reportedBy,
        orderId,
        externalNumber,
        malfunctionStartDate,
        malfunctionStartTime,
        breakdown: Boolean(input.breakdownIndicator ?? input.breakdown),
        longText: input.longText === undefined || input.longText === null ? '' : String(input.longText),
        taskDetermination: Boolean(input.taskDetermination),
        dontCheckMandatoryPartner: Boolean(input.dontCheckMandatoryPartner),
        sender: _cleanStr(input.sender),
        items: input.items || [],
        causes: input.causes || [],
        activities: input.activities || [],
        tasks: input.tasks || [],
        partners: input.partners || [],
        keyRelationships: input.keyRelationships || []
    };

    const configuredRequired = Array.isArray(options.requiredFields)
        ? options.requiredFields
        : String(process.env.PM_NOTIF_REQUIRED_FIELDS || '')
            .split(',')
            .map((f) => f.trim())
            .filter(Boolean);

    for (const reqField of configuredRequired) {
        if (!normalized[reqField]) {
            throw _validationError(`${reqField} is required by configured PM notification policy`, reqField);
        }
    }

    return normalized;
}

module.exports = {
    validateCreateNotification
};
