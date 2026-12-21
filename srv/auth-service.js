const cds = require("@sap/cds");
const authAdapter = require("./integration/s4hana/AuthAdapter");
const localTokenUtil = require("./auth/localTokenUtil");
const { resolveUserIdentity } = require("./auth/userIdentity");
const s4Config = require("./common/s4Config");
const { runtimeMode, isBtp } = require("./common/runtimeMode");
const loginThrottle = require("./auth/loginThrottle");
const {
  resolveAppUser, isAllowAnySapUser, getExplicitAppUserRoles, holdsConfiguredAdmin,
  parseAppUserRoles, parseAdminUsers, loadUsersFile
} = require("./auth/appUsers");
const {
  isRoleAssignmentValidToday,
  fetchAndMapRolesDetailed,
  createRfcFetchDetail,
  createRfcCapabilityReader
} = require("./auth/sapRoleMapper");
const { userRoleAssignmentsEnforced, prepareAuthorizationDatabase } = require("./auth/authorization/capEnforcer");
const { getSharedAuthorizationCache } = require("./auth/authorization/authorizationCache");
const {
  normalizePrincipalId,
  reconcileSapRolesAtSignIn,
  readEffectiveUserRoles
} = require("./authorization/userRoleSync");
const sapSessionStore = require("./auth/sapSessionStore");
const sessionCookie = require("./auth/sessionCookie");
const LOG = require("./common/logger")("auth");
const { actionRoles, routeAccess, withImpliedRoles } = require("./auth/permissions");
const loginPerfDiagnostics = require('./common/loginPerfDiagnostics');

const SIGN_IN_UNAVAILABLE = "Sign-in is temporarily unavailable. Please try again in a few minutes.";

/**
 * CAP Authentication Service Handler
 *
 * In deployed environments, authentication is managed exclusively via SAP BTP XSUAA SSO,
 * and user identity is read via getUserInfo().
 * Custom username/password login is strictly gated to local development when the dev issuer
 * is explicitly enabled via ENABLE_DEV_TOKEN_ISSUER=true and LOCAL_AUTH_SECRET.
 */
