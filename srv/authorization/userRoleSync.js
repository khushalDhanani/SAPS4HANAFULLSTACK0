'use strict';

/**
 * Local/self-hosted UserRole seeding, SAP PFCG + AGR_1252 (`SAP_SYNC`) synchronization,
 * SAP user master lifecycle tracking (`SapUserDirectory`), and effective DB role lookup.
 *
 * Security & precedence invariants:
 *   1. Privileged roles (`Admin`, `SecurityAdmin`, `SecurityAuditor`, `BusinessAdmin`, `SapLogsReader`)
 *      are NEVER granted or reactivated by `SAP_SYNC` or default fallbacks.
 *   2. Strict zero-default access: unmapped SAP users (or non-Fiori SAP roles) receive ZERO business roles
 *      by default (`defaultRoles = []`) unless explicitly configured with `APP_STRICT_SAP_ROLES=false`.
 *   3. Initial seed from `APP_ADMIN_USERS` / `APP_USER_ROLES` / `APP_USERS_FILE` runs only when a principal
 *      has ZERO `UserRole` rows of any status (`ACTIVE`, `REVOKED`, `EXPIRED`), preserving UI changes.
 *   4. Manual `ACTIVE` (`source='MANUAL'`) grants and manual revocations (`revokedBy !== 'SAP_SYNC'`) across
 *      both `UserRole` and `UserScope` are never overwritten or reactivated by `SAP_SYNC`.
 *   5. Locked (`uflag !== 0`), expired (`GLTGV`/`GLTGB`), non-dialog (`USTYP !== 'A'`), or deleted
 *      (`existsInSap === false`) SAP users immediately have all `SAP_SYNC` roles & scopes revoked, active
 *      sessions destroyed, and runtime access blocked server-side.
 *   6. `SAP_SYNC` only revokes missing `SAP_SYNC` roles/users when the SAP lookup succeeded cleanly.
 */

const crypto = require('node:crypto');
const cds = require('@sap/cds');
const {
  KNOWN_ROLES,
  NEVER_DEFAULT_ROLES,
  parseAdminUsers,
  parseAppUserRoles,
  parseDefaultRoles,
  loadUsersFile,
  resolveAppUser
} = require('../auth/appUsers');
const { isRoleAssignmentValidToday, loadRoleMap, mapRoles } = require('../auth/sapRoleMapper');
const { loadRoleScope } = require('../auth/roleScope');
const {
  deriveUserCapabilities,
  joinExternalRoleNames,
  PRIVILEGED_NON_SYNC_ROLES
} = require('./sapCapabilityMatrix');
const {
  isAssignmentEffective,
  ASSIGNMENT_SOURCES,
  ASSIGNMENT_STATUSES
} = require('../auth/authorization/policyValidator');
const { recordAuditEvent } = require('./audit/authorizationAudit');
const { purgeOlderThan } = require('../common/transactionAttempt');

const NS = 'saps4hana.authorization';
const SYNC_STATE_ID = 'sap-user-sync';
const NON_PRIVILEGED_SYNC_ROLES = new Set(
  KNOWN_ROLES.filter((role) => !NEVER_DEFAULT_ROLES.has(role) && role !== 'SapLogsReader')
);
const BLOCKED_DIRECTORY_STATUSES = new Set(['LOCKED', 'EXPIRED', 'NON_DIALOG', 'DELETED']);
const BACKOFF_BASE_MS = 30 * 1000;
const BACKOFF_MAX_MS = 15 * 60 * 1000;

function _uuid() {
  if (cds.utils && typeof cds.utils.uuid === 'function') return cds.utils.uuid();
  return crypto.randomUUID();
}

function normalizePrincipalId(username) {
  return String(username || '').trim().toUpperCase();
}

function _normalizeSapSystemId(raw) {
  const clean = String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9_]/g, '_').slice(0, 20);
  return /^[A-Z0-9_]{2,20}$/.test(clean) ? clean : 'S4_DEV';
}

function _normalizeSapClient(raw) {
  const clean = String(raw || '').trim();
  return /^[0-9]{3}$/.test(clean) ? clean : '000';
}

function _sapDateToYmd(raw) {
  const clean = String(raw == null ? '' : raw).trim().replace(/-/g, '');
  if (!clean || clean === '00000000') return '';
  return /^\d{8}$/.test(clean) ? clean : 'INVALID';
}

function _sapDateToIso(raw, { endOfDay = false } = {}) {
  const clean = String(raw == null ? '' : raw).trim().replace(/-/g, '');
  if (!clean || clean === '00000000' || !/^\d{8}$/.test(clean)) return null;
  const iso = `${clean.slice(0, 4)}-${clean.slice(4, 6)}-${clean.slice(6, 8)}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z`;
  return Number.isFinite(Date.parse(iso)) ? iso : null;
}

