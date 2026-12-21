'use strict';

/**
 * CSRF protection for cookie-authenticated writes (RBAC audit F5, 2026-12-08).
 *
 * The browser sends the HttpOnly saps4_sid session cookie on its own, so a write that authenticates with it must also
 * carry an X-CSRF-Token header that only a page of this app can read. The token is an HMAC of the session id with the
 * session's own random key (srv/auth/sapSessionStore.js csrfKey). The key is saved with the session where sessions
 * survive a restart (srv/auth/sessionPersistence.js), so the token does too; it is bound to the session either way.
 * A session id with no session in memory gets an HMAC with a per-process secret (worth nothing after a restart).
 *
 * Checked: POST, PUT, PATCH and DELETE that carry a valid session cookie (req.sapSessionId, set by
 * sessionCookie.applySessionCookie) and no verified bearer token.
 * Not checked: reads; requests without a session (e.g. the sign-in action); requests authenticated by a verified
 * bearer token, which a browser never attaches by itself. On BTP the approuter validates CSRF and there is no session
 * cookie, so this check does not apply there.
 *
 * A refusal answers 403 with "X-CSRF-Token: Required"; the frontend (app/fiori-app/webapp/service/ODataClient.js)
 * then fetches a fresh token once and retries.
 */

const crypto = require('node:crypto');
const sapSessionStore = require('./sapSessionStore');

const SECRET = crypto.randomBytes(32);
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * @param {string} sessionId
 * @returns {string} the CSRF token of the session (hex)
 */
function tokenForSession(sessionId) {
  const key = sapSessionStore.csrfKey(sessionId);
  return crypto.createHmac('sha256', key ? Buffer.from(key, 'hex') : SECRET).update(String(sessionId)).digest('hex');
}

function _sameToken(presented, expected) {
  const a = Buffer.from(String(presented || ''), 'utf8');
  const b = Buffer.from(expected, 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/**
 * Middleware: answers "X-CSRF-Token: Fetch" with the session's token, or a random one (worth nothing) when there is
 * no session yet. Must run after sessionCookie.applySessionCookie.
 */
function issueCsrfToken(req, res, next) {
  const header = req.headers && req.headers['x-csrf-token'];
  if (typeof header === 'string' && header.toLowerCase() === 'fetch') {
    const token = req.sapSessionId ? tokenForSession(req.sapSessionId) : crypto.randomBytes(32).toString('hex');
    res.setHeader('X-CSRF-Token', token);
  }
  next();
}

/**
 * Whether a request must present the session's CSRF token.
 *
 * @param {object} req
 * @returns {boolean}
 */
function requiresCsrfCheck(req) {
  const method = String((req && req.method) || '').toUpperCase();
  if (SAFE_METHODS.has(method)) return false;
  if (!req.sapSessionId) return false;
  if (req._verifiedBearerToken) return false;
  return true;
}

/**
 * Middleware: refuses a cookie-authenticated write without the session's token. Must run after
 * sessionCookie.applySessionCookie and localTokenUtil.applyBearerToken.
 */
function verifyCsrfToken(req, res, next) {
  if (!requiresCsrfCheck(req)) return next();
  if (_sameToken(req.headers['x-csrf-token'], tokenForSession(req.sapSessionId))) return next();
  res.setHeader('X-CSRF-Token', 'Required');
  res.status(403).json({ error: { code: '403', message: 'CSRF token validation failed. Reload the page and try again.' } });
  return undefined;
}

module.exports = { tokenForSession, issueCsrfToken, requiresCsrfCheck, verifyCsrfToken };
