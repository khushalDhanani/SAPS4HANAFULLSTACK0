'use strict';

/**
 * Handler-level separation-of-duties (SoD), audit logging on denial, sensitivity
 * inspection against DB metadata, and four-eyes change-request staging helper.
 */

const crypto = require('node:crypto');
const cds = require('@sap/cds');
const { isAssignmentEffective, ASSIGNMENT_STATUSES } = require('../../auth/authorization/policyValidator');
const {
  CHANGE_ACTION_TYPES,
  authorizeMutationCaller,
  checkSelfEscalation,
  evaluateDelegatedBoundary,
  classifyFourEyesRequirement,
  isPrivilegedRole,
  isSensitiveRight,
  isSensitiveResource
} = require('../../auth/authorization/separationOfDuties');
const { recordAuditEvent } = require('../audit/authorizationAudit');
const { lockAssignments } = require('../assignmentLock');
const { rejectRequest } = require('./sharedHelpers');

const NS = 'saps4hana.authorization';

function _uuid() {
  if (cds.utils && typeof cds.utils.uuid === 'function') {
    return cds.utils.uuid();
  }
  return crypto.randomUUID();
}

function _asArray(res) {
  if (Array.isArray(res)) return res;
  return res ? [res] : [];
}

async function safeAudit(auditFn, event, db) {
  const fn = auditFn || recordAuditEvent;
  // PostgreSQL rolls back the change made with this audit entry once the entry fails, so the caller must be told.
  const required = db?.kind === 'postgres' && event?.decision === 'ALLOW';
  try {
    await fn(event, required ? { db, bestEffort: false } : { db });
  } catch (err) {
    if (required) throw err;
    // Audit persistence is best-effort so denials still fail closed with HTTP 401/403.
  }
}

async function auditAndReject(req, caller, { status, reason, error, resource, targetPrincipalId = null, details = {} }, deps = {}) {
  const db = deps.db || cds.db;
  const actor = (caller && caller.actor) || (req && req.user && (req.user.id || req.user.name)) || 'ANONYMOUS';
  const principalId = targetPrincipalId || (caller && caller.principalId) || null;
  await safeAudit(
    deps.audit,
    {
      channel: 'admin',
      eventType: 'sod_denied',
      principalId,
      actor,
      resource,
      operation: 'execute',
      decision: 'DENY',
      legacyDecision: 'DENY',
      matched: true,
      reason,
      details: { status, ...details }
    },
    db
  );
  return rejectRequest(req, status, error);
}

async function getPrincipalActiveRoles(db, principalId) {
  const cleanId = typeof principalId === 'string' ? principalId.trim() : '';
  if (!cleanId || !db || typeof db.run !== 'function') return [];
  const { SELECT } = cds.ql;
  const rows = _asArray(
    await db.run(
      SELECT.from(`${NS}.UserRole`)
        .columns('role.code as roleCode', 'status', 'validFrom', 'validTo')
        .where({ principalId: cleanId, status: ASSIGNMENT_STATUSES.ACTIVE })
    )
  );
  const now = new Date();
  return [...new Set(
    rows
      .filter((r) => r && typeof r.roleCode === 'string' && r.roleCode.trim() && isAssignmentEffective(r, now))
      .map((r) => r.roleCode.trim())
  )];
}

async function getRoleSensitivityInfo(db, roleCode) {
  const cleanRole = typeof roleCode === 'string' ? roleCode.trim() : '';
  if (!cleanRole || !db || typeof db.run !== 'function') {
    return { holdsSensitiveRight: false, rightCodes: [] };
  }
  const { SELECT } = cds.ql;
  const links = _asArray(
    await db.run(
      SELECT.from(`${NS}.RoleRight`)
        .columns('right.code as rightCode', 'right.module.code as moduleCode')
        .where({ role_code: cleanRole })
    )
  ).filter((row) => row && typeof row.rightCode === 'string' && row.rightCode.trim());

  const rightCodes = links.map((l) => l.rightCode.trim());
  if (links.some((l) => isSensitiveRight({ code: l.rightCode, moduleCode: l.moduleCode }))) {
    return { holdsSensitiveRight: true, rightCodes };
  }

  if (rightCodes.length > 0) {
    const resLinks = _asArray(
      await db.run(
        SELECT.from(`${NS}.RightResource`)
          .columns('resource.code as resourceCode')
          .where({ right_code: { in: rightCodes } })
      )
    );
    if (resLinks.some((r) => r && isSensitiveResource(r.resourceCode))) {
      return { holdsSensitiveRight: true, rightCodes };
    }
  }

  return { holdsSensitiveRight: false, rightCodes };
}