function _utcYmd(refDate = new Date()) {
  const d = refDate instanceof Date ? refDate : new Date(refDate);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}${m}${day}`;
}

function isUserValidityActive(validFrom, validTo, now = new Date()) {
  const today = _utcYmd(now);
  const from = _sapDateToYmd(validFrom);
  const to = _sapDateToYmd(validTo);
  if (from === 'INVALID' || to === 'INVALID') return false;
  if (from && from > today) return false;
  if (to && to !== '99991231' && to < today) return false;
  return true;
}

function evaluateDirectoryStatus({
  existsInSap = true,
  lifecycleVerified = true,
  userType = '',
  uflag = 0,
  isLocked = false,
  validFrom = '',
  validTo = ''
} = {}, now = new Date()) {
  if (existsInSap === false) {
    return { directoryStatus: 'DELETED', isLocked: Boolean(isLocked), isExpired: false, blocked: true };
  }
  if (!lifecycleVerified) {
    return { directoryStatus: 'HTTP_PARTIAL', isLocked: false, isExpired: false, blocked: false };
  }
  const cleanType = String(userType || '').trim().toUpperCase();
  if (cleanType !== 'A') {
    return {
      directoryStatus: 'NON_DIALOG',
      isLocked: Boolean(isLocked || Number(uflag) !== 0),
      isExpired: !isUserValidityActive(validFrom, validTo, now),
      blocked: true
    };
  }
  if (Boolean(isLocked) || Number(uflag) !== 0) {
    return {
      directoryStatus: 'LOCKED',
      isLocked: true,
      isExpired: !isUserValidityActive(validFrom, validTo, now),
      blocked: true
    };
  }
  if (!isUserValidityActive(validFrom, validTo, now)) {
    return {
      directoryStatus: 'EXPIRED',
      isLocked: false,
      isExpired: true,
      blocked: true
    };
  }
  return { directoryStatus: 'ACTIVE', isLocked: false, isExpired: false, blocked: false };
}

function isSapUserLifecycleBlocked(dirRow, now = new Date()) {
  if (!dirRow) return false;
  const status = String(dirRow.directoryStatus || '').trim().toUpperCase();
  if (dirRow.existsInSap === false || BLOCKED_DIRECTORY_STATUSES.has(status)) {
    return true;
  }
  if (dirRow.lifecycleVerified === true) {
    if (dirRow.isLocked === true || Number(dirRow.uflag) !== 0) return true;
    const cleanType = String(dirRow.userType || '').trim().toUpperCase();
    if (cleanType !== 'A') return true;
    if (!isUserValidityActive(dirRow.validFrom, dirRow.validTo, now)) return true;
  }
  return false;
}

function _resolveDefaultSyncRoles(env = process.env) {
  const strictRaw = String(env.APP_STRICT_SAP_ROLES || '').trim().toLowerCase();
  if (strictRaw !== 'false') {
    return [];
  }
  try {
    return parseDefaultRoles(env);
  } catch {
    return [];
  }
}

function _extractMatchingAgrMetadata(validEntries, roleMap, targetRole, derivedRoleMetaMap = null) {
  if (derivedRoleMetaMap && derivedRoleMetaMap.has(targetRole)) {
    const derived = derivedRoleMetaMap.get(targetRole);
    return {
      externalRoleName: joinExternalRoleNames(String(derived.externalRoleName || '').split(',')),
      validFrom: _sapDateToIso(derived.validFromYmd, { endOfDay: false }),
      validTo: derived.validToYmd ? _sapDateToIso(derived.validToYmd, { endOfDay: true }) : null
    };
  }
  const map = roleMap || {};
  const matchedAgrs = [];
  let minFrom = null;
  let maxTo = null;
  let unboundedTo = false;
  for (const entry of validEntries || []) {
    if (!isRoleAssignmentValidToday(entry)) continue;
    const agrName = String((typeof entry === 'string' ? entry : entry && entry.name) || '').trim();
    if (!agrName) continue;
    const mapped = map[agrName.toUpperCase()] || []; // role-map.json keys are upper case (loadRoleMap)
    if (!Array.isArray(mapped) || !mapped.includes(targetRole)) continue;
    matchedAgrs.push(agrName);
    if (typeof entry !== 'string') {
      const fromIso = _sapDateToIso(entry.validFrom !== undefined ? entry.validFrom : entry.FROM_DAT, { endOfDay: false });
      const rawTo = String(entry.validTo !== undefined ? entry.validTo : (entry.TO_DAT || '')).trim().replace(/-/g, '');
      const toIso = _sapDateToIso(rawTo, { endOfDay: true });
      if (fromIso && (!minFrom || fromIso < minFrom)) minFrom = fromIso;
      if (!rawTo || rawTo === '00000000' || rawTo === '99991231') {
        unboundedTo = true;
        maxTo = null;
      } else if (!unboundedTo && toIso && (!maxTo || toIso > maxTo)) {
        maxTo = toIso;
      }
    }
  }
  return {
    externalRoleName: joinExternalRoleNames(matchedAgrs),
    validFrom: minFrom,
    validTo: unboundedTo ? null : maxTo
  };
}

function _deriveDesiredSapScopes({ validEntries = [], roleMap = {}, agrScopeMap = null, snapshotScopes = {} } = {}, now = new Date()) {
  const plants = new Set();
  const warehouses = new Set();

  for (const entry of validEntries || []) {
    if (!isRoleAssignmentValidToday(entry, now)) continue;
    const agrName = String((typeof entry === 'string' ? entry : entry && entry.name) || '').trim().toUpperCase();
    if (!agrName) continue;
    const mapped = roleMap[agrName] || [];
    const safeMapped = Array.isArray(mapped) ? mapped.filter((r) => NON_PRIVILEGED_SYNC_ROLES.has(r)) : [];
    if (safeMapped.length === 0) continue;

    let roleScope = null;
    if (agrScopeMap instanceof Map && agrScopeMap.has(agrName)) {
      roleScope = agrScopeMap.get(agrName);
    } else if (agrScopeMap && typeof agrScopeMap === 'object' && !(agrScopeMap instanceof Map) && agrScopeMap[agrName]) {
      roleScope = agrScopeMap[agrName];
    } else if (snapshotScopes && snapshotScopes[agrName]) {
      roleScope = snapshotScopes[agrName];
    }
    if (!roleScope) continue;
    for (const p of roleScope.plants || []) {
      const clean = String(p || '').trim().toUpperCase();
      if (clean) plants.add(clean);
    }
    for (const w of roleScope.warehouses || []) {
      const clean = String(w || '').trim().toUpperCase();
      if (clean) warehouses.add(clean);
    }
  }

  const collapse = (set) => (set.has('*') ? ['*'] : [...set].sort());
  const out = [];
  for (const code of collapse(plants)) out.push({ dimension: 'PLANT', code });
  for (const code of collapse(warehouses)) out.push({ dimension: 'WAREHOUSE', code });
  return out;
}

const HTTP_UNVERIFIED_GRANT_REASON = 'HTTP_USERSERVICE_UNVERIFIED (lifecycle/AGR_1251 unverified)';

/**
 * Revoke-only reconciliation when SAP gives the user's current role list but no AGR_1251/AGR_1252 evidence
 * (HTTP USERSERVICE in directory-only mode, or BAPI_USER_GET_DETAIL at sign-in). Returns the ACTIVE SAP_SYNC
 * roles that stay justified: granted from verified capabilities (not the unverified HTTP name mapping) and at
 * least one of their source SAP roles (`externalRoleName`) is still assigned and valid. Everything else is
 * revoked by the caller; nothing new is granted.
 */
function retainedSyncRoles(existingRows = [], currentAgrNames = []) {
  const current = new Set((currentAgrNames || []).map((n) => String(n || '').trim().toUpperCase()).filter(Boolean));
  const keep = new Set();
  for (const row of existingRows || []) {
    if (!row || !row.role_code) continue;
    if (String(row.source || '').toUpperCase() !== ASSIGNMENT_SOURCES.SAP_SYNC) continue;
    if (String(row.status || '').toUpperCase() !== ASSIGNMENT_STATUSES.ACTIVE) continue;
    if (String(row.grantReason || '') === HTTP_UNVERIFIED_GRANT_REASON) continue;
    const sources = String(row.externalRoleName || '').split(',').map((n) => n.trim().toUpperCase()).filter(Boolean);
    if (sources.some((n) => current.has(n))) keep.add(row.role_code);
  }
  return [...keep].sort();
}

/**
 * Sign-in reconciliation: revoke-only against the SAP role list read at sign-in. Grants come only from the
 * capability-driven sync (`syncAllSapUsersAndRoles`), so sign-in never maps roles by name.
 */
async function reconcileSapRolesAtSignIn({
  db = cds.db,
  principalId,
  validEntries = [],
  sapSystemId = '',
  sapClient = '',
  cache = null,
  audit = recordAuditEvent,
  now = new Date()
} = {}) {
  const cleanPrincipal = normalizePrincipalId(principalId);
  if (!db || typeof db.run !== 'function' || !cleanPrincipal) {
    return { granted: [], revoked: [], keptManual: [] };
  }
  const agrNames = (validEntries || [])
    .filter((e) => isRoleAssignmentValidToday(e, now instanceof Date ? now : new Date(now)))
    .map((e) => String((typeof e === 'string' ? e : e && e.name) || '').trim())
    .filter(Boolean);
  return _runPrivileged(db, async (runner) => {
    const rows = (await runner.run(cds.ql.SELECT.from(`${NS}.UserRole`).where({ principalId: cleanPrincipal }))) || [];
    return _syncRolesInRunner(runner, db, {
      cleanPrincipal,
      mappedRoles: retainedSyncRoles(rows, agrNames),
      defaultRoles: [],
      sapSystemId,
      sapClient,
      sapLookupSucceeded: true,
      retainOnly: true,
      preloadedRows: rows,
      cache,
      audit,
      now
    });
  });
}

async function _safeAudit(auditFn, event, db) {
  const requiredMutationAudit = event && event.decision === 'ALLOW' &&
    (event.eventType === 'role_change' || event.eventType === 'policy_change');
  try {
    await (auditFn || recordAuditEvent)(event, { db, bestEffort: !requiredMutationAudit });
  } catch (error) {
    if (requiredMutationAudit) throw error;
    // Best-effort audit logging so login/sync does not fail on audit write lock.
  }
}

async function _runPrivileged(db, fn) {
  if (db && typeof db.tx === 'function' && !db.context) {
    return db.tx({ user: cds.User.privileged }, fn);
  }
  return fn(db);
}

function _hasEntity(db, entityName) {
  const defs = (db && db.model && db.model.definitions) || (cds.model && cds.model.definitions);
  return Boolean(defs && defs[entityName]);
}

async function _activeDbRoleSetFromRunner(runner, dbForKind = runner) {
  const { SELECT } = cds.ql;
  const rows = dbForKind && dbForKind.kind === 'sqlite' && !_hasEntity(dbForKind, `${NS}.Role`)
    ? await runner.run('SELECT code FROM saps4hana_authorization_Role')
    : await runner.run(SELECT.from(`${NS}.Role`).columns('code'));
  return new Set((rows || []).map((r) => r && r.code).filter(Boolean));
}

async function readSapUserDirectoryEntry(db, principalId) {
  const cleanId = normalizePrincipalId(principalId);
  if (!db || typeof db.run !== 'function' || !cleanId) return null;
  const { SELECT } = cds.ql;
  return _runPrivileged(db, async (runner) => {
    if (db && db.kind === 'sqlite' && !_hasEntity(db, `${NS}.SapUserDirectory`)) {
      const rows = await runner.run(
        'SELECT * FROM saps4hana_authorization_SapUserDirectory WHERE principalId = ? LIMIT 1',
        [cleanId]
      );
      return Array.isArray(rows) && rows[0] ? rows[0] : null;
    }
    return runner.run(SELECT.one.from(`${NS}.SapUserDirectory`).where({ principalId: cleanId }));
  });
}

function _sameIso(a, b) {
  return String(a || '') === String(b || '');
}

function _directoryUnchanged(existing, merged) {
  return (
    String(existing.username || '') === String(merged.username || '') &&
    String(existing.fullName || '') === String(merged.fullName || '') &&
    String(existing.email || '') === String(merged.email || '') &&
    String(existing.userType || '') === String(merged.userType || '') &&
    Number(existing.uflag || 0) === Number(merged.uflag || 0) &&
    Boolean(existing.isLocked) === Boolean(merged.isLocked) &&
    String(existing.validFrom || '') === String(merged.validFrom || '') &&
    String(existing.validTo || '') === String(merged.validTo || '') &&
    Boolean(existing.isExpired) === Boolean(merged.isExpired) &&
    Boolean(existing.existsInSap) === Boolean(merged.existsInSap) &&
    String(existing.directoryStatus || '') === String(merged.directoryStatus || '') &&
    Boolean(existing.lifecycleVerified) === Boolean(merged.lifecycleVerified) &&
    String(existing.sapSystemId || '') === String(merged.sapSystemId || '') &&
    String(existing.sapClient || '') === String(merged.sapClient || '') &&
    String(existing.sapProfiles || '') === String(merged.sapProfiles || '') &&
    String(existing.capabilitiesSummary || '') === String(merged.capabilitiesSummary || '') &&
    String(existing.syncWarnings || '') === String(merged.syncWarnings || '') &&
    String(existing.lastSapModDate || '') === String(merged.lastSapModDate || '') &&
    String(existing.syncSource || '') === String(merged.syncSource || '')
  );
}

async function _upsertDirectoryRow(runner, db, entry, existingOverride = undefined) {
  const { SELECT, INSERT, UPDATE } = cds.ql;
  const existing = existingOverride !== undefined
    ? existingOverride
    : (db && db.kind === 'sqlite' && !_hasEntity(db, `${NS}.SapUserDirectory`)
        ? ((await runner.run('SELECT * FROM saps4hana_authorization_SapUserDirectory WHERE principalId = ? LIMIT 1', [entry.principalId])) || [])[0] || null
        : await runner.run(SELECT.one.from(`${NS}.SapUserDirectory`).where({ principalId: entry.principalId })));

  if (!existing) {
    await runner.run(INSERT.into(`${NS}.SapUserDirectory`).entries(entry));
    return { previousStatus: null, nextStatus: entry.directoryStatus, changed: true };
  }

  // If HTTP partial sync lacks lifecycle fields, preserve known verified RFC/Auth lock or expiry status.
  const merged = { ...entry };
  merged.fullName = merged.fullName || existing.fullName || '';
  merged.email = merged.email || existing.email || '';
  merged.lastSapModDate = merged.lastSapModDate || existing.lastSapModDate || '';
  if (!entry.lifecycleVerified && existing.lifecycleVerified) {
    merged.userType = existing.userType;
    merged.uflag = existing.uflag;
    merged.isLocked = existing.isLocked;
    merged.validFrom = existing.validFrom;
    merged.validTo = existing.validTo;
    merged.isExpired = existing.isExpired;
    merged.lifecycleVerified = true;
    merged.directoryStatus = evaluateDirectoryStatus({
      existsInSap: entry.existsInSap,
      lifecycleVerified: true,
      userType: existing.userType,
      uflag: existing.uflag,
      isLocked: existing.isLocked,
      validFrom: existing.validFrom,
      validTo: existing.validTo
    }).directoryStatus;
  }

  if (_directoryUnchanged(existing, merged)) {
    return {
      previousStatus: existing.directoryStatus,
      nextStatus: merged.directoryStatus,
      changed: false
    };
  }

  await runner.run(
    UPDATE(`${NS}.SapUserDirectory`).set({
      username: merged.username,
      fullName: merged.fullName,
      email: merged.email || '',
      userType: merged.userType,
      uflag: merged.uflag,
      isLocked: merged.isLocked,
      validFrom: merged.validFrom,
      validTo: merged.validTo,
      isExpired: merged.isExpired,
      existsInSap: merged.existsInSap,
      directoryStatus: merged.directoryStatus,
      lifecycleVerified: merged.lifecycleVerified,
      sapSystemId: merged.sapSystemId,
      sapClient: merged.sapClient,
      sapProfiles: merged.sapProfiles || '',
      capabilitiesSummary: merged.capabilitiesSummary || '',
      syncWarnings: merged.syncWarnings || '',
      lastSapModDate: merged.lastSapModDate,
      syncSource: merged.syncSource,
      lastSyncedAt: merged.lastSyncedAt
    }).where({ principalId: entry.principalId })
  );

  return {
    previousStatus: existing.directoryStatus,
    nextStatus: merged.directoryStatus,
    changed: existing.directoryStatus !== merged.directoryStatus
  };
}

/**
 * Whether the configuration still has to grant `roleCode` to a principal that already has `UserRole` rows (audit S-2).
 * No when the role is already held by an ACTIVE manual row (an earlier seed or an administrator), and no when an
 * administrator revoked it by hand: that decision stands, otherwise every sync cycle would undo it. An ACTIVE
 * SAP_SYNC row does not count as held, because the sync drops it when the SAP role goes away, and a revocation by
 * LOCAL_CONFIG_SEED or SAP_SYNC does not count as an administrator's decision.
 *
 * @param {Array<{role_code: string, status: string, source?: string, revokedBy?: string}>} rows UserRole rows of one principal
 * @param {string} roleCode
 * @returns {boolean}
 */
function _configGrantNeeded(rows, roleCode) {
  const own = rows.filter((row) => row && row.role_code === roleCode);
  const heldManually = own.some((row) => row.status === ASSIGNMENT_STATUSES.ACTIVE && row.source === ASSIGNMENT_SOURCES.MANUAL);
  if (heldManually) return false;
  const revokedByAdministrator = own.some((row) => row.status === ASSIGNMENT_STATUSES.REVOKED && row.revokedBy
    && row.revokedBy !== 'LOCAL_CONFIG_SEED' && row.revokedBy !== ASSIGNMENT_SOURCES.SAP_SYNC);
  return !revokedByAdministrator;
}

/**
 * Seeds `UserRole` rows for users configured in `APP_ADMIN_USERS`, `APP_USER_ROLES`, or `APP_USERS_FILE`.
 * A principal with no `UserRole` row (any status) gets every configured role. A principal that already has rows, for
 * example SAP_SYNC rows from an earlier sign-in, is topped up with the configured roles it lacks (audit S-2): in
 * 'database' role source sign-in takes the roles from these rows only, so without the top-up a user added to
 * APP_ADMIN_USERS after the first sign-in would never become Admin. See `_configGrantNeeded` for what is not re-granted.
 * Runs at startup and in every SAP sync cycle, so a configuration change applies at the next restart or sync cycle.
 *
 * The seed is also revoked when the configuration no longer grants it (role audit 2026-12-08, D14): an ACTIVE row that
 * this seed created (`grantedBy` LOCAL_CONFIG_SEED) whose role the user no longer has in the configuration becomes
 * REVOKED (history kept, audited). Rows granted or re-granted by an administrator, and SAP_SYNC rows, are never
 * touched. When a configuration source cannot be read, nothing is revoked (an unreadable file is not a removal).
 */
async function seedConfiguredLocalUserRoles({
  db = cds.db,
  env = process.env,
  authConfig = cds.env?.requires?.auth,
  cache = null,
  audit = recordAuditEvent,
  now = new Date()
} = {}) {
  if (!db || typeof db.run !== 'function') return { seededUsers: [] };
  const { SELECT, INSERT, UPDATE } = cds.ql;
  return _runPrivileged(db, async (runner) => {
    const usernames = new Set();
    let configComplete = true;
    for (const u of parseAdminUsers(env)) usernames.add(u);
    try {
      for (const u of parseAppUserRoles(env).keys()) usernames.add(u);
    } catch { configComplete = false; /* startup validation reports malformed APP_USER_ROLES */ }
    try {
      for (const u of loadUsersFile(env).keys()) usernames.add(u);
    } catch { configComplete = false; /* startup validation reports unreadable APP_USERS_FILE */ }

    const connUser = String(env.S4_USERNAME || '').trim().toLowerCase();
    const validDbRoles = await _activeDbRoleSetFromRunner(runner, db);
    const nowIso = (now instanceof Date ? now : new Date(now)).toISOString();
    const seededUsers = [];
    const toppedUpUsers = [];

    for (const userLower of usernames) {
      if (!userLower || userLower === connUser) continue;
      const principalId = normalizePrincipalId(userLower);
      const existingRows = (await runner.run(
        SELECT.from(`${NS}.UserRole`).columns('role_code', 'status', 'source', 'revokedBy').where({ principalId })
      )) || [];
      const toppingUp = existingRows.length > 0;

      const roles = resolveAppUser(userLower, authConfig, env) || [];
      let grantable = [...new Set(roles)].filter((r) => validDbRoles.has(r));
      if (toppingUp) grantable = grantable.filter((roleCode) => _configGrantNeeded(existingRows, roleCode));
      if (grantable.length === 0) continue;

      for (const roleCode of grantable) {
        await runner.run(
          INSERT.into(`${NS}.UserRole`).entries({
            id: _uuid(),
            principalId,
            role_code: roleCode,
            externalRoleName: '',
            source: ASSIGNMENT_SOURCES.MANUAL,
            sapSystemId: '',
            sapClient: '',
            status: ASSIGNMENT_STATUSES.ACTIVE,
            validFrom: null,
            validTo: null,
            grantedAt: nowIso,
            grantedBy: 'LOCAL_CONFIG_SEED',
            grantReason: toppingUp ? 'Local configuration top-up' : 'Initial local configuration seed',
            revokedAt: null,
            revokedBy: null,
            revokeReason: null,
            lastSyncedAt: null
          })
        );
      }
      if (cache) cache.invalidatePrincipal(principalId);
      await _safeAudit(audit, {
        channel: 'admin',
        eventType: 'role_change',
        principalId,
        actor: 'LOCAL_CONFIG_SEED',
        resource: 'AuthorizationService.seedLocalUserRoles',
        operation: 'execute',
        decision: 'ALLOW',
        legacyDecision: 'ALLOW',
        matched: true,
        reason: toppingUp ? 'LOCAL_CONFIG_SEED_TOPUP' : 'INITIAL_LOCAL_USER_ROLE_SEED',
        details: { principalId, roles: grantable }
      }, runner);
      (toppingUp ? toppedUpUsers : seededUsers).push({ principalId, roles: grantable });
    }

    const revokedSeeds = [];
    if (configComplete) {
      const seededRows = (await runner.run(
        SELECT.from(`${NS}.UserRole`).columns('id', 'principalId', 'role_code')
          .where({ grantedBy: 'LOCAL_CONFIG_SEED', source: ASSIGNMENT_SOURCES.MANUAL, status: ASSIGNMENT_STATUSES.ACTIVE })
      )) || [];
      for (const row of seededRows) {
        const configured = resolveAppUser(String(row.principalId || '').toLowerCase(), authConfig, env) || [];
        if (configured.includes(row.role_code)) continue;
        await runner.run(
          UPDATE(`${NS}.UserRole`).set({
            status: ASSIGNMENT_STATUSES.REVOKED,
            revokedAt: nowIso,
            revokedBy: 'LOCAL_CONFIG_SEED',
            revokeReason: 'No longer granted by APP_ADMIN_USERS / APP_USER_ROLES / APP_USERS_FILE'
          }).where({ id: row.id, status: ASSIGNMENT_STATUSES.ACTIVE })
        );
        if (cache) cache.invalidatePrincipal(row.principalId);
        await _safeAudit(audit, {
          channel: 'admin',
          eventType: 'role_change',
          principalId: row.principalId,
          actor: 'LOCAL_CONFIG_SEED',
          resource: 'AuthorizationService.seedLocalUserRoles',
          operation: 'execute',
          decision: 'ALLOW',
          legacyDecision: 'ALLOW',
          matched: true,
          reason: 'LOCAL_CONFIG_SEED_REVOKED',
          details: { principalId: row.principalId, role: row.role_code }
        }, runner);
        revokedSeeds.push({ principalId: row.principalId, role: row.role_code });
      }
    }

    return { seededUsers, toppedUpUsers, revokedSeeds };
  });
}

/**
 * Revoke reason for a synced role the S_SERVICE check removed (SAP_REQUIRE_S_SERVICE_FOR_SYNC=enforce): the SAP role
 * is still assigned, but the user lacks these Gateway services, so "no longer assigned" would mislead. Fits String(255).
 */
function _serviceBlockedRevokeReason(missingServices) {
  const prefix = 'Missing SAP Gateway service authorization (S_SERVICE)';
  const ids = (missingServices || []).map((s) => String(s || '').trim()).filter(Boolean);
  if (ids.length === 0) return prefix;
  const full = `${prefix}: ${ids.join(', ')}`;
  return full.length <= 255 ? full : `${full.slice(0, 252)}...`;
}

async function _syncRolesInRunner(runner, db, {
  cleanPrincipal,
  validEntries = [],
  roleMap = {},
  mappedRoles = [],
  derivedRoleMetaMap = null,
  grantReasonOverride = '',
  defaultRoles = [],
  sapSystemId = '',
  sapClient = '',
  sapLookupSucceeded = false,
  accountBlocked = false,
  blockReason = '',
  serviceBlockedRoles = null,
  validDbRoles = null,
  preloadedRows = null,
  retainOnly = false,
  cache = null,
  audit = recordAuditEvent,
  now = new Date()
}) {
  const { SELECT, INSERT, UPDATE } = cds.ql;
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowIso = nowDate.toISOString();
  const normSid = _normalizeSapSystemId(sapSystemId);
  const normClient = _normalizeSapClient(sapClient);
  const allowedDbRoles = validDbRoles || (await _activeDbRoleSetFromRunner(runner, db));

  const safeMapped = accountBlocked
    ? []
    : [...new Set((mappedRoles || []).filter((r) => NON_PRIVILEGED_SYNC_ROLES.has(r) && !PRIVILEGED_NON_SYNC_ROLES.has(r) && allowedDbRoles.has(r)))];
  const safeDefaults = accountBlocked
    ? []
    : [...new Set((defaultRoles || []).filter((r) => NON_PRIVILEGED_SYNC_ROLES.has(r) && allowedDbRoles.has(r)))];

  const existingRows = Array.isArray(preloadedRows)
    ? preloadedRows
    : (await runner.run(SELECT.from(`${NS}.UserRole`).where({ principalId: cleanPrincipal })) || []);
  const manualActiveRoles = new Set();
  const manualRevokedRoles = new Set();
  const manualRestrictedRoles = new Set();
  const syncActiveByRole = new Map();
  const syncInactiveByRole = new Map();

  for (const row of existingRows) {
    if (!row || !row.role_code) continue;
    const isManual = String(row.source || ASSIGNMENT_SOURCES.MANUAL).toUpperCase() === ASSIGNMENT_SOURCES.MANUAL;
    const statusUpper = String(row.status || '').toUpperCase();
    const isActive = statusUpper === ASSIGNMENT_STATUSES.ACTIVE;
    const isManuallyRevoked = statusUpper === ASSIGNMENT_STATUSES.REVOKED &&
      Boolean(row.revokedBy) && row.revokedBy !== ASSIGNMENT_SOURCES.SAP_SYNC;
    const isManuallyExpired = isManual && statusUpper === ASSIGNMENT_STATUSES.EXPIRED;

    if (isManuallyRevoked || isManuallyExpired) {
      manualRevokedRoles.add(row.role_code);
      manualRestrictedRoles.add(row.role_code);
    }
    if (isManual) {
      if (isActive && isAssignmentEffective(row, nowDate)) manualActiveRoles.add(row.role_code);
      continue;
    }
    if (isActive) {
      syncActiveByRole.set(row.role_code, row);
    } else if (!syncInactiveByRole.has(row.role_code)) {
      syncInactiveByRole.set(row.role_code, row);
    }
  }

  let desiredSyncRoles = [];
  if (accountBlocked) {
    desiredSyncRoles = [];
  } else if (sapLookupSucceeded) {
    desiredSyncRoles = safeMapped.length > 0
      ? safeMapped
      : (manualActiveRoles.size === 0 ? safeDefaults : []);
  } else if (manualActiveRoles.size === 0 && syncActiveByRole.size === 0) {
    desiredSyncRoles = safeDefaults;
  } else {
    desiredSyncRoles = [...syncActiveByRole.keys()];
  }

  const desiredSet = new Set(desiredSyncRoles);
  const granted = [];
  const revoked = [];
  const keptManual = [...manualActiveRoles];
  const syncReason = grantReasonOverride || 'Synchronized from SAP PFCG capabilities';

  // retainOnly: revoke-only reconciliation (no capability evidence available): never grant or rewrite rows.
  for (const roleCode of (retainOnly ? [] : desiredSyncRoles)) {
    if (manualActiveRoles.has(roleCode) || manualRevokedRoles.has(roleCode) || manualRestrictedRoles.has(roleCode)) continue;
    const agrMeta = _extractMatchingAgrMetadata(validEntries, roleMap, roleCode, derivedRoleMetaMap);
    const activeSync = syncActiveByRole.get(roleCode);
    const inactiveSync = syncInactiveByRole.get(roleCode);

    if (activeSync) {
      const metaUnchanged =
        String(activeSync.externalRoleName || '') === String(agrMeta.externalRoleName || '') &&
        String(activeSync.sapSystemId || '') === normSid &&
        String(activeSync.sapClient || '') === normClient &&
        String(activeSync.grantReason || '') === syncReason &&
        _sameIso(activeSync.validFrom, agrMeta.validFrom) &&
        _sameIso(activeSync.validTo, agrMeta.validTo);
      if (!metaUnchanged) {
        await runner.run(
          UPDATE(`${NS}.UserRole`).set({
            externalRoleName: agrMeta.externalRoleName,
            sapSystemId: normSid,
            sapClient: normClient,
            grantReason: syncReason,
            validFrom: agrMeta.validFrom,
            validTo: agrMeta.validTo,
            lastSyncedAt: nowIso
          }).where({ id: activeSync.id })
        );
      }
    } else if (inactiveSync && (!inactiveSync.revokedBy || inactiveSync.revokedBy === ASSIGNMENT_SOURCES.SAP_SYNC)) {
      await runner.run(
        UPDATE(`${NS}.UserRole`).set({
          externalRoleName: agrMeta.externalRoleName,
          sapSystemId: normSid,
          sapClient: normClient,
          status: ASSIGNMENT_STATUSES.ACTIVE,
          validFrom: agrMeta.validFrom,
          validTo: agrMeta.validTo,
          grantedAt: nowIso,
          grantedBy: ASSIGNMENT_SOURCES.SAP_SYNC,
          grantReason: syncReason,
          revokedAt: null,
          revokedBy: null,
          revokeReason: null,
          lastSyncedAt: nowIso
        }).where({ id: inactiveSync.id })
      );
      granted.push(roleCode);
    } else if (!inactiveSync) {
      await runner.run(
        INSERT.into(`${NS}.UserRole`).entries({
          id: _uuid(),
          principalId: cleanPrincipal,
          role_code: roleCode,
          externalRoleName: agrMeta.externalRoleName,
          source: ASSIGNMENT_SOURCES.SAP_SYNC,
          sapSystemId: normSid,
          sapClient: normClient,
          status: ASSIGNMENT_STATUSES.ACTIVE,
          validFrom: agrMeta.validFrom,
          validTo: agrMeta.validTo,
          grantedAt: nowIso,
          grantedBy: ASSIGNMENT_SOURCES.SAP_SYNC,
          grantReason: syncReason,
          revokedAt: null,
          revokedBy: null,
          revokeReason: null,
          lastSyncedAt: nowIso
        })
      );
      granted.push(roleCode);
    }
  }

  if (sapLookupSucceeded || accountBlocked) {
    const revokeReason = accountBlocked
      ? (blockReason || 'SAP account locked, expired, non-dialog, or deleted')
      : 'Role no longer assigned via SAP PFCG';
    for (const [roleCode, row] of syncActiveByRole.entries()) {
      if (desiredSet.has(roleCode)) continue;
      const missing = !accountBlocked && serviceBlockedRoles && serviceBlockedRoles[roleCode];
      await runner.run(
        UPDATE(`${NS}.UserRole`).set({
          status: ASSIGNMENT_STATUSES.REVOKED,
          revokedAt: nowIso,
          revokedBy: ASSIGNMENT_SOURCES.SAP_SYNC,
          revokeReason: missing ? _serviceBlockedRevokeReason(missing) : revokeReason,
          lastSyncedAt: nowIso
        }).where({ id: row.id })
      );
      revoked.push(roleCode);
    }
  }

  if (cache && (granted.length > 0 || revoked.length > 0 || accountBlocked)) {
    cache.invalidatePrincipal(cleanPrincipal);
  }
  if (granted.length > 0 || revoked.length > 0) {
    await _safeAudit(audit, {
      channel: 'admin',
      eventType: 'role_change',
      principalId: cleanPrincipal,
      actor: ASSIGNMENT_SOURCES.SAP_SYNC,
      resource: 'AuthorizationService.sapSyncUserRoles',
      operation: 'execute',
      decision: 'ALLOW',
      legacyDecision: 'ALLOW',
      matched: true,
      reason: accountBlocked ? 'SAP_ACCOUNT_LIFECYCLE_REVOKE' : 'SAP_PFCG_USER_ROLE_SYNC',
      details: { principalId: cleanPrincipal, sapSystemId: normSid, sapClient: normClient, granted, revoked }
    }, runner);
  }

  return { granted, revoked, keptManual };
}

/**
 * Synchronizes non-privileged SAP PFCG roles (`SAP_SYNC`) into `UserRole` for a signing-in SAP user,
 * preserving manual `ACTIVE` assignments and manual revocations (`revokedBy !== 'SAP_SYNC'`).
 */
async function syncSapRolesToUserRoles({
  db = cds.db,
  principalId,
  validEntries = [],
  roleMap = {},
  mappedRoles = [],
  defaultRoles = [],
  sapSystemId = '',
  sapClient = '',
  sapLookupSucceeded = false,
  accountBlocked = false,
  blockReason = '',
  cache = null,
  audit = recordAuditEvent,
  now = new Date()
} = {}) {
  const cleanPrincipal = normalizePrincipalId(principalId);
  if (!db || typeof db.run !== 'function' || !cleanPrincipal) {
    return { granted: [], revoked: [], keptManual: [] };
  }
  return _runPrivileged(db, (runner) =>
    _syncRolesInRunner(runner, db, {
      cleanPrincipal,
      validEntries,
      roleMap,
      mappedRoles,
      defaultRoles,
      sapSystemId,
      sapClient,
      sapLookupSucceeded,
      accountBlocked,
      blockReason,
      cache,
      audit,
      now
    })
  );
}

async function _syncScopesInRunner(runner, db, {
  cleanPrincipal,
  desiredScopes = [],
  sapSystemId = '',
  sapClient = '',
  scopeLookupSucceeded = false,
  accountBlocked = false,
  blockReason = '',
  serviceBlockedRoles = null,
  preloadedRows = null,
  cache = null,
  audit = recordAuditEvent,
  now = new Date()
}) {
  const { SELECT, INSERT, UPDATE } = cds.ql;
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowIso = nowDate.toISOString();
  const normSid = _normalizeSapSystemId(sapSystemId);
  const normClient = _normalizeSapClient(sapClient);

  const existingRows = Array.isArray(preloadedRows)
    ? preloadedRows
    : (await runner.run(SELECT.from(`${NS}.UserScope`).where({ principalId: cleanPrincipal })) || []);
  const manualActiveByKey = new Set();
  const manualRevokedByKey = new Set();
  const syncActiveByKey = new Map();
  const syncInactiveByKey = new Map();

  for (const row of existingRows) {
    if (!row || !row.dimension || !row.code) continue;
    const rolePart = String(row.role_code || '').trim();
    const key = `${rolePart}:${String(row.dimension).toUpperCase()}:${String(row.code).toUpperCase()}`;
    const legacyKey = `${String(row.dimension).toUpperCase()}:${String(row.code).toUpperCase()}`;
    const isManual = String(row.source || ASSIGNMENT_SOURCES.MANUAL).toUpperCase() === ASSIGNMENT_SOURCES.MANUAL;
    const isActive = String(row.status || '').toUpperCase() === ASSIGNMENT_STATUSES.ACTIVE;
    const isManuallyRevoked = String(row.status || '').toUpperCase() === ASSIGNMENT_STATUSES.REVOKED &&
      Boolean(row.revokedBy) && row.revokedBy !== ASSIGNMENT_SOURCES.SAP_SYNC;

    if (isManuallyRevoked) {
      manualRevokedByKey.add(key);
      if (!rolePart) manualRevokedByKey.add(`*:${legacyKey}`);
    }
    if (isManual) {
      if (isActive && isAssignmentEffective(row, nowDate)) manualActiveByKey.add(key);
      continue;
    }
    if (isActive) {
      syncActiveByKey.set(key, row);
    } else if (!syncInactiveByKey.has(key)) {
      syncInactiveByKey.set(key, row);
    }
  }

  const effectiveDesired = accountBlocked
    ? []
    : (scopeLookupSucceeded ? desiredScopes : [...syncActiveByKey.keys()].map((k) => {
        const parts = k.split(':');
        return parts.length === 3
          ? { roleCode: parts[0], dimension: parts[1], code: parts[2] }
          : { roleCode: '', dimension: parts[0], code: parts[1] };
      }));

  const desiredSet = new Set();
  const granted = [];
  const revoked = [];

  for (const s of effectiveDesired) {
    const roleCode = String(s.roleCode || '').trim();
    const dimension = String(s.dimension || '').trim().toUpperCase();
    const code = String(s.code || '').trim().toUpperCase();
    if (!dimension || !code) continue;
    const key = `${roleCode}:${dimension}:${code}`;
    const globalLegacyRevokeKey = `*:${dimension}:${code}`;
    const publicKey = `${dimension}:${code}`;
    desiredSet.add(key);
    if (manualActiveByKey.has(key) || manualRevokedByKey.has(key) || manualRevokedByKey.has(globalLegacyRevokeKey)) continue;

    const activeSync = syncActiveByKey.get(key);
    const inactiveSync = syncInactiveByKey.get(key);
    if (activeSync) {
      if (
        String(activeSync.sapSystemId || '') !== normSid ||
        String(activeSync.sapClient || '') !== normClient ||
        String(activeSync.role_code || '') !== roleCode
      ) {
        await runner.run(
          UPDATE(`${NS}.UserScope`).set({
            role_code: roleCode,
            sapSystemId: normSid,
            sapClient: normClient,
            lastSyncedAt: nowIso
          }).where({ id: activeSync.id })
        );
      }
    } else if (inactiveSync && (!inactiveSync.revokedBy || inactiveSync.revokedBy === ASSIGNMENT_SOURCES.SAP_SYNC)) {
      await runner.run(
        UPDATE(`${NS}.UserScope`).set({
          role_code: roleCode,
          sapSystemId: normSid,
          sapClient: normClient,
          status: ASSIGNMENT_STATUSES.ACTIVE,
          grantedAt: nowIso,
          grantedBy: ASSIGNMENT_SOURCES.SAP_SYNC,
          grantReason: 'Synchronized from SAP AGR_1252',
          revokedAt: null,
          revokedBy: null,
          revokeReason: null,
          lastSyncedAt: nowIso
        }).where({ id: inactiveSync.id })
      );
      granted.push(publicKey);
    } else if (!inactiveSync) {
      await runner.run(
        INSERT.into(`${NS}.UserScope`).entries({
          id: _uuid(),
          principalId: cleanPrincipal,
          role_code: roleCode,
          dimension,
          code,
          source: ASSIGNMENT_SOURCES.SAP_SYNC,
          sapSystemId: normSid,
          sapClient: normClient,
          status: ASSIGNMENT_STATUSES.ACTIVE,
          validFrom: null,
          validTo: null,
          grantedAt: nowIso,
          grantedBy: ASSIGNMENT_SOURCES.SAP_SYNC,
          grantReason: 'Synchronized from SAP AGR_1252',
          revokedAt: null,
          revokedBy: null,
          revokeReason: null,
          lastSyncedAt: nowIso
        })
      );
      granted.push(publicKey);
    }
  }

  if (scopeLookupSucceeded || accountBlocked) {
    const revokeReason = accountBlocked
      ? (blockReason || 'SAP account locked, expired, non-dialog, or deleted')
      : 'Organizational scope no longer assigned in SAP';
    for (const [key, row] of syncActiveByKey.entries()) {
      if (desiredSet.has(key)) continue;
      const missing = !accountBlocked && serviceBlockedRoles && serviceBlockedRoles[row.role_code];
      await runner.run(
        UPDATE(`${NS}.UserScope`).set({
          status: ASSIGNMENT_STATUSES.REVOKED,
          revokedAt: nowIso,
          revokedBy: ASSIGNMENT_SOURCES.SAP_SYNC,
          revokeReason: missing ? _serviceBlockedRevokeReason(missing) : revokeReason,
          lastSyncedAt: nowIso
        }).where({ id: row.id })
      );
      revoked.push(`${String(row.dimension || '').toUpperCase()}:${String(row.code || '').toUpperCase()}`);
    }
  }

  if (cache && (granted.length > 0 || revoked.length > 0)) {
    cache.invalidatePrincipal(cleanPrincipal);
  }
  if (granted.length > 0 || revoked.length > 0) {
    await _safeAudit(audit, {
      channel: 'admin',
      eventType: 'policy_change',
      principalId: cleanPrincipal,
      actor: ASSIGNMENT_SOURCES.SAP_SYNC,
      resource: 'AuthorizationService.sapSyncUserScopes',
      operation: 'execute',
      decision: 'ALLOW',
      legacyDecision: 'ALLOW',
      matched: true,
      reason: 'SAP_AGR1252_USER_SCOPE_SYNC',
      details: { principalId: cleanPrincipal, sapSystemId: normSid, sapClient: normClient, granted, revoked }
    }, runner);
  }

  return { granted, revoked };
}

async function syncSapScopesToUserScopes({
  db = cds.db,
  principalId,
  validEntries = [],
  roleMap = {},
  agrScopeMap = null,
  snapshotScopes = {},
  sapSystemId = '',
  sapClient = '',
  scopeLookupSucceeded = false,
  accountBlocked = false,
  blockReason = '',
  cache = null,
  audit = recordAuditEvent,
  now = new Date()
} = {}) {
  const cleanPrincipal = normalizePrincipalId(principalId);
  if (!db || typeof db.run !== 'function' || !cleanPrincipal) {
    return { granted: [], revoked: [] };
  }
  const desiredScopes = _deriveDesiredSapScopes({ validEntries, roleMap, agrScopeMap, snapshotScopes }, now);
  return _runPrivileged(db, (runner) =>
    _syncScopesInRunner(runner, db, {
      cleanPrincipal,
      desiredScopes,
      sapSystemId,
      sapClient,
      scopeLookupSucceeded,
      accountBlocked,
      blockReason,
      cache,
      audit,
      now
    })
  );
}

async function _readSyncState(runner, db) {
  const { SELECT } = cds.ql;
  if (db && db.kind === 'sqlite' && !_hasEntity(db, `${NS}.SapSyncState`)) {
    const rows = await runner.run('SELECT * FROM saps4hana_authorization_SapSyncState WHERE id = ? LIMIT 1', [SYNC_STATE_ID]);
    return Array.isArray(rows) && rows[0] ? rows[0] : null;
  }
  return runner.run(SELECT.one.from(`${NS}.SapSyncState`).where({ id: SYNC_STATE_ID }));
}

async function _writeSyncState(runner, db, fields) {
  const { INSERT, UPDATE } = cds.ql;
  const existing = await _readSyncState(runner, db);
  if (!existing) {
    await runner.run(INSERT.into(`${NS}.SapSyncState`).entries({ id: SYNC_STATE_ID, ...fields }));
  } else {
    await runner.run(UPDATE(`${NS}.SapSyncState`).set(fields).where({ id: SYNC_STATE_ID }));
  }
}

async function _recordSyncRun(runner, db, runEntry) {
  const { INSERT } = cds.ql;
  if (!_hasEntity(db, `${NS}.SapSyncRun`) && !(db && db.kind === 'sqlite')) return;
  try {
    await runner.run(INSERT.into(`${NS}.SapSyncRun`).entries({ id: _uuid(), ...runEntry }));
  } catch {
    // Non-fatal if optional SapSyncRun table isn't bootstrapped in custom mock DBs
  }
}

/**
 * Performs a full or incremental synchronization of all SAP S/4HANA users, lifecycle state
 * (locked / expired / non-dialog / deleted), AGR_1251/AGR_TCODES capabilities, and AGR_1252 org scopes.
 */
async function syncAllSapUsersAndRoles({
  db = cds.db,
  reader,
  env = process.env,
  cache = null,
  sessionStore = null,
  audit = recordAuditEvent,
  mode = 'auto',
  actor = ASSIGNMENT_SOURCES.SAP_SYNC,
  allowHttpFallback = String(env.SAP_SYNC_ALLOW_HTTP_FALLBACK || '').trim().toLowerCase() !== 'false',
  fullReconcileIntervalMs = Number(env.SAP_SYNC_FULL_INTERVAL_MS) || 5 * 60 * 1000,
  now = new Date()
} = {}) {
  if (!db || typeof db.run !== 'function') {
    throw new Error('Authorization database unavailable for SAP synchronization');
  }
  if (!reader) {
    throw new Error('SapAuthorizationReader is required for SAP synchronization');
  }

  const startMs = Date.now();
  const nowDate = now instanceof Date ? now : new Date(now);
  const nowIso = nowDate.toISOString();
  const normSid = _normalizeSapSystemId(env.S4_SYSTEM_NAME || 'S4_DEV');
  const normClient = _normalizeSapClient(env.S4_CLIENT || '000');
  const connUser = normalizePrincipalId(env.S4_USERNAME || '');
  const defaultRoles = _resolveDefaultSyncRoles(env);
  const isProd = String(env.NODE_ENV || '').trim().toLowerCase() === 'production';
  const strictRfcSync = String(env.SAP_STRICT_RFC_SYNC || '').trim().toLowerCase() === 'true';
  // Default everywhere: 'directory_only' (lifecycle + revoke-only). Name-based HTTP grants ('mapped_unverified')
  // carry no AGR_1251/AGR_1252 evidence, so they need an explicit opt-in and are never allowed in production.
  const httpFallbackMode = String(env.SAP_HTTP_FALLBACK_MODE || 'directory_only').trim().toLowerCase();
  const allowHttpRoleGrants = !isProd && !strictRfcSync && httpFallbackMode === 'mapped_unverified';

  let roleMap = {};
  try {
    roleMap = loadRoleMap(env.ROLE_MAP_PATH || env.APP_ROLE_MAP_FILE || undefined) || {};
  } catch {
    roleMap = {};
  }
  let snapshotScopes = {};
  try {
    snapshotScopes = loadRoleScope(env.APP_ROLE_SCOPE_FILE || undefined) || {};
  } catch {
    snapshotScopes = {};
  }

  const prevState = await _runPrivileged(db, (runner) => _readSyncState(runner, db));
  const lastFullAtMs = prevState && prevState.lastFullSyncAt ? Date.parse(prevState.lastFullSyncAt) : 0;
  const forceFull = String(mode || 'auto').toLowerCase() === 'full' ||
    !prevState ||
    !prevState.lastCursorAt ||
    !Number.isFinite(lastFullAtMs) ||
    (nowDate.getTime() - lastFullAtMs) >= fullReconcileIntervalMs;

  let transport = 'none';
  let users = [];
  let rolesByUser = new Map();
  let capabilityMap = new Map();
  let agrScopeMap = new Map();
  let nextCursorAt = (prevState && prevState.lastCursorAt) || '';
  let nextCursorKey = (prevState && prevState.lastCursorKey) || '';
  let isFullSnapshot = false;
  const retentionCutoff = new Date(nowDate.getTime() - 365 * 24 * 60 * 60 * 1000).toISOString();
  let scopeLookupSucceeded = false;
  let hasCapabilityReader = false;

  let rolesGranted = 0;
  let rolesRevoked = 0;
  let scopesGranted = 0;
  let scopesRevoked = 0;
  let capabilitiesDerivedCount = 0;
  let usersRevoked = 0;
  let sessionsEnded = 0;

  try {
    if (reader.isRfcAvailable()) {
      const cursor = prevState && prevState.lastCursorAt
        ? { at: prevState.lastCursorAt, key: prevState.lastCursorKey || '[]' }
        : null;
      let deltaRows = [];
      let deltaByUser = new Map();
      if (!forceFull && cursor) {
        deltaRows = await reader.readUserMasterDeltaViaRfc(cursor, { lookbackDays: 7 });
        for (const row of deltaRows || []) {
          const uname = normalizePrincipalId(row.username);
          if (uname) deltaByUser.set(uname, row.lockedAt || '');
        }
        const latest = (deltaRows || []).at(-1);
        if (latest && latest.lockedAt && latest.historyKey) {
          nextCursorAt = latest.lockedAt;
          nextCursorKey = latest.historyKey;
        }
      }

      if (forceFull || deltaRows.length > 0) {
        const deltaUsers = [...deltaByUser.keys()];
        const targetedDelta = !forceFull && deltaUsers.length > 0 && deltaUsers.length <= 25;
        transport = forceFull ? 'rfc_full' : 'rfc_delta';
        isFullSnapshot = !targetedDelta;
        users = targetedDelta
          ? await reader.readAllUsersViaRfc({ usernames: deltaUsers })
          : await reader.readAllUsersViaRfc();

        if (isFullSnapshot && users.length === 0) {
          const emptyErr = new Error('SAP RFC full user query returned 0 users; aborting sync to preserve existing authorizations (EMPTY_SAP_SNAPSHOT_ABORTED)');
          emptyErr.code = 'EMPTY_SAP_SNAPSHOT_ABORTED';
          throw emptyErr;
        }

        rolesByUser = targetedDelta
          ? await reader.readUserRolesViaRfc({ usernames: deltaUsers })
          : await reader.readUserRolesViaRfc();

        if (forceFull) {
          try {
            const baselineRows = await reader.readUserMasterDeltaViaRfc(cursor, { lookbackDays: 7 });
            for (const row of baselineRows || []) {
              const uname = normalizePrincipalId(row.username);
              if (uname) deltaByUser.set(uname, row.lockedAt || '');
            }
            const latest = (baselineRows || []).at(-1);
            if (latest && latest.lockedAt && latest.historyKey) {
              nextCursorAt = latest.lockedAt;
              nextCursorKey = latest.historyKey;
            }
          } catch {
            // USH02 watermark advance is best-effort; full USR02 + AGR_USERS still authoritative
          }
        }

        const allActiveAgrs = new Set();
        for (const list of rolesByUser.values()) {
          for (const entry of list || []) {
            if (!isRoleAssignmentValidToday(entry, nowDate)) continue;
            const agrName = normalizePrincipalId(typeof entry === 'string' ? entry : entry && entry.name);
            if (agrName) allActiveAgrs.add(agrName);
          }
        }
        const allSapRoles = [...allActiveAgrs];

        if (allSapRoles.length > 0 && typeof reader.readRoleCapabilitiesViaRfc === 'function') {
          capabilityMap = await reader.readRoleCapabilitiesViaRfc(allSapRoles);
          hasCapabilityReader = true;
        }

        if (allSapRoles.length > 0 && typeof reader.readRoleOrgScopesViaRfc === 'function') {
          try {
            agrScopeMap = await reader.readRoleOrgScopesViaRfc(allSapRoles);
            scopeLookupSucceeded = true;
          } catch (scopeErr) {
            // Without AGR_1252 new grants would carry no org scope (read as unrestricted) and `$VAR` instances
            // could not be resolved: abort and keep the last verified state; the scheduler retries with backoff.
            const err = new Error(`SAP AGR_1252 org-level read failed; aborting sync (SAP_ORG_SCOPE_READ_FAILED): ${scopeErr && scopeErr.message}`);
            err.code = 'SAP_ORG_SCOPE_READ_FAILED';
            throw err;
          }
        } else {
          scopeLookupSucceeded = true;
        }
      } else {
        transport = 'rfc_delta';
      }

      for (const u of users) {
        if (deltaByUser.has(u.username)) {
          u.lastSapModDate = deltaByUser.get(u.username);
        }
      }
    } else if (allowHttpFallback && typeof reader.readAllUsersAndRolesViaHttp === 'function') {
      transport = 'http_userservice';
      isFullSnapshot = true;
      const httpRes = await reader.readAllUsersAndRolesViaHttp();
      users = httpRes.users || [];
      rolesByUser = httpRes.rolesByUser || new Map();
      scopeLookupSucceeded = false; // USERSERVICE does not expose AGR_1252 or AGR_1251
      if (users.length === 0) {
        const emptyErr = new Error('SAP HTTP USERSERVICE returned 0 users; aborting sync to preserve existing authorizations (EMPTY_SAP_SNAPSHOT_ABORTED)');
        emptyErr.code = 'EMPTY_SAP_SNAPSHOT_ABORTED';
        throw emptyErr;
      }
    } else {
      throw new Error('No SAP synchronization transport available (node-rfc unavailable and HTTP fallback disabled)');
    }

    await _runPrivileged(db, async (runner) => {
      const seenPrincipals = new Set();
      const { SELECT } = cds.ql;

      const [validDbRoles, allDirRows, allUserRoles, allUserScopes] = await Promise.all([
        _activeDbRoleSetFromRunner(runner, db),
        runner.run(SELECT.from(`${NS}.SapUserDirectory`)),
        runner.run(SELECT.from(`${NS}.UserRole`)),
        runner.run(SELECT.from(`${NS}.UserScope`))
      ]);

      if (isFullSnapshot) {
        const previousExistingCount = (allDirRows || []).filter((r) => r.existsInSap !== false).length;
        const minBaseline = Math.max(1, Number(env.SAP_SYNC_MIN_DROP_BASELINE || 10));
        const rawDropRatio = env.SAP_SYNC_MAX_USER_DROP_RATIO !== undefined ? Number(env.SAP_SYNC_MAX_USER_DROP_RATIO) : 0.5;
        const maxDropRatio = Number.isFinite(rawDropRatio) ? Math.min(1, Math.max(0, rawDropRatio)) : 0.5;
        if (
          String(env.SAP_SYNC_ALLOW_SHARP_DROP || '').toLowerCase() !== 'true'
          && previousExistingCount >= minBaseline
          && users.length < previousExistingCount * (1 - maxDropRatio)
        ) {
          const dropErr = new Error(
            `SAP full user snapshot dropped sharply (${users.length} vs ${previousExistingCount} existing); aborting sync to preserve existing authorizations (SHARP_USER_DROP_ABORTED)`
          );
          dropErr.code = 'SHARP_USER_DROP_ABORTED';
          throw dropErr;
        }
      }
      const dirByPrincipal = new Map();
      for (const d of allDirRows || []) {
        const pid = normalizePrincipalId(d && d.principalId);
        if (pid) dirByPrincipal.set(pid, d);
      }
      const rolesByPrincipal = new Map();
      for (const r of allUserRoles || []) {
        const pid = normalizePrincipalId(r && r.principalId);
        if (!pid) continue;
        if (!rolesByPrincipal.has(pid)) rolesByPrincipal.set(pid, []);
        rolesByPrincipal.get(pid).push(r);
      }
      const scopesByPrincipal = new Map();
      for (const s of allUserScopes || []) {
        const pid = normalizePrincipalId(s && s.principalId);
        if (!pid) continue;
        if (!scopesByPrincipal.has(pid)) scopesByPrincipal.set(pid, []);
        scopesByPrincipal.get(pid).push(s);
      }

      for (const userRecord of users) {
        const principalId = normalizePrincipalId(userRecord.username);
        if (!principalId) continue;
        seenPrincipals.add(principalId);

        const isConnUser = Boolean(connUser && principalId === connUser);
        const effectiveUserType = isConnUser ? 'B' : userRecord.userType;
        const lifecycle = evaluateDirectoryStatus({
          existsInSap: true,
          lifecycleVerified: isConnUser ? true : Boolean(userRecord.lifecycleVerified),
          userType: effectiveUserType,
          uflag: userRecord.uflag,
          isLocked: userRecord.isLocked,
          validFrom: userRecord.validFrom,
          validTo: userRecord.validTo
        }, nowDate);

        const rawRoles = rolesByUser.get(principalId) || [];
        const validEntries = rawRoles.filter((entry) => isRoleAssignmentValidToday(entry, nowDate));
        const agrNames = validEntries.map((entry) => String(entry.name || entry).trim()).filter(Boolean);
        const profiles = Array.isArray(userRecord.profiles) ? userRecord.profiles : [];
        const profileStr = profiles.join(',').slice(0, 500);

        let derived = { roles: [], roleScopes: [], summary: '' };
        let mappedRoles = [];
        let desiredScopes = [];
        let grantReasonOverride = '';
        let syncWarnings = '';

        const effectiveBlocked = BLOCKED_DIRECTORY_STATUSES.has(lifecycle.directoryStatus);
        if (!effectiveBlocked) {
          if (transport === 'http_userservice') {
            if (allowHttpRoleGrants) {
              mappedRoles = mapRoles(principalId, agrNames, roleMap) || [];
              desiredScopes = _deriveDesiredSapScopes({ validEntries, roleMap, agrScopeMap, snapshotScopes }, nowDate);
              grantReasonOverride = HTTP_UNVERIFIED_GRANT_REASON;
              syncWarnings = 'HTTP_PARTIAL_CAPABILITY_UNVERIFIED';
            } else {
              // Revoke-only: keep verified SAP_SYNC roles whose source SAP role is still assigned.
              mappedRoles = retainedSyncRoles(rolesByPrincipal.get(principalId) || [], agrNames);
              desiredScopes = [];
              syncWarnings = 'RFC_REQUIRED_FOR_AUTO_GRANTS';
            }
          } else if (hasCapabilityReader) {
            const requireSServiceForSync = String(env.SAP_REQUIRE_S_SERVICE_FOR_SYNC || '').trim().toLowerCase() === 'enforce';
            derived = deriveUserCapabilities({
              validEntries,
              capabilityMap,
              agrScopeMap,
              roleMap,
              hasCapabilityReader: true,
              requireSServiceForSync
            });
            mappedRoles = derived.roles.map((r) => r.roleCode);
            desiredScopes = derived.roleScopes;
            capabilitiesDerivedCount += derived.roles.length;
            const warnList = [...(derived.warnings || [])];
            if (profiles.includes('SAP_ALL')) {
              warnList.unshift('SAP_ALL_PROFILE_DETECTED_NO_AUTO_ESCALATION');
            }
            syncWarnings = warnList.join('; ').slice(0, 500);
          } else {
            mappedRoles = mapRoles(principalId, agrNames, roleMap) || [];
            desiredScopes = _deriveDesiredSapScopes({ validEntries, roleMap, agrScopeMap, snapshotScopes }, nowDate);
            if (profiles.includes('SAP_ALL')) {
              syncWarnings = 'SAP_ALL_PROFILE_DETECTED_NO_AUTO_ESCALATION';
            }
          }
        }

        const derivedRoleMetaMap = new Map(derived.roles.map((r) => [r.roleCode, r]));
        const dirRes = await _upsertDirectoryRow(runner, db, {
          principalId,
          username: principalId,
          fullName: String(userRecord.fullName || '').slice(0, 255),
          email: String(userRecord.email || '').slice(0, 255),
          userType: effectiveUserType,
          uflag: Number(userRecord.uflag) || 0,
          isLocked: lifecycle.isLocked,
          validFrom: String(userRecord.validFrom || ''),
          validTo: String(userRecord.validTo || ''),
          isExpired: lifecycle.isExpired,
          existsInSap: true,
          directoryStatus: lifecycle.directoryStatus,
          lifecycleVerified: isConnUser ? true : Boolean(userRecord.lifecycleVerified),
          sapSystemId: normSid,
          sapClient: normClient,
          sapProfiles: profileStr,
          capabilitiesSummary: String(derived.summary || ''),
          syncWarnings,
          lastSapModDate: String(userRecord.lastSapModDate || ''),
          syncSource: transport.toUpperCase(),
          lastSyncedAt: nowIso
        }, dirByPrincipal.get(principalId) || null);

        const dirBlocked = BLOCKED_DIRECTORY_STATUSES.has(dirRes.nextStatus);
        if (dirRes.changed && dirBlocked) {
          await _safeAudit(audit, {
            channel: 'admin',
            eventType: 'role_change',
            principalId,
            actor: ASSIGNMENT_SOURCES.SAP_SYNC,
            resource: 'AuthorizationService.sapUserLifecycle',
            operation: 'execute',
            decision: 'DENY',
            legacyDecision: 'DENY',
            matched: true,
            reason: `SAP_USER_${dirRes.nextStatus}`,
            details: { principalId, previousStatus: dirRes.previousStatus, nextStatus: dirRes.nextStatus }
          }, runner);
        }

        const roleRes = await _syncRolesInRunner(runner, db, {
          cleanPrincipal: principalId,
          validEntries,
          roleMap,
          mappedRoles: dirBlocked ? [] : mappedRoles,
          derivedRoleMetaMap,
          grantReasonOverride,
          defaultRoles: (transport === 'http_userservice' && !allowHttpRoleGrants) ? [] : defaultRoles,
          sapSystemId: normSid,
          sapClient: normClient,
          sapLookupSucceeded: true,
          retainOnly: transport === 'http_userservice' && !allowHttpRoleGrants,
          accountBlocked: dirBlocked,
          blockReason: dirBlocked ? `SAP directory status is ${dirRes.nextStatus}` : '',
          serviceBlockedRoles: derived.serviceBlockedRoles || null,
          validDbRoles,
          preloadedRows: rolesByPrincipal.get(principalId) || [],
          cache,
          audit,
          now: nowDate
        });
        rolesGranted += roleRes.granted.length;
        rolesRevoked += roleRes.revoked.length;

        const scopeRes = await _syncScopesInRunner(runner, db, {
          cleanPrincipal: principalId,
          desiredScopes: dirBlocked ? [] : desiredScopes,
          sapSystemId: normSid,
          sapClient: normClient,
          scopeLookupSucceeded,
          accountBlocked: dirBlocked,
          blockReason: dirBlocked ? `SAP directory status is ${dirRes.nextStatus}` : '',
          serviceBlockedRoles: derived.serviceBlockedRoles || null,
          preloadedRows: scopesByPrincipal.get(principalId) || [],
          cache,
          audit,
          now: nowDate
        });
        scopesGranted += scopeRes.granted.length;
        scopesRevoked += scopeRes.revoked.length;

        if (dirBlocked) {
          if (roleRes.revoked.length > 0 || scopeRes.revoked.length > 0 || dirRes.changed) {
            usersRevoked += 1;
          }
          if (cache) cache.invalidatePrincipal(principalId);
          if (sessionStore && typeof sessionStore.destroySessionsForUser === 'function') {
            sessionsEnded += await sessionStore.destroySessionsForUser(principalId);
          }
        }
      }

      if (isFullSnapshot) {
        for (const dir of dirByPrincipal.values()) {
          if (dir.existsInSap === false) continue;
          const pid = normalizePrincipalId(dir.principalId);
          if (!pid || seenPrincipals.has(pid)) continue;
          await runner.run(
            cds.ql.UPDATE(`${NS}.SapUserDirectory`).set({
              existsInSap: false,
              directoryStatus: 'DELETED',
              syncSource: transport.toUpperCase(),
              lastSyncedAt: nowIso
            }).where({ principalId: pid })
          );
          await _safeAudit(audit, {
            channel: 'admin',
            eventType: 'role_change',
            principalId: pid,
            actor: ASSIGNMENT_SOURCES.SAP_SYNC,
            resource: 'AuthorizationService.sapUserLifecycle',
            operation: 'execute',
            decision: 'DENY',
            legacyDecision: 'DENY',
            matched: true,
            reason: 'SAP_USER_DELETED',
            details: { principalId: pid, previousStatus: dir.directoryStatus, nextStatus: 'DELETED' }
          }, runner);
          const roleRes = await _syncRolesInRunner(runner, db, {
            cleanPrincipal: pid,
            accountBlocked: true,
            blockReason: 'SAP user deleted or absent from S/4HANA user master',
            sapSystemId: normSid,
            sapClient: normClient,
            sapLookupSucceeded: true,
            validDbRoles,
            preloadedRows: rolesByPrincipal.get(pid) || [],
            cache,
            audit,
            now: nowDate
          });
          const scopeRes = await _syncScopesInRunner(runner, db, {
            cleanPrincipal: pid,
            accountBlocked: true,
            blockReason: 'SAP user deleted or absent from S/4HANA user master',
            sapSystemId: normSid,
            sapClient: normClient,
            scopeLookupSucceeded: true,
            preloadedRows: scopesByPrincipal.get(pid) || [],
            cache,
            audit,
            now: nowDate
          });
          rolesRevoked += roleRes.revoked.length;
          scopesRevoked += scopeRes.revoked.length;
          usersRevoked += 1;
          if (cache) cache.invalidatePrincipal(pid);
          if (sessionStore && typeof sessionStore.destroySessionsForUser === 'function') {
            sessionsEnded += await sessionStore.destroySessionsForUser(pid);
          }
        }

        // Retention (ADR-0002): a deleted user's row stays as the block marker (no row = not blocked);
        // only its personal data is cleared. Audit rows are kept for one year.
        await runner.run(
          cds.ql.UPDATE(`${NS}.SapUserDirectory`).set({
            fullName: '', email: '', sapProfiles: '', capabilitiesSummary: '',
            validFrom: '', validTo: '', lastSapModDate: '', syncWarnings: ''
          }).where({ existsInSap: false })
        );
        await runner.run(
          cds.ql.DELETE.from(`${NS}.AuthorizationAuditLog`).where({ occurredAt: { '<': retentionCutoff } })
        );
      }

      const durationMs = Date.now() - startMs;
      const statusLabel = transport === 'http_userservice' ? 'degraded' : 'ok';
      await _writeSyncState(runner, db, {
        lastCursorAt: nextCursorAt,
        lastCursorKey: nextCursorKey,
        lastRunAt: nowIso,
        lastSuccessAt: nowIso,
        lastFullSyncAt: isFullSnapshot ? nowIso : (prevState && prevState.lastFullSyncAt) || nowIso,
        lastLockVerifiedAt: transport === 'http_userservice' ? ((prevState && prevState.lastLockVerifiedAt) || null) : nowIso,
        lastStatus: statusLabel,
        lastTransport: transport,
        claimOwner: '',
        claimExpiresAt: null,
        consecutiveFailures: 0,
        nextRetryAt: null,
        lastError: '',
        usersScanned: users.length,
        rolesSynced: rolesGranted + rolesRevoked,
        scopesSynced: scopesGranted + scopesRevoked,
        capabilitiesDerived: capabilitiesDerivedCount,
        revokedUsers: usersRevoked,
        durationMs
      });

      const syncWarnings = transport === 'http_userservice'
        ? [allowHttpRoleGrants ? 'HTTP_PARTIAL_CAPABILITY_UNVERIFIED' : 'RFC_REQUIRED_FOR_AUTO_GRANTS', 'LIFECYCLE_UNVERIFIED'].join(',')
        : '';
      if (transport === 'http_userservice') {
        cds.log('sap-auth-sync').warn('SAP HTTP fallback sync completed without lock/expiry verification (lifecycleVerified=false); lastLockVerifiedAt not advanced.');
      }

      await _recordSyncRun(runner, db, {
        startedAt: nowIso,
        finishedAt: new Date().toISOString(),
        mode: isFullSnapshot ? 'full' : 'delta',
        transport,
        status: statusLabel,
        actor: String(actor || ASSIGNMENT_SOURCES.SAP_SYNC).slice(0, 255),
        usersScanned: users.length,
        rolesSynced: rolesGranted + rolesRevoked,
        scopesSynced: scopesGranted + scopesRevoked,
        capabilitiesDerived: capabilitiesDerivedCount,
        revokedUsers: usersRevoked,
        warnings: syncWarnings,
        errorMessage: '',
        durationMs
      });

      if (isFullSnapshot || rolesGranted > 0 || rolesRevoked > 0 || scopesGranted > 0 || scopesRevoked > 0 || usersRevoked > 0) {
        await _safeAudit(audit, {
          channel: 'admin',
          eventType: 'policy_change',
          principalId: null,
          actor: ASSIGNMENT_SOURCES.SAP_SYNC,
          resource: 'AuthorizationService.sapSyncAll',
          operation: 'execute',
          decision: 'ALLOW',
          legacyDecision: 'ALLOW',
          matched: true,
          reason: isFullSnapshot ? 'SAP_FULL_DIRECTORY_SYNC' : 'SAP_DELTA_DIRECTORY_SYNC',
          details: {
            transport,
            usersScanned: users.length,
            rolesGranted,
            rolesRevoked,
            scopesGranted,
            scopesRevoked,
            capabilitiesDerived: capabilitiesDerivedCount,
            usersRevoked,
            sessionsEnded,
            durationMs
          }
        }, runner);
      }
    });
  } catch (err) {
    const consecutiveFailures = (Number(prevState && prevState.consecutiveFailures) || 0) + 1;
    const delayMs = Math.min(BACKOFF_MAX_MS, BACKOFF_BASE_MS * Math.pow(2, Math.max(0, consecutiveFailures - 1)));
    const nextRetryAt = new Date(nowDate.getTime() + delayMs).toISOString();
    const safeError = String((err && err.message) || 'SAP synchronization failed').slice(0, 500);
    const runStatus = err && err.code === 'EMPTY_SAP_SNAPSHOT_ABORTED'
      ? 'aborted_empty_snapshot'
      : (err && err.code === 'SHARP_USER_DROP_ABORTED' ? 'aborted_sharp_drop' : 'failed');
    const durationMs = Date.now() - startMs;
    await _runPrivileged(db, async (runner) => {
      await _writeSyncState(runner, db, {
        lastRunAt: nowIso,
        lastStatus: runStatus,
        lastTransport: transport === 'none' ? (prevState?.lastTransport || '') : transport,
        claimOwner: '',
        claimExpiresAt: null,
        consecutiveFailures,
        nextRetryAt,
        lastError: safeError,
        durationMs
      });
      await _recordSyncRun(runner, db, {
        startedAt: nowIso,
        finishedAt: new Date().toISOString(),
        mode: String(mode || 'auto'),
        transport: transport === 'none' ? (prevState?.lastTransport || '') : transport,
        status: runStatus,
        actor: String(actor || ASSIGNMENT_SOURCES.SAP_SYNC).slice(0, 255),
        usersScanned: users.length,
        rolesSynced: 0,
        scopesSynced: 0,
        capabilitiesDerived: 0,
        revokedUsers: 0,
        warnings: '',
        errorMessage: safeError,
        durationMs
      });
      await _safeAudit(audit, {
        channel: 'admin',
        eventType: 'policy_change',
        principalId: null,
        actor: ASSIGNMENT_SOURCES.SAP_SYNC,
        resource: 'AuthorizationService.sapSyncAll',
        operation: 'execute',
        decision: 'DENY',
        legacyDecision: 'DENY',
        matched: false,
        reason: runStatus === 'aborted_empty_snapshot'
          ? 'EMPTY_SAP_SNAPSHOT_ABORTED'
          : (runStatus === 'aborted_sharp_drop' ? 'SHARP_USER_DROP_ABORTED' : 'SAP_SYNC_FAILED'),
        details: { consecutiveFailures, nextRetryAt, error: safeError }
      }, runner);
    });
    throw err;
  }

  if (isFullSnapshot) {
    // After the sync is saved and never fatal: operational retention must not stop the user sync.
    await _runPrivileged(db, (runner) => purgeOlderThan(retentionCutoff, runner)).catch((err) =>
      cds.log('sap-auth-sync').warn('Old SAP write attempts were not deleted:', err.message));
    await _runPrivileged(db, (runner) => runner.run(
      cds.ql.DELETE.from('saps4hana.pm.NotificationAudit')
        .where({ updatedAt: { '<': retentionCutoff }, status: { in: ['CREATED', 'FAILED', 'ROLLED_BACK'] } })
    )).catch((err) => cds.log('sap-auth-sync').warn('Old notification audit rows were not deleted:', err.message));
    await _runPrivileged(db, (runner) => runner.run(
      cds.ql.DELETE.from('saps4hana.admin.UserLockNotification').where({ detectedAt: { '<': retentionCutoff } })
    )).catch((err) => cds.log('sap-auth-sync').warn('Old lock notification rows were not deleted:', err.message));
    await _runPrivileged(db, (runner) => runner.run(
      cds.ql.DELETE.from('saps4hana.admin.UserPasswordNotification').where({ detectedAt: { '<': retentionCutoff } })
    )).catch((err) => cds.log('sap-auth-sync').warn('Old password notification rows were not deleted:', err.message));
  }

  return {
    ok: true,
    mode: isFullSnapshot ? 'full' : 'delta',
    transport,
    usersScanned: users.length,
    rolesGranted,
    rolesRevoked,
    scopesGranted,
    scopesRevoked,
    capabilitiesDerived: capabilitiesDerivedCount,
    usersRevoked,
    sessionsEnded,
    durationMs: Date.now() - startMs,
    message: transport === 'http_userservice'
      ? `Synced ${users.length} users via HTTP USERSERVICE fallback (RFC unavailable; lock/expiry/AGR_1251/AGR_1252 require NW RFC SDK)`
      : `Synchronized ${users.length} SAP users via ${transport}`
  };
}

/**
 * Reads active, currently effective `UserRole` codes for a principal from the database.
 */
async function readEffectiveUserRoles(db, principalId, cache = null, now = new Date(), options = {}) {
  const cleanId = normalizePrincipalId(principalId);
  if (!db || typeof db.run !== 'function' || !cleanId) return [];
  const { SELECT } = cds.ql;

  const loader = async () => _runPrivileged(db, async (runner) => {
    if (db && db.kind === 'sqlite' && !_hasEntity(db, `${NS}.UserRole`)) {
      return runner.run(
        'SELECT role_code, source, sapSystemId, sapClient, status, validFrom, validTo FROM saps4hana_authorization_UserRole WHERE principalId = ? AND status = ?',
        [cleanId, ASSIGNMENT_STATUSES.ACTIVE]
      );
    }
    return runner.run(
      SELECT.from(`${NS}.UserRole`)
        .columns('role_code', 'source', 'sapSystemId', 'sapClient', 'status', 'validFrom', 'validTo')
        .where({ principalId: cleanId, status: ASSIGNMENT_STATUSES.ACTIVE })
    );
  });

  const rawRows = cache
    ? await cache.getOrSet('db-user-roles', cleanId, 'effective', loader)
    : await loader();

  const roles = new Set();
  const activeAssignmentKeys = new Set();
  const excludedSources = new Set([].concat(options.excludeSources || []).map((source) => String(source).trim().toUpperCase()));
  for (const row of rawRows || []) {
    if (row && row.role_code && isAssignmentEffective(row, now)) {
      const roleCode = String(row.role_code).trim();
      const source = String(row.source || ASSIGNMENT_SOURCES.MANUAL).trim().toUpperCase();
      if (excludedSources.has(source)) continue;
      const assignmentKey = [
        roleCode,
        source,
        String(row.sapSystemId || '').trim().toUpperCase(),
        String(row.sapClient || '').trim()
      ].join('|');
      if (activeAssignmentKeys.has(assignmentKey)) {
        const error = new Error(`Duplicate active UserRole assignment for principal '${cleanId}' and role '${roleCode}'`);
        error.code = 'DUPLICATE_ACTIVE_ASSIGNMENT';
        throw error;
      }
      activeAssignmentKeys.add(assignmentKey);
      roles.add(roleCode);
    }
  }
  return [...roles].sort();
}

module.exports = {
  NON_PRIVILEGED_SYNC_ROLES,
  BLOCKED_DIRECTORY_STATUSES,
  SYNC_STATE_ID,
  normalizePrincipalId,
  isUserValidityActive,
  evaluateDirectoryStatus,
  isSapUserLifecycleBlocked,
  seedConfiguredLocalUserRoles,
  syncSapRolesToUserRoles,
  reconcileSapRolesAtSignIn,
  retainedSyncRoles,
  HTTP_UNVERIFIED_GRANT_REASON,
  syncSapScopesToUserScopes,
  syncAllSapUsersAndRoles,
  readSapUserDirectoryEntry,
  readEffectiveUserRoles,
  _deriveDesiredSapScopes,
  _resolveDefaultSyncRoles
};
