'use strict';

/**
 * Trusted CAP-role to database-role mapping boundary (Choice 1 transitional strategy).
 *
 * Role-name equality alone is NEVER trusted as authorization proof:
 *   1. Requests must present a server-authenticated CAP identity (non-anonymous, non-privileged
 *      pseudo-user, created through CAP/XSUAA/SAP-session/local-token authentication middleware).
 *   2. Claims read from HTTP headers, query parameters, or request payloads are ignored.
 *   3. Only allowlisted CAP roles confirmed via `req.user.is(capRole)` are mapped, and only
 *      mapped DB roles that exist in `saps4hana.authorization.Role` are accepted.
 *   4. This mapper never derives one role from another: business `Admin` never implies `SecurityAdmin`,
 *      `SecurityAuditor`, or `BusinessAdmin`, and `SapLogsReader` is mapped only when `req.user.is('SapLogsReader')`.
 *      Note: every Admin sign-in path grants `SapLogsReader` on purpose before this mapper runs (XSUAA `Admin`
 *      role template in xs-security.json, srv/auth/localTokenUtil.js, srv/auth/sessionCookie.js sessionRoles), so an
 *      Admin does read SM21/SM20 logs; test/unit/auth/adminImpliesSapLogsReader.test.js keeps those paths aligned.
 */

const cds = require('@sap/cds');

const TRUSTED_AUTH_SOURCES = Object.freeze({
  XSUAA_JWT: 'xsuaa_jwt',
  SAP_SESSION: 'sap_session',
  LOCAL_TOKEN: 'local_token',
  CAP_AUTH: 'cap_auth'
});

const PRINCIPAL_TRUST_STATUS = Object.freeze({
  TRUSTED: 'TRUSTED',
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  UNTRUSTED_PRINCIPAL: 'UNTRUSTED_PRINCIPAL'
});

/**
 * Explicit server-side allowlist mapping authenticated CAP application roles to canonical DB Role.code.
 * Excluded intentionally: CAP pseudo-roles (`authenticated-user`, `any`) and arbitrary custom scopes.
 * Business `BusinessAdmin` maps strictly to DB `BusinessAdmin` (delegated operational roles/scopes only).
 */
const CAP_TO_DB_ROLE_MAP = Object.freeze({
  Admin: 'Admin',
  SecurityAdmin: 'SecurityAdmin',
  SecurityAuditor: 'SecurityAuditor',
  BusinessAdmin: 'BusinessAdmin',
  Viewer: 'Viewer',
  PurchasingManager: 'PurchasingManager',
  SalesRepresentative: 'SalesRepresentative',
  SalesRepresentativeNoBilling: 'SalesRepresentativeNoBilling',
  SalesManager: 'SalesManager',
  WarehouseClerk: 'WarehouseClerk',
  WarehouseManager: 'WarehouseManager',
  SapLogsReader: 'SapLogsReader',
  MaintenanceUser: 'MaintenanceUser',
  MaintenanceViewer: 'MaintenanceViewer'
});

const PSEUDO_ROLES = new Set(['authenticated-user', 'any', 'system-user', 'internal-user']);

function _cleanString(value) {
  if (typeof value !== 'string') return '';
  return value.trim();
}

function _hasTrustedUserPrototype(user) {
  if (!user || typeof user !== 'object') return false;
  if (cds.User && cds.User.class && user instanceof cds.User.class) return true;
  if (cds.User && typeof cds.User === 'function' && user instanceof cds.User) return true;

  // Walk prototype chain to handle isolated module registries where `cds.User.class` identity differs.
  let proto = Object.getPrototypeOf(user);
  while (proto && proto !== Object.prototype) {
    const ctorName = proto.constructor && proto.constructor.name;
    if (ctorName === 'User' || ctorName === 'XsuaaUser' || ctorName === 'JwtUser') {
      return !Object.prototype.hasOwnProperty.call(user, 'is');
    }
    proto = Object.getPrototypeOf(proto);
  }
  return false;
}

function _detectAuthSource(req, user) {
  if (user && (user.authInfo || user.tokenInfo)) {
    return TRUSTED_AUTH_SOURCES.XSUAA_JWT;
  }
  const attr = (user && user.attr) || {};
  if (typeof attr.sapSessionId === 'string' && attr.sapSessionId.trim()) {
    return TRUSTED_AUTH_SOURCES.SAP_SESSION;
  }
  const rawReq = req && req._ && req._.req;
  if ((rawReq && rawReq._verifiedBearerToken) || attr.auth_source === 'local-token') {
    return TRUSTED_AUTH_SOURCES.LOCAL_TOKEN;
  }
  return TRUSTED_AUTH_SOURCES.CAP_AUTH;
}

/**
 * Verifies that `req.user` represents an authenticated, server-constructed CAP principal rather than
 * an anonymous user, privileged bypass user, or forged plain object.
 *
 * @param {object} req
 * @returns {{ trusted: boolean, authenticated: boolean, status: string, reason: string, userId: string|null, authSource: string|null }}
 */
