'use strict';

/**
 * Which PM notification types the request user may create, from the SAP authorization check run at sign-in
 * (MaintenanceNotificationAdapter.getAuthorizedNotificationTypes, stored with the SAP session and carried as the user
 * attributes PmNotificationTypes / PmNotificationTypesCheck by srv/auth/sessionCookie.js).
 *
 * - Admin: no restriction.
 * - No sign-in check (for example an XSUAA user): caller must be checked against SAP before use.
 * - Check failed at sign-in: no type (fail closed).
 *
 * @param {object} user - cds.User
 * @returns {null|{status: 'OK'|'NONE_ALLOWED'|'CHECK_FAILED'|'CHECK_REQUIRED', types: string[]}} null = Admin
 */
function notificationTypeScope(user) {
    if (!user || (typeof user.is === 'function' && user.is('Admin'))) return null;
    const attr = user.attr || {};
    const check = attr.PmNotificationTypesCheck;
    if (check !== 'OK' && check !== 'FAILED') return { status: 'CHECK_REQUIRED', types: [] };
    if (check === 'FAILED') return { status: 'CHECK_FAILED', types: [] };
    const types = [...new Set([].concat(attr.PmNotificationTypes || []).map((t) => String(t).trim().toUpperCase()).filter(Boolean))];
    return { status: types.length ? 'OK' : 'NONE_ALLOWED', types };
}

/** True when the scope allows the type (or there is no restriction). */
function allowsType(scope, type) {
    return !scope || scope.types.includes(String(type || '').trim().toUpperCase());
}

module.exports = { notificationTypeScope, allowsType };
