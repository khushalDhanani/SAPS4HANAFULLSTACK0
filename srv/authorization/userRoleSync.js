'use strict';

/**
 * Local/self-hosted UserRole seeding, SAP PFCG (`SAP_SYNC`) synchronization, and effective DB role lookup.
 *
 * Security & precedence invariants:
 *   1. Privileged roles (`Admin`, `SecurityAdmin`, `SecurityAuditor`, `BusinessAdmin`, `SapLogsReader`) are NEVER
 *      granted or reactivated by `SAP_SYNC` or `APP_DEFAULT_ROLES`.
 *   2. Initial seed from `APP_ADMIN_USERS` / `APP_USER_ROLES` / `APP_USERS_FILE` runs only when a principal has ZERO
 *      `UserRole` rows of any status (`ACTIVE`, `REVOKED`, `EXPIRED`), so manual grants/revocations in
 *      `#/admin/role-rights` persist across restarts.
 *   3. A role manually revoked by an administrator (`revokedBy` present and `!== 'SAP_SYNC'`) is never re-activated by
 *      `SAP_SYNC`.
 *   4. `SAP_SYNC` only revokes stale `SAP_SYNC` rows when the SAP lookup actually succeeded (`sapLookupSucceeded === true`),
 *      preventing temporary RFC outages from stripping existing synced roles.
 */

const crypto = require('node:crypto');
const cds = require('@sap/cds');
const {
  KNOWN_ROLES,
  NEVER_DEFAULT_ROLES,
  parseAdminUsers,
  parseAppUserRoles,
  loadUsersFile,
  resolveAppUser
} = require('../auth/appUsers');
const { isRoleAssignmentValidToday } = require('../auth/sapRoleMapper');
const { isAssignmentEffective, ASSIGNMENT_SOURCES, ASSIGNMENT_STATUSES } = require('../auth/authorization/policyValidator');
const { recordAuditEvent } = require('./audit/authorizationAudit');

const NS = 'saps4hana.authorization';
const NON_PRIVILEGED_SYNC_ROLES = new Set(
  KNOWN_ROLES.filter((role) => !NEVER_DEFAULT_ROLES.has(role) && role !== 'SapLogsReader')
);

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

function _sapDateToIso(raw, { endOfDay = false } = {}) {
  const clean = String(raw == null ? '' : raw).trim().replace(/-/g, '');
  if (!clean || clean === '00000000' || !/^\d{8}$/.test(clean)) return null;
  const iso = `${clean.slice(0, 4)}-${clean.slice(4, 6)}-${clean.slice(6, 8)}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}Z`;
  return Number.isFinite(Date.parse(iso)) ? iso : null;
}

function _extractMatchingAgrMetadata(validEntries, roleMap, targetRole) {
  const map = roleMap || {};
  const matchedAgrs = [];
  let minFrom = null;
  let minTo = null;
  for (const entry of validEntries || []) {
    if (!isRoleAssignmentValidToday(entry)) continue;
    const agrName = String((typeof entry === 'string' ? entry : entry && entry.name) || '').trim();
    if (!agrName) continue;
    const mapped = map[agrName] || map[agrName.toUpperCase()] || [];
    if (!Array.isArray(mapped) || !mapped.includes(targetRole)) continue;
    matchedAgrs.push(agrName);
    if (typeof entry !== 'string') {
      const fromIso = _sapDateToIso(entry.validFrom !== undefined ? entry.validFrom : entry.FROM_DAT, { endOfDay: false });
      const toIso = _sapDateToIso(entry.validTo !== undefined ? entry.validTo : entry.TO_DAT, { endOfDay: true });
      if (fromIso && (!minFrom || fromIso < minFrom)) minFrom = fromIso;
      if (toIso && (!minTo || toIso < minTo)) minTo = toIso;
    }
  }
  return {
    externalRoleName: matchedAgrs.join(', ').slice(0, 80),
    validFrom: minFrom,
    validTo: minTo
  };
}

async function _safeAudit(auditFn, event, db) {
  try {
    await (auditFn || recordAuditEvent)(event, { db });
  } catch {
    // Best-effort audit logging so login/startup does not fail on audit write lock.
  }
}

async function _runPrivileged(db, fn) {
  if (db && typeof db.tx === 'function' && !db.context) {
    return db.tx({ user: cds.User.privileged }, fn);
  }
  return fn(db);
}

