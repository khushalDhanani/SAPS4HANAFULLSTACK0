'use strict';

/**
 * Explicit server-side separation-of-duties (SoD), self-escalation prevention,
 * privileged-role protection, delegated BusinessAdmin boundaries, and four-eyes
 * sensitivity / approver verification rules for AuthorizationService mutations.
 *
 * Never trusts CDS @requires or HTTP headers/payloads alone: validates verified CAP User
 * identity (`verifyAuthenticatedPrincipal`), verified caller roles via `req.user.is()`,
 * canonical & runtime caller identifiers, target privilege classification, and requester vs
 * approver separation inside CAP request handlers.
 */

const { KNOWN_ROLES } = require('../appUsers');
const { resolveIdentityContext } = require('./identityResolver');
const { verifyAuthenticatedPrincipal, PRINCIPAL_TRUST_STATUS } = require('./roleMapping');

const PRIVILEGED_ROLES = new Set([
  'SecurityAdmin',
  'SecurityAuditor',
  'Admin',
  'BusinessAdmin',
  'SapLogsReader'
]);

const SECURITY_GOVERNANCE_ROLES = new Set(['SecurityAdmin', 'SecurityAuditor']);

const DELEGATED_BUSINESS_ROLES = new Set([
  'Viewer',
  'PurchasingManager',
  'SalesRepresentative',
  'SalesRepresentativeNoBilling',
  'SalesManager',
  'WarehouseClerk',
  'WarehouseManager',
  'MaintenanceUser',
  'MaintenanceViewer'
]);

const SENSITIVE_ADMIN_RIGHTS = new Set([
  'AuthorizationService',
  'AuthorizationService.write',
  'AuthorizationService.delegateWrite',
  'SapLogsService',
  'UserManagementService'
]);

const SENSITIVE_RESOURCE_PREFIXES = Object.freeze([
  'AuthorizationService',
  'SapLogsService',
  'UserManagementService'
]);

const DELEGATED_ACTION_TYPES = new Set([
  'ASSIGN_USER_ROLE',
  'REVOKE_USER_ROLE',
  'SET_ROLE_SCOPE',
  'REMOVE_ROLE_SCOPE',
  'SET_USER_SCOPE',
  'REMOVE_USER_SCOPE'
]);

const CHANGE_ACTION_TYPES = Object.freeze({
  UPSERT_ROLE: 'UPSERT_ROLE',
  GRANT_ROLE_RIGHT: 'GRANT_ROLE_RIGHT',
  REVOKE_ROLE_RIGHT: 'REVOKE_ROLE_RIGHT',
  UPSERT_RIGHT: 'UPSERT_RIGHT',
  LINK_RIGHT_RESOURCE: 'LINK_RIGHT_RESOURCE',
  UNLINK_RIGHT_RESOURCE: 'UNLINK_RIGHT_RESOURCE',
  ASSIGN_USER_ROLE: 'ASSIGN_USER_ROLE',
  REVOKE_USER_ROLE: 'REVOKE_USER_ROLE',
  SET_ROLE_SCOPE: 'SET_ROLE_SCOPE',
  REMOVE_ROLE_SCOPE: 'REMOVE_ROLE_SCOPE',
  SET_USER_SCOPE: 'SET_USER_SCOPE',
  REMOVE_USER_SCOPE: 'REMOVE_USER_SCOPE',
  SET_POLICY_MODE: 'SET_POLICY_MODE'
});

function _norm(value) {
  return typeof value === 'string' ? value.trim() : '';
}

function _ci(value) {
  return _norm(value).toLowerCase();
}

/**
 * Collects all normalized caller identifiers so self-escalation checks block targeting self by
 * UUID (`user_uuid`, `xs_user_id`, `sub`), logon name (`id`, `logon_name`, `sapUser`), or email.
 */
function collectCallerIdentifiers(req, identityContext = null) {
  const out = new Set();
  const add = (val) => {
    const clean = _ci(val);
    if (clean && clean !== 'anonymous' && clean !== 'system' && clean !== 'privileged') {
      out.add(clean);
    }
  };

  const user = (req && req.user) || {};
  const attr = user.attr || {};
  const ctx = identityContext || resolveIdentityContext(req);

  add(user.id);
  add(user.name);
  add(ctx && ctx.principalId);
  add(ctx && ctx.runtimeIdentity);
  add(attr.user_uuid);
  add(attr.xs_user_id);
  add(attr.sub);
  add(attr.logon_name);
  add(attr.sapUser);
  add(attr.email);

  return out;
}