module.exports = class AuthServiceHandler extends cds.ApplicationService {
  /**
   * Configuration that cannot work as written, reported once at startup as warnings (never an error):
   *   - the SAP connection user (S4_USERNAME) named in APP_ADMIN_USERS, APP_USER_ROLES, or APP_USERS_FILE:
   *     the login action refuses that name in every branch, so the entry has no effect.
   * The messages name settings and user names, never a password.
   *
   * @param {NodeJS.ProcessEnv} [env]
   * @param {object} [fsImpl] - injectable fs for tests
   * @returns {string[]}
   */
  static startupWarnings(env = process.env, fsImpl) {
    const warnings = [];
    const admins = parseAdminUsers(env);
    let listed = new Map();
    try { listed = parseAppUserRoles(env); } catch (_) { /* reported by server.js at startup */ }
    let fromFile = new Map();
    try { fromFile = loadUsersFile(env, fsImpl); } catch (_) { /* reported by server.js at startup */ }

    const sConnUser = String(env.S4_USERNAME || "").trim().toLowerCase();
    if (sConnUser) {
      const where = [];
      if (admins.has(sConnUser)) where.push("APP_ADMIN_USERS");
      if (listed.has(sConnUser)) where.push("APP_USER_ROLES");
      if (fromFile.has(sConnUser)) where.push("APP_USERS_FILE");
      if (where.length) {
        warnings.push(
          `The SAP connection user (S4_USERNAME) is named in ${where.join(" and ")}, but it can never sign in: ` +
          "the login action refuses its name. Use a technical SAP user for the connection, or name a personal user there."
        );
      }
    }
    return warnings;
  }

  /**
   * For a MaintenanceUser who is not Admin: the PM notification types SAP lets the user create, as
   * { ok: true, types }; { ok: false, types: [] } when the check fails (fail closed, logged); null otherwise.
   */
  async _checkNotificationTypes(sUser, aRoles) {
    if (!aRoles.includes("MaintenanceUser") || aRoles.includes("Admin")) return null;
    try {
      const types = await this._fetchNotificationTypes(sUser);
      return { ok: true, types: Array.isArray(types) ? types : [] };
    } catch (err) {
      LOG.warn(`login: PM notification types of '${String(sUser).toLowerCase()}' could not be checked in SAP; none allowed this session: ${String(err && err.message || err).split("\n")[0]}`);
      return { ok: false, types: [] };
    }
  }

  async init() {
    for (const sWarning of AuthServiceHandler.startupWarnings(process.env)) LOG.warn(sWarning);
    this._fetchDetail = createRfcFetchDetail(process.env);
    // SAP authorization data of the user's roles (READ-ONLY), from which sign-in derives the app roles.
    this._capabilityReader = this._fetchDetail ? createRfcCapabilityReader(process.env) : null;
    // PM notification types the user may create, checked in SAP at sign-in (MaintenanceUser only).
    this._fetchNotificationTypes = (sUser) => {
      const MaintenanceNotificationAdapter = require("./integration/s4hana/pm/maintenance-notification/MaintenanceNotificationAdapter");
      this._pmAdapter = this._pmAdapter || new MaintenanceNotificationAdapter();
      return this._pmAdapter.getAuthorizedNotificationTypes(sUser);
    };
    this.on("getUserInfo", this._handleGetUserInfo.bind(this));
    this.on("getPermissions", () => Object.entries(actionRoles()).map(([action, roles]) => ({ action, roles })));
    this.on("getRouteAccess", () => routeAccess());
    this.on("login", (req) => {
      const httpReq = req.http?.req || req._?.req;
      const diagnosticContext = loginPerfDiagnostics.contextFromRequest(httpReq);
      return loginPerfDiagnostics.runWithContext(diagnosticContext, () => loginPerfDiagnostics.measure(
        'cap.login.total',
        () => this._handleLogin(req),
        { outcome: (result) => result && result.authenticated === false ? 'failure' : 'success' }
      ));
    });
    this.on("logout", this._handleLogout.bind(this));
    this.on("reauthenticate", this._handleReauthenticate.bind(this));
    await super.init();
  }

  async _handleGetUserInfo(req) {
    const user = req.user;
    if (!user || user._is_anonymous || user._sapLifecycleBlocked) {
      return {
        authenticated: false,
        message: user && user._sapLifecycleBlocked
          ? `SAP account status '${user._sapLifecycleBlocked}' prevents access.`
          : "Unauthenticated",
        username: "",
        avatarInitials: "",
        system: "",
        loginTimestamp: "",
        token: null,
        scopes: []
      };
    }

    let sUser = "User";
    try {
      sUser = resolveUserIdentity(req) || "User";
    } catch (_) {
      sUser = (user.attr?.logon_name || user.id || "User").trim();
    }
    const sCapitalized = sUser.charAt(0).toUpperCase() + sUser.slice(1);
    const sInitials = sCapitalized.substring(0, 2).toUpperCase();
    const sTimestamp = new Date().toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });

    let aRoles = [];
    if (Array.isArray(user.roles)) {
      aRoles = user.roles;
    } else if (user.roles && typeof user.roles === "object") {
      aRoles = Object.keys(user.roles);
    }

    const sSystem = isBtp() ? "S/4HANA (XSUAA SSO)" : s4Config.getSystemLabel();
    const sid = user.sapSessionId || null;

    return {
      authenticated: true,
      message: "Authenticated via XSUAA / SSO.",
      username: sUser,
      avatarInitials: sInitials,
      system: sSystem,
      loginTimestamp: sTimestamp,
      token: user.token || null,
      scopes: aRoles.map(r => r.startsWith("$XSAPPNAME.") ? r : `$XSAPPNAME.${r}`),
      sapPasswordRequired: Boolean(sid && sapSessionStore.needsPassword(sid))
    };
  }

  /**
   * After a server restart a saved session has no SAP password (srv/auth/sapSessionStore.js restore). SAP checks the
   * password of the session's own user, under the same failed sign-in limits as login; no role lookup is repeated.
   */
  async _handleReauthenticate(req) {
    const sid = req.user?.sapSessionId || null;
    const session = sid ? sapSessionStore.getSession(sid) : null;
    if (!session) return req.error(401, "Your session has ended. Please sign in again.");

    const sUser = session.username;
    const sPass = String(req.data?.password || "");
    if (!sPass.trim()) return { authenticated: false, message: "Password is required." };

    const oHttpReq = req.http?.req || req._?.req;
    const sClientIp = oHttpReq?.ip || "";
    if (!(await loginThrottle.ready())) return { authenticated: false, message: SIGN_IN_UNAVAILABLE };
    const throttle = loginThrottle.check(sUser, sClientIp);
    if (!throttle.allowed) {
      LOG.warn(`reauthenticate refused for ${sUser.toLowerCase()}: too many failed attempts`);
      const minutes = Math.max(1, Math.ceil(throttle.retryAfterSec / 60));
      return { authenticated: false, message: `Too many failed sign-in attempts. Try again in ${minutes} minute(s).` };
    }
    const release = loginThrottle.begin(sUser);
    try {
      // As in login: the password of the SAP connection user is never a user's password, and is not sent to SAP.
      const sConnPass = (process.env.S4_PASSWORD || "").trim();
      if (sConnPass && localTokenUtil.timingSafeEqual(sPass.trim(), sConnPass)) {
        await loginThrottle.recordFailure(sUser, sClientIp);
        return { authenticated: false, message: "Invalid password." };
      }
      const result = await authAdapter.validateCredentials(sUser, sPass, session.sapClient ? { client: session.sapClient } : {});
      if (!result || !result.authenticated) {
        const status = result && result.statusCode;
        if (!status || status === 401 || status === 403) await loginThrottle.recordFailure(sUser, sClientIp);
        return { authenticated: false, message: (result && result.message) || "Invalid password." };
      }
      await loginThrottle.recordSuccess(sUser);
      if (!sapSessionStore.setPassword(sid, sPass)) return req.error(401, "Your session has ended. Please sign in again.");
      return { authenticated: true, message: "SAP password accepted." };
    } finally {
      release();
    }
  }

  async _handleLogout(req) {
    const oHttpReq = req.http?.req || req._?.req;
    const oHttpRes = req.http?.res || req._?.res;
    const sid = sessionCookie.extractSessionId(oHttpReq) || req.user?.sapSessionId || null;
    // The cookie goes in any case: this browser is signed out even when the saved session cannot be deleted.
    if (oHttpRes) {
      sessionCookie.clearSessionCookie(oHttpReq, oHttpRes);
    }
    if (sid) {
      try {
        await sapSessionStore.destroySession(sid, { mustDelete: true });
      } catch (err) {
        LOG.warn(`logout incomplete: ${err.message}`);
        return req.error(503, "Sign-out could not be completed on the server.");
      }
    }
    return {
      authenticated: false,
      message: "Signed out successfully."
    };
  }

  async _handleLogin(req) {
    // The place _signIn holds in the failed sign-in limits is given back however the sign-in ends (throw included).
    const attempt = { release: () => {} };
    try {
      return await this._signIn(req, attempt);
    } finally {
      attempt.release();
    }
  }

  async _signIn(req, attempt) {
    // The SAP login is the sign-in of self-hosted production (srv/common/runtimeMode.js). It is disabled on BTP (XSUAA),
    // and elsewhere unless the dev token issuer or the cap-local stack is on.
    const mode = runtimeMode();
    const loginEnabled = mode === "selfhosted" ||
      (mode !== "btp" && (localTokenUtil.isDevTokenIssuerEnabled() || process.env.APP_ROLE === "cap-local"));
    if (!loginEnabled) {
      return req.error(
        403,
        "Custom username/password authentication is disabled in deployed environments. Authentication is enforced via SAP BTP XSUAA Single Sign-On."
      );
    }

    const { username, password } = req.data || {};
    const sRawUser = String(username || "").trim();
    if (!sRawUser) {
      return {
        authenticated: false,
        message: "Username is required."
      };
    }

    const isTestProfile = process.env.NODE_ENV === "test" || Boolean(process.env.JEST_WORKER_ID);
    const isCapLocal = process.env.APP_ROLE === "cap-local";
    let sUser = sRawUser;
    if (!isTestProfile && !isCapLocal) {
      try {
        sUser = sapSessionStore.normalizeSapUsername(sRawUser);
      } catch (e) {
        return {
          authenticated: false,
          message: e.message || "Invalid username or password."
        };
      }
    }
    const sUserLower = sUser.toLowerCase();
    // The password goes to SAP exactly as typed: SAP may accept leading or trailing spaces, so it is never trimmed.
    // Only an empty or all-blank password is refused here. The trimmed copy serves the two comparisons below only.
    const sPass = String(password || "");
    const sPassTrimmed = sPass.trim();

    if (!sPassTrimmed) {
      return {
        authenticated: false,
        message: "Password is required."
      };
    }

    // LOCAL_DEV_PASSWORD bypasses SAP only in isolated cap-local or Jest unit tests (never in live SAP dev/QA).
    const bLocalPasswordAllowed = isCapLocal || (process.env.NODE_ENV === "development" && Boolean(process.env.JEST_WORKER_ID));
    const sLocalDevPass = bLocalPasswordAllowed ? (process.env.LOCAL_DEV_PASSWORD || "").trim() : "";
    const bIsLocalDevPass = Boolean(sLocalDevPass) && localTokenUtil.timingSafeEqual(sPassTrimmed, sLocalDevPass);
    const bConfiguredAdmin = holdsConfiguredAdmin(sUser, cds.env?.requires?.auth);
    const oHttpReq = req.http?.req || req._?.req;
    const oHttpRes = req.http?.res || req._?.res;
    const sClientIp = oHttpReq?.ip || "";
    if (loginThrottle.proxyNotTrusted(oHttpReq)) {
      LOG.warn(
        "A sign-in request came through a reverse proxy (X-Forwarded-For) but TRUST_PROXY_HOPS is not set: all users " +
        "count as one address, so LOGIN_MAX_FAILURES_PER_IP failed sign-ins lock everybody out. " +
        "Set TRUST_PROXY_HOPS to the number of proxies in front of the app."
      );
    }
    const failed = async (message) => {
      await loginThrottle.recordFailure(sUser, sClientIp);
      return { authenticated: false, message };
    };

    // A failed attempt that cannot be counted durably could lock the user in SAP: SAP is not asked then.
    if (!(await loginThrottle.ready())) return { authenticated: false, message: SIGN_IN_UNAVAILABLE };

    // Before any credential check: a locked-out caller learns nothing and SAP sees no further logon attempt.
    const throttle = loginThrottle.check(sUser, sClientIp);
    if (!throttle.allowed) {
      LOG.warn(`login refused for ${sUserLower}: too many failed attempts${throttle.reason === 'total' ? ' (long-window limit, LOGIN_MAX_FAILURES_PER_USER_TOTAL)' : ''}`);
      const minutes = Math.max(1, Math.ceil(throttle.retryAfterSec / 60));
      const wait = minutes > 120 ? `${Math.ceil(minutes / 60)} hour(s)` : `${minutes} minute(s)`;
      return {
        authenticated: false,
        message: `Too many failed sign-in attempts. Try again in ${wait}.`
      };
    }
    // No await since check(): parallel attempts for one user cannot all pass it before SAP answers the first.
    attempt.release = loginThrottle.begin(sUser);

    // The SAP connection user (S4_USERNAME / S4_PASSWORD) is the technical logon the app itself uses. It is never an
    // application user: its name and its password are refused here, ahead of every branch and before SAP is asked.
    const sConnUser = (process.env.S4_USERNAME || "").trim().toLowerCase();
    const sConnPass = (process.env.S4_PASSWORD || "").trim();
    if ((sConnUser && sUserLower === sConnUser) || (sConnPass && localTokenUtil.timingSafeEqual(sPassTrimmed, sConnPass))) {
      LOG.warn(`login refused for ${sUserLower}: the name or the password of the SAP connection user was used`);
      return failed("Invalid username or password.");
    }

    let authResult;
    let devRoles;
    // Set when the roles were mapped from SAP at sign-in and are in no sign-in list: the token then records
    // that, so the per-request check (localTokenUtil.verifyToken) takes the roles from the token.
    let roleSource;
    let sRolesValidUntil = null;
    // Plant / warehouse scope derived from the SAP authorization data of an SAP-mapped user; none for a listed user.
    let oScope = null;
    let sapDetail = null;
    let sapLookupSucceeded = false;
    let sapRoleDerivationAttempted = false;
    const capturingFetchDetail = typeof this._fetchDetail === "function"
      ? async (targetUser) => {
          const detail = await this._fetchDetail(targetUser);
          sapDetail = detail;
          sapLookupSucceeded = true;
          return detail;
        }
      : null;

    if (process.env.APP_ROLE === "cap-local") {
      // The isolated Docker profile has no SAP connectivity or SAP credentials.
      devRoles = resolveAppUser(sUser, cds.env?.requires?.auth);
      if (!devRoles || !bIsLocalDevPass || bConfiguredAdmin) {
        if (devRoles && bIsLocalDevPass) LOG.warn(`login refused for ${sUserLower}: LOCAL_DEV_PASSWORD is not accepted for a user holding Admin`);
        return failed("Invalid local credentials. Use a whitelisted user without the Admin role and the configured LOCAL_DEV_PASSWORD.");
      }
      authResult = {
        authenticated: true,
        message: "Authentication successful (local development).",
        system: s4Config.getSystemLabel()
      };
    } else {
      // Role resolution once SAP has accepted the user's own password (docs/architecture/sign-in-and-roles.md):
      //   1. Admin only for a user named in APP_ADMIN_USERS;
      //   2. an override entry in APP_USER_ROLES / APP_USERS_FILE, when there is one;
      //   3. otherwise the app roles derived from the SAP authorization data of the user's SAP roles
      //      (sapCapabilityMatrix, the same derivation as the SAP sync; 'mapped' mode only — database/hybrid mode
      //      replaces these roles with the SAP_SYNC rows below);
      //   4. otherwise, or when SAP cannot be asked, APP_DEFAULT_ROLES.
      // A known user (any list, APP_ADMIN_USERS) may sign in whatever APP_ALLOW_ANY_SAP_USER says.
      devRoles = resolveAppUser(sUser, cds.env?.requires?.auth);

      if (!devRoles) {
        // When APP_ALLOW_ANY_SAP_USER=true, let SAP decide — read SAP roles or default
        if (!isAllowAnySapUser(process.env)) {
          return failed("Invalid username or password.");
        }
        // Validate against SAP first; if that fails, the user is simply refused.
        authResult = await loginPerfDiagnostics.measure('sap.http.credential_validation', () => authAdapter.validateCredentials(sUser, password), {
          outcome: (result) => result && result.authenticated ? 'success' : 'failure'
        });
        if (!authResult.authenticated) {
          const status = authResult.statusCode;
          if (!status || status === 401 || status === 403) await loginThrottle.recordFailure(sUser, sClientIp);
          return { authenticated: false, message: authResult.message || "Invalid username or password." };
        }
        // SAP accepted the user; derive roles from the SAP authorization data of their SAP roles, or fall back to default
        sapRoleDerivationAttempted = true;
        ({ roles: devRoles, validUntil: sRolesValidUntil, scope: oScope } = await loginPerfDiagnostics.measure('auth.sap_role_derivation', () => fetchAndMapRolesDetailed(sUser, capturingFetchDetail, process.env, undefined, undefined, this._capabilityReader), {
          outcome: () => sapLookupSucceeded ? 'success' : 'failure',
          eventError: () => sapLookupSucceeded ? null : Object.assign(new Error('SAP role lookup unavailable'), { code: 'RFC_ROLE_LOOKUP_UNAVAILABLE' })
        }));
        roleSource = localTokenUtil.ROLE_SOURCE_SAP;
        LOG.info(`login: ${sUserLower} not in explicit user source; roles assigned via SAP mapping / defaults`);
      } else if (bIsLocalDevPass) {
        // A whitelisted user authenticated by LOCAL_DEV_PASSWORD (bypasses SAP for dev convenience).
        if (bConfiguredAdmin) {
          // Not forwarded to SAP either: the shared password is not this user's SAP password.
          LOG.warn(`login refused for ${sUserLower}: LOCAL_DEV_PASSWORD is not accepted for a user holding Admin`);
          return failed("Invalid username or password.");
        }
        authResult = {
          authenticated: true,
          message: "Authentication successful (local development).",
          system: s4Config.getSystemLabel()
        };
      } else {
        // SAP checks the password. The connection password (S4_PASSWORD) was refused above.
        authResult = await loginPerfDiagnostics.measure('sap.http.credential_validation', () => authAdapter.validateCredentials(sUser, password), {
          outcome: (result) => result && result.authenticated ? 'success' : 'failure'
        });
        if (authResult.authenticated) {
          // Explicit entries in APP_USER_ROLES / APP_USERS_FILE still override.
          const explicit = getExplicitAppUserRoles(sUser, process.env);
          if (explicit && explicit.length) {
            devRoles = explicit;
            // When DB UserRole enforcement is active, also read SAP PFCG roles once to sync non-privileged SAP_SYNC rows.
            if (userRoleAssignmentsEnforced() && capturingFetchDetail) {
              sapRoleDerivationAttempted = true;
              const sapMapped = await loginPerfDiagnostics.measure('auth.sap_role_derivation', () => fetchAndMapRolesDetailed(sUser, capturingFetchDetail, process.env, undefined, undefined, this._capabilityReader), {
                outcome: () => sapLookupSucceeded ? 'success' : 'failure',
                eventError: () => sapLookupSucceeded ? null : Object.assign(new Error('SAP role lookup unavailable'), { code: 'RFC_ROLE_LOOKUP_UNAVAILABLE' })
              });
              if (sapMapped && sapMapped.roles) {
                devRoles = [...new Set([...explicit, ...sapMapped.roles])];
              }
            }
          } else {
            // Listed user without explicit APP_USER_ROLES / APP_USERS_FILE override: map from SAP!
            sapRoleDerivationAttempted = true;
            ({ roles: devRoles, validUntil: sRolesValidUntil, scope: oScope } = await loginPerfDiagnostics.measure('auth.sap_role_derivation', () => fetchAndMapRolesDetailed(sUser, capturingFetchDetail, process.env, undefined, undefined, this._capabilityReader), {
              outcome: () => sapLookupSucceeded ? 'success' : 'failure',
              eventError: () => sapLookupSucceeded ? null : Object.assign(new Error('SAP role lookup unavailable'), { code: 'RFC_ROLE_LOOKUP_UNAVAILABLE' })
            }));
            roleSource = localTokenUtil.ROLE_SOURCE_SAP;
          }
        }
      }
    }

    if (!authResult.authenticated) {
      // Only a refused logon counts; SAP being unreachable or misconfigured is not a failed attempt.
      const status = authResult.statusCode;
      if (!status || status === 401 || status === 403) await loginThrottle.recordFailure(sUser, sClientIp);
      return {
        authenticated: false,
        message: authResult.message || "Invalid username or password."
      };
    }
    await loginThrottle.recordSuccess(sUser);

    const sCapitalized = sUser.charAt(0).toUpperCase() + sUser.slice(1).toLowerCase();
    const sInitials = sCapitalized.substring(0, 2).toUpperCase();
    const sTimestamp = new Date().toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });

    let aRoles = Array.isArray(devRoles) ? [...devRoles] : [];
    const db = cds.db || this.db;
    if (userRoleAssignmentsEnforced() && db && typeof db.run === "function") {
      await loginPerfDiagnostics.measure('db.authorization.prepare', () => prepareAuthorizationDatabase(db));
      const principalId = normalizePrincipalId(sUser);
      const cache = getSharedAuthorizationCache();
      if (!isCapLocal && !bIsLocalDevPass) {
        // One source of truth: grants come only from the capability-driven SAP sync (AGR_1251/AGR_TCODES/AGR_1252).
        // Sign-in never maps roles by SAP role name; it only revokes SAP_SYNC roles whose source SAP role is gone.
        if (sapLookupSucceeded) {
          const validSapEntries = ((sapDetail && sapDetail.roles) || []).filter((r) => isRoleAssignmentValidToday(r));
          await loginPerfDiagnostics.measure('db.role_reconciliation', () => reconcileSapRolesAtSignIn({
            db,
            principalId,
            validEntries: validSapEntries,
            sapSystemId: process.env.S4_SYSTEM_NAME || "",
            sapClient: authResult.client || process.env.S4_CLIENT || "",
            cache
          }));
        }
        // Do NOT overwrite live SAP AGR_1252 / capability-derived UserScope rows at login with static role-scope.json.
        // Background / on-demand SAP sync (SapAuthorizationReader -> AGR_1252) owns SAP_SYNC UserScope rows.
        // Only check SapUserDirectory lifecycle blocking if a directory entry already exists.
        const { readSapUserDirectoryEntry, isSapUserLifecycleBlocked } = require("./authorization/userRoleSync");
        const existingDir = await loginPerfDiagnostics.measure('db.directory_status_lookup', () => readSapUserDirectoryEntry(db, principalId));
        if (isSapUserLifecycleBlocked(existingDir)) {
          return { authenticated: false, message: "Your SAP user account is locked, expired, non-dialog, or deleted." };
        }
      }
      const dbRoles = await loginPerfDiagnostics.measure('db.effective_roles_lookup', () => readEffectiveUserRoles(
        db, principalId, cache, new Date(),
        sapRoleDerivationAttempted && !sapLookupSucceeded && !isCapLocal && !bIsLocalDevPass ? { excludeSources: ['SAP_SYNC'] } : {}
      ));
      // Implied roles (Admin -> SapLogsReader) come from the role registry only (srv/auth/permissions.json "roles").
      aRoles = withImpliedRoles([...dbRoles]);
    }
    const explicitAppRoles = getExplicitAppUserRoles(sUser, process.env);
    if (sapRoleDerivationAttempted && !isCapLocal && !bIsLocalDevPass && !sapLookupSucceeded && !(explicitAppRoles && explicitAppRoles.length > 0)) {
      // SAP authentication succeeded, but role evidence did not. Never turn APP_DEFAULT_ROLES
      // into an authorization grant while SAP role lookup is unavailable; configured Admin
      // remains governed by the existing explicit allowlist rule.
      devRoles = holdsConfiguredAdmin(sUser, process.env) ? withImpliedRoles(['Admin']) : [];
      if (!userRoleAssignmentsEnforced()) aRoles = [...devRoles];
    }
    const aScopes = aRoles.map(r => r.startsWith("$XSAPPNAME.") ? r : `$XSAPPNAME.${r}`);

    // Create encrypted server-side SAP session and set HttpOnly cookie (never expose password to browser)
    if (!isCapLocal) {
      const sapClient = authResult.client || (process.env.S4_CLIENT && process.env.S4_CLIENT.trim()) || "";
      const canCreateSapSession = !isTestProfile || (sUser.length <= 12 && /^[A-Za-z0-9_./-]+$/.test(sUser));
      if (canCreateSapSession) {
        const pmNotificationTypes = await loginPerfDiagnostics.measure('sap.pm_notification_types', () => this._checkNotificationTypes(sUser, aRoles), {
          outcome: (result) => !result || result.ok ? 'success' : 'failure'
        });
        const session = sapSessionStore.createSession({
          username: sUser,
          password: sPass,
          sapClient,
          roles: aRoles,
          roleSource: roleSource || "",
          rolesValidUntil: sRolesValidUntil,
          scope: oScope,
          pmNotificationTypes,
          sapRoleLookupUnavailable: sapRoleDerivationAttempted && !isCapLocal && !bIsLocalDevPass && !sapLookupSucceeded
        });
        try {
          await sapSessionStore.persist(session.sessionId);
        } catch (err) {
          LOG.warn(`login refused for ${sUserLower}: the session could not be saved: ${err.message}`);
          await sapSessionStore.destroySession(session.sessionId);
          return { authenticated: false, message: SIGN_IN_UNAVAILABLE };
        }
        if (oHttpRes) {
          const maxAgeSec = Math.floor((session.expiresAt - Date.now()) / 1000);
          sessionCookie.setSessionCookie(oHttpReq, oHttpRes, session.sessionId, maxAgeSec);
        }
      }
      // Same rule verifyToken accepts tokens by (localTokenUtil.tokensIssuedAtSignIn, audit F13).
      const tokenObj = localTokenUtil.tokensIssuedAtSignIn()
        ? localTokenUtil.issueToken(sUser, aRoles, roleSource ? { roleSource } : {})
        : { token: null, scopes: aScopes };
      return {
        authenticated: true,
        message: authResult.message || "Authentication successful.",
        username: isTestProfile ? sUser : sUser.toUpperCase(),
        avatarInitials: sInitials,
        system: authResult.system || s4Config.getSystemLabel(),
        loginTimestamp: sTimestamp,
        token: tokenObj.token,
        scopes: tokenObj.scopes,
      };
    }

    const tokenObj = localTokenUtil.issueToken(sUser, aRoles, roleSource ? { roleSource } : {});

    return {
      authenticated: true,
      message: authResult.message || "Authentication successful.",
      username: sUser,
      avatarInitials: sInitials,
      system: authResult.system || s4Config.getSystemLabel(),
      loginTimestamp: sTimestamp,
      token: tokenObj.token,
      scopes: tokenObj.scopes,
    };
  }
};