async function isRightLinkedToSensitiveResource(db, rightCode) {
  const cleanRight = typeof rightCode === 'string' ? rightCode.trim() : '';
  if (!cleanRight || !db || typeof db.run !== 'function') return false;
  const { SELECT } = cds.ql;
  const links = _asArray(
    await db.run(
      SELECT.from(`${NS}.RightResource`)
        .columns('resource.code as resourceCode')
        .where({ right_code: cleanRight })
    )
  );
  return links.some((l) => l && isSensitiveResource(l.resourceCode));
}

async function requireAuthorizedCaller(req, { allowBusinessAdmin = false, resource, db } = {}, deps = {}) {
  const caller = authorizeMutationCaller(req, { allowBusinessAdmin });
  if (!caller.allowed) {
    return auditAndReject(req, null, {
      status: caller.status,
      reason: caller.reason,
      error: caller.error,
      resource
    }, deps);
  }
  if (caller.principalId && db) {
    const dbRoles = await getPrincipalActiveRoles(db, caller.principalId);
    if (dbRoles.length > 0) {
      caller.callerRoles = [...new Set([...caller.callerRoles, ...dbRoles])];
    }
  }
  return caller;
}

async function stageChangeRequest({
  db,
  caller,
  actionType,
  resource,
  targets = {},
  payload = {},
  sensitivityReason,
  requestReason = '',
  preview = {},
  now = new Date(),
  auditFn
}) {
  const { INSERT, SELECT } = cds.ql;
  const id = _uuid();
  const requestedAt = now instanceof Date ? now.toISOString() : new Date(now).toISOString();
  const entry = {
    id,
    actionType,
    status: 'PENDING_APPROVAL',
    targetPrincipalId: targets.targetPrincipalId || '',
    targetRoleCode: targets.targetRoleCode || '',
    targetRightCode: targets.targetRightCode || '',
    targetResourceCode: targets.targetResourceCode || '',
    targetPolicyCode: targets.targetPolicyCode || '',
    payload: JSON.stringify(payload),
    sensitivityReason: String(sensitivityReason || '').slice(0, 255),
    requestedAt,
    requestedBy: caller.actor,
    requestedPrincipalId: caller.principalId || '',
    requestReason: String(requestReason || '').slice(0, 255),
    decidedAt: null,
    decidedBy: null,
    decidedPrincipalId: null,
    decisionReason: null
  };

  await db.run(INSERT.into(`${NS}.AuthorizationChangeRequest`).entries(entry));
  await db.run(SELECT.one.from(`${NS}.AuthorizationChangeRequest`).where({ id })).catch(() => entry);

  await safeAudit(
    auditFn,
    {
      channel: 'admin',
      eventType: 'approval_requested',
      principalId: targets.targetPrincipalId || caller.principalId,
      actor: caller.actor,
      resource,
      operation: 'execute',
      decision: 'ALLOW',
      legacyDecision: 'ALLOW',
      matched: true,
      reason: 'CHANGE_PENDING_APPROVAL',
      details: {
        approvalRequestId: id,
        actionType,
        sensitivityReason,
        ...targets
      }
    },
    db
  );

  return {
    ...preview,
    pendingApproval: true,
    approvalRequestId: id,
    approvalStatus: 'PENDING_APPROVAL',
    message: `${sensitivityReason} (Request ID: ${id})`
  };
}

/**
 * Runs complete server-side SoD enforcement and optional four-eyes staging for any mutation handler:
 *   1. Caller authority check (explicit SecurityAdmin or delegated BusinessAdmin check)
 *   2. Caller self-escalation check
 *   3. Domain validation & entity existence checks (prepareFn)
 *   4. Re-check self-escalation on normalized targets
 *   5. Delegated BusinessAdmin boundary enforcement
 *   6. Four-eyes sensitivity classification -> immediate execution or persistent PENDING_APPROVAL staging
 */