/**
 * Verifies the caller of a mutating AuthorizationService handler directly at handler level.
 * Rejects unauthenticated, forged, anonymous, privileged-pseudo, Viewer, SecurityAuditor, and
 * business Admin callers cleanly. Allows BusinessAdmin only on explicitly delegated actions.
 */
function authorizeMutationCaller(req, { allowBusinessAdmin = false } = {}) {
  const verification = verifyAuthenticatedPrincipal(req);
  if (!verification.trusted) {
    const status = verification.status === PRINCIPAL_TRUST_STATUS.UNAUTHENTICATED ? 401 : 403;
    return {
      allowed: false,
      status,
      reason: verification.reason,
      error: status === 401 ? 'Unauthorized' : 'Forbidden: untrusted caller identity'
    };
  }

  const user = req.user;
  const identity = resolveIdentityContext(req);
  const callerRoles = KNOWN_ROLES.filter((role) => user.is(role) === true);
  const isSecurityAdmin = callerRoles.includes('SecurityAdmin');
  const isBusinessAdmin = callerRoles.includes('BusinessAdmin');

  if (!isSecurityAdmin && !(allowBusinessAdmin && isBusinessAdmin)) {
    return {
      allowed: false,
      status: 403,
      reason: allowBusinessAdmin ? 'CALLER_LACKS_SECURITY_OR_BUSINESS_ADMIN' : 'CALLER_LACKS_SECURITY_ADMIN',
      error: allowBusinessAdmin
        ? 'SecurityAdmin or delegated BusinessAdmin role is required'
        : 'SecurityAdmin role is required for this security governance mutation'
    };
  }

  return {
    allowed: true,
    actor: identity.runtimeIdentity || verification.userId || 'SYSTEM',
    principalId: identity.principalId,
    callerRoles,
    callerIdentifiers: collectCallerIdentifiers(req, identity),
    isSecurityAdmin,
    isBusinessAdmin,
    isDelegatedOnly: isBusinessAdmin && !isSecurityAdmin
  };
}

function isSensitiveRight({ code, moduleCode } = {}) {
  const cleanCode = _norm(code);
  const cleanModule = _ci(moduleCode);
  if (cleanModule === 'admin') return true;
  if (SENSITIVE_ADMIN_RIGHTS.has(cleanCode)) return true;
  return SENSITIVE_RESOURCE_PREFIXES.some((prefix) => cleanCode === prefix || cleanCode.startsWith(`${prefix}.`));
}

function isSensitiveResource(resourceCode) {
  const clean = _norm(resourceCode);
  if (!clean) return false;
  return SENSITIVE_RESOURCE_PREFIXES.some((prefix) => clean === prefix || clean.startsWith(`${prefix}.`));
}

function isPrivilegedRole(roleCode) {
  return PRIVILEGED_ROLES.has(_norm(roleCode));
}

function checkSelfEscalation(caller, { targetPrincipalId, targetRoleCode } = {}) {
  const targetPid = _ci(targetPrincipalId);
  if (targetPid && caller.callerIdentifiers && caller.callerIdentifiers.has(targetPid)) {
    return {
      allowed: false,
      status: 403,
      reason: 'SELF_ESCALATION_FORBIDDEN',
      error: 'Self-escalation is forbidden: administrators cannot modify their own roles or organizational scopes'
    };
  }

  const targetRole = _ci(targetRoleCode);
  if (targetRole && Array.isArray(caller.callerRoles)) {
    const heldRoles = new Set(caller.callerRoles.map((r) => _ci(r)));
    if (heldRoles.has(targetRole)) {
      return {
        allowed: false,
        status: 403,
        reason: 'SELF_ROLE_MUTATION_FORBIDDEN',
        error: `Self-escalation is forbidden: administrator cannot modify rights or scopes of role '${targetRoleCode}' which they currently hold`
      };
    }
  }

  return { allowed: true };
}

