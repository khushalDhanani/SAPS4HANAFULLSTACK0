'use strict';

/**
 * Authorization evaluation engine coordinating identity, roles, rights, scopes, and caching.
 *
 * Defaults to active enforcement ('enforce') so callers using `new AuthorizationEngine()` never
 * accidentally treat shadow diagnostics as enforcement. Explicit `mode: 'shadow'` may still be
 * supplied strictly for diagnostic comparisons (`authorizationMiddleware.js`), which never block
 * or enforce requests on their own.
 */

const { PRINCIPAL_STATUS, resolveIdentityContext } = require('./identityResolver');
const { resolveRoles } = require('./roleResolver');
const { mapCapRolesToDbRoles } = require('./roleMapping');
const { evaluateRightAccess, normalizeOperation } = require('./rightResolver');
const { resolveRuntimeScope, resolveDbScope, evaluateScopeAccess } = require('./scopeResolver');
const { AuthorizationCache } = require('./authorizationCache');

const ENGINE_MODES = Object.freeze({
  SHADOW: 'shadow',
  ENFORCE: 'enforce'
});

const EVALUATION_STATUS = Object.freeze({
  EVALUATED: 'EVALUATED',
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  UNTRUSTED_PRINCIPAL: 'UNTRUSTED_PRINCIPAL',
  UNRESOLVED_PRINCIPAL: 'UNRESOLVED_PRINCIPAL',
  MISSING_ASSIGNMENTS: 'MISSING_ASSIGNMENTS',
  MISSING_MAPPED_ROLES: 'MISSING_MAPPED_ROLES',
  DENIED_RIGHT: 'DENIED_RIGHT',
  DENIED_SCOPE: 'DENIED_SCOPE'
});

const DECISION_REASONS = Object.freeze([
  'UNAUTHENTICATED',
  'IDENTITY_NOT_MAPPED',
  'IDENTITY_AMBIGUOUS',
  'USER_INACTIVE',
  'ASSIGNMENT_INACTIVE',
  'MISSING_PERMISSION',
  'SCOPE_MISMATCH',
  'MISSING_SCOPE_DATA',
  'POLICY_DENIED',
  'AUTHORIZATION_DATA_UNAVAILABLE'
]);

function normalizeDecisionReason({ allowed, evaluationStatus, detailReason } = {}) {
  if (allowed) return 'ALLOWED';
  const detail = String(detailReason || '').toUpperCase();
  if (evaluationStatus === EVALUATION_STATUS.UNAUTHENTICATED) return 'UNAUTHENTICATED';
  if (detail === 'IDENTITY_AMBIGUOUS') return 'IDENTITY_AMBIGUOUS';
  if (detail === 'IDENTITY_NOT_MAPPED' || evaluationStatus === EVALUATION_STATUS.UNRESOLVED_PRINCIPAL ||
      evaluationStatus === EVALUATION_STATUS.UNTRUSTED_PRINCIPAL) return 'IDENTITY_NOT_MAPPED';
  if (detail.startsWith('SAP_USER_')) return 'USER_INACTIVE';
  if (evaluationStatus === EVALUATION_STATUS.MISSING_ASSIGNMENTS) return 'ASSIGNMENT_INACTIVE';
  if (evaluationStatus === EVALUATION_STATUS.DENIED_SCOPE) {
    return detail.startsWith('MISSING_') || detail === 'INVALID_SCOPE_REQUEST' ? 'MISSING_SCOPE_DATA' : 'SCOPE_MISMATCH';
  }
  if (evaluationStatus === EVALUATION_STATUS.DENIED_RIGHT) {
    return detail === 'UNKNOWN_RESOURCE' || detail === 'MISSING_RESOURCE' ? 'POLICY_DENIED' : 'MISSING_PERMISSION';
  }
  if (evaluationStatus === EVALUATION_STATUS.MISSING_MAPPED_ROLES) return 'POLICY_DENIED';
  return 'AUTHORIZATION_DATA_UNAVAILABLE';
}

