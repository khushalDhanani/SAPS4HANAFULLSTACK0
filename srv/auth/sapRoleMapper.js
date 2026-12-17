'use strict';

/**
 * sapRoleMapper.js
 *
 * Derives a signing-in user's application roles from their SAP PFCG roles (AGR_NAME from BAPI_USER_GET_DETAIL
 * ACTIVITYGROUPS).
 *
 * One translator (role audit step 1, 2026-12-09): the app roles are derived from the SAP authorization data of the
 * user's roles (AGR_1251 / AGR_TCODES / USOBHASH / AGR_1252, read READ-ONLY through SapAuthorizationReader) by
 * srv/authorization/sapCapabilityMatrix.js deriveUserCapabilities, the same function the SAP sync uses. The same SAP
 * role therefore gives the same app role at sign-in ('mapped' mode) and in the synchronised UserRole rows
 * ('database' / 'hybrid' mode). SAP role names are never translated into business roles.
 *
 * config/role-map.json holds only explicit read-only overrides: {"<exact SAP role name>": ["Viewer"]}. The matrix
 * applies such an override only when no write role was derived for that SAP role. loadRoleMap rejects any other
 * entry, so no file can grant a business role by name.
 *
 * Rules enforced here:
 *   1. Result = the app roles derived from the user's SAP roles that are valid today (FROM_DAT/TO_DAT).
 *   2. If nothing is derived, return APP_DEFAULT_ROLES (empty when unset; never Admin or a governance role).
 *   3. Admin is NEVER derived from SAP. It is given only to the users named in APP_ADMIN_USERS
 *      or explicitly listed with Admin in APP_USER_ROLES / APP_USERS_FILE.
 *   4. If the BAPI call or the authorization-data read fails or times out, fall back to APP_DEFAULT_ROLES only.
 *      Never fail open to higher roles.
 *   5. The earliest end date of the derived app roles is returned as validUntil, so a session built from them ends
 *      when one of them runs out (srv/auth/sessionCookie.js). An app role lasts as long as its longest-valid
 *      justifying SAP role (deriveUserCapabilities).
 *   6. All credentials are injected; none are logged.
 */

const fs = require('fs');
const path = require('path');
const { KNOWN_ROLES, NEVER_DEFAULT_ROLES, parseDefaultRoles, parseAdminUsers, applyAdminRule } = require('./appUsers');
const LOG = require('../common/logger')('auth');

const DEFAULT_ROLE_MAP_PATH = path.resolve(__dirname, '../../config/role-map.json');

/** The only app role config/role-map.json may name: an explicit read-only override of one SAP role. */
const OVERRIDE_ROLE = 'Viewer';

/**
 * Loads and validates optional config/role-map.json.
 * Returns null when the file is absent (no SAP role is mapped; APP_DEFAULT_ROLES applies).
 * Throws on malformed JSON or an unknown app role if the file exists.
 *
 * @param {string} [mapPath] - path override for tests
 * @param {object} [fsImpl]  - injectable fs for tests
 * @returns {Object.<string, string[]>|null} SAP AGR_NAME -> app role[], or null if absent
 */
function loadRoleMap(mapPath = DEFAULT_ROLE_MAP_PATH, fsImpl = fs) {
  let text;
  try {
    text = fsImpl.readFileSync(mapPath, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return null; // absent = optional file not present
    return null;
  }

  const trimmed = (text || '').trim();
  if (!trimmed || trimmed === '{}') return null;

  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error(`role-map.json at '${mapPath}' contains invalid JSON`);
  }

  if (typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`role-map.json must be a JSON object {"SAP_ROLE": ["AppRole", ...]}`);
  }

  // Validate every mapped app role up front so a typo in the map is caught immediately.
  for (const [agrName, appRoles] of Object.entries(parsed)) {
    if (!Array.isArray(appRoles)) {
      throw new Error(`role-map.json: value for '${agrName}' must be an array of app role names`);
    }
    // SAP AGR_NAMEs are upper case; one documented normalization (upper case) instead of a case-insensitive alias.
    if (agrName !== agrName.trim().toUpperCase()) {
      throw new Error(`role-map.json: SAP role '${agrName}' must be written exactly in upper case`);
    }
    const unknown = appRoles.filter((r) => !KNOWN_ROLES.includes(r));
    if (unknown.length) {
      throw new Error(
        `role-map.json: '${agrName}' maps to unknown app role(s) [${unknown.join(', ')}]; ` +
        `allowed: ${KNOWN_ROLES.join(', ')}`
      );
    }
    // Only explicit read-only overrides: business roles come from SAP authorization data, never from a role name.
    if (appRoles.length !== 1 || appRoles[0] !== OVERRIDE_ROLE) {
      throw new Error(
        `role-map.json: '${agrName}' may only map to ["${OVERRIDE_ROLE}"] (explicit read-only override); ` +
        'business roles are derived from SAP authorization data (srv/authorization/sapCapabilityMatrix.js)'
      );
    }
  }

  return parsed;
}

