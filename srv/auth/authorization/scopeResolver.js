'use strict';

/**
 * Scope resolution helper for authorization evaluation.
 *
 * Delegates runtime plant/warehouse checks strictly to srv/auth/scope.js and srv/auth/roleScope.js
 * so no second file reads user plant/warehouse attributes directly (enforced by scopeOneHelper.test.js).
 */

const { plantScope, warehouseScope, plantContext } = require('../scope');
const { ALL, isUnrestricted } = require('../roleScope');
const { isAssignmentEffective } = require('./policyValidator');

const DIMENSIONS = Object.freeze({
  PLANT: 'PLANT',
  WAREHOUSE: 'WAREHOUSE'
});

function _collapseCodes(codes) {
  const set = new Set();
  for (const raw of codes || []) {
    const code = String(raw || '').trim().toUpperCase();
    if (code) set.add(code);
  }
  if (set.has(ALL)) return [ALL];
  return [...set].sort();
}

/**
 * Resolves the active runtime plant and warehouse scopes from a CAP request user via scope.js.
 *
 * @param {object} user
 * @returns {{ plants: string[], plantsUnrestricted: boolean, warehouses: string[], warehousesUnrestricted: boolean, source: 'runtime' }}
 */
function resolveRuntimeScope(user) {
  const effectivePlants = plantScope(user);
  const effectiveWarehouses = warehouseScope(user);
  const pCtx = plantContext(user);

  return {
    plants: effectivePlants === null ? [ALL] : effectivePlants,
    plantsUnrestricted: effectivePlants === null || pCtx.unrestricted,
    warehouses: effectiveWarehouses === null ? [ALL] : [...effectiveWarehouses].sort(),
    warehousesUnrestricted: effectiveWarehouses === null,
    source: 'runtime'
  };
}

/**
 * Resolves organizational scopes from database RoleScope and UserScope rows.
 * Admin role is treated as unrestricted across both dimensions unless disabled explicitly.
 *
 * @param {object} params
 * @param {string[]} [params.roles]
 * @param {string|null} [params.principalId]
 * @param {(roles: string[]) => Promise<Array<{ dimension: string, code: string }>>} [params.readRoleScopes]
 * @param {(principalId: string) => Promise<Array<{ dimension: string, code: string }>>} [params.readUserScopes]
 * @returns {Promise<{ plants: string[], plantsUnrestricted: boolean, warehouses: string[], warehousesUnrestricted: boolean, source: 'database' }>}
 */
async function resolveDbScope({ roles = [], principalId = null, readRoleScopes, readUserScopes } = {}) {
  if (roles.includes('Admin')) {
    return {
      plants: [ALL],
      plantsUnrestricted: true,
      warehouses: [ALL],
      warehousesUnrestricted: true,
      source: 'database'
    };
  }

  const rows = [];
  if (roles.length > 0 && typeof readRoleScopes === 'function') {
    rows.push(...((await readRoleScopes(roles)) || []));
  }
  if (principalId && typeof readUserScopes === 'function') {
    rows.push(...((await readUserScopes(principalId)) || []));
  }

  const plantRaw = [];
  const warehouseRaw = [];
  const now = new Date();
  for (const row of rows) {
    if (!isAssignmentEffective(row, now)) continue;
    const dim = String((row && row.dimension) || '').trim().toUpperCase();
    if (dim === DIMENSIONS.PLANT) plantRaw.push(row.code);
    if (dim === DIMENSIONS.WAREHOUSE) warehouseRaw.push(row.code);
  }

  const plants = _collapseCodes(plantRaw);
  const warehouses = _collapseCodes(warehouseRaw);

  return {
    plants,
    plantsUnrestricted: isUnrestricted(plants),
    warehouses,
    warehousesUnrestricted: isUnrestricted(warehouses),
    source: 'database'
  };
}

/**
 * Evaluates whether a resolved scope permits a requested dimension value (fail-closed).
 *
 * @param {{ plants?: string[], plantsUnrestricted?: boolean, warehouses?: string[], warehousesUnrestricted?: boolean }} resolvedScope
 * @param {{ dimension: string, value: string }} request
 * @returns {{ allowed: boolean, reason: string }}
 */
function evaluateScopeAccess(resolvedScope, request) {
  if (!request || typeof request !== 'object') {
    return { allowed: false, reason: 'INVALID_SCOPE_REQUEST' };
  }
  const dim = String(request.dimension || '').trim().toUpperCase();
  const value = String(request.value || '').trim().toUpperCase();
  if (!value) {
    return { allowed: false, reason: `MISSING_${dim || 'SCOPE'}_VALUE` };
  }

  if (dim === DIMENSIONS.PLANT) {
    if (resolvedScope?.plantsUnrestricted || isUnrestricted(resolvedScope?.plants)) {
      return { allowed: true, reason: 'UNRESTRICTED_PLANT' };
    }
    const allowed = Array.isArray(resolvedScope?.plants) && resolvedScope.plants.includes(value);
    return { allowed, reason: allowed ? 'PLANT_ALLOWED' : 'PLANT_OUT_OF_SCOPE' };
  }

  if (dim === DIMENSIONS.WAREHOUSE) {
    if (resolvedScope?.warehousesUnrestricted || isUnrestricted(resolvedScope?.warehouses)) {
      return { allowed: true, reason: 'UNRESTRICTED_WAREHOUSE' };
    }
    const allowed = Array.isArray(resolvedScope?.warehouses) && resolvedScope.warehouses.includes(value);
    return { allowed, reason: allowed ? 'WAREHOUSE_ALLOWED' : 'WAREHOUSE_OUT_OF_SCOPE' };
  }

  return { allowed: false, reason: `UNKNOWN_SCOPE_DIMENSION:${dim}` };
}

module.exports = {
  DIMENSIONS,
  resolveRuntimeScope,
  resolveDbScope,
  evaluateScopeAccess
};
