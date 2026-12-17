'use strict';

/**
 * Right & resource resolution against the frozen srv/auth/permissions.json source or injected DB
 * RoleRight / RightResource catalogues.
 */

const { loadPermissions } = require('../permissions');

const OPERATIONS = Object.freeze({
  READ: 'read',
  EXECUTE: 'execute'
});

/**
 * Normalizes HTTP/CAP operations into catalogue operations ('read' | 'execute').
 *
 * @param {string} [operation]
 * @returns {'read'|'execute'}
 */
function normalizeOperation(operation) {
  const raw = String(operation || OPERATIONS.READ).trim().toLowerCase();
  if (raw === 'read' || raw === 'get' || raw === 'head' || raw === 'query') {
    return OPERATIONS.READ;
  }
  return OPERATIONS.EXECUTE;
}

function _buildStaticIndex(permissionsData) {
  const data = permissionsData || loadPermissions();
  const actionMap = new Map();
  const delegatedMap = new Map();
  const roleRights = new Map();

  const addRoleRight = (role, right) => {
    if (!roleRights.has(role)) roleRights.set(role, new Set());
    roleRights.get(role).add(right);
  };

  for (const [service, entry] of Object.entries(data.services || {})) {
    for (const role of entry.read || []) {
      addRoleRight(role, service);
    }
    for (const role of entry.write || []) {
      addRoleRight(role, `${service}.write`);
    }
    if (entry.delegatedWrite && Array.isArray(entry.delegatedWrite.roles) && Array.isArray(entry.delegatedWrite.actions)) {
      const sortedDelegated = [...entry.delegatedWrite.roles].sort();
      for (const role of sortedDelegated) {
        addRoleRight(role, `${service}.delegateWrite`);
      }
      for (const act of entry.delegatedWrite.actions) {
        delegatedMap.set(`${service}.${act}`, {
          rightCode: `${service}.delegateWrite`,
          roles: sortedDelegated,
          module: entry.module
        });
      }
    }
  }

  for (const [actionCode, entry] of Object.entries(data.actions || {})) {
    const rolesWithAdmin = [...new Set([...(entry.roles || []), 'Admin'])].sort();
    for (const role of rolesWithAdmin) {
      addRoleRight(role, actionCode);
    }
    for (const backendTarget of entry.backend || []) {
      actionMap.set(backendTarget, { rightCode: actionCode, roles: rolesWithAdmin, module: entry.module });
    }
  }

  return { data, actionMap, delegatedMap, roleRights };
}

/**
 * Looks up the static permissions.json requirement for a resource and operation.
 *
 * @param {string} resource - e.g. 'PurchaseOrderService' or 'PurchaseOrderService.createPurchaseOrder'
 * @param {string} [operation='read']
 * @param {object} [permissionsData]
 * @returns {{ found: boolean, rightCode: string|null, requiredRoles: string[], operation: 'read'|'execute' }}
 */
function resolveStaticRequirement(resource, operation = OPERATIONS.READ, permissionsData) {
  const normalizedOp = normalizeOperation(operation);
  const { data, actionMap, delegatedMap } = _buildStaticIndex(permissionsData);
  const key = String(resource || '').trim();
  if (!key) {
    return { found: false, rightCode: null, requiredRoles: [], operation: normalizedOp };
  }

  if (normalizedOp === OPERATIONS.EXECUTE && actionMap.has(key)) {
    const action = actionMap.get(key);
    return {
      found: true,
      rightCode: action.rightCode,
      requiredRoles: action.roles,
      operation: normalizedOp
    };
  }

  if (normalizedOp === OPERATIONS.EXECUTE && delegatedMap.has(key)) {
    const delegated = delegatedMap.get(key);
    return {
      found: true,
      rightCode: delegated.rightCode,
      requiredRoles: delegated.roles,
      operation: normalizedOp
    };
  }

  const serviceName = key.includes('.') ? key.split('.')[0] : key;
  const service = data.services && data.services[serviceName];
  if (service && normalizedOp === OPERATIONS.READ) {
    return {
      found: true,
      rightCode: serviceName,
      requiredRoles: [...service.read].sort(),
      operation: normalizedOp
    };
  }

  if (service && normalizedOp === OPERATIONS.EXECUTE && Array.isArray(service.write) && service.write.length) {
    return {
      found: true,
      rightCode: `${serviceName}.write`,
      requiredRoles: [...service.write].sort(),
      operation: normalizedOp
    };
  }

  // Admin-only services (e.g. UserManagementService) protect all members with service read roles.
  if (service && normalizedOp === OPERATIONS.EXECUTE && JSON.stringify(service.read) === '["Admin"]') {
    return {
      found: true,
      rightCode: serviceName,
      requiredRoles: ['Admin'],
      operation: normalizedOp
    };
  }

  return { found: false, rightCode: null, requiredRoles: [], operation: normalizedOp };
}