function verifyAuthenticatedPrincipal(req) {
  const user = req && req.user;
  if (!user || typeof user !== 'object') {
    return {
      trusted: false,
      authenticated: false,
      status: PRINCIPAL_TRUST_STATUS.UNAUTHENTICATED,
      reason: 'MISSING_USER',
      userId: null,
      authSource: null
    };
  }

  const userId = _cleanString(user.id) || _cleanString(user.name);
  if (user._is_anonymous === true || !userId || userId.toLowerCase() === 'anonymous') {
    return {
      trusted: false,
      authenticated: false,
      status: PRINCIPAL_TRUST_STATUS.UNAUTHENTICATED,
      reason: 'ANONYMOUS_USER',
      userId: null,
      authSource: null
    };
  }

  if (user._is_privileged === true || userId.toLowerCase() === 'privileged') {
    return {
      trusted: false,
      authenticated: true,
      status: PRINCIPAL_TRUST_STATUS.UNTRUSTED_PRINCIPAL,
      reason: 'PRIVILEGED_PSEUDO_USER_REJECTED',
      userId,
      authSource: null
    };
  }

  if (!_hasTrustedUserPrototype(user)) {
    return {
      trusted: false,
      authenticated: false,
      status: PRINCIPAL_TRUST_STATUS.UNTRUSTED_PRINCIPAL,
      reason: 'UNTRUSTED_IDENTITY_OBJECT',
      userId,
      authSource: null
    };
  }

  if (typeof user.is !== 'function' || user.is('authenticated-user') !== true) {
    return {
      trusted: false,
      authenticated: false,
      status: PRINCIPAL_TRUST_STATUS.UNTRUSTED_PRINCIPAL,
      reason: 'MISSING_AUTHENTICATED_USER_CLAIM',
      userId,
      authSource: null
    };
  }

  return {
    trusted: true,
    authenticated: true,
    status: PRINCIPAL_TRUST_STATUS.TRUSTED,
    reason: 'VERIFIED_SERVER_IDENTITY',
    userId,
    authSource: _detectAuthSource(req, user)
  };
}

function _extractRawDeclaredRoleNames(user) {
  const out = new Set();
  if (!user || typeof user !== 'object') return out;
  if (Array.isArray(user.roles)) {
    for (const r of user.roles) {
      if (typeof r === 'string' && r.trim()) out.add(r.trim());
    }
  } else if (user.roles && typeof user.roles === 'object') {
    for (const [roleName, enabled] of Object.entries(user.roles)) {
      if (enabled && typeof roleName === 'string' && roleName.trim()) {
        out.add(roleName.trim());
      }
    }
  }
  return out;
}

/**
 * Resolves verified DB role codes from an authenticated CAP request without trusting unverified claims
 * or unmapped role names.
 *
 * @param {object} req
 * @param {object} [options]
 * @param {Iterable<string>|Set<string>|Map<string, any>} options.activeDbRoles - Roles verified to exist in `saps4hana.authorization.Role`
 * @returns {{
 *   trusted: boolean,
 *   authenticated: boolean,
 *   status: string,
 *   reason: string,
 *   userId: string|null,
 *   authSource: string|null,
 *   capRoles: string[],
 *   mappedDbRoles: string[],
 *   rejectedClaims: Array<{ claim: string, reason: string }>
 * }}
 */
function mapCapRolesToDbRoles(req, { activeDbRoles } = {}) {
  const verification = verifyAuthenticatedPrincipal(req);
  if (!verification.trusted) {
    return {
      ...verification,
      capRoles: [],
      mappedDbRoles: [],
      rejectedClaims: []
    };
  }

  const dbRoleSet = activeDbRoles instanceof Set
    ? activeDbRoles
    : new Set(Array.isArray(activeDbRoles) ? activeDbRoles : []);

  if (dbRoleSet.size === 0) {
    return {
      ...verification,
      trusted: false,
      status: PRINCIPAL_TRUST_STATUS.UNTRUSTED_PRINCIPAL,
      reason: 'EMPTY_DB_ROLE_CATALOGUE',
      capRoles: [],
      mappedDbRoles: [],
      rejectedClaims: []
    };
  }

  const user = req.user;
  const capRoles = [];
  const mappedDbRoles = [];
  const rejectedClaims = [];

  for (const [capRole, dbRoleCode] of Object.entries(CAP_TO_DB_ROLE_MAP)) {
    if (user.is(capRole) !== true) continue;
    capRoles.push(capRole);
    if (dbRoleSet.has(dbRoleCode)) {
      mappedDbRoles.push(dbRoleCode);
    } else {
      rejectedClaims.push({ claim: capRole, reason: 'MISSING_DB_ROLE' });
    }
  }

  // Record any declared roles on req.user that were not accepted by the explicit allowlist.
  const declared = _extractRawDeclaredRoleNames(user);
  for (const claim of declared) {
    if (PSEUDO_ROLES.has(claim)) continue;
    if (!Object.prototype.hasOwnProperty.call(CAP_TO_DB_ROLE_MAP, claim)) {
      rejectedClaims.push({ claim, reason: 'UNMAPPED_CAP_ROLE' });
    }
  }

  const uniqueCapRoles = [...new Set(capRoles)].sort();
  const uniqueDbRoles = [...new Set(mappedDbRoles)].sort();

  return {
    ...verification,
    capRoles: uniqueCapRoles,
    mappedDbRoles: uniqueDbRoles,
    rejectedClaims
  };
}

module.exports = {
  TRUSTED_AUTH_SOURCES,
  PRINCIPAL_TRUST_STATUS,
  CAP_TO_DB_ROLE_MAP,
  verifyAuthenticatedPrincipal,
  mapCapRolesToDbRoles
};
