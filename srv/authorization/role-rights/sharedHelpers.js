'use strict';

/**
 * Shared request/validation helpers for role-rights authorization handlers.
 */

const { resolveIdentityContext } = require('../../auth/authorization/identityResolver');

function rejectRequest(req, status, message) {
  if (req && typeof req.reject === 'function') {
    return req.reject(status, message);
  }
  const err = new Error(message);
  err.statusCode = status;
  err.status = status;
  throw err;
}

function actorOf(req) {
  const identity = resolveIdentityContext(req);
  return {
    actor: identity.runtimeIdentity || 'SYSTEM',
    principalId: identity.principalId
  };
}

function requireText(req, value, fieldName) {
  const clean = typeof value === 'string' ? value.trim() : '';
  if (!clean) rejectRequest(req, 400, `${fieldName} is required`);
  return clean;
}

module.exports = {
  rejectRequest,
  actorOf,
  requireText
};