/**
 * Resolves all right codes held by the given roles from static policy or injected DB links.
 *
 * @param {string[]} roles
 * @param {object} [options]
 * @param {object} [options.permissionsData]
 * @param {(roles: string[]) => Promise<Array<{ roleCode: string, rightCode: string, resourceCode?: string, operation?: string }>>} [options.readRoleRights]
 * @returns {Promise<{ rights: string[], resources: string[], source: 'database'|'static' }>}
 */
async function resolveRightsForRoles(roles, options = {}) {
  const cleanRoles = [...new Set((roles || []).map((r) => String(r).trim()).filter(Boolean))];
  if (cleanRoles.length === 0) {
    return { rights: [], resources: [], source: typeof options.readRoleRights === 'function' ? 'database' : 'static' };
  }

  if (typeof options.readRoleRights === 'function') {
    const rows = (await options.readRoleRights(cleanRoles)) || [];
    const rights = [...new Set(rows.map((row) => row.rightCode).filter(Boolean))].sort();
    const resources = [...new Set(rows.map((row) => row.resourceCode).filter(Boolean))].sort();
    return { rights, resources, source: 'database' };
  }

  const { roleRights } = _buildStaticIndex(options.permissionsData);
  const rights = new Set();
  for (const role of cleanRoles) {
    const set = roleRights.get(role);
    if (set) set.forEach((right) => rights.add(right));
  }
  return { rights: [...rights].sort(), resources: [], source: 'static' };
}

/**
 * Evaluates whether a set of roles holds access to a target resource and operation.
 *
 * @param {object} params
 * @param {string[]} params.roles
 * @param {string} params.resource
 * @param {string} [params.operation='read']
 * @param {object} [params.permissionsData]
 * @param {(roles: string[], resource: string, operation: string) => Promise<Array<{ rightCode: string, resourceCode: string, operation?: string }>>} [params.readMatchingGrants]
 * @returns {Promise<{ allowed: boolean, reason: string, rightCode: string|null, requiredRoles: string[], matchedRoles: string[], matchedRights: string[], source: 'database'|'static' }>}
 */
async function evaluateRightAccess({ roles, resource, operation = OPERATIONS.READ, permissionsData, readMatchingGrants } = {}) {
  const normalizedOp = normalizeOperation(operation);
  const cleanRoles = [...new Set((roles || []).map((r) => String(r).trim()).filter(Boolean))];
  const targetResource = String(resource || '').trim();

  if (!targetResource) {
    return {
      allowed: false,
      reason: 'MISSING_RESOURCE',
      rightCode: null,
      requiredRoles: [],
      matchedRoles: [],
      matchedRights: [],
      source: typeof readMatchingGrants === 'function' ? 'database' : 'static'
    };
  }

  if (typeof readMatchingGrants === 'function') {
    if (cleanRoles.length === 0) {
      return {
        allowed: false,
        reason: 'NO_ROLES',
        rightCode: null,
        requiredRoles: [],
        matchedRoles: [],
        matchedRights: [],
        source: 'database'
      };
    }
    const grants = (await readMatchingGrants(cleanRoles, targetResource, normalizedOp)) || [];
    const matchedRights = [...new Set(grants.map((g) => g.rightCode).filter(Boolean))].sort();
    const matchedRoles = [...new Set(grants.map((g) => g.roleCode).filter(Boolean))].sort();
    return {
      allowed: matchedRights.length > 0,
      reason: matchedRights.length > 0 ? 'GRANTED' : 'NO_MATCHING_RIGHT',
      rightCode: matchedRights[0] || null,
      requiredRoles: [],
      matchedRoles,
      matchedRights,
      source: 'database'
    };
  }

  const reqInfo = resolveStaticRequirement(targetResource, normalizedOp, permissionsData);
  if (!reqInfo.found) {
    return {
      allowed: false,
      reason: 'UNKNOWN_RESOURCE',
      rightCode: null,
      requiredRoles: [],
      matchedRoles: [],
      matchedRights: [],
      source: 'static'
    };
  }

  const matchedRoles = cleanRoles.filter((role) => reqInfo.requiredRoles.includes(role)).sort();
  return {
    allowed: matchedRoles.length > 0,
    reason: matchedRoles.length > 0 ? 'GRANTED' : 'ROLE_DENIED',
    rightCode: reqInfo.rightCode,
    requiredRoles: reqInfo.requiredRoles,
    matchedRoles,
    matchedRights: matchedRoles.length > 0 && reqInfo.rightCode ? [reqInfo.rightCode] : [],
    source: 'static'
  };
}

module.exports = {
  OPERATIONS,
  normalizeOperation,
  resolveStaticRequirement,
  resolveRightsForRoles,
  evaluateRightAccess
};
