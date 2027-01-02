'use strict';

/**
 * AdminUserRoleHandler
 *
 * Handles SAP PFCG user-role catalog queries, assignment/validity updates, and revocations
 * inside UserManagementService (kept strictly separate from CAP application roles).
 *
 * Guarantees:
 *   - Strict input validation (username, roleName, real YYYYMMDD calendar dates, reason, expectedVersion)
 *   - Separation of duties: refuses self-modification and RFC connection user modification (403)
 *   - Per-user async mutex serialization within the process + optimistic expectedVersion check (409)
 *   - Durable DB audit logging in AuthorizationAuditLog using eventType 'sap_pfcg_role_change'
 *     (never 'role_change', so CAP app authorization version cache is never bumped)
 */

const cds = require('@sap/cds');
const LOG = require('../common/logger')('user-management-service');
const { protectionReason } = require('./protectedUsers');
const { getProtectionContext } = require('./AdminUserLockHandler');
const { rejectWithSapError } = require('../common/sapRequestError');
const { audit } = require('./audit');
const { recordAuditEvent } = require('../authorization/audit/authorizationAudit');

const USERNAME_PATTERN = /^[A-Z0-9@._-]{1,40}$/i;
const ROLE_NAME_PATTERN = /^[A-Z0-9_:/.-]{1,30}$/i;
const VERSION_PATTERN = /^[a-f0-9]{16,64}$/i;
const SAP_DATE_PATTERN = /^\d{8}$/;
const MAX_REASON_LENGTH = 500;

const _userLocks = new Map();

/** Serializes in-process PFCG role writes targeting the same SAP user. */
async function withUserRoleLock(username, fn) {
  const key = String(username || '').trim().toUpperCase();
  const prev = _userLocks.get(key) || Promise.resolve();
  let release;
  const gate = new Promise((resolve) => { release = resolve; });
  const tail = prev.then(() => gate);
  _userLocks.set(key, tail);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (_userLocks.get(key) === tail) {
      _userLocks.delete(key);
    }
  }
}