async function executeWithSodAndApproval({
  req,
  deps = {},
  allowBusinessAdmin = false,
  resource,
  actionType,
  prepareFn,
  buildSensitivityFn,
  applyFn
}) {
  const db = deps.db || cds.db;
  const caller = await requireAuthorizedCaller(req, { allowBusinessAdmin, resource, db }, deps);
  await lockAssignments(db);

  const prepared = await prepareFn(caller, db);
  if (prepared && prepared.shortCircuit) {
    return prepared.result;
  }

  const targets = (prepared && prepared.targets) || {};
  const checkSelfRole = actionType !== CHANGE_ACTION_TYPES.ASSIGN_USER_ROLE && actionType !== CHANGE_ACTION_TYPES.REVOKE_USER_ROLE;
  const selfCheck = checkSelfEscalation(caller, {
    targetPrincipalId: targets.targetPrincipalId,
    targetRoleCode: checkSelfRole ? targets.targetRoleCode : ''
  });
  if (!selfCheck.allowed) {
    return auditAndReject(req, caller, {
      status: selfCheck.status,
      reason: selfCheck.reason,
      error: selfCheck.error,
      resource,
      targetPrincipalId: targets.targetPrincipalId || null,
      details: targets
    }, deps);
  }

  const sensitivityCtx = buildSensitivityFn
    ? await buildSensitivityFn(prepared, caller, db)
    : {};

  const delegatedCheck = evaluateDelegatedBoundary(caller, {
    actionType,
    targetRoleCode: targets.targetRoleCode,
    roleHoldsSensitiveRight: Boolean(sensitivityCtx.roleHoldsSensitiveRight),
    targetPrincipalRoles: sensitivityCtx.targetPrincipalRoles || [],
    targetPrincipalRolesVerified: sensitivityCtx.targetPrincipalRolesVerified !== false
  });
  if (!delegatedCheck.allowed) {
    return auditAndReject(req, caller, {
      status: delegatedCheck.status,
      reason: delegatedCheck.reason,
      error: delegatedCheck.error,
      resource,
      targetPrincipalId: targets.targetPrincipalId || null,
      details: targets
    }, deps);
  }

  if (prepared && prepared.noopResult !== undefined) {
    return prepared.noopResult;
  }

  const targetPrincipalHasPrivilegedRole = Boolean(
    sensitivityCtx.targetPrincipalHasPrivilegedRole ||
    (sensitivityCtx.targetPrincipalRoles || []).some((r) => isPrivilegedRole(r))
  );

  const fourEyes = classifyFourEyesRequirement({
    actionType,
    roleCode: targets.targetRoleCode,
    rightCode: targets.targetRightCode,
    rightModuleCode: sensitivityCtx.rightModuleCode,
    resourceCode: targets.targetResourceCode,
    roleHoldsSensitiveRight: Boolean(sensitivityCtx.roleHoldsSensitiveRight),
    rightLinkedToSensitiveResource: Boolean(sensitivityCtx.rightLinkedToSensitiveResource),
    targetPrincipalHasPrivilegedRole,
    targetPrincipalRolesVerified: sensitivityCtx.targetPrincipalRolesVerified !== false
  });

  if (fourEyes.requiresApproval) {
    return stageChangeRequest({
      db,
      caller,
      actionType,
      resource,
      targets,
      payload: prepared.payload,
      sensitivityReason: fourEyes.reason,
      requestReason: prepared.requestReason || '',
      preview: prepared.stagedPreview || {},
      auditFn: deps.audit
    });
  }

  const applied = await applyFn(prepared.payload, caller, deps);
  return {
    ...(applied || {}),
    pendingApproval: false,
    approvalRequestId: null,
    approvalStatus: 'APPLIED',
    message: null
  };
}

module.exports = {
  NS,
  safeAudit,
  auditAndReject,
  getPrincipalActiveRoles,
  getRoleSensitivityInfo,
  isRightLinkedToSensitiveResource,
  requireAuthorizedCaller,
  stageChangeRequest,
  executeWithSodAndApproval
};
