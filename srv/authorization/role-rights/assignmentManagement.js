'use strict';

/**
 * External-principal UserRole assignment management handlers with server-side SoD,
 * self-escalation prevention, delegated BusinessAdmin boundaries, and 4-eyes approval.
 */

const cds = require('@sap/cds');
const {
  validatePrincipalId,
  validateHybridMetadata,
  isAssignmentEffective,
  ASSIGNMENT_STATUSES
} = require('../../auth/authorization/policyValidator');
const { CHANGE_ACTION_TYPES } = require('../../auth/authorization/separationOfDuties');
const { recordAuditEvent } = require('../audit/authorizationAudit');
const { rejectRequest, requireText } = require('./sharedHelpers');
const {
  upsertHybridRecord,
  revokeHybridRecords,
  findMatchingActiveHybridRecords
} = require('./hybridLifecycle');
const { executeWithSodAndApproval, getRoleSensitivityInfo } = require('./sodGuard');
const { userRoleAssignmentsEnforced } = require('../../auth/authorization/capEnforcer');
const { withImpliedRoles } = require('../../auth/permissions');
const { EXTERNAL_ROLE_NAME_MAX } = require('../sapCapabilityMatrix');

const NS = 'saps4hana.authorization';

// Audit F-02 (2026-12-09): says plainly that, while the role source is 'mapped', an assignment changes nothing.
const USER_ROLE_NOT_ENFORCED_NOTICE =
  'The role source is "mapped", so this assignment is recorded and audited but does not change what the user can ' +
  'access. Access comes from SAP (PFCG) roles; change those to grant or remove access. ' +
  'Assignments here change access only when the role source is "database" or "hybrid".';

/**
 * Adds whether UserRole assignments are enforced, and when they are not, says so in the result message, so a caller
 * never takes a recorded assignment for granted or removed access.
 */
function withEnforcementNotice(result) {
  if (!result || typeof result !== 'object') return result;
  const enforced = userRoleAssignmentsEnforced();
  if (enforced) return { ...result, enforced };
  return {
    ...result,
    enforced,
    message: result.message ? `${result.message} ${USER_ROLE_NOT_ENFORCED_NOTICE}` : USER_ROLE_NOT_ENFORCED_NOTICE
  };
}

async function applyAssignUserRole(payload, actorInfo, deps = {}, req = null) {
  const db = deps.db || cds.db;
  const { SELECT } = cds.ql;
  const { principalId, roleCode, grantData } = payload;

  const role = await db.run(SELECT.one.from(`${NS}.Role`).where({ code: roleCode }));
  if (!role) return rejectRequest(req, 404, `Role '${roleCode}' not found`);

  const actor = (actorInfo && actorInfo.actor) || 'SYSTEM';
  const result = await upsertHybridRecord({
    req,
    db,
    entityName: `${NS}.UserRole`,
    identityWhere: { principalId, role_code: roleCode },
    extraInsertFields: {
      externalRoleName: typeof grantData.externalRoleName === 'string' ? grantData.externalRoleName.trim().slice(0, EXTERNAL_ROLE_NAME_MAX) : ''
    },
    data: grantData,
    actor
  });

  if (deps.cache) deps.cache.invalidatePrincipal(principalId);
  await (deps.audit || recordAuditEvent)(
    {
      channel: 'admin',
      eventType: 'role_change',
      principalId,
      actor,
      resource: 'AuthorizationService.assignUserRole',
      operation: 'execute',
      decision: 'ALLOW',
      legacyDecision: 'ALLOW',
      matched: true,
      reason: result.existed ? 'USER_ROLE_UPDATED' : 'USER_ROLE_ASSIGNED',
      details: {
        principalId,
        roleCode,
        source: result.meta.source,
        sapSystemId: result.meta.sapSystemId,
        sapClient: result.meta.sapClient,
        validFrom: result.meta.validFrom,
        validTo: result.meta.validTo,
        reason: result.meta.reason
      }
    },
    { db }
  );

  return result.record;
}

