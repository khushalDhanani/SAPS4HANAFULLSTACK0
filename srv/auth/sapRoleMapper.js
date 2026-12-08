'use strict';

/**
 * sapRoleMapper.js
 *
 * Maps a user's SAP PFCG activity-group names (AGR_NAME from BAPI_USER_GET_DETAIL ACTIVITYGROUPS)
 * to application roles.
 *
 * The one mapping is config/role-map.json: {"<SAP role name>": ["AppRole", ...]}, exact SAP role names only
 * (no prefix or pattern matching). It holds only role names that exist in the connected SAP system, never samples.
 *
 * Rules enforced here:
 *   1. Result = union of all app roles mapped from the user's AGR_NAMEs that are valid today (FROM_DAT/TO_DAT).
 *   2. If no AGR_NAME matches, return APP_DEFAULT_ROLES (never empty, never Admin).
 *   3. Admin is NEVER granted through role-map.json. It is given only to the users named in APP_ADMIN_USERS
 *      or explicitly listed with Admin in APP_USER_ROLES / APP_USERS_FILE.
 *   4. If the BAPI call fails or times out, fall back to APP_DEFAULT_ROLES only.
 *      Never fail open to higher roles.
 *   5. The earliest end date (TO_DAT) of the mapped SAP roles is returned as validUntil, so a session built from
 *      them ends when one of them runs out (srv/auth/sessionCookie.js).
 *   6. All credentials are injected; none are logged.
 */

const fs = require('fs');
const path = require('path');
const { KNOWN_ROLES, NEVER_DEFAULT_ROLES, parseDefaultRoles, parseAdminUsers, applyAdminRule } = require('./appUsers');
const LOG = require('../common/logger')('auth');

const DEFAULT_ROLE_MAP_PATH = path.resolve(__dirname, '../../config/role-map.json');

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
 * Maps an array of SAP AGR_NAMEs to app roles through role-map.json (exact names only).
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

/**
 * The roles of a user whose own password SAP has accepted and who has no override entry, with the date they stop
 * being valid.
 *
 * Reads the user's SAP PFCG roles via BAPI_USER_GET_DETAIL and maps them to app roles (mapRoles).
 * Falls back to parseDefaultRoles() (never Admin, never empty) when:
 *   - The BAPI call throws for any reason, including a timeout (RfcClient) and RFC not being available.
 *   - No AGR_NAME in the response matched role-map.json.
 * Either case is logged as a warning that names the user. It never fails open to more roles.
 *
 * Admin is added last, and only for a user allowed by appUsers.applyAdminRule: it does not depend on the SAP role
 * lookup, so an administrator stays one while RFC is down.
 *
 * validUntil is the earliest TO_DAT (YYYYMMDD) of the SAP roles that produced the result, or null when none of
 * them ends. The session built from these roles ends after that day.
 *
 * Never throws.
 *
 * @param {string} username          - SAP logon name (upper/lower case preserved from login)
 * @param {Function} fetchDetail     - async (username) => { roles: [{name, validFrom, validTo}] }
 * @param {NodeJS.ProcessEnv} [env]
 * @param {string} [mapPath]         - path override for tests
 * @param {object} [fsImpl]          - injectable fs for tests
 * @returns {Promise<{roles: string[], validUntil: string|null}>}
 */
async function fetchAndMapRolesDetailed(username, fetchDetail, env = process.env, mapPath, fsImpl) {
  const fallback = () => ({ roles: applyAdminRule(username, parseDefaultRoles(env), env), validUntil: null, scope: { plants: [], warehouses: [] } });
  let roleMap = null;
  try {
    const effectivePath = mapPath || env.ROLE_MAP_PATH || env.APP_ROLE_MAP_FILE || DEFAULT_ROLE_MAP_PATH;
    roleMap = module.exports.loadRoleMap(effectivePath, fsImpl);
  } catch (e) {
    LOG.warn(`role-map.json could not be loaded: ${e.message}; no SAP role is mapped`);
  }

  // Call the BAPI. Any error (RFC not configured, BAPI error, timeout) -> safe fallback.
  let detail;
  try {
    if (typeof fetchDetail !== 'function') {
      LOG.warn(
        `SAP roles of '${String(username).toLowerCase()}' could not be read (RFC is not available); ` +
        'using APP_DEFAULT_ROLES'
      );
      return fallback();
    }
    detail = await fetchDetail(username);
  } catch (e) {
    LOG.warn(
      `BAPI_USER_GET_DETAIL for '${String(username).toLowerCase()}' failed: ${e.message}; ` +
      'falling back to APP_DEFAULT_ROLES'
    );
    return fallback();
  }

  const validEntries = ((detail && detail.roles) || []).filter((r) => isRoleAssignmentValidToday(r));
  const nameOf = (r) => String((typeof r === 'string' ? r : r && r.name) || '').trim();
  const agrNames = validEntries.map(nameOf).filter(Boolean);
  const mapped = mapRoles(username, agrNames, roleMap);

  if (!mapped) {
    LOG.warn(
      `No SAP role matched role-map.json for '${String(username).toLowerCase()}' ` +
      `(${agrNames.length} SAP role(s) checked); using APP_DEFAULT_ROLES`
    );
    return fallback();
  }

  let validUntil = null;
  for (const entry of validEntries) {
    if (typeof entry === 'string' || !mappedRolesOf(nameOf(entry), roleMap || {})) continue;
    const to = _normalizeSapDateBound(entry.validTo !== undefined ? entry.validTo : entry.TO_DAT);
    if (to && to !== 'INVALID' && (!validUntil || to < validUntil)) validUntil = to;
  }

  LOG.info(
    `Mapped SAP roles for '${String(username).toLowerCase()}': [${mapped.join(', ')}] ` +
    `(from ${agrNames.length} SAP role(s))`
  );
  // Plant / warehouse scope from config/role-scope.json (M7). A missing or broken file gives no scope (fail closed).
  let scope = { plants: [], warehouses: [] };
  try {
    const { loadRoleScope, scopeOfRoles } = require('./roleScope');
    scope = scopeOfRoles(agrNames, loadRoleScope(env.APP_ROLE_SCOPE_FILE || undefined));
  } catch (e) {
    LOG.warn(`role-scope.json could not be loaded: ${e.message}; no plant or warehouse scope`);
  }
  return { roles: applyAdminRule(username, mapped, env), validUntil, scope };
}

/**
 * The roles only (see fetchAndMapRolesDetailed). Resolves with the mapped roles, or APP_DEFAULT_ROLES when nothing maps
 * (empty when APP_DEFAULT_ROLES is unset).
 */
async function fetchAndMapRoles(username, fetchDetail, env = process.env, mapPath, fsImpl) {
  return (await fetchAndMapRolesDetailed(username, fetchDetail, env, mapPath, fsImpl)).roles;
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

module.exports = {
  loadRoleMap,
  mapRoles,
  parseAdminUsers,
  fetchAndMapRoles,
  fetchAndMapRolesDetailed,
  isSapDatePast,
  createRfcFetchDetail,
  isRoleAssignmentValidToday,
};
