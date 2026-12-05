'use strict';

/**
 * Role resolution helper for shadow evaluation and future authorization cutover.
 *
 * Keeps runtime CAP/XSUAA roles cleanly separated from database UserRole assignments so an empty
 * UserRole table or unresolved canonical principal is never confused with a verified DB assignment.
 */

const { KNOWN_ROLES } = require('../appUsers');
const { PRINCIPAL_STATUS } = require('./identityResolver');
const { isAssignmentEffective } = require('./policyValidator');

function _normalizeRoles(roles, now = new Date()) {
  const seen = new Set();
  const out = [];
  for (const role of roles || []) {
    if (typeof role === 'object' && role !== null) {
      if (!isAssignmentEffective(role, now)) continue;
      const roleName = typeof role.roleCode === 'string' ? role.roleCode : (typeof role.code === 'string' ? role.code : '');
      const trimmed = roleName.trim();
      if (!trimmed || seen.has(trimmed)) continue;
      seen.add(trimmed);
      out.push(trimmed);
      continue;
    }
    if (typeof role !== 'string') continue;
    const trimmed = role.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out.sort();
}

/**
 * Extracts active runtime roles from a CAP/Express user object without modifying appUsers.js.
 *
 * @param {object} user
 * @param {string[]} [extraRoles]
 * @returns {string[]}
 */
function extractRuntimeRoles(user, extraRoles = []) {
  if (!user || user._is_anonymous) return [];

  const candidateRoles = [...KNOWN_ROLES, ...extraRoles];
  const resolved = [];

  if (Array.isArray(user.roles)) {
    resolved.push(...user.roles);
  } else if (user.roles && typeof user.roles === 'object') {
    for (const [role, enabled] of Object.entries(user.roles)) {
      if (enabled) resolved.push(role);
    }
  }

  if (typeof user.is === 'function') {
    for (const role of candidateRoles) {
      if (user.is(role)) resolved.push(role);
    }
  }

  return _normalizeRoles(resolved);
}

/**
 * Resolves runtime roles and (when a canonical principal is resolved and a DB reader is supplied)
 * database UserRole assignments.
 *
 * @param {object} params
 * @param {object} [params.req]
 * @param {object} params.identity - result of resolveIdentityContext
 * @param {(principalId: string) => Promise<string[]>} [params.readUserRoles]
 * @param {string[]} [params.extraKnownRoles]
 * @param {'runtime'|'database'|'hybrid'} [params.source='database']
 * @returns {Promise<{ runtimeRoles: string[], dbRoles: string[], dbAssignmentsAvailable: boolean, effectiveRoles: string[], roleSource: string }>}
 */
async function resolveRoles({ req, identity, readUserRoles, extraKnownRoles = [], source = 'database' } = {}) {
  const runtimeRoles = extractRuntimeRoles(req && req.user, extraKnownRoles);

  if (source === 'runtime') {
    return {
      runtimeRoles,
      dbRoles: [],
      dbAssignmentsAvailable: false,
      effectiveRoles: runtimeRoles,
      roleSource: 'runtime'
    };
  }

  let dbRoles = [];
  let dbAssignmentsAvailable = false;

  if (
    identity &&
    identity.principalStatus === PRINCIPAL_STATUS.RESOLVED &&
    identity.principalId &&
    typeof readUserRoles === 'function'
  ) {
    const rawDbRoles = await readUserRoles(identity.principalId);
    dbRoles = _normalizeRoles(rawDbRoles);
    dbAssignmentsAvailable = dbRoles.length > 0;
  }

  let effectiveRoles = [];
  if (source === 'hybrid') {
    effectiveRoles = _normalizeRoles([...runtimeRoles, ...dbRoles]);
  } else {
    effectiveRoles = dbRoles;
  }

  return {
    runtimeRoles,
    dbRoles,
    dbAssignmentsAvailable,
    effectiveRoles,
    roleSource: source
  };
}

module.exports = {
  extractRuntimeRoles,
  resolveRoles
};
