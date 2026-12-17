'use strict';

/**
 * Scope resolution helper for authorization evaluation.
 *
 * Delegates runtime plant/warehouse checks strictly to srv/auth/scope.js and srv/auth/roleScope.js
 * so no second file reads user plant/warehouse attributes directly (enforced by scopeOneHelper.test.js).
 */

const { plantScope, warehouseScope, plantContext } = require('../scope');
const { ALL, isUnrestricted } = require('../roleScope');
const { isAssignmentEffective, ASSIGNMENT_SOURCES, ASSIGNMENT_STATUSES } = require('./policyValidator');

const DIMENSIONS = Object.freeze({
  PLANT: 'PLANT',
  WAREHOUSE: 'WAREHOUSE',
  COMPANY_CODE: 'COMPANY_CODE',
  PURCH_ORG: 'PURCH_ORG',
  PURCH_GROUP: 'PURCH_GROUP',
  SALES_ORG: 'SALES_ORG',
  DIST_CHANNEL: 'DIST_CHANNEL',
  DIVISION: 'DIVISION',
  SHIPPING_POINT: 'SHIPPING_POINT',
  MAINT_PLANT: 'MAINT_PLANT',
  WORK_PLANT: 'WORK_PLANT',
  PM_NOTIF_TYPE: 'PM_NOTIF_TYPE'
});

const ALL_DIMENSIONS = Object.freeze(Object.values(DIMENSIONS));

function _collapseCodes(codes) {
  const set = new Set();
  for (const raw of codes || []) {
    const code = String(raw || '').trim().toUpperCase();
    if (code) set.add(code);
  }
  if (set.has(ALL)) return [ALL];
  return [...set].sort();
}

function _codeMatchesPattern(value, pattern) {
  const val = String(value || '').trim().toUpperCase();
  const pat = String(pattern || '').trim().toUpperCase();
  if (!val || !pat) return false;
  if (pat === ALL) return true;
  if (pat.includes('..')) {
    const [low, high] = pat.split('..');
    return Boolean(low && high && val >= low && val <= high);
  }
  if (pat.includes('*')) {
    const escaped = pat.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    return new RegExp(`^${escaped}$`).test(val);
  }
  return val === pat;
}

