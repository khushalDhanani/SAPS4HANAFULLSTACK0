'use strict';

const { plantScope, isPlantAllowed } = require('../../auth/scope');
const { getDbScope, getDbDimensionScope, hasDbDimension } = require('../../auth/dbScopeContext');
const { rowInWriteScope } = require('../../auth/authorization/capEnforcer');

/**
 * Which plants a user may use on a maintenance order. SAP limits the planning plant (WORK_PLANT) and the maintenance
 * plant (MAINT_PLANT) separately, and many maintenance users hold no general PLANT value. With both recorded in the
 * database they decide; a PLANT value the same role holds still limits further. Without both, PLANT alone decides.
 */
function rulesFor(user) {
    const byDimension = hasDbDimension(user, 'MAINT_PLANT') && hasDbDimension(user, 'WORK_PLANT');
    const byPlant = !byDimension || hasDbDimension(user, 'PLANT') || Array.isArray(getDbScope(user)?.plants);
    return { byDimension, byPlant };
}

/** True when no order can be outside the user's plants, so nothing has to be read from SAP. */
function isUnrestricted(user) {
    const { byDimension, byPlant } = rulesFor(user);
    if (typeof user?.is === 'function' && user.is('Admin')) return true;
    if (byPlant && plantScope(user) !== null) return false;
    return !byDimension || (getDbDimensionScope(user, 'MAINT_PLANT') === null && getDbDimensionScope(user, 'WORK_PLANT') === null);
}

/**
 * @param {object} user
 * @param {string} planningPlant
 * @param {string} maintenancePlant
 * @returns {string|undefined} the first plant outside the user's plants ('(none)' when it is missing), else undefined
 */
function findPlantOutside(user, planningPlant, maintenancePlant) {
    const { byDimension, byPlant } = rulesFor(user);
    if (byDimension) {
        for (const [field, plant] of [['maintenancePlanningPlant', planningPlant], ['maintenancePlant', maintenancePlant]]) {
            const row = { [field]: String(plant || '').trim().toUpperCase() };
            if (!rowInWriteScope({ srv: { name: 'MaintenanceOrderService' }, req: { user }, row })) return row[field] || '(none)';
        }
    }
    if (!byPlant) return undefined;
    const allowed = plantScope(user);
    return [planningPlant, maintenancePlant].filter(Boolean).find((plant) => !isPlantAllowed(plant, allowed));
}

/** Before a change or a drawing read: the order's own plants, read from SAP, decide. Unreadable plants refuse (503). */
async function assertOrderInScope(user, readOrder, maintenanceOrder) {
    if (isUnrestricted(user)) return;
    const refuse = (status, message) => Object.assign(new Error(message), { status, statusCode: status, $sanitize: false });
    const unreadable = `The plant of maintenance order ${maintenanceOrder} could not be read from SAP; nothing was posted (NOT posted). Try again.`;
    let order;
    try {
        order = await readOrder();
    } catch (err) {
        if (err.status >= 400 && err.status < 500) throw err;
        throw refuse(503, unreadable);
    }
    if (!order?.maintenancePlanningPlant && !order?.maintenancePlant) throw refuse(503, unreadable);
    const outside = findPlantOutside(user, order.maintenancePlanningPlant, order.maintenancePlant);
    if (outside) throw refuse(403, `Plant ${outside} is outside the authenticated user's plant scope`);
}

module.exports = { isUnrestricted, findPlantOutside, assertOrderInScope };