function todaySapDate() {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

function isRealSapDate(value) {
  if (!SAP_DATE_PATTERN.test(value)) return false;
  if (value === '99991231') return true;
  const y = Number(value.slice(0, 4));
  const m = Number(value.slice(4, 6));
  const d = Number(value.slice(6, 8));
  if (y < 1900 || m < 1 || m > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, m - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === m - 1 && dt.getUTCDate() === d;
}

function validateCommonRoleInput(req) {
  const username = String(req.data?.username ?? '').trim().toUpperCase();
  if (!username) {
    req.reject(400, 'username is required');
    return null;
  }
  if (!USERNAME_PATTERN.test(username)) {
    req.reject(400, 'username contains invalid characters');
    return null;
  }

  const roleName = String(req.data?.roleName ?? '').trim().toUpperCase();
  if (!roleName) {
    req.reject(400, 'roleName is required');
    return null;
  }
  if (!ROLE_NAME_PATTERN.test(roleName)) {
    req.reject(400, 'roleName contains invalid characters');
    return null;
  }

  const reason = String(req.data?.reason ?? '').trim();
  if (reason.length > MAX_REASON_LENGTH) {
    req.reject(400, `reason must be at most ${MAX_REASON_LENGTH} characters`);
    return null;
  }

  const expectedVersion = String(req.data?.expectedVersion ?? '').trim().toLowerCase();
  if (!expectedVersion || !VERSION_PATTERN.test(expectedVersion)) {
    req.reject(400, 'expectedVersion is required for concurrency protection');
    return null;
  }

  return { username, roleName, reason, expectedVersion };
}

function validateAssignDates(req) {
  const rawFrom = String(req.data?.validFrom ?? '').trim();
  const rawTo = String(req.data?.validTo ?? '').trim();
  const validFrom = rawFrom || todaySapDate();
  const validTo = rawTo || '99991231';

  if (!isRealSapDate(validFrom)) {
    req.reject(400, 'validFrom must be a valid date in YYYYMMDD format');
    return null;
  }
  if (!isRealSapDate(validTo)) {
    req.reject(400, 'validTo must be a valid date in YYYYMMDD format');
    return null;
  }
  if (validFrom > validTo) {
    req.reject(400, 'validFrom must be on or before validTo');
    return null;
  }
  return { validFrom, validTo };
}

function getAuditDb(req) {
  const db = req._db || cds.db;
  return (db && typeof db.run === 'function') ? db : null;
}

async function persistRoleAudit(req, { action, username, roleName, reason, decision, details, required = false }) {
  const resultLabel = decision === 'ALLOW' ? 'success' : (decision === 'DENY' ? 'refused' : 'error');
  audit({ who: req.user?.id, target: username, action: `role_${action}:${roleName}`, result: resultLabel, reason });

  const db = getAuditDb(req);
  if (!db) {
    if (required) {
      throw Object.assign(new Error('Audit database unavailable after SAP role change'), { status: 500 });
    }
    return;
  }

  await recordAuditEvent({
    channel: 'user-management',
    eventType: 'sap_pfcg_role_change',
    principalId: username,
    actor: req.user?.id || 'UNKNOWN',
    resource: action === 'revoke' ? 'UserManagementService.revokeUserRole' : 'UserManagementService.assignUserRole',
    operation: action,
    decision,
    reason,
    details: { roleName, ...details },
  }, { db, bestEffort: !required });
}

function assertRoleTargetAllowed(username, context) {
  const blocked = protectionReason({ username }, context);
  if (blocked === 'self') {
    throw Object.assign(
      new Error(`Cannot modify roles for user '${username}': you cannot change your own SAP role assignments`),
      { status: 403 }
    );
  }
  if (blocked === 'connection') {
    throw Object.assign(
      new Error(`Cannot modify roles for user '${username}': operation refused because it is the active RFC connection user`),
      { status: 403 }
    );
  }
}

async function handleListAvailableRoles(service, req) {
  const search = String(req.data?.search ?? '').trim();
  const roleType = String(req.data?.roleType ?? '').trim().toLowerCase();
  const rawMax = req.data?.maxRows;
  const maxRows = (rawMax === undefined || rawMax === null || rawMax === '') ? 50 : Number(rawMax);

  if (!Number.isFinite(maxRows) || maxRows < 1 || maxRows > 200) {
    return req.reject(400, 'maxRows must be between 1 and 200');
  }
  if (roleType && !['single', 'composite', 'derived'].includes(roleType)) {
    return req.reject(400, 'roleType must be single, composite, or derived');
  }

  try {
    return await service._getAdapter().listAvailableRoles({ search, maxRows, roleType });
  } catch (e) {
    LOG.error('listAvailableRoles error:', e.message);
    if (e.status === 400) return req.reject(400, e.message);
    return rejectWithSapError(req, e, { fallbackStatus: 502, fallbackMessage: 'Failed to list available SAP roles' });
  }
}

async function executeRoleMutation(service, req, action, run, input, extraDetails = {}) {
  return withUserRoleLock(input.username, async () => {
    try {
      const context = await getProtectionContext(service, req);
      assertRoleTargetAllowed(input.username, context);
      if (!getAuditDb(req)) {
        throw Object.assign(
          new Error('Audit database unavailable; SAP role change aborted before execution'),
          { status: 500 }
        );
      }
      const res = await run();
      await persistRoleAudit(req, {
        action: res.effectiveAction || action,
        username: input.username,
        roleName: input.roleName,
        reason: input.reason,
        decision: 'ALLOW',
        required: true,
        details: {
          ...extraDetails,
          validFrom: res.validFrom,
          validTo: res.validTo,
          rolesVersion: res.rolesVersion,
          readBackVerified: res.readBackVerified,
          beforeCount: (res.beforeRoles || []).length,
          afterCount: (res.afterRoles || []).length,
          sapMessages: res.messages || [],
        },
      });
      return {
        success: res.success,
        status: res.status,
        message: res.message,
        username: res.username,
        roleName: res.roleName,
        rolesVersion: res.rolesVersion,
        roleCount: res.roleCount,
        readBackVerified: res.readBackVerified,
        roles: res.roles,
        messages: res.messages,
      };
    } catch (e) {
      LOG.error(`${action}UserRole error:`, e.message);
      const decision = e.status === 403 ? 'DENY' : 'ERROR';
      await persistRoleAudit(req, {
        action,
        username: input.username,
        roleName: input.roleName,
        reason: input.reason,
        decision,
        required: false,
        details: { ...extraDetails, error: e.message, status: e.status || 502 },
      }).catch((auditErr) => LOG.warn('Failed to persist role error audit:', auditErr.message));

      const status = e.status || 502;
      const message = e.message || `Failed to ${action} SAP role`;
      if (e.sapMessage) {
        return req.reject({ status, code: `${e.sapMessage.id}/${e.sapMessage.number}`, message });
      }
      if (status === 409 || status === 404 || status === 400 || status === 403 || status === 504) {
        return req.reject({ status, code: e.code || String(status), message });
      }
      return rejectWithSapError(req, e, { fallbackStatus: 502, fallbackMessage: message });
    }
  });
}

async function handleAssignUserRole(service, req) {
  const input = validateCommonRoleInput(req);
  if (!input) return undefined;
  const dates = validateAssignDates(req);
  if (!dates) return undefined;

  return executeRoleMutation(
    service,
    req,
    'assign',
    () => service._getAdapter().assignUserRole({
      username: input.username,
      roleName: input.roleName,
      validFrom: dates.validFrom,
      validTo: dates.validTo,
      expectedVersion: input.expectedVersion,
    }),
    input,
    { validFrom: dates.validFrom, validTo: dates.validTo }
  );
}

async function handleRevokeUserRole(service, req) {
  const input = validateCommonRoleInput(req);
  if (!input) return undefined;

  return executeRoleMutation(
    service,
    req,
    'revoke',
    () => service._getAdapter().revokeUserRole({
      username: input.username,
      roleName: input.roleName,
      expectedVersion: input.expectedVersion,
    }),
    input
  );
}

module.exports = {
  withUserRoleLock,
  isRealSapDate,
  todaySapDate,
  validateCommonRoleInput,
  validateAssignDates,
  handleListAvailableRoles,
  handleAssignUserRole,
  handleRevokeUserRole,
};