function _intersectCodeLists(upperCodes, lowerCodes) {
  const upper = _collapseCodes(upperCodes);
  const lower = _collapseCodes(lowerCodes);
  if (upper.includes(ALL)) return lower;
  if (lower.includes(ALL)) return upper;
  const out = [];
  for (const l of lower) {
    if (upper.some((u) => _codeMatchesPattern(l, u))) out.push(l);
  }
  for (const u of upper) {
    if (!out.includes(u) && lower.some((l) => _codeMatchesPattern(u, l))) out.push(u);
  }
  return [...new Set(out)].sort();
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
 * Resolves organizational scopes from database RoleScope and UserScope rows with strict invariants:
 *   1. F4 Per-Role Isolation: evaluates only RoleScope and role-bound UserScope rows for `matchedRoles`
 *      (when supplied), so `*` on one module role never widens another module role.
 *   2. <= SAP Clamping: manual active UserScope rows are intersected against SAP_SYNC / RoleScope ceilings
 *      and can only restrict access, never exceed SAP-derived bounds.
 *   3. Fail-Closed Revocation: manually revoked codes are excluded, and revoking the last active scope
 *      records `explicitlyRevoked: true` with `codes: []` (never falling back to unrestricted).
 */
async function resolveDbScope({ roles = [], matchedRoles = null, principalId = null, readRoleScopes, readUserScopes } = {}) {
  const evalRoles = Array.isArray(matchedRoles) && matchedRoles.length > 0 ? matchedRoles : roles;
  if (evalRoles.includes('Admin') || (roles.includes('Admin') && (!matchedRoles || matchedRoles.length === 0))) {
    return {
      plants: [ALL],
      plantsUnrestricted: true,
      warehouses: [ALL],
      warehousesUnrestricted: true,
      dimensions: {},
      source: 'database'
    };
  }

  const [roleRowsRaw, userRowsRaw] = await Promise.all([
    evalRoles.length > 0 && typeof readRoleScopes === 'function' ? readRoleScopes(evalRoles) : [],
    principalId && typeof readUserScopes === 'function' ? readUserScopes(principalId) : []
  ]);

  const now = new Date();
  const roleByDim = new Map();
  for (const row of roleRowsRaw || []) {
    if (!row || !isAssignmentEffective(row, now)) continue;
    const roleCode = String(row.role_code || '').trim();
    if (roleCode && !evalRoles.includes(roleCode)) continue;
    const dim = String(row.dimension || '').trim().toUpperCase();
    const code = String(row.code || '').trim().toUpperCase();
    if (!dim || !code || !ALL_DIMENSIONS.includes(dim)) continue;
    if (!roleByDim.has(dim)) roleByDim.set(dim, []);
    roleByDim.get(dim).push(code);
  }

  const sapByDim = new Map();
  const manualActiveByDim = new Map();
  const manualRevokedByDim = new Map();

  for (const row of userRowsRaw || []) {
    if (!row || !row.dimension || !row.code) continue;
    const dim = String(row.dimension || '').trim().toUpperCase();
    const code = String(row.code || '').trim().toUpperCase();
    if (!ALL_DIMENSIONS.includes(dim) || !code) continue;
    const rowRole = String(row.role_code || '').trim();
    if (rowRole && !evalRoles.includes(rowRole)) continue;

    const statusUpper = String(row.status || ASSIGNMENT_STATUSES.ACTIVE).toUpperCase();
    const sourceUpper = String(row.source || ASSIGNMENT_SOURCES.MANUAL).toUpperCase();
    const isManualRevoke =
      statusUpper === ASSIGNMENT_STATUSES.REVOKED &&
      (sourceUpper === ASSIGNMENT_SOURCES.MANUAL || (Boolean(row.revokedBy) && row.revokedBy !== ASSIGNMENT_SOURCES.SAP_SYNC));

    if (isManualRevoke) {
      if (!manualRevokedByDim.has(dim)) manualRevokedByDim.set(dim, new Set());
      manualRevokedByDim.get(dim).add(code);
      continue;
    }

    if (!isAssignmentEffective(row, now)) continue;
    if (sourceUpper === ASSIGNMENT_SOURCES.SAP_SYNC) {
      if (!sapByDim.has(dim)) sapByDim.set(dim, []);
      sapByDim.get(dim).push(code);
    } else {
      if (!manualActiveByDim.has(dim)) manualActiveByDim.set(dim, []);
      manualActiveByDim.get(dim).push(code);
    }
  }

  const dimensionResults = {};
  for (const dim of ALL_DIMENSIONS) {
    const sapCodes = sapByDim.get(dim) || [];
    const roleCodes = roleByDim.get(dim) || [];
    const manualCodes = manualActiveByDim.get(dim) || [];
    const revokedSet = manualRevokedByDim.get(dim) || new Set();

    const ceiling = sapCodes.length > 0 ? sapCodes : (roleCodes.length > 0 ? roleCodes : null);
    let finalCodes = null;
    let explicitlyRevoked = false;

    if (ceiling) {
      let base = ceiling;
      if (manualCodes.length > 0) {
        base = _intersectCodeLists(ceiling, manualCodes);
      }
      finalCodes = _collapseCodes(base).filter((c) => !revokedSet.has(c));
      if (finalCodes.length === 0 && revokedSet.size > 0) explicitlyRevoked = true;
    } else if (manualCodes.length > 0) {
      finalCodes = _collapseCodes(manualCodes).filter((c) => !revokedSet.has(c));
      if (finalCodes.length === 0 && revokedSet.size > 0) explicitlyRevoked = true;
    } else if (revokedSet.size > 0) {
      finalCodes = [];
      explicitlyRevoked = true;
    }

    if (finalCodes !== null) {
      dimensionResults[dim] = {
        codes: finalCodes,
        unrestricted: !explicitlyRevoked && isUnrestricted(finalCodes),
        explicitlyRevoked
      };
    }
  }

  const plantDim = dimensionResults[DIMENSIONS.PLANT];
  const whDim = dimensionResults[DIMENSIONS.WAREHOUSE];

  return {
    plants: plantDim ? plantDim.codes : [],
    plantsUnrestricted: Boolean(plantDim && plantDim.unrestricted),
    warehouses: whDim ? whDim.codes : [],
    warehousesUnrestricted: Boolean(whDim && whDim.unrestricted),
    dimensions: dimensionResults,
    source: 'database'
  };
}

/**
 * Evaluates whether a resolved scope permits a requested dimension value (fail-closed).
 *
 * @param {{ plants?: string[], plantsUnrestricted?: boolean, warehouses?: string[], warehousesUnrestricted?: boolean, dimensions?: object }} resolvedScope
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

  if (!ALL_DIMENSIONS.includes(dim)) {
    return { allowed: false, reason: `UNKNOWN_SCOPE_DIMENSION:${dim}` };
  }

  if (dim === DIMENSIONS.PLANT) {
    if (resolvedScope?.plantsUnrestricted || isUnrestricted(resolvedScope?.plants)) {
      return { allowed: true, reason: 'UNRESTRICTED_PLANT' };
    }
    const allowed = Array.isArray(resolvedScope?.plants) &&
      resolvedScope.plants.some((pat) => _codeMatchesPattern(value, pat));
    return { allowed, reason: allowed ? 'PLANT_ALLOWED' : 'PLANT_OUT_OF_SCOPE' };
  }

  if (dim === DIMENSIONS.WAREHOUSE) {
    if (resolvedScope?.warehousesUnrestricted || isUnrestricted(resolvedScope?.warehouses)) {
      return { allowed: true, reason: 'UNRESTRICTED_WAREHOUSE' };
    }
    const allowed = Array.isArray(resolvedScope?.warehouses) &&
      resolvedScope.warehouses.some((pat) => _codeMatchesPattern(value, pat));
    return { allowed, reason: allowed ? 'WAREHOUSE_ALLOWED' : 'WAREHOUSE_OUT_OF_SCOPE' };
  }

  const dimEntry = resolvedScope?.dimensions && resolvedScope.dimensions[dim];
  if (!dimEntry) {
    // Allow when no Admin unrestricted vs explicit restriction: Admin is unrestricted via resolveDbScope
    if (resolvedScope?.plantsUnrestricted && resolvedScope?.warehousesUnrestricted && !dimEntry) {
      return { allowed: true, reason: `UNRESTRICTED_${dim}` };
    }
    return { allowed: false, reason: `${dim}_OUT_OF_SCOPE` };
  }
  if (dimEntry.unrestricted || isUnrestricted(dimEntry.codes)) {
    return { allowed: true, reason: `UNRESTRICTED_${dim}` };
  }
  const allowed = Array.isArray(dimEntry.codes) &&
    dimEntry.codes.some((pat) => _codeMatchesPattern(value, pat));
  return { allowed, reason: allowed ? `${dim}_ALLOWED` : `${dim}_OUT_OF_SCOPE` };
}

module.exports = {
  DIMENSIONS,
  ALL_DIMENSIONS,
  resolveRuntimeScope,
  resolveDbScope,
  evaluateScopeAccess,
  _codeMatchesPattern,
  _intersectCodeLists
};