async function applyRevokeUserRole(payload, actorInfo, deps = {}, req = null) {
  const db = deps.db || cds.db;
  const { principalId, roleCode, revokeData } = payload;
  const actor = (actorInfo && actorInfo.actor) || 'SYSTEM';

  const result = await revokeHybridRecords({
    req,
    db,
    entityName: `${NS}.UserRole`,
    identityWhere: { principalId, role_code: roleCode },
    data: revokeData,
    actor
  });
  if (!result.deleted) return { deleted: false };

  if (deps.cache) deps.cache.invalidatePrincipal(principalId);
  await (deps.audit || recordAuditEvent)(
    {
      channel: 'admin',
      eventType: 'role_change',
      principalId,
      actor,
      resource: 'AuthorizationService.revokeUserRole',
      operation: 'execute',
      decision: 'ALLOW',
      legacyDecision: 'ALLOW',
      matched: true,
      reason: 'USER_ROLE_REVOKED',
      details: {
        principalId,
        roleCode,
        revokedCount: result.revokedCount,
        source: result.filter.source || 'ALL_MATCHING',
        sapSystemId: result.filter.sapSystemId || '',
        sapClient: result.filter.sapClient || '',
        reason: result.filter.reason
      }
    },
    { db }
  );

  return { deleted: true };
}

async function assignUserRole(req, data = {}, deps = {}) {
  return withEnforcementNotice(await executeWithSodAndApproval({
    req,
    deps,
    allowBusinessAdmin: true,
    resource: 'AuthorizationService.assignUserRole',
    actionType: CHANGE_ACTION_TYPES.ASSIGN_USER_ROLE,
    prepareFn: async (_caller, db) => {
      const rawPrincipal = requireText(req, data.principalId, 'principalId');
      const principalCheck = validatePrincipalId(rawPrincipal);
      if (!principalCheck.valid) return rejectRequest(req, 400, principalCheck.error);

      const roleCode = requireText(req, data.roleCode, 'roleCode');
      const role = await db.run(cds.ql.SELECT.one.from(`${NS}.Role`).where({ code: roleCode }));
      if (!role) return rejectRequest(req, 404, `Role '${roleCode}' not found`);

      const metaCheck = validateHybridMetadata(data);
      if (!metaCheck.valid) return rejectRequest(req, 400, metaCheck.error);
      if (metaCheck.value.status !== ASSIGNMENT_STATUSES.ACTIVE) {
        return rejectRequest(req, 400, 'Grant operations only accept status ACTIVE; use revoke/remove actions to revoke');
      }

      const principalId = principalCheck.value;
      const grantData = {
        source: metaCheck.value.source,
        sapSystemId: metaCheck.value.sapSystemId,
        sapClient: metaCheck.value.sapClient,
        status: metaCheck.value.status,
        validFrom: metaCheck.value.validFrom,
        validTo: metaCheck.value.validTo,
        externalRoleName: metaCheck.value.externalRoleName,
        reason: metaCheck.value.reason
      };

      return {
        targets: { targetPrincipalId: principalId, targetRoleCode: roleCode },
        payload: { principalId, roleCode, grantData },
        requestReason: metaCheck.value.reason || `Assign role '${roleCode}' to '${principalId}'`,
        stagedPreview: {
          principalId,
          role_code: roleCode,
          source: metaCheck.value.source,
          sapSystemId: metaCheck.value.sapSystemId,
          sapClient: metaCheck.value.sapClient,
          status: 'PENDING_APPROVAL'
        }
      };
    },
    buildSensitivityFn: async (prepared, _caller, db) => {
      const sensitivity = await getRoleSensitivityInfo(db, prepared.targets.targetRoleCode);
      return { roleHoldsSensitiveRight: sensitivity.holdsSensitiveRight };
    },
    applyFn: (payload, actorInfo, innerDeps) => applyAssignUserRole(payload, actorInfo, innerDeps, req)
  }));
}

