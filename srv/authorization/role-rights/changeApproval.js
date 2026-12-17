'use strict';

/**
 * Four-eyes approval and rejection handlers for sensitive AuthorizationChangeRequest items.
 * Only a second distinct SecurityAdmin (never the original requester, never BusinessAdmin,
 * never Admin, never SecurityAuditor, and never self-escalation) may approve or reject.
 */

const cds = require('@sap/cds');
const { CHANGE_ACTION_TYPES, verifyFourEyesApprover } = require('../../auth/authorization/separationOfDuties');
const { lockAssignments } = require('../assignmentLock');
const { rejectRequest, requireText } = require('./sharedHelpers');
const { requireAuthorizedCaller, auditAndReject, safeAudit } = require('./sodGuard');
const { applyUpsertRole, applyGrantRoleRight, applyRevokeRoleRight } = require('./roleManagement');
const { applyUpsertRight, applyLinkRightResource, applyUnlinkRightResource } = require('./rightsManagement');
const { applyAssignUserRole, applyRevokeUserRole } = require('./assignmentManagement');
const { applySetRoleScope, applyRemoveRoleScope, applySetUserScope, applyRemoveUserScope } = require('./scopeManagement');
const { applySetPolicyMode } = require('./policyManagement');

const NS = 'saps4hana.authorization';

const EXECUTORS = Object.freeze({
  [CHANGE_ACTION_TYPES.UPSERT_ROLE]: (payload, actorInfo, deps) => applyUpsertRole(payload, actorInfo, deps),
  [CHANGE_ACTION_TYPES.GRANT_ROLE_RIGHT]: (payload, actorInfo, deps, req) => applyGrantRoleRight(payload, actorInfo, deps, req),
  [CHANGE_ACTION_TYPES.REVOKE_ROLE_RIGHT]: (payload, actorInfo, deps) => applyRevokeRoleRight(payload, actorInfo, deps),
  [CHANGE_ACTION_TYPES.UPSERT_RIGHT]: (payload, actorInfo, deps, req) => applyUpsertRight(payload, actorInfo, deps, req),
  [CHANGE_ACTION_TYPES.LINK_RIGHT_RESOURCE]: (payload, actorInfo, deps, req) => applyLinkRightResource(payload, actorInfo, deps, req),
  [CHANGE_ACTION_TYPES.UNLINK_RIGHT_RESOURCE]: (payload, actorInfo, deps) => applyUnlinkRightResource(payload, actorInfo, deps),
  [CHANGE_ACTION_TYPES.ASSIGN_USER_ROLE]: (payload, actorInfo, deps, req) => applyAssignUserRole(payload, actorInfo, deps, req),
  [CHANGE_ACTION_TYPES.REVOKE_USER_ROLE]: (payload, actorInfo, deps, req) => applyRevokeUserRole(payload, actorInfo, deps, req),
  [CHANGE_ACTION_TYPES.SET_ROLE_SCOPE]: (payload, actorInfo, deps, req) => applySetRoleScope(payload, actorInfo, deps, req),
  [CHANGE_ACTION_TYPES.REMOVE_ROLE_SCOPE]: (payload, actorInfo, deps, req) => applyRemoveRoleScope(payload, actorInfo, deps, req),
  [CHANGE_ACTION_TYPES.SET_USER_SCOPE]: (payload, actorInfo, deps, req) => applySetUserScope(payload, actorInfo, deps, req),
  [CHANGE_ACTION_TYPES.REMOVE_USER_SCOPE]: (payload, actorInfo, deps, req) => applyRemoveUserScope(payload, actorInfo, deps, req),
  [CHANGE_ACTION_TYPES.SET_POLICY_MODE]: (payload, actorInfo, deps) => applySetPolicyMode(payload, actorInfo, deps)
});

function _formatCombinedActor(requestedBy, decidedBy) {
  return `${requestedBy} [approved by ${decidedBy}]`.slice(0, 255);
}

