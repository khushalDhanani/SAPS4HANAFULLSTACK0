'use strict';

const cds = require('@sap/cds');

/**
 * CAP auth for self-hosted production (cds.requires.auth.impl under the [selfhosted] profile, srv/common/runtimeMode.js).
 * Users sign in with their SAP user (srv/auth-service.js login); sessionCookie.applySessionCookie, registered before
 * 'auth' (server.js), then sets req.user and req.sapSessionId from the HttpOnly session cookie. This middleware accepts
 * that user only. There are no mocked users, no HTTP Basic and no bearer tokens (none are issued in production), so
 * every other request is anonymous and CAP's @requires answers 401.
 */
module.exports = function selfHostedAuth(req, res, next) {
  const signedIn = Boolean(req.sapSessionId) && req.user && !req.user._is_anonymous;
  if (!signedIn) req.user = cds.User.anonymous;
  cds.context.user = req.user;
  next();
};