async function revokeUserRole(req, data = {}, deps = {}) {
  return withEnforcementNotice(await executeWithSodAndApproval({
    req,
    deps,
    allowBusinessAdmin: true,
    resource: 'AuthorizationService.revokeUserRole',
    actionType: CHANGE_ACTION_TYPES.REVOKE_USER_ROLE,
    prepareFn: async (_caller, db) => {
      const rawPrincipal = requireText(req, data.principalId, 'principalId');
      const principalCheck = validatePrincipalId(rawPrincipal);
      if (!principalCheck.valid) return rejectRequest(req, 400, principalCheck.error);

      const roleCode = requireText(req, data.roleCode, 'roleCode');
      const principalId = principalCheck.value;
      const match = await findMatchingActiveHybridRecords({
        req,
        db,
        entityName: `${NS}.UserRole`,
        identityWhere: { principalId, role_code: roleCode },
        data
      });

      const revokeData = {
        ...(match.filters.id ? { id: match.filters.id } : {}),
        ...(match.filters.source
          ? {
              source: match.filters.source,
              sapSystemId: match.filters.sapSystemId,
              sapClient: match.filters.sapClient
            }
          : {}),
        ...(match.filters.reason ? { reason: match.filters.reason } : {})
      };

      return {
        targets: { targetPrincipalId: principalId, targetRoleCode: roleCode },
        payload: { principalId, roleCode, revokeData },
        noopResult: match.list.length === 0 ? { deleted: false } : undefined,
        requestReason: match.filters.reason || `Revoke role '${roleCode}' from '${principalId}'`,
        stagedPreview: { deleted: false }
      };
    },
    buildSensitivityFn: async (prepared, _caller, db) => {
      const sensitivity = await getRoleSensitivityInfo(db, prepared.targets.targetRoleCode);
      return { roleHoldsSensitiveRight: sensitivity.holdsSensitiveRight };
    },
    applyFn: (payload, actorInfo, innerDeps) => applyRevokeUserRole(payload, actorInfo, innerDeps, req)
  }));
}

async function getPrincipalAssignments(req, data = {}, deps = {}) {
  const db = deps.db || cds.db;
  const { SELECT } = cds.ql;
  const rawPrincipal = requireText(req, data.principalId, 'principalId');
  const principalCheck = validatePrincipalId(rawPrincipal);
  if (!principalCheck.valid) return rejectRequest(req, 400, principalCheck.error);

  const cleanInput = principalCheck.value;
  const upperId = cleanInput.toUpperCase();
  const idMatch = cleanInput === upperId ? cleanInput : { in: [cleanInput, upperId] };
  const now = deps.now || new Date();
  const [roles, scopes] = await Promise.all([
    db.run(
      SELECT.from(`${NS}.UserRole`)
        .columns('principalId', 'role.code as roleCode', 'status', 'validFrom', 'validTo')
        .where({ principalId: idMatch, status: ASSIGNMENT_STATUSES.ACTIVE })
    ),
    db.run(
      SELECT.from(`${NS}.UserScope`)
        .columns('principalId', 'role_code', 'dimension', 'code', 'status', 'validFrom', 'validTo')
        .where({ principalId: idMatch, status: ASSIGNMENT_STATUSES.ACTIVE })
    )
  ]);

  const resolvedPrincipal = (roles && roles[0] && roles[0].principalId)
    || (scopes && scopes[0] && scopes[0].principalId)
    || cleanInput;

  const activeRoles = withImpliedRoles([...new Set((roles || []).filter((r) => isAssignmentEffective(r, now)).map((r) => r.roleCode))]);
  const scopePairs = new Map();
  for (const row of (scopes || []).filter((s) => isAssignmentEffective(s, now))) {
    const roleCode = String(row.role_code || '').trim();
    const key = `${roleCode}:${row.dimension}:${row.code}`;
    scopePairs.set(key, { dimension: row.dimension, code: row.code, roleCode });
  }

  return {
    principalId: resolvedPrincipal,
    enforced: userRoleAssignmentsEnforced(),
    roles: activeRoles.sort(),
    scopes: [...scopePairs.values()].sort((a, b) => `${a.dimension}:${a.code}:${a.roleCode || ''}`.localeCompare(`${b.dimension}:${b.code}:${b.roleCode || ''}`))
  };
}

module.exports = {
  USER_ROLE_NOT_ENFORCED_NOTICE,
  applyAssignUserRole,
  applyRevokeUserRole,
  assignUserRole,
  revokeUserRole,
  getPrincipalAssignments
};