function evaluateDelegatedBoundary(caller, {
  actionType,
  targetRoleCode,
  roleHoldsSensitiveRight = false,
  targetPrincipalRoles = [],
  targetPrincipalRolesVerified = true
} = {}) {
  if (!caller || !caller.isDelegatedOnly) return { allowed: true };

  if (!DELEGATED_ACTION_TYPES.has(actionType)) {
    return {
      allowed: false,
      status: 403,
      reason: 'DELEGATED_ACTION_FORBIDDEN',
      error: `BusinessAdmin cannot perform security governance action '${actionType}'; SecurityAdmin role is required`
    };
  }

  if (
    actionType === CHANGE_ACTION_TYPES.ASSIGN_USER_ROLE ||
    actionType === CHANGE_ACTION_TYPES.REVOKE_USER_ROLE ||
    actionType === CHANGE_ACTION_TYPES.SET_ROLE_SCOPE ||
    actionType === CHANGE_ACTION_TYPES.REMOVE_ROLE_SCOPE
  ) {
    const cleanRole = _norm(targetRoleCode);
    if (!DELEGATED_BUSINESS_ROLES.has(cleanRole) || roleHoldsSensitiveRight) {
      return {
        allowed: false,
        status: 403,
        reason: 'DELEGATED_PRIVILEGED_ROLE_FORBIDDEN',
        error: `BusinessAdmin is restricted to non-privileged business roles and cannot manage '${cleanRole}'`
      };
    }
  }

  if (
    actionType === CHANGE_ACTION_TYPES.SET_USER_SCOPE ||
    actionType === CHANGE_ACTION_TYPES.REMOVE_USER_SCOPE
  ) {
    // Fail closed: without verifiable roles for the target (no active UserRole rows until the UserRole cutover),
    // the target may hold privileged BTP/SAP roles that this server cannot see.
    if (!targetPrincipalRolesVerified) {
      return {
        allowed: false,
        status: 403,
        reason: 'DELEGATED_TARGET_ROLES_UNVERIFIED',
        error: 'BusinessAdmin cannot change scopes of a principal whose roles cannot be verified (no active UserRole ' +
          'assignments); ask a SecurityAdmin to make this change'
      };
    }
    const blockedRole = (targetPrincipalRoles || []).find((r) => isPrivilegedRole(r) || !DELEGATED_BUSINESS_ROLES.has(_norm(r)));
    if (blockedRole) {
      return {
        allowed: false,
        status: 403,
        reason: 'DELEGATED_PRIVILEGED_TARGET_FORBIDDEN',
        error: `BusinessAdmin cannot change scopes of principal holding non-delegated or privileged role '${blockedRole}'`
      };
    }
  }

  return { allowed: true };
}

/**
 * Classifies whether a validated SecurityAdmin mutation requires second-person four-eyes approval.
 */
function classifyFourEyesRequirement({
  actionType,
  roleCode,
  rightCode,
  rightModuleCode,
  resourceCode,
  roleHoldsSensitiveRight = false,
  rightLinkedToSensitiveResource = false,
  targetPrincipalHasPrivilegedRole = false,
  targetPrincipalRolesVerified = true
} = {}) {
  switch (actionType) {
    case CHANGE_ACTION_TYPES.SET_POLICY_MODE:
      return {
        requiresApproval: true,
        reason: 'Policy mode changes require second-SecurityAdmin approval'
      };
    case CHANGE_ACTION_TYPES.UPSERT_ROLE:
      if (isPrivilegedRole(roleCode)) {
        return {
          requiresApproval: true,
          reason: `Changes to privileged role '${roleCode}' require second-SecurityAdmin approval`
        };
      }
      return { requiresApproval: false, reason: null };
    case CHANGE_ACTION_TYPES.GRANT_ROLE_RIGHT:
    case CHANGE_ACTION_TYPES.REVOKE_ROLE_RIGHT:
      if (isPrivilegedRole(roleCode)) {
        return {
          requiresApproval: true,
          reason: `Right changes on privileged role '${roleCode}' require second-SecurityAdmin approval`
        };
      }
      if (isSensitiveRight({ code: rightCode, moduleCode: rightModuleCode }) || rightLinkedToSensitiveResource) {
        return {
          requiresApproval: true,
          reason: `Security/admin right '${rightCode}' requires second-SecurityAdmin approval`
        };
      }
      return { requiresApproval: false, reason: null };
    case CHANGE_ACTION_TYPES.UPSERT_RIGHT:
      if (isSensitiveRight({ code: rightCode, moduleCode: rightModuleCode })) {
        return {
          requiresApproval: true,
          reason: `Changes to security/admin right '${rightCode}' require second-SecurityAdmin approval`
        };
      }
      return { requiresApproval: false, reason: null };
    case CHANGE_ACTION_TYPES.LINK_RIGHT_RESOURCE:
    case CHANGE_ACTION_TYPES.UNLINK_RIGHT_RESOURCE:
      if (isSensitiveRight({ code: rightCode, moduleCode: rightModuleCode }) || isSensitiveResource(resourceCode)) {
        return {
          requiresApproval: true,
          reason: `Security/admin resource mapping '${rightCode}' -> '${resourceCode}' requires second-SecurityAdmin approval`
        };
      }
      return { requiresApproval: false, reason: null };
    case CHANGE_ACTION_TYPES.ASSIGN_USER_ROLE:
    case CHANGE_ACTION_TYPES.REVOKE_USER_ROLE:
      if (isPrivilegedRole(roleCode) || roleHoldsSensitiveRight) {
        return {
          requiresApproval: true,
          reason: `Assigning or revoking privileged role '${roleCode}' requires second-SecurityAdmin approval`
        };
      }
      return { requiresApproval: false, reason: null };
    case CHANGE_ACTION_TYPES.SET_ROLE_SCOPE:
    case CHANGE_ACTION_TYPES.REMOVE_ROLE_SCOPE:
      if (isPrivilegedRole(roleCode) || roleHoldsSensitiveRight) {
        return {
          requiresApproval: true,
          reason: `Modifying scope on privileged role '${roleCode}' requires second-SecurityAdmin approval`
        };
      }
      return { requiresApproval: false, reason: null };
    case CHANGE_ACTION_TYPES.SET_USER_SCOPE:
    case CHANGE_ACTION_TYPES.REMOVE_USER_SCOPE:
      if (targetPrincipalHasPrivilegedRole) {
        return {
          requiresApproval: true,
          reason: 'Modifying organizational scope of a privileged principal requires second-SecurityAdmin approval'
        };
      }
      if (!targetPrincipalRolesVerified) {
        return {
          requiresApproval: true,
          reason: 'Modifying organizational scope of a principal whose roles cannot be verified (no active UserRole ' +
            'assignments) requires second-SecurityAdmin approval'
        };
      }
      return { requiresApproval: false, reason: null };
    default:
      return { requiresApproval: true, reason: `Unknown sensitive action '${actionType}' requires approval` };
  }
}