/** The app roles role-map.json gives one SAP role name, or null. */
function mappedRolesOf(agr, map) {
  const name = String(agr || '').trim();
  if (!name) return null;
  const mapped = map[name.toUpperCase()] || null; // keys are validated upper case (loadRoleMap)
  return Array.isArray(mapped) && mapped.length ? mapped : null;
}

/**
 * Maps an array of SAP AGR_NAMEs to app roles through role-map.json (exact names only). Sign-in does not use it; the
 * SAP sync uses it only where SAP gives no authorization data (srv/authorization/userRoleSync.js fallbacks). A map
 * loaded by loadRoleMap holds only Viewer overrides, so it can yield nothing but Viewer.
 *
 * Admin is never a result. Such an entry is logged and otherwise ignored; Admin comes from APP_ADMIN_USERS or an
 * explicit APP_USER_ROLES / APP_USERS_FILE entry only (appUsers.applyAdminRule).
 * Returns null when no AGR_NAME matched anything (caller should fall back to defaults).
 *
 * @param {string}   username  - SAP logon name (for the log entry)
 * @param {string[]} agrNames  - AGR_NAME values from BAPI_USER_GET_DETAIL ACTIVITYGROUPS
 * @param {Object|null} [roleMap] - loaded role map (SAP role -> app role[])
 * @returns {string[]|null}    - deduplicated app roles, or null if nothing matched
 */
function mapRoles(username, agrNames, roleMap = null) {
  const adminClaims = [];
  const appRoles = new Set();
  const map = roleMap || {};

  for (const rawAgr of agrNames) {
    const mapped = mappedRolesOf(rawAgr, map);
    if (!mapped) continue;
    for (const role of mapped) {
      if (NEVER_DEFAULT_ROLES.has(role)) adminClaims.push(String(rawAgr).trim());
      else if (KNOWN_ROLES.includes(role)) appRoles.add(role);
    }
  }

  if (adminClaims.length) {
    LOG.warn(
      `SAP role(s) [${adminClaims.join(', ')}] of '${String(username || '').toLowerCase()}' do not grant Admin/SecurityAdmin/SecurityAuditor/BusinessAdmin: ` +
      'Admin is given only to users named in APP_ADMIN_USERS or explicit overrides, and security governance/delegated roles require explicit XSUAA or override grants'
    );
  }

  const result = [...appRoles];
  return result.length ? result : null; // null = "no match"
}