async function _loadAndVerifyDecisionTarget(req, data = {}, deps = {}, { resource, actionName }) {
  const db = deps.db || cds.db;
  const { SELECT } = cds.ql;
  const caller = await requireAuthorizedCaller(req, { allowBusinessAdmin: false, resource, db }, deps);
  const requestId = requireText(req, data.requestId, 'requestId');
  const reason = typeof data.reason === 'string' ? data.reason.trim().slice(0, 255) : '';

  // Two decisions on one request run one after the other: the second then finds it decided.
  await lockAssignments(db);
  const requestRecord = await db.run(
    SELECT.one.from(`${NS}.AuthorizationChangeRequest`).where({ id: requestId })
  );
  if (!requestRecord) {
    return rejectRequest(req, 404, `Change request '${requestId}' not found`);
  }
  if (requestRecord.status !== 'PENDING_APPROVAL') {
    return rejectRequest(req, 409, `Change request '${requestId}' is already '${requestRecord.status}' and cannot be ${actionName}`);
  }

  const approverCheck = verifyFourEyesApprover(requestRecord, caller);
  if (!approverCheck.allowed) {
    return auditAndReject(req, caller, {
      status: approverCheck.status,
      reason: approverCheck.reason,
      error: approverCheck.error,
      resource,
      targetPrincipalId: requestRecord.targetPrincipalId || null,
      details: { requestId, actionType: requestRecord.actionType }
    }, deps);
  }

  return { db, caller, requestId, reason, requestRecord };
}

async function approveChangeRequest(req, data = {}, deps = {}) {
  const ctx = await _loadAndVerifyDecisionTarget(req, data, deps, {
    resource: 'AuthorizationService.approveChangeRequest',
    actionName: 'approved'
  });
  const { db, caller, requestId, reason, requestRecord } = ctx;
  const { SELECT, UPDATE } = cds.ql;

  const executor = EXECUTORS[requestRecord.actionType];
  if (!executor) {
    return rejectRequest(req, 400, `Unsupported change actionType '${requestRecord.actionType}'`);
  }

  let payload;
  try {
    payload = JSON.parse(requestRecord.payload || '{}');
  } catch {
    return rejectRequest(req, 500, `Corrupted change request payload for '${requestId}'`);
  }

  const decidedAt = (deps.now || new Date()).toISOString();
  const actorInfo = {
    actor: _formatCombinedActor(requestRecord.requestedBy, caller.actor),
    principalId: requestRecord.targetPrincipalId || caller.principalId
  };

  await executor(payload, actorInfo, deps, req);

  await db.run(
    UPDATE(`${NS}.AuthorizationChangeRequest`)
      .set({
        status: 'APPROVED',
        decidedAt,
        decidedBy: caller.actor,
        decidedPrincipalId: caller.principalId || '',
        decisionReason: reason || null
      })
      .where({ id: requestId, status: 'PENDING_APPROVAL' })
  );

  await safeAudit(
    deps.audit,
    {
      channel: 'admin',
      eventType: 'approval_decision',
      principalId: requestRecord.targetPrincipalId || caller.principalId,
      actor: caller.actor,
      resource: 'AuthorizationService.approveChangeRequest',
      operation: 'execute',
      decision: 'ALLOW',
      legacyDecision: 'ALLOW',
      matched: true,
      reason: 'CHANGE_APPROVED',
      details: {
        requestId,
        actionType: requestRecord.actionType,
        requestedBy: requestRecord.requestedBy,
        decisionReason: reason
      }
    },
    db
  );

  return db.run(SELECT.one.from(`${NS}.AuthorizationChangeRequest`).where({ id: requestId }));
}

async function rejectChangeRequest(req, data = {}, deps = {}) {
  const ctx = await _loadAndVerifyDecisionTarget(req, data, deps, {
    resource: 'AuthorizationService.rejectChangeRequest',
    actionName: 'rejected'
  });
  const { db, caller, requestId, reason, requestRecord } = ctx;
  const { SELECT, UPDATE } = cds.ql;
  const decidedAt = (deps.now || new Date()).toISOString();

  await db.run(
    UPDATE(`${NS}.AuthorizationChangeRequest`)
      .set({
        status: 'REJECTED',
        decidedAt,
        decidedBy: caller.actor,
        decidedPrincipalId: caller.principalId || '',
        decisionReason: reason || null
      })
      .where({ id: requestId, status: 'PENDING_APPROVAL' })
  );

  await safeAudit(
    deps.audit,
    {
      channel: 'admin',
      eventType: 'approval_decision',
      principalId: requestRecord.targetPrincipalId || caller.principalId,
      actor: caller.actor,
      resource: 'AuthorizationService.rejectChangeRequest',
      operation: 'execute',
      decision: 'DENY',
      legacyDecision: 'DENY',
      matched: true,
      reason: 'CHANGE_REJECTED',
      details: {
        requestId,
        actionType: requestRecord.actionType,
        requestedBy: requestRecord.requestedBy,
        decisionReason: reason
      }
    },
    db
  );

  return db.run(SELECT.one.from(`${NS}.AuthorizationChangeRequest`).where({ id: requestId }));
}

module.exports = {
  EXECUTORS,
  approveChangeRequest,
  rejectChangeRequest
};