function _hasUserRoleModel(db) {
  const defs = (db && db.model && db.model.definitions) || (cds.model && cds.model.definitions);
  return Boolean(defs && defs[`${NS}.UserRole`] && defs[`${NS}.Role`]);
}

async function _activeDbRoleSetFromRunner(runner, dbForKind = runner) {
  const { SELECT } = cds.ql;
  const rows = dbForKind && dbForKind.kind === 'sqlite' && !_hasUserRoleModel(dbForKind)
    ? await runner.run('SELECT code FROM saps4hana_authorization_Role')
    : await runner.run(SELECT.from(`${NS}.Role`).columns('code'));
  return new Set((rows || []).map((r) => r && r.code).filter(Boolean));
}

/**
 * Seeds initial `UserRole` rows for users configured in `APP_ADMIN_USERS`, `APP_USER_ROLES`, or `APP_USERS_FILE`
 * only when the principal has zero existing `UserRole` rows (any status).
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
  const { SELECT, INSERT } = cds.ql;
  return _runPrivileged(db, async (runner) => {
    const usernames = new Set();
    for (const u of parseAdminUsers(env)) usernames.add(u);
    try {
      for (const u of parseAppUserRoles(env).keys()) usernames.add(u);
    } catch { /* startup validation reports malformed APP_USER_ROLES */ }
    try {
      for (const u of loadUsersFile(env).keys()) usernames.add(u);
    } catch { /* startup validation reports unreadable APP_USERS_FILE */ }

    const connUser = String(env.S4_USERNAME || '').trim().toLowerCase();
    const validDbRoles = await _activeDbRoleSetFromRunner(runner, db);
    const nowIso = (now instanceof Date ? now : new Date(now)).toISOString();
    const seededUsers = [];

    for (const userLower of usernames) {
      if (!userLower || userLower === connUser) continue;
      const principalId = normalizePrincipalId(userLower);
      const existingAny = await runner.run(
        SELECT.one.from(`${NS}.UserRole`).columns('id').where({ principalId })
      );
      if (existingAny) continue;

      const roles = resolveAppUser(userLower, authConfig, env) || [];
      const grantable = [...new Set(roles)].filter((r) => validDbRoles.has(r));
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
            grantReason: 'Initial local configuration seed',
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
        reason: 'INITIAL_LOCAL_USER_ROLE_SEED',
        details: { principalId, roles: grantable }
      }, runner);
      seededUsers.push({ principalId, roles: grantable });
    }

    return { seededUsers };
  });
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
  defaultRoles = ['Viewer'],
  sapSystemId = '',
  sapClient = '',
  sapLookupSucceeded = false,
  cache = null,
  audit = recordAuditEvent,
  now = new Date()
} = {}) {
  const cleanPrincipal = normalizePrincipalId(principalId);
  if (!db || typeof db.run !== 'function' || !cleanPrincipal) {
    return { granted: [], revoked: [], keptManual: [] };
  }

  return _runPrivileged(db, async (runner) => {
    const { SELECT, INSERT, UPDATE } = cds.ql;
    const nowDate = now instanceof Date ? now : new Date(now);
    const nowIso = nowDate.toISOString();
    const normSid = _normalizeSapSystemId(sapSystemId);
    const normClient = _normalizeSapClient(sapClient);
    const validDbRoles = await _activeDbRoleSetFromRunner(runner, db);

    const safeMapped = [...new Set((mappedRoles || []).filter((r) => NON_PRIVILEGED_SYNC_ROLES.has(r) && validDbRoles.has(r)))];
    const safeDefaults = [...new Set((defaultRoles || []).filter((r) => NON_PRIVILEGED_SYNC_ROLES.has(r) && validDbRoles.has(r)))];

    const existingRows = await runner.run(SELECT.from(`${NS}.UserRole`).where({ principalId: cleanPrincipal })) || [];
    const manualActiveRoles = new Set();
    const manualRevokedRoles = new Set();
    const syncActiveByRole = new Map();
    const syncInactiveByRole = new Map();

    for (const row of existingRows) {
      if (!row || !row.role_code) continue;
      const isManual = String(row.source || ASSIGNMENT_SOURCES.MANUAL).toUpperCase() === ASSIGNMENT_SOURCES.MANUAL;
      const isActive = String(row.status || '').toUpperCase() === ASSIGNMENT_STATUSES.ACTIVE;
      const isManuallyRevoked = String(row.status || '').toUpperCase() === ASSIGNMENT_STATUSES.REVOKED &&
        Boolean(row.revokedBy) && row.revokedBy !== ASSIGNMENT_SOURCES.SAP_SYNC;

      if (isManuallyRevoked) {
        manualRevokedRoles.add(row.role_code);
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
    if (sapLookupSucceeded) {
      desiredSyncRoles = safeMapped.length > 0
        ? safeMapped
        : (manualActiveRoles.size === 0 ? safeDefaults : []);
    } else if (manualActiveRoles.size === 0 && syncActiveByRole.size === 0) {
      desiredSyncRoles = safeDefaults;
    } else {
      // Keep existing SAP_SYNC roles unchanged during temporary RFC failure
      desiredSyncRoles = [...syncActiveByRole.keys()];
    }

    const desiredSet = new Set(desiredSyncRoles);
    const granted = [];
    const revoked = [];
    const keptManual = [...manualActiveRoles];

    for (const roleCode of desiredSyncRoles) {
      if (manualActiveRoles.has(roleCode) || manualRevokedRoles.has(roleCode)) continue;
      const agrMeta = _extractMatchingAgrMetadata(validEntries, roleMap, roleCode);
      const activeSync = syncActiveByRole.get(roleCode);
      const inactiveSync = syncInactiveByRole.get(roleCode);

      if (activeSync) {
        await runner.run(
          UPDATE(`${NS}.UserRole`).set({
            externalRoleName: agrMeta.externalRoleName,
            sapSystemId: normSid,
            sapClient: normClient,
            validFrom: agrMeta.validFrom,
            validTo: agrMeta.validTo,
            lastSyncedAt: nowIso
          }).where({ id: activeSync.id })
        );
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
            grantReason: 'Synchronized from SAP PFCG at sign-in',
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
            grantReason: 'Synchronized from SAP PFCG at sign-in',
            revokedAt: null,
            revokedBy: null,
            revokeReason: null,
            lastSyncedAt: nowIso
          })
        );
        granted.push(roleCode);
      }
    }

    if (sapLookupSucceeded) {
      for (const [roleCode, row] of syncActiveByRole.entries()) {
        if (desiredSet.has(roleCode)) continue;
        await runner.run(
          UPDATE(`${NS}.UserRole`).set({
            status: ASSIGNMENT_STATUSES.REVOKED,
            revokedAt: nowIso,
            revokedBy: ASSIGNMENT_SOURCES.SAP_SYNC,
            revokeReason: 'Role no longer assigned via SAP PFCG',
            lastSyncedAt: nowIso
          }).where({ id: row.id })
        );
        revoked.push(roleCode);
      }
    }

    if (cache && (granted.length > 0 || revoked.length > 0)) {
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
        reason: 'SAP_PFCG_USER_ROLE_SYNC',
        details: { principalId: cleanPrincipal, sapSystemId: normSid, sapClient: normClient, granted, revoked }
      }, runner);
    }

    return { granted, revoked, keptManual };
  });
}

