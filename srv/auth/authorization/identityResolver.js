'use strict';

/**
 * Identity resolution boundary for the authorization engine.
 *
 * Wraps srv/auth/userIdentity.js for runtime/SAP correlation while keeping canonical DB principal
 * resolution strict: never infer UserRole.principalId from mutable email prefixes, logon-name
 * heuristics, or non-production fallback users.
 */

const { resolveUserIdentity } = require('../userIdentity');
const { isBtp } = require('../../common/runtimeMode');

const PRINCIPAL_STATUS = Object.freeze({
  RESOLVED: 'RESOLVED',
  UNRESOLVED_CANONICAL_PRINCIPAL: 'UNRESOLVED_CANONICAL_PRINCIPAL',
  UNAUTHENTICATED: 'UNAUTHENTICATED'
});

function _cleanString(value) {
  if (typeof value !== 'string') return '';
  const trimmed = value.trim();
  return trimmed && trimmed.toLowerCase() !== 'anonymous' ? trimmed : '';
}

function _isAuthenticatedRequest(req) {
  if (!req || !req.user) return false;
  if (req.user._is_anonymous) return false;
  return Boolean(_cleanString(req.user.id) || _cleanString(req.user.name));
}

function _safeRuntimeIdentity(req) {
  try {
    return resolveUserIdentity(req);
  } catch {
    return null;
  }
}

/**
 * Resolves only an explicit immutable external principal identifier.
 *
 * @param {object} req
 * @param {object} [options]
 * @param {(req: object) => string|null|undefined} [options.resolvePrincipalId]
 * @returns {{ principalId: string|null, principalSource: string|null, principalStatus: string }}
 */
function resolvePrincipal(req, options = {}) {
  if (!_isAuthenticatedRequest(req)) {
    return {
      principalId: null,
      principalSource: null,
      principalStatus: PRINCIPAL_STATUS.UNAUTHENTICATED
    };
  }

  if (typeof options.resolvePrincipalId === 'function') {
    const customId = _cleanString(options.resolvePrincipalId(req));
    if (customId) {
      return {
        principalId: customId,
        principalSource: 'customPrincipalMapper',
        principalStatus: PRINCIPAL_STATUS.RESOLVED
      };
    }
  }

  // local_principal_id comes only from the app's own SAP sign-in (sessionCookie.js); on BTP the attributes come from
  // XSUAA tokens and the claim is not trusted.
  const onBtp = isBtp({ ...process.env, ...(options.nodeEnv ? { NODE_ENV: options.nodeEnv } : {}) });
  const attr = (req.user && req.user.attr) || {};
  const claimCandidates = [
    ['attr.user_uuid', attr.user_uuid],
    ['attr.xs_user_id', attr.xs_user_id],
    ['attr.sub', attr.sub]
  ];
  if (!onBtp && attr.local_principal_id) {
    claimCandidates.push(['attr.local_principal_id', String(attr.local_principal_id).trim().toUpperCase()]);
  }
  for (const [source, candidate] of claimCandidates) {
    const cleaned = _cleanString(candidate);
    if (cleaned) {
      return {
        principalId: cleaned,
        principalSource: source,
        principalStatus: PRINCIPAL_STATUS.RESOLVED
      };
    }
  }

  return {
    principalId: null,
    principalSource: null,
    principalStatus: PRINCIPAL_STATUS.UNRESOLVED_CANONICAL_PRINCIPAL
  };
}

/**
 * Resolves full request identity context combining runtime identity and canonical principal state.
 *
 * @param {object} req
 * @param {object} [options]
 * @param {(req: object) => string|null|undefined} [options.resolvePrincipalId]
 * @param {string} [options.nodeEnv]
 * @returns {{ authenticated: boolean, runtimeIdentity: string|null, principalId: string|null, principalSource: string|null, principalStatus: string, isProduction: boolean }}
 */
function resolveIdentityContext(req, options = {}) {
  const isProduction = (options.nodeEnv || process.env.NODE_ENV) === 'production';
  const authenticated = _isAuthenticatedRequest(req);
  const runtimeIdentity = authenticated || !isProduction ? _safeRuntimeIdentity(req) : null;
  const principal = resolvePrincipal(req, options);

  return {
    authenticated,
    runtimeIdentity,
    principalId: principal.principalId,
    principalSource: principal.principalSource,
    principalStatus: principal.principalStatus,
    isProduction
  };
}

module.exports = {
  PRINCIPAL_STATUS,
  resolvePrincipal,
  resolveIdentityContext
};
