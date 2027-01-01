'use strict';

/**
 * Policy invariant validator for roles, rights, principals, and organizational scopes.
 */

const { KNOWN_ROLES } = require('../appUsers');
const { ALL } = require('../roleScope');

const READ_ONLY_ROLES = new Set(['Viewer', 'MaintenanceViewer', 'SapLogsReader', 'SecurityAuditor', 'authenticated-user', 'any']);
const CATALOGUE_EXTRA_ROLES = new Set(['BusinessAdmin']);

const MODULE_WRITE_ROLES = Object.freeze({
  mm: Object.freeze(['PurchasingManager', 'Admin']),
  sd: Object.freeze(['SalesRepresentative', 'SalesRepresentativeNoBilling', 'SalesManager', 'Admin']),
  le: Object.freeze(['SalesRepresentative', 'SalesRepresentativeNoBilling', 'SalesManager', 'WarehouseClerk', 'WarehouseManager', 'Admin']),
  wm: Object.freeze(['WarehouseClerk', 'WarehouseManager', 'Admin']),
  pm: Object.freeze(['MaintenanceUser', 'MaintenanceApprover', 'Admin'])
});

const PLANT_PATTERN = /^[A-Z0-9*]{1,4}$/;
const WAREHOUSE_PATTERN = /^[A-Z0-9*]{1,3}$/;
const EXTENDED_SCOPE_PATTERN = /^[A-Z0-9_*./-]{1,20}$/;

const SUPPORTED_SCOPE_DIMENSIONS = Object.freeze([
  'PLANT',
  'WAREHOUSE',
  'COMPANY_CODE',
  'PURCH_ORG',
  'PURCH_GROUP',
  'SALES_ORG',
  'DIST_CHANNEL',
  'DIVISION',
  'SHIPPING_POINT',
  'MAINT_PLANT',
  'WORK_PLANT',
  'PM_NOTIF_TYPE'
]);

const ASSIGNMENT_SOURCES = Object.freeze({
  SAP_SYNC: 'SAP_SYNC',
  MANUAL: 'MANUAL'
});

const ASSIGNMENT_STATUSES = Object.freeze({
  ACTIVE: 'ACTIVE',
  REVOKED: 'REVOKED',
  EXPIRED: 'EXPIRED'
});