function buildDecisionContract({
  allowed = false,
  principalId = null,
  permission = null,
  resource = '',
  operation = 'read',
  policyVersion = null,
  evaluationStatus,
  detailReason
} = {}) {
  return {
    allowed: Boolean(allowed),
    principalId: principalId || null,
    permission: permission || null,
    resource: String(resource || '').trim(),
    operation,
    reason: normalizeDecisionReason({ allowed, evaluationStatus, detailReason }),
    detailReason: detailReason || null,
    policyVersion
  };
}

class AuthorizationEngine {
  /**
   * @param {object} [options]
   * @param {'shadow'|'enforce'} [options.mode='enforce']
   * @param {'runtime'|'database'|'hybrid'|'mapped'} [options.roleSource='database']
   * @param {'static'|'database'} [options.rightSource='static']
   * @param {'runtime'|'database'} [options.scopeSource='runtime']
   * @param {(req: object) => string|null|undefined} [options.resolvePrincipalId]
   * @param {() => Promise<Set<string>|string[]>} [options.readActiveDbRoles]
   * @param {(principalId: string) => Promise<string[]>} [options.readUserRoles]
   * @param {(roles: string[], resource: string, operation: string) => Promise<Array>} [options.readMatchingGrants]
   * @param {(roles: string[]) => Promise<Array>} [options.readRoleScopes]
   * @param {(principalId: string) => Promise<Array>} [options.readUserScopes]
   * @param {object} [options.permissionsData]
   * @param {AuthorizationCache} [options.cache]
   */
  constructor(options = {}) {
    this.mode = options.mode === ENGINE_MODES.SHADOW ? ENGINE_MODES.SHADOW : ENGINE_MODES.ENFORCE;
    this.roleSource = options.roleSource || 'database';
    this.rightSource = options.rightSource || 'static';
    this.scopeSource = options.scopeSource || 'runtime';
    this.resolvePrincipalId = options.resolvePrincipalId;
    this.readActiveDbRoles = options.readActiveDbRoles;
    this.readUserRoles = options.readUserRoles;
    this.readMatchingGrants = options.readMatchingGrants;
    this.readRoleScopes = options.readRoleScopes;
    this.readUserScopes = options.readUserScopes;
    this.permissionsData = options.permissionsData;
    this.cache = options.cache || new AuthorizationCache();
  }

  async _resolvePrincipalRoles(req, identity) {
    const principalKey = identity.principalId || identity.runtimeIdentity || 'anonymous';
    const cacheKey = `${this.roleSource}:${identity.principalStatus}`;
    if (this.roleSource === 'runtime') {
      return resolveRoles({ req, identity, source: 'runtime' });
    }
    return this.cache.getOrSet('roles', principalKey, cacheKey, () =>
      resolveRoles({
        req,
        identity,
        readUserRoles: this.readUserRoles,
        source: this.roleSource
      })
    );
  }

  async _resolvePrincipalScopes(req, identity, effectiveRoles, matchedRoles = null) {
    if (this.scopeSource === 'database') {
      const principalKey = identity.principalId || identity.runtimeIdentity || 'anonymous';
      const scopeRoleKey = Array.isArray(matchedRoles) && matchedRoles.length > 0
        ? matchedRoles.slice().sort().join(',')
        : effectiveRoles.join(',');
      const cacheKey = `${principalKey}:${scopeRoleKey}`;
      return this.cache.getOrSet('scopes', principalKey, cacheKey, () =>
        resolveDbScope({
          roles: effectiveRoles,
          matchedRoles,
          principalId: identity.principalId,
          readRoleScopes: this.readRoleScopes,
          readUserScopes: this.readUserScopes
        })
      );
    }
    return resolveRuntimeScope(req && req.user);
  }