/**
 * Verifies four-eyes separation between the original change requester and the approving/rejecting
 * SecurityAdmin, and prevents the approver from approving self-escalation.
 */
function verifyFourEyesApprover(requestRecord, approverCaller) {
  if (!approverCaller || !approverCaller.allowed || !approverCaller.isSecurityAdmin) {
    return {
      allowed: false,
      status: 403,
      reason: 'APPROVER_LACKS_SECURITY_ADMIN',
      error: 'Only a second SecurityAdmin may approve or reject authorization change requests'
    };
  }

  const reqActor = _ci(requestRecord && requestRecord.requestedBy);
  const reqPrincipal = _ci(requestRecord && requestRecord.requestedPrincipalId);
  const ids = approverCaller.callerIdentifiers || new Set();

  if ((reqActor && ids.has(reqActor)) || (reqPrincipal && ids.has(reqPrincipal))) {
    return {
      allowed: false,
      status: 403,
      reason: 'SELF_APPROVAL_FORBIDDEN',
      error: 'Four-eyes separation of duties violation: requester cannot approve or reject their own change request'
    };
  }

  const selfCheck = checkSelfEscalation(approverCaller, {
    targetPrincipalId: requestRecord && requestRecord.targetPrincipalId,
    targetRoleCode: [
      CHANGE_ACTION_TYPES.UPSERT_ROLE,
      CHANGE_ACTION_TYPES.GRANT_ROLE_RIGHT,
      CHANGE_ACTION_TYPES.REVOKE_ROLE_RIGHT,
      CHANGE_ACTION_TYPES.SET_ROLE_SCOPE,
      CHANGE_ACTION_TYPES.REMOVE_ROLE_SCOPE
    ].includes(requestRecord && requestRecord.actionType)
      ? requestRecord.targetRoleCode
      : ''
  });
  if (!selfCheck.allowed) return selfCheck;

  return { allowed: true };
}

module.exports = {
  PRIVILEGED_ROLES,
  SECURITY_GOVERNANCE_ROLES,
  DELEGATED_BUSINESS_ROLES,
  SENSITIVE_ADMIN_RIGHTS,
  SENSITIVE_RESOURCE_PREFIXES,
  DELEGATED_ACTION_TYPES,
  CHANGE_ACTION_TYPES,
  collectCallerIdentifiers,
  authorizeMutationCaller,
  isSensitiveRight,
  isSensitiveResource,
  isPrivilegedRole,
  checkSelfEscalation,
  evaluateDelegatedBoundary,
  classifyFourEyesRequirement,
  verifyFourEyesApprover
};