function _formatLocalSapDate(refDate) {
  if (typeof refDate === 'string' && /^\d{8}$/.test(refDate.trim())) {
    return refDate.trim();
  }
  const d = refDate instanceof Date ? refDate : new Date();
  if (Number.isNaN(d.getTime())) {
    return _formatLocalSapDate(new Date());
  }
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}${m}${day}`;
}

function _normalizeSapDateBound(value) {
  const s = String(value == null ? '' : value).trim().replace(/-/g, '');
  if (!s || s === '00000000') return null;
  if (!/^\d{8}$/.test(s)) return 'INVALID';
  return s;
}

/**
 * Returns true when an SAP role assignment from BAPI_USER_GET_DETAIL ACTIVITYGROUPS is valid today.
 * Empty or '00000000' bounds are treated as unbounded (matching SAP DATS semantics).
 *
 * @param {object|string} roleEntry
 * @param {Date|string} [referenceDate]
 * @returns {boolean}
 */
function isRoleAssignmentValidToday(roleEntry, referenceDate = new Date()) {
  if (!roleEntry) return false;
  if (typeof roleEntry === 'string') return Boolean(roleEntry.trim());
  const todayStr = _formatLocalSapDate(referenceDate);
  const from = _normalizeSapDateBound(roleEntry.validFrom !== undefined ? roleEntry.validFrom : roleEntry.FROM_DAT);
  const to = _normalizeSapDateBound(roleEntry.validTo !== undefined ? roleEntry.validTo : roleEntry.TO_DAT);
  if (from === 'INVALID' || to === 'INVALID') return false;
  if (from && from > todayStr) return false;
  if (to && to < todayStr) return false;
  return true;
}

/**
 * Whether an SAP date bound (YYYYMMDD) lies before today. Null or empty means no end.
 *
 * @param {string|null} validUntil
 * @param {Date|string} [referenceDate]
 * @returns {boolean}
 */
function isSapDatePast(validUntil, referenceDate = new Date()) {
  const bound = _normalizeSapDateBound(validUntil);
  if (!bound) return false;
  if (bound === 'INVALID') return true; // a bound that cannot be read ends the session rather than extending it
  return bound < _formatLocalSapDate(referenceDate);
}

/** Validity bounds of one BAPI ACTIVITYGROUPS entry in the shape deriveUserCapabilities reads. */
function _assignmentOf(entry) {
  if (typeof entry === 'string') return { name: entry.trim(), validFrom: '', validTo: '' };
  return {
    name: String((entry && entry.name) || '').trim(),
    validFrom: String((entry.validFrom !== undefined ? entry.validFrom : entry.FROM_DAT) || '').trim(),
    validTo: String((entry.validTo !== undefined ? entry.validTo : entry.TO_DAT) || '').trim()
  };
}

/** Union of the PLANT and WAREHOUSE values of the derived role scopes ('*' collapses a dimension to every value). */
function _sessionScopeOf(roleScopes) {
  const plants = new Set();
  const warehouses = new Set();
  for (const s of roleScopes || []) {
    if (s.dimension === 'PLANT') plants.add(s.code);
    else if (s.dimension === 'WAREHOUSE') warehouses.add(s.code);
  }
  const collapse = (set) => (set.has('*') ? ['*'] : [...set].sort());
  return { plants: collapse(plants), warehouses: collapse(warehouses), byRole: _scopeByRoleOf(roleScopes) };
}

/**
 * The PLANT and WAREHOUSE values of each derived app role on its own ('*' collapses a dimension). The request check
 * (srv/auth/authorization/capEnforcer.js) limits a request to the scope of the roles that grant the service it calls,
 * so a wide scope held through one role does not widen what another role shows.
 */
function _scopeByRoleOf(roleScopes) {
  const byRole = {};
  for (const s of roleScopes || []) {
    if (s.dimension !== 'PLANT' && s.dimension !== 'WAREHOUSE') continue;
    if (!byRole[s.roleCode]) byRole[s.roleCode] = { plants: new Set(), warehouses: new Set() };
    byRole[s.roleCode][s.dimension === 'PLANT' ? 'plants' : 'warehouses'].add(s.code);
  }
  const collapse = (set) => (set.has('*') ? ['*'] : [...set].sort());
  const out = {};
  for (const [role, sets] of Object.entries(byRole)) out[role] = { plants: collapse(sets.plants), warehouses: collapse(sets.warehouses) };
  return out;
}

/**
 * The roles of a user whose own password SAP has accepted and who has no override entry, with the date they stop
 * being valid and their plant / warehouse scope.
 *
 * Reads the user's SAP PFCG roles via BAPI_USER_GET_DETAIL, then the SAP authorization data of the roles valid today
 * through `capabilityReader` (SapAuthorizationReader: AGR_1251 / AGR_TCODES / USOBHASH and AGR_1252, READ-ONLY), and
 * derives the app roles with sapCapabilityMatrix.deriveUserCapabilities, exactly as the SAP sync does
 * (srv/authorization/userRoleSync.js). config/role-map.json contributes its explicit Viewer overrides only.
 *
 * Falls back to parseDefaultRoles() (never Admin; empty when APP_DEFAULT_ROLES is unset) when:
 *   - The BAPI call throws for any reason, including a timeout (RfcClient) and RFC not being available.
 *   - There is no capability reader, or reading the authorization data fails.
 *   - No app role is derived from the user's SAP roles.
 * Each case is logged as a warning that names the user. It never fails open to more roles.
 *
 * Admin is added last, and only for a user allowed by appUsers.applyAdminRule: it does not depend on the SAP role
 * lookup, so an administrator stays one while RFC is down.
 *
 * validUntil is the earliest end date (YYYYMMDD) of the derived app roles, or null when none of them ends. The
 * session built from these roles ends after that day.
 *
 * scope is the union of the PLANT and WAREHOUSE scopes of the derived roles (AGR_1252 org levels and the org values
 * of the justifying AGR_1251 instances), plus scope.byRole, the same values per derived role; a role whose scope SAP
 * does not define is not derived (fail closed). The fallback has no byRole.
 *
 * Never throws.
 *
 * @param {string} username          - SAP logon name (upper/lower case preserved from login)
 * @param {Function} fetchDetail     - async (username) => { roles: [{name, validFrom, validTo}] }
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [mapPath]         - path override for tests
 * @param {object} [fsImpl]          - injectable fs for tests
 * @param {{readRoleCapabilitiesViaRfc: Function, readRoleOrgScopesViaRfc: Function}|null} [capabilityReader]
 * @returns {Promise<{roles: string[], validUntil: string|null, scope: {plants: string[], warehouses: string[], byRole?: Object<string, {plants: string[], warehouses: string[]}>}}>}
 */
async function fetchAndMapRolesDetailed(username, fetchDetail, env = process.env, mapPath, fsImpl, capabilityReader = null) {
  const user = String(username).toLowerCase();
  const fallback = () => ({ roles: applyAdminRule(username, parseDefaultRoles(env), env), validUntil: null, scope: { plants: [], warehouses: [] } });
  let roleMap = null;
  try {
    const effectivePath = mapPath || env.ROLE_MAP_PATH || env.APP_ROLE_MAP_FILE || DEFAULT_ROLE_MAP_PATH;
    roleMap = module.exports.loadRoleMap(effectivePath, fsImpl);
  } catch (e) {
    LOG.warn(`role-map.json could not be loaded: ${e.message}; no Viewer override applies`);
  }

  // Call the BAPI. Any error (RFC not configured, BAPI error, timeout) -> safe fallback.
  let detail;
  try {
    if (typeof fetchDetail !== 'function') {
      LOG.warn(`SAP roles of '${user}' could not be read (RFC is not available); using APP_DEFAULT_ROLES`);
      return fallback();
    }
    detail = await fetchDetail(username);
  } catch (e) {
    LOG.warn(`BAPI_USER_GET_DETAIL for '${user}' failed: ${e.message}; falling back to APP_DEFAULT_ROLES`);
    return fallback();
  }

  const validEntries = ((detail && detail.roles) || [])
    .filter((r) => isRoleAssignmentValidToday(r))
    .map(_assignmentOf)
    .filter((e) => e.name);
  const agrNames = validEntries.map((e) => e.name.toUpperCase());
  if (agrNames.length === 0) {
    LOG.warn(`'${user}' holds no SAP role valid today; using APP_DEFAULT_ROLES`);
    return fallback();
  }

  const reader = capabilityReader;
  if (!reader || typeof reader.readRoleCapabilitiesViaRfc !== 'function' || typeof reader.readRoleOrgScopesViaRfc !== 'function') {
    LOG.warn(`SAP authorization data of '${user}' could not be read (no capability reader); using APP_DEFAULT_ROLES`);
    return fallback();
  }

  let derived;
  try {
    // READ-ONLY table reads under the technical RFC user, the same reads as the SAP sync.
    const [capabilityMap, agrScopeMap] = await Promise.all([
      reader.readRoleCapabilitiesViaRfc(agrNames),
      reader.readRoleOrgScopesViaRfc(agrNames)
    ]);
    const { deriveUserCapabilities } = require('../authorization/sapCapabilityMatrix');
    derived = deriveUserCapabilities({
      validEntries,
      capabilityMap,
      agrScopeMap,
      roleMap,
      hasCapabilityReader: true,
      requireSServiceForSync: String(env.SAP_REQUIRE_S_SERVICE_FOR_SYNC || '').trim().toLowerCase() === 'enforce'
    });
  } catch (e) {
    LOG.warn(`SAP authorization data of '${user}' could not be read: ${e.message}; using APP_DEFAULT_ROLES`);
    return fallback();
  }

  if (derived.warnings && derived.warnings.length) {
    LOG.warn(`SAP role derivation for '${user}': ${derived.warnings.join('; ')}`);
  }
  const roles = derived.roles.map((r) => r.roleCode);
  if (roles.length === 0) {
    LOG.warn(`No app role derived from the SAP authorization data of '${user}' (${agrNames.length} SAP role(s) checked); using APP_DEFAULT_ROLES`);
    return fallback();
  }

  let validUntil = null;
  for (const r of derived.roles) {
    const to = _normalizeSapDateBound(r.validToYmd);
    if (to && to !== 'INVALID' && (!validUntil || to < validUntil)) validUntil = to;
  }

  LOG.info(`Derived app roles for '${user}': [${roles.join(', ')}] (${derived.summary || `from ${agrNames.length} SAP role(s)`})`);
  return { roles: applyAdminRule(username, roles, env), validUntil, scope: _sessionScopeOf(derived.roleScopes) };
}

/**
 * The roles only (see fetchAndMapRolesDetailed). Resolves with the derived roles, or APP_DEFAULT_ROLES when nothing
 * is derived (empty when APP_DEFAULT_ROLES is unset).
 */
async function fetchAndMapRoles(username, fetchDetail, env = process.env, mapPath, fsImpl, capabilityReader = null) {
  return (await fetchAndMapRolesDetailed(username, fetchDetail, env, mapPath, fsImpl, capabilityReader)).roles;
}

/**
 * Creates the production fetchDetail function backed by RfcClient + readUserDetail.
 * Returns null when RFC is not available (node-rfc not installed or env vars missing),
 * so the caller can skip the BAPI path and fall straight to defaults.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {Function|null} async (username) => detail, or null
 */
function createRfcFetchDetail(env = process.env) {
  const { RfcClient } = require('../integration/s4hana/RfcClient');
  const rfc = new RfcClient(env);

  if (!rfc.isAvailable()) {
    return null; // node-rfc not installed; feature unavailable
  }

  const { readUserDetail } = require('../integration/s4hana/admin/UserDetailReader');
  return (username) => rfc.session((call) => readUserDetail(call, username), { allowSystemCredentials: true });
}

/**
 * Creates the reader of SAP role authorization data used at sign-in: the SAP sync's SapAuthorizationReader
 * (srv/integration/s4hana/admin), READ-ONLY. Returns null when RFC is not available; sign-in then falls back to
 * APP_DEFAULT_ROLES.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {object|null}
 */
function createRfcCapabilityReader(env = process.env) {
  const { RfcClient } = require('../integration/s4hana/RfcClient');
  const rfc = new RfcClient(env);
  if (!rfc.isAvailable()) return null;
  const { SapAuthorizationReader } = require('../integration/s4hana/admin/SapAuthorizationReader');
  return new SapAuthorizationReader({ rfcClient: rfc });
}

module.exports = {
  loadRoleMap,
  mapRoles,
  parseAdminUsers,
  fetchAndMapRoles,
  fetchAndMapRolesDetailed,
  isSapDatePast,
  createRfcFetchDetail,
  createRfcCapabilityReader,
  isRoleAssignmentValidToday,
};
