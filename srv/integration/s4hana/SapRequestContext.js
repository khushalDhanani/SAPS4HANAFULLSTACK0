'use strict';

const cds = require('@sap/cds');
const sapSessionStore = require('../../auth/sapSessionStore');
const { extractSessionId } = require('../../auth/sessionCookie');
const { extractUserJwt } = require('./S4HttpUtils');
const { isBtp } = require('../../common/runtimeMode');

function _unauthorized(message = 'Authentication required. Please sign in with your SAP credentials.') {
  const err = new Error(message);
  err.status = 401;
  err.statusCode = 401;
  err.code = 'SAP_SESSION_REQUIRED';
  return err;
}

/**
 * The session is signed in but holds no SAP password: the server restarted since sign-in (srv/auth/sapSessionStore.js
 * restore). The X-SAP-Password: Required header tells the UI to ask for the password (reauthenticate action) and is set
 * here because handlers re-raise the error with its text only (srv/common/sapRequestError.js).
 */
function _passwordRequired() {
  const res = cds.context && cds.context.http && cds.context.http.res;
  if (res && !res.headersSent && typeof res.setHeader === 'function') res.setHeader('X-SAP-Password', 'Required');
  const err = _unauthorized('The server was updated: enter your SAP password again to continue. If no password dialog opens, reload the page.');
  err.code = 'SAP_PASSWORD_REQUIRED';
  return err;
}

function getCurrentSessionId(options = {}) {
  if (options.sapSessionId) return options.sapSessionId;
  const ctx = cds.context;
  if (!ctx) return null;
  if (ctx.user && ctx.user.sapSessionId) return ctx.user.sapSessionId;
  const rawReq = ctx.http && ctx.http.req;
  if (rawReq) {
    return rawReq.sapSessionId || extractSessionId(rawReq) || null;
  }
  return null;
}

/**
 * Returns an isolated cache namespace for the current user session or system context.
 * Prevents one user's cached SAP data from ever serving another user.
 */
function currentCacheScope(options = {}) {
  const sid = getCurrentSessionId(options);
  if (sid) return `sid:${sid}`;

  const ctx = cds.context;
  const user = ctx && ctx.user;
  if (user && !user._is_anonymous && user.id) {
    return `usr:${String(user.id).toUpperCase()}`;
  }
  if (ctx && ctx.http && ctx.http.req) {
    return 'anon';
  }
  return 'sys';
}

/**
 * Shared SAP credential resolver for all OData and RFC/BAPI calls.
 *
 * - User HTTP requests MUST have an active per-user SAP session (or a userJwt on BTP).
 * - Missing or expired sessions reject with HTTP 401; never falls back to S4_USERNAME / S4_PASSWORD.
 * - Background jobs / health / CLI (no HTTP request, or allowSystemCredentials: true) may use system credentials.
 *
 * @param {object} [options]
 * @returns {{ mode: 'system'|'explicit'|'userJwt'|'session', username?: string, password?: string, sapClient?: string, sessionId?: string, userJwt?: string, destination?: object }}
 */
function resolveSapAuth(options = {}) {
  const env = options.env || process.env;
  const isProd = String(env.NODE_ENV || '').trim().toLowerCase() === 'production';
  const hasHttpRequest = Boolean(cds.context && cds.context.http && cds.context.http.req);

  if (options.allowSystemCredentials === true) {
    return { mode: 'system' };
  }

  // In production, every non-HTTP call must explicitly opt in before selecting
  // credentials, including a user JWT passed from a background context.
  if (isProd && !hasHttpRequest) {
    const err = new Error('A production SAP call without an HTTP request context must explicitly set allowSystemCredentials: true.');
    err.status = 403;
    err.statusCode = 403;
    err.code = 'SAP_SYSTEM_CREDENTIALS_NOT_ALLOWED';
    throw err;
  }

  if (options.destination || (options.username && options.password)) {
    return {
      mode: 'explicit',
      destination: options.destination,
      username: options.username,
      password: options.password,
      sapClient: options.sapClient
    };
  }

  // Only BTP verifies (XSUAA) and forwards the caller's JWT. Self-hosted production never does: an unverified Bearer
  // header must not replace the user's SAP session, because the connection user would then make the call.
  const userJwt = extractUserJwt(options);
  if (userJwt && isBtp(env)) {
    return { mode: 'userJwt', userJwt };
  }

  const sid = getCurrentSessionId(options);
  if (sid) {
    const creds = sapSessionStore.getCredentials(sid);
    if (!creds) {
      if (sapSessionStore.needsPassword(sid)) throw _passwordRequired();
      throw _unauthorized('Your SAP session has expired. Please sign in again.');
    }
    return {
      mode: 'session',
      sessionId: creds.sessionId,
      username: creds.username,
      password: creds.password,
      sapClient: creds.sapClient
    };
  }

  // User request with no active SAP session: reject with 401 (no S4_USERNAME fallback)
  const isTestEnv = String(env.NODE_ENV || '').trim().toLowerCase() === 'test';
  if (options.requireSession === true || (hasHttpRequest && !isTestEnv)) {
    throw _unauthorized('Authentication required. Please sign in with your SAP credentials.');
  }

  // Non-HTTP background jobs / CLI / isolated unit tests
  if (userJwt) {
    return { mode: 'userJwt', userJwt };
  }
  return { mode: 'system' };
}

async function runRemoteService(service, query, options = {}) {
  const sapAuth = resolveSapAuth(options);
  if (sapAuth.mode === 'session' || (sapAuth.mode === 'explicit' && sapAuth.username && sapAuth.password)) {
    const authHeader = 'Basic ' + Buffer.from(`${sapAuth.username}:${sapAuth.password}`).toString('base64');
    if (typeof service.send === 'function') {
      return service.send({
        query,
        headers: {
          Authorization: authHeader,
          ...(sapAuth.sapClient ? { 'sap-client': sapAuth.sapClient } : {})
        }
      });
    }
  }
  return service.run(query);
}

module.exports = {
  getCurrentSessionId,
  currentCacheScope,
  resolveSapAuth,
  runRemoteService
};
