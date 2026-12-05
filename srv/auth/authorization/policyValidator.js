'use strict';

/**
 * Policy invariant validator for roles, rights, principals, and organizational scopes.
 */

const { KNOWN_ROLES } = require('../appUsers');
const { ALL } = require('../roleScope');

const READ_ONLY_ROLES = new Set(['Viewer', 'SapLogsReader', 'SecurityAuditor', 'authenticated-user', 'any']);
const CATALOGUE_EXTRA_ROLES = new Set(['BusinessAdmin']);

const MODULE_WRITE_ROLES = Object.freeze({
  mm: Object.freeze(['PurchasingManager', 'Admin']),
  sd: Object.freeze(['SalesRepresentative', 'SalesRepresentativeNoBilling', 'SalesManager', 'Admin']),
  le: Object.freeze(['SalesRepresentative', 'SalesRepresentativeNoBilling', 'SalesManager', 'WarehouseClerk', 'WarehouseManager', 'Admin']),
  wm: Object.freeze(['WarehouseClerk', 'WarehouseManager', 'Admin']),
  pm: Object.freeze(['MaintenanceUser', 'Admin'])
});

const PLANT_PATTERN = /^[A-Z0-9]{1,4}$/;
const WAREHOUSE_PATTERN = /^[A-Z0-9]{1,3}$/;

function validateRoleCode(code, allowedRoles = [...KNOWN_ROLES, ...CATALOGUE_EXTRA_ROLES]) {
  const clean = typeof code === 'string' ? code.trim() : '';
  if (!clean) return { valid: false, error: 'Role code is required' };
  if (!allowedRoles.includes(clean)) {
    return { valid: false, error: `Unknown role code '${clean}'` };
  }
  return { valid: true, value: clean };
}

function validatePrincipalId(principalId) {
  if (typeof principalId !== 'string') return { valid: false, error: 'principalId must be a string' };
  const clean = principalId.trim();
  if (!clean) return { valid: false, error: 'principalId must not be empty' };
  if (clean.length > 255) return { valid: false, error: 'principalId exceeds 255 characters' };
  if (clean === ALL || clean.toLowerCase() === 'anonymous') {
    return { valid: false, error: `principalId '${clean}' is forbidden` };
  }
  return { valid: true, value: clean };
}

function validateScopeEntry({ dimension, code } = {}) {
  const dim = typeof dimension === 'string' ? dimension.trim().toUpperCase() : '';
  const val = typeof code === 'string' ? code.trim().toUpperCase() : '';
  if (!val) return { valid: false, error: `Scope code is required for dimension '${dim}'` };

  if (dim === 'PLANT') {
    if (val !== ALL && !PLANT_PATTERN.test(val)) {
      return { valid: false, error: `Invalid PLANT scope code '${code}'` };
    }
    return { valid: true, value: { dimension: dim, code: val } };
  }

  if (dim === 'WAREHOUSE') {
    if (val !== ALL && !WAREHOUSE_PATTERN.test(val)) {
      return { valid: false, error: `Invalid WAREHOUSE scope code '${code}'` };
    }
    return { valid: true, value: { dimension: dim, code: val } };
  }

  return { valid: false, error: `Unsupported scope dimension '${dimension}'` };
}

function validateRoleRightAssignment({ roleCode, rightCode, operation, moduleCode, allowedRoles } = {}) {
  const roleCheck = validateRoleCode(roleCode, allowedRoles);
  if (!roleCheck.valid) return roleCheck;

  const op = String(operation || '').trim().toLowerCase();
  if (op !== 'read' && op !== 'execute') {
    return { valid: false, error: `Invalid right operation '${operation}'` };
  }

  if (op === 'execute' && READ_ONLY_ROLES.has(roleCheck.value)) {
    return { valid: false, error: `Read-only role '${roleCheck.value}' cannot hold execute right '${rightCode}'` };
  }

  if (op === 'execute' && moduleCode && MODULE_WRITE_ROLES[moduleCode]) {
    if (!MODULE_WRITE_ROLES[moduleCode].includes(roleCheck.value)) {
      return {
        valid: false,
        error: `Role '${roleCheck.value}' cannot hold execute right '${rightCode}' in module '${moduleCode}'`
      };
    }
  }

  if (rightCode === 'AuthorizationService.write' && roleCheck.value !== 'SecurityAdmin') {
    return {
      valid: false,
      error: `Role '${roleCheck.value}' cannot hold execute right '${rightCode}'; only SecurityAdmin may administer authorization`
    };
  }

  if (rightCode === 'AuthorizationService' && roleCheck.value === 'Admin') {
    return {
      valid: false,
      error: `Role 'Admin' cannot hold governance right '${rightCode}'; SecurityAdmin or SecurityAuditor role is required`
    };
  }

  return { valid: true };
}

/**
 * Validates a complete authorization policy snapshot and returns structured errors.
 *
 * @param {object} snapshot
 * @returns {{ valid: boolean, errors: string[] }}
 */
function validatePolicySnapshot(snapshot = {}) {
  const errors = [];
  const rightsByCode = new Map();
  const allowedRoles = Array.isArray(snapshot.roles) && snapshot.roles.length
    ? snapshot.roles.map((r) => (typeof r === 'string' ? r : r && r.code)).filter(Boolean)
    : undefined;

  for (const right of snapshot.rights || []) {
    if (!right || !right.code) {
      errors.push('Right entry is missing code');
      continue;
    }
    rightsByCode.set(right.code, right);
  }

  for (const link of snapshot.roleRights || []) {
    const right = rightsByCode.get(link.rightCode) || {};
    const check = validateRoleRightAssignment({
      roleCode: link.roleCode,
      rightCode: link.rightCode,
      operation: link.operation || right.operation,
      moduleCode: link.moduleCode || right.moduleCode,
      allowedRoles
    });
    if (!check.valid) errors.push(check.error);
  }

  for (const scope of snapshot.roleScopes || []) {
    const roleCheck = validateRoleCode(scope.roleCode, allowedRoles);
    if (!roleCheck.valid) errors.push(roleCheck.error);
    const scopeCheck = validateScopeEntry({ dimension: scope.dimension, code: scope.code });
    if (!scopeCheck.valid) errors.push(scopeCheck.error);
  }

  for (const assignment of snapshot.userRoles || []) {
    const principalCheck = validatePrincipalId(assignment.principalId);
    if (!principalCheck.valid) errors.push(principalCheck.error);
    const roleCheck = validateRoleCode(assignment.roleCode, allowedRoles);
    if (!roleCheck.valid) errors.push(roleCheck.error);
  }

  return { valid: errors.length === 0, errors };
}

module.exports = {
  READ_ONLY_ROLES,
  CATALOGUE_EXTRA_ROLES,
  MODULE_WRITE_ROLES,
  validateRoleCode,
  validatePrincipalId,
  validateScopeEntry,
  validateRoleRightAssignment,
  validatePolicySnapshot
};
