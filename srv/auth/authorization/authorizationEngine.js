'use strict';

/**
 * Authorization evaluation engine coordinating identity, roles, rights, scopes, and caching.
 *
 * Default mode is 'shadow': compares candidate policy results against the authoritative legacy CAP
 * decision without overriding active authorization or treating an empty UserRole table / unresolved
 * canonical principal as valid DB enforcement.
 */

const { PRINCIPAL_STATUS, resolveIdentityContext } = require('./identityResolver');
const { resolveRoles } = require('./roleResolver');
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
  UNRESOLVED_PRINCIPAL: 'UNRESOLVED_PRINCIPAL',
  MISSING_ASSIGNMENTS: 'MISSING_ASSIGNMENTS',
  DENIED_RIGHT: 'DENIED_RIGHT',
  DENIED_SCOPE: 'DENIED_SCOPE'
});

class AuthorizationEngine {
  /**
   * @param {object} [options]
   * @param {'shadow'|'enforce'} [options.mode='shadow']
   * @param {'runtime'|'database'|'hybrid'} [options.roleSource='database']
   * @param {'static'|'database'} [options.rightSource='static']
   * @param {'runtime'|'database'} [options.scopeSource='runtime']
   * @param {(req: object) => string|null|undefined} [options.resolvePrincipalId]
   * @param {(principalId: string) => Promise<string[]>} [options.readUserRoles]
   * @param {(roles: string[], resource: string, operation: string) => Promise<Array>} [options.readMatchingGrants]
   * @param {(roles: string[]) => Promise<Array>} [options.readRoleScopes]
   * @param {(principalId: string) => Promise<Array>} [options.readUserScopes]
   * @param {object} [options.permissionsData]
   * @param {AuthorizationCache} [options.cache]
   */
  constructor(options = {}) {
    this.mode = options.mode === ENGINE_MODES.ENFORCE ? ENGINE_MODES.ENFORCE : ENGINE_MODES.SHADOW;
    this.roleSource = options.roleSource || 'database';
    this.rightSource = options.rightSource || 'static';
    this.scopeSource = options.scopeSource || 'runtime';
    this.resolvePrincipalId = options.resolvePrincipalId;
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

  async _resolvePrincipalScopes(req, identity, effectiveRoles) {
    if (this.scopeSource === 'database') {
      const principalKey = identity.principalId || identity.runtimeIdentity || 'anonymous';
      const cacheKey = effectiveRoles.join(',');
      return this.cache.getOrSet('scopes', principalKey, cacheKey, () =>
        resolveDbScope({
          roles: effectiveRoles,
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
      return {
        mode: this.mode,
        allowed,
        legacyAllowed: hasLegacy ? legacyAllowed : null,
        matched,
        evaluationStatus: overrides.evaluationStatus,
        reason: overrides.reason,
        resource: String(resource || '').trim(),
        operation: normalizedOp,
        identity,
        runtimeRoles: overrides.runtimeRoles || [],
        dbRoles: overrides.dbRoles || [],
        effectiveRoles: overrides.effectiveRoles || [],
        rightCheck: overrides.rightCheck || null,
        scopes: overrides.scopes || null,
        scopeChecks: overrides.scopeChecks || []
      };
    };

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

    const scopes = await this._resolvePrincipalScopes(req, identity, roleState.effectiveRoles);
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
  AuthorizationEngine
};