  /**
   * Evaluates authorization for a request, resource, operation, and optional scope checks.
   *
   * @param {object} params
   * @param {object} params.req
   * @param {string} params.resource
   * @param {string} [params.operation='read']
   * @param {Array<{ dimension: string, value: string }>} [params.scopeRequests]
   * @param {boolean|null} [params.legacyAllowed=null]
   * @returns {Promise<object>}
   */
  async evaluate({ req, resource, operation = 'read', scopeRequests = [], legacyAllowed = null } = {}) {
    const normalizedOp = normalizeOperation(operation);
    const identity = resolveIdentityContext(req, { resolvePrincipalId: this.resolvePrincipalId });

    const baseResult = (overrides) => {
      const allowed = Boolean(overrides.allowed);
      const hasLegacy = typeof legacyAllowed === 'boolean';
      const matched = hasLegacy ? allowed === legacyAllowed : null;
      const rightCheck = overrides.rightCheck || null;
      const decision = buildDecisionContract({
        allowed,
        principalId: identity.principalId,
        permission: rightCheck && (rightCheck.rightCode || (rightCheck.matchedRights || [])[0]),
        resource,
        operation: normalizedOp,
        policyVersion: this.cache.sharedVersion || this.cache.version,
        evaluationStatus: overrides.evaluationStatus,
        detailReason: overrides.reason
      });
      return {
        mode: this.mode,
        ...decision,
        legacyAllowed: hasLegacy ? legacyAllowed : null,
        matched,
        evaluationStatus: overrides.evaluationStatus,
        identity,
        runtimeRoles: overrides.runtimeRoles || [],
        dbRoles: overrides.dbRoles || [],
        effectiveRoles: overrides.effectiveRoles || [],
        rightCheck,
        scopes: overrides.scopes || null,
        scopeChecks: overrides.scopeChecks || []
      };
    };

    if (this.roleSource === 'mapped') {
      const activeDbRoles = await this.cache.getOrSet('db-roles', '__catalog__', 'active', async () => {
        if (typeof this.readActiveDbRoles !== 'function') return [];
        const rows = await this.readActiveDbRoles();
        return [...new Set(rows || [])];
      });
      const mapping = mapCapRolesToDbRoles(req, { activeDbRoles });
      if (mapping.status === 'UNAUTHENTICATED') {
        return baseResult({
          allowed: false,
          evaluationStatus: EVALUATION_STATUS.UNAUTHENTICATED,
          reason: mapping.reason
        });
      }
      if (!mapping.trusted) {
        return baseResult({
          allowed: false,
          evaluationStatus: EVALUATION_STATUS.UNTRUSTED_PRINCIPAL,
          reason: mapping.reason
        });
      }
      if (mapping.mappedDbRoles.length === 0) {
        return baseResult({
          allowed: false,
          evaluationStatus: EVALUATION_STATUS.MISSING_MAPPED_ROLES,
          reason: mapping.rejectedClaims.length ? 'NO_VERIFIED_DB_ROLE_MAPPING' : 'NO_MAPPED_DB_ROLES',
          runtimeRoles: mapping.capRoles,
          dbRoles: [],
          effectiveRoles: []
        });
      }

      const { withImpliedRoles } = require('../permissions');
      const impliedMapped = withImpliedRoles(mapping.mappedDbRoles);
      const mappedState = {
        runtimeRoles: mapping.capRoles,
        dbRoles: mapping.mappedDbRoles,
        dbAssignmentsAvailable: true,
        effectiveRoles: impliedMapped
      };
      const rightCheck = await evaluateRightAccess({
        roles: mappedState.effectiveRoles,
        resource,
        operation: normalizedOp,
        permissionsData: this.permissionsData,
        readMatchingGrants: this.rightSource === 'database' ? this.readMatchingGrants : undefined
      });
      if (!rightCheck.allowed) {
        return baseResult({
          allowed: false,
          evaluationStatus: EVALUATION_STATUS.DENIED_RIGHT,
          reason: rightCheck.reason,
          runtimeRoles: mappedState.runtimeRoles,
          dbRoles: mappedState.dbRoles,
          effectiveRoles: mappedState.effectiveRoles,
          rightCheck
        });
      }

      const scopes = await this._resolvePrincipalScopes(req, identity, mappedState.effectiveRoles, rightCheck.matchedRoles);
      const scopeChecks = (scopeRequests || []).map((sr) => ({
        dimension: sr.dimension,
        value: sr.value,
        ...evaluateScopeAccess(scopes, sr)
      }));
      const failedScope = scopeChecks.find((check) => !check.allowed);
      if (failedScope) {
        return baseResult({
          allowed: false,
          evaluationStatus: EVALUATION_STATUS.DENIED_SCOPE,
          reason: failedScope.reason,
          runtimeRoles: mappedState.runtimeRoles,
          dbRoles: mappedState.dbRoles,
          effectiveRoles: mappedState.effectiveRoles,
          rightCheck,
          scopes,
          scopeChecks
        });
      }

      return baseResult({
        allowed: true,
        evaluationStatus: EVALUATION_STATUS.EVALUATED,
        reason: 'ALLOWED',
        runtimeRoles: mappedState.runtimeRoles,
        dbRoles: mappedState.dbRoles,
        effectiveRoles: mappedState.effectiveRoles,
        rightCheck,
        scopes,
        scopeChecks
      });
    }

    if (!identity.authenticated) {
      return baseResult({
        allowed: false,
        evaluationStatus: EVALUATION_STATUS.UNAUTHENTICATED,
        reason: 'UNAUTHENTICATED'
      });
    }

    const roleState = await this._resolvePrincipalRoles(req, identity);

    if (this.roleSource === 'database') {
      if (identity.principalStatus !== PRINCIPAL_STATUS.RESOLVED) {
        return baseResult({
          allowed: false,
          evaluationStatus: EVALUATION_STATUS.UNRESOLVED_PRINCIPAL,
          reason: PRINCIPAL_STATUS.UNRESOLVED_CANONICAL_PRINCIPAL,
          runtimeRoles: roleState.runtimeRoles,
          dbRoles: roleState.dbRoles,
          effectiveRoles: roleState.effectiveRoles
        });
      }
      if (!roleState.dbAssignmentsAvailable) {
        return baseResult({
          allowed: false,
          evaluationStatus: EVALUATION_STATUS.MISSING_ASSIGNMENTS,
          reason: 'EMPTY_USER_ROLE_ASSIGNMENTS',
          runtimeRoles: roleState.runtimeRoles,
          dbRoles: roleState.dbRoles,
          effectiveRoles: roleState.effectiveRoles
        });
      }
    }

    const rightCheck = await evaluateRightAccess({
      roles: roleState.effectiveRoles,
      resource,
      operation: normalizedOp,
      permissionsData: this.permissionsData,
      readMatchingGrants: this.rightSource === 'database' ? this.readMatchingGrants : undefined
    });

    if (!rightCheck.allowed) {
      return baseResult({
        allowed: false,
        evaluationStatus: EVALUATION_STATUS.DENIED_RIGHT,
        reason: rightCheck.reason,
        runtimeRoles: roleState.runtimeRoles,
        dbRoles: roleState.dbRoles,
        effectiveRoles: roleState.effectiveRoles,
        rightCheck
      });
    }

    const scopes = await this._resolvePrincipalScopes(req, identity, roleState.effectiveRoles, rightCheck.matchedRoles);
    const scopeChecks = (scopeRequests || []).map((sr) => ({
      dimension: sr.dimension,
      value: sr.value,
      ...evaluateScopeAccess(scopes, sr)
    }));

    const failedScope = scopeChecks.find((check) => !check.allowed);
    if (failedScope) {
      return baseResult({
        allowed: false,
        evaluationStatus: EVALUATION_STATUS.DENIED_SCOPE,
        reason: failedScope.reason,
        runtimeRoles: roleState.runtimeRoles,
        dbRoles: roleState.dbRoles,
        effectiveRoles: roleState.effectiveRoles,
        rightCheck,
        scopes,
        scopeChecks
      });
    }

    return baseResult({
      allowed: true,
      evaluationStatus: EVALUATION_STATUS.EVALUATED,
      reason: 'ALLOWED',
      runtimeRoles: roleState.runtimeRoles,
      dbRoles: roleState.dbRoles,
      effectiveRoles: roleState.effectiveRoles,
      rightCheck,
      scopes,
      scopeChecks
    });
  }
}

module.exports = {
  ENGINE_MODES,
  EVALUATION_STATUS,
  DECISION_REASONS,
  normalizeDecisionReason,
  buildDecisionContract,
  AuthorizationEngine
};
