'use strict';

const cds = require('@sap/cds');
const sapSessionStore = require('./sapSessionStore');
const { isBtp } = require('../common/runtimeMode');

const SESSION_COOKIE_NAME = 'saps4_sid';
const LOCALHOST_NAMES = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);

function parseCookies(cookieHeader) {
  const cookies = Object.create(null);
  if (!cookieHeader || typeof cookieHeader !== 'string') return cookies;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const name = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!name) continue;
    // A malformed value (e.g. another app's "x=100%") must not fail every request: skip that cookie.
    try { cookies[name] = decodeURIComponent(val); } catch { /* skip malformed cookie */ }
  }
  return cookies;
}

function extractSessionId(req) {
  if (!req) return null;
  if (req.sapSessionId) return req.sapSessionId;
  const cookies = parseCookies(req.headers && req.headers.cookie);
  const sid = cookies[SESSION_COOKIE_NAME];
  return sid && /^[a-f0-9]{64}$/i.test(sid) ? sid : null;
}

function _trustsProxy(req) {
  const tp = req && req.app && typeof req.app.get === 'function' ? req.app.get('trust proxy') : false;
  return Boolean(tp);
}

function _requestHostname(req) {
  const forwarded = _trustsProxy(req) ? req.headers['x-forwarded-host'] : null;
  const hostHeader = (req && req.headers && (forwarded || req.headers.host)) || '';
  const first = String(hostHeader).split(',')[0].trim().toLowerCase();
  if (!first) return String((req && req.hostname) || '').toLowerCase();
  if (first.startsWith('[')) {
    const end = first.indexOf(']');
    return end > 0 ? first.slice(0, end + 1) : first;
  }
  return first.split(':')[0];
}

function isLocalhostRequest(req) {
  const host = _requestHostname(req);
  return LOCALHOST_NAMES.has(host);
}

function isHttpsRequest(req) {
  if (!req) return false;
  if (req.secure === true) return true;
  if (req.connection && req.connection.encrypted) return true;
  if (!_trustsProxy(req)) return false;
  const proto = String((req.headers && req.headers['x-forwarded-proto']) || '').split(',')[0].trim().toLowerCase();
  return proto === 'https';
}

/**
 * Enforces HTTPS for all non-localhost requests (Requirement 8).
 */
function requireHttpsOutsideLocalhost(req, res, next) {
  if (process.env.NODE_ENV === 'test') return next();
  if (isLocalhostRequest(req) || isHttpsRequest(req)) return next();
  return res.status(403).json({
    error: {
      code: 'HTTPS_REQUIRED',
      message: 'HTTPS is required outside localhost.'
    }
  });
}

function _appendSetCookie(res, cookieStr) {
  if (!res || typeof res.setHeader !== 'function') return;
  const prev = typeof res.getHeader === 'function' ? res.getHeader('Set-Cookie') : undefined;
  if (!prev) {
    res.setHeader('Set-Cookie', cookieStr);
  } else if (Array.isArray(prev)) {
    res.setHeader('Set-Cookie', [...prev, cookieStr]);
  } else {
    res.setHeader('Set-Cookie', [String(prev), cookieStr]);
  }
}

function _shouldSetSecureFlag(req) {
  return isHttpsRequest(req) || !isLocalhostRequest(req);
}

function setSessionCookie(req, res, sessionId, maxAgeSeconds = 8 * 60 * 60) {
  const parts = [
    `${SESSION_COOKIE_NAME}=${encodeURIComponent(sessionId)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(Number(maxAgeSeconds) || 0))}`
  ];
  if (_shouldSetSecureFlag(req)) parts.push('Secure');
  _appendSetCookie(res, parts.join('; '));
}

function clearSessionCookie(req, res) {
  const parts = [
    `${SESSION_COOKIE_NAME}=`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    'Max-Age=0'
  ];
  if (_shouldSetSecureFlag(req)) parts.push('Secure');
  _appendSetCookie(res, parts.join('; '));
}

/**
 * The roles a session grants on this request, or null when it may no longer be used.
 *
 * @param {{username: string, roles: string[], roleSource?: string, rolesValidUntil?: string|null}} session
 * @returns {string[]|null}
 */