/**
 * Reads active, currently effective `UserRole` codes for a principal from the database.
 */
async function readEffectiveUserRoles(db, principalId, cache = null, now = new Date()) {
  const cleanId = String(principalId || '').trim();
  if (!db || typeof db.run !== 'function' || !cleanId) return [];
  const { SELECT } = cds.ql;

  const loader = async () => _runPrivileged(db, async (runner) => {
    if (db && db.kind === 'sqlite' && !_hasUserRoleModel(db)) {
      return runner.run(
        'SELECT role_code, status, validFrom, validTo FROM saps4hana_authorization_UserRole WHERE principalId = ? AND status = ?',
        [cleanId, ASSIGNMENT_STATUSES.ACTIVE]
      );
    }
    return runner.run(
      SELECT.from(`${NS}.UserRole`)
        .columns('role_code', 'status', 'validFrom', 'validTo')
        .where({ principalId: cleanId, status: ASSIGNMENT_STATUSES.ACTIVE })
    );
  });

  const rawRows = cache
    ? await cache.getOrSet('db-user-roles', cleanId, 'effective', loader)
    : await loader();

  const roles = new Set();
  for (const row of rawRows || []) {
    if (row && row.role_code && isAssignmentEffective(row, now)) {
      roles.add(String(row.role_code).trim());
    }
  }
  return [...roles].sort();
}

module.exports = {
  NON_PRIVILEGED_SYNC_ROLES,
  normalizePrincipalId,
  seedConfiguredLocalUserRoles,
  syncSapRolesToUserRoles,
  readEffectiveUserRoles
};