const SAP_SYSTEM_ID_PATTERN = /^[A-Z0-9_]{2,20}$/;
const SAP_CLIENT_PATTERN = /^[0-9]{3}$/;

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
    if (val !== ALL && !PLANT_PATTERN.test(val) && !EXTENDED_SCOPE_PATTERN.test(val)) {
      return { valid: false, error: `Invalid PLANT scope code '${code}'` };
    }
    if (val !== ALL && val.length > 4 && !val.includes('..')) {
      return { valid: false, error: `Invalid PLANT scope code '${code}'` };
    }
    return { valid: true, value: { dimension: dim, code: val } };
  }

  if (dim === 'WAREHOUSE') {
    if (val !== ALL && !WAREHOUSE_PATTERN.test(val) && !val.includes('..')) {
      return { valid: false, error: `Invalid WAREHOUSE scope code '${code}'` };
    }
    if (val !== ALL && val.includes('..') && !EXTENDED_SCOPE_PATTERN.test(val)) {
      return { valid: false, error: `Invalid WAREHOUSE scope code '${code}'` };
    }
    return { valid: true, value: { dimension: dim, code: val } };
  }

  if (SUPPORTED_SCOPE_DIMENSIONS.includes(dim)) {
    if (val !== ALL && !EXTENDED_SCOPE_PATTERN.test(val)) {
      return { valid: false, error: `Invalid ${dim} scope code '${code}'` };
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

  if (rightCode === 'AuthorizationService.delegateWrite' && roleCheck.value !== 'SecurityAdmin' && roleCheck.value !== 'BusinessAdmin') {
    return {
      valid: false,
      error: `Role '${roleCheck.value}' cannot hold execute right '${rightCode}'; only SecurityAdmin or BusinessAdmin may manage delegated assignments`
    };
  }

  if (rightCode === 'AuthorizationService' && !['SecurityAdmin', 'SecurityAuditor', 'BusinessAdmin'].includes(roleCheck.value)) {
    return {
      valid: false,
      error: `Role '${roleCheck.value}' cannot hold governance right '${rightCode}'; SecurityAdmin, SecurityAuditor, or BusinessAdmin role is required`
    };
  }

  if (roleCheck.value === 'BusinessAdmin' && !['AuthorizationService', 'AuthorizationService.delegateWrite'].includes(rightCode)) {
    return {
      valid: false,
      error: `Delegated role 'BusinessAdmin' cannot hold right '${rightCode}'; only AuthorizationService read and AuthorizationService.delegateWrite are permitted`
    };
  }

  return { valid: true };
}

function _parseOptionalTimestamp(raw, fieldName) {
  if (raw === undefined || raw === null || raw === '') return { valid: true, value: null };
  const date = raw instanceof Date ? raw : new Date(String(raw).trim());
  const ms = date.getTime();
  if (!Number.isFinite(ms)) {
    return { valid: false, error: `Invalid ${fieldName} timestamp '${raw}'` };
  }
  return { valid: true, value: date.toISOString(), ms };
}

/**
 * Validates hybrid assignment provenance, SAP system/client identity, status, and validity window.
 * Enforces that SAP_SYNC rows always carry verified SAP SID + 3-digit client identity and that
 * MANUAL rows never spoof SAP_SYNC origin without SAP_SYNC source.
 */
function validateHybridMetadata(input = {}, { requireSourceExplicit = false } = {}) {
  const rawSource = typeof input.source === 'string' && input.source.trim()
    ? input.source.trim().toUpperCase()
    : (requireSourceExplicit ? '' : ASSIGNMENT_SOURCES.MANUAL);

  if (rawSource !== ASSIGNMENT_SOURCES.SAP_SYNC && rawSource !== ASSIGNMENT_SOURCES.MANUAL) {
    return {
      valid: false,
      error: `Invalid assignment source '${input.source}'; expected SAP_SYNC or MANUAL`
    };
  }

  const sapSystemId = typeof input.sapSystemId === 'string' ? input.sapSystemId.trim().toUpperCase() : '';
  const sapClient = typeof input.sapClient === 'string' ? input.sapClient.trim() : '';

  if (rawSource === ASSIGNMENT_SOURCES.SAP_SYNC) {
    if (!SAP_SYSTEM_ID_PATTERN.test(sapSystemId)) {
      return { valid: false, error: 'sapSystemId (e.g. DS4) is required for SAP_SYNC assignments' };
    }
    if (!SAP_CLIENT_PATTERN.test(sapClient)) {
      return { valid: false, error: '3-digit sapClient (e.g. 220) is required for SAP_SYNC assignments' };
    }
  } else if (sapSystemId || sapClient) {
    return {
      valid: false,
      error: 'sapSystemId and sapClient may only be supplied when source is SAP_SYNC'
    };
  }

  const status = typeof input.status === 'string' && input.status.trim()
    ? input.status.trim().toUpperCase()
    : ASSIGNMENT_STATUSES.ACTIVE;
  if (!Object.values(ASSIGNMENT_STATUSES).includes(status)) {
    return {
      valid: false,
      error: `Invalid assignment status '${input.status}'; expected ACTIVE, REVOKED, or EXPIRED`
    };
  }

  const fromCheck = _parseOptionalTimestamp(input.validFrom, 'validFrom');
  if (!fromCheck.valid) return fromCheck;
  const toCheck = _parseOptionalTimestamp(input.validTo, 'validTo');
  if (!toCheck.valid) return toCheck;

  if (fromCheck.ms !== undefined && toCheck.ms !== undefined && toCheck.ms < fromCheck.ms) {
    return { valid: false, error: 'validTo cannot be earlier than validFrom' };
  }

  const externalRoleName = typeof input.externalRoleName === 'string'
    ? input.externalRoleName.trim().slice(0, 80)
    : '';
  if (rawSource === ASSIGNMENT_SOURCES.MANUAL && externalRoleName) {
    return { valid: false, error: 'externalRoleName may only be supplied when source is SAP_SYNC' };
  }

  const reason = typeof input.reason === 'string' ? input.reason.trim().slice(0, 255) : '';

  return {
    valid: true,
    value: {
      source: rawSource,
      sapSystemId,
      sapClient,
      status,
      validFrom: fromCheck.value,
      validTo: toCheck.value,
      externalRoleName,
      reason
    }
  };
}

/**
 * Checks whether a role assignment or scope record is currently effective (ACTIVE status and within
 * validFrom / validTo boundaries). Rejects REVOKED, EXPIRED, not-yet-valid, and expired entries.
 */
function isAssignmentEffective(record, now = new Date()) {
  if (!record || typeof record !== 'object') return false;
  if (record.status !== undefined && record.status !== null) {
    if (String(record.status).trim().toUpperCase() !== ASSIGNMENT_STATUSES.ACTIVE) {
      return false;
    }
  }
  const nowMs = now instanceof Date ? now.getTime() : new Date(now).getTime();
  if (record.validFrom) {
    const fromMs = Date.parse(record.validFrom);
    if (!Number.isFinite(fromMs) || nowMs < fromMs) return false;
  }
  if (record.validTo) {
    const toMs = Date.parse(record.validTo);
    if (!Number.isFinite(toMs) || nowMs > toMs) return false;
  }
  return true;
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
    if (scope.source !== undefined || scope.status !== undefined || scope.sapSystemId !== undefined || scope.sapClient !== undefined || scope.validFrom !== undefined || scope.validTo !== undefined) {
      const metaCheck = validateHybridMetadata(scope);
      if (!metaCheck.valid) errors.push(metaCheck.error);
    }
  }

  for (const assignment of snapshot.userRoles || []) {
    const principalCheck = validatePrincipalId(assignment.principalId);
    if (!principalCheck.valid) errors.push(principalCheck.error);
    const roleCheck = validateRoleCode(assignment.roleCode, allowedRoles);
    if (!roleCheck.valid) errors.push(roleCheck.error);
    if (assignment.source !== undefined || assignment.status !== undefined || assignment.sapSystemId !== undefined || assignment.sapClient !== undefined || assignment.validFrom !== undefined || assignment.validTo !== undefined || assignment.externalRoleName !== undefined) {
      const metaCheck = validateHybridMetadata(assignment);
      if (!metaCheck.valid) errors.push(metaCheck.error);
    }
  }

  return { valid: errors.length === 0, errors };
}

module.exports = {
  READ_ONLY_ROLES,
  CATALOGUE_EXTRA_ROLES,
  MODULE_WRITE_ROLES,
  ASSIGNMENT_SOURCES,
  ASSIGNMENT_STATUSES,
  validateRoleCode,
  validatePrincipalId,
  validateScopeEntry,
  validateHybridMetadata,
  isAssignmentEffective,
  validateRoleRightAssignment,
  validatePolicySnapshot
};