function sessionRoles(session) {
  const { currentRoles } = require('./localTokenUtil');
  const { isSapDatePast } = require('./sapRoleMapper');
  const { isIsolatedTestProfile } = require('./mockUserPasswords');
  if (session.rolesValidUntil && isSapDatePast(session.rolesValidUntil)) return null;
  if (isIsolatedTestProfile(process.env)) return [...session.roles];
  const roles = currentRoles({ user_name: session.username, role_source: session.roleSource || undefined }, session.roles);
  if (!roles) return null;
  return require('./permissions').withImpliedRoles(roles);
}

/**
 * The user attributes of a session: the logon name and, for an SAP-mapped user, the plant and warehouse scope fixed at
 * sign-in from the SAP authorization data of the user's roles (srv/auth/sapRoleMapper.js). They feed srv/auth/scope.js; "*" means every plant / warehouse. No scope
 * recorded -> no Plant attribute, so a non-Admin sees no plant-scoped data (fail closed).
 */
function sessionAttr(session) {
  const attr = { logon_name: session.username };
  // The SAP user is the app principal wherever sign-in is the SAP login, i.e. everywhere but BTP (XSUAA).
  if (!isBtp() && session.username) {
    attr.local_principal_id = String(session.username).trim().toUpperCase();
  }
  if (session.scope) {
    if (session.scope.plants.length) attr.Plant = [...session.scope.plants];
    if (session.scope.warehouses.length) attr.WarehouseNumber = [...session.scope.warehouses];
    // Per-role scope: capEnforcer limits each request to the scope of the roles that grant the service it calls.
    if (session.scope.byRole) attr.RoleScope = session.scope.byRole;
  }
  // PM notification types checked in SAP at sign-in (srv/pm/maintenance-notification/notificationTypeScope.js).
  if (session.pmNotificationTypes) {
    attr.PmNotificationTypes = [...session.pmNotificationTypes.types];
    attr.PmNotificationTypesCheck = session.pmNotificationTypes.ok ? 'OK' : 'FAILED';
  }
  return attr;
}

/**
 * Middleware: attaches req.user and req.sapSessionId from the HttpOnly saps4_sid cookie.
 */
function applySessionCookie(req, res, next) {
  if (!req || req._sessionCookieApplied) return next();
  req._sessionCookieApplied = true;
  const sid = extractSessionId(req);
  if (!sid) return next();

  const session = sapSessionStore.getSession(sid);
  if (!session && sapSessionStore.hasPersistence()) {
    // Not in memory: after a restart the session may be saved in the database (srv/auth/sessionPersistence.js).
    return sapSessionStore.restore(sid).then((restored) => {
      const loaded = restored ? sapSessionStore.getSession(sid) : null;
      if (!loaded) clearSessionCookie(req, res);
      return loaded ? _attachSession(req, res, next, sid, loaded) : next();
    }, (err) => {
      // Database unreachable: this request is not signed in, but the cookie is kept for when it is back.
      require('../common/logger')('auth').warn(`A saved session could not be read: ${err.message}`);
      return next();
    });
  }
  if (!session) {
    clearSessionCookie(req, res);
    return next();
  }
  return _attachSession(req, res, next, sid, session);
}

function _attachSession(req, res, next, sid, session) {
  // The roles of the session are checked again on every request, as for a token (localTokenUtil.currentRoles):
  // a user taken off a sign-in list or out of APP_ADMIN_USERS loses access at once, not when the session ends,
  // and a session whose SAP-mapped roles have passed their SAP end date (TO_DAT) is ended.
  const roles = sessionRoles(session);
  if (!roles) {
    sapSessionStore.destroySession(sid).catch(() => {});
    clearSessionCookie(req, res);
    return next();
  }

  req.sapSessionId = sid;
  if (!req.user || req.user._is_anonymous) {
    const roleMap = {};
    for (const r of roles) roleMap[r] = 1;
    req.user = new cds.User({
      id: session.username,
      roles: roleMap,
      attr: sessionAttr(session),
      sapSessionId: sid
    });
    req.user.sapSessionId = sid;
  } else {
    req.user.sapSessionId = sid;
  }
  return next();
}

module.exports = {
  SESSION_COOKIE_NAME,
  parseCookies,
  extractSessionId,
  isLocalhostRequest,
  isHttpsRequest,
  requireHttpsOutsideLocalhost,
  setSessionCookie,
  clearSessionCookie,
  applySessionCookie,
  sessionRoles,
  sessionAttr
};
