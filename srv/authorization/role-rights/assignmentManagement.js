'use strict';

/**
 * External-principal UserRole assignment management handlers.
 */

const cds = require('@sap/cds');
const { validatePrincipalId, isAssignmentEffective, ASSIGNMENT_STATUSES } = require('../../auth/authorization/policyValidator');
const { recordAuditEvent } = require('../audit/authorizationAudit');
const { rejectRequest, actorOf, requireText } = require('./roleManagement');
const { upsertHybridRecord, revokeHybridRecords } = require('./hybridLifecycle');

const NS = 'saps4hana.authorization';

async function assignUserRole(req, data = {}, deps = {}) {
  const db = deps.db || cds.db;
  const { SELECT } = cds.ql;
  const rawPrincipal = requireText(req, data.principalId, 'principalId');
  const principalCheck = validatePrincipalId(rawPrincipal);
  if (!principalCheck.valid) return rejectRequest(req, 400, principalCheck.error);

  const roleCode = requireText(req, data.roleCode, 'roleCode');
  const role = await db.run(SELECT.one.from(`${NS}.Role`).where({ code: roleCode }));
  if (!role) return rejectRequest(req, 404, `Role '${roleCode}' not found`);

  const principalId = principalCheck.value;
  const who = actorOf(req);
  const result = await upsertHybridRecord({
    req,
    db,
    entityName: `${NS}.UserRole`,
    identityWhere: { principalId, role_code: roleCode },
    extraInsertFields: {
      externalRoleName: typeof data.externalRoleName === 'string' ? data.externalRoleName.trim().slice(0, 80) : ''
    },
    data,
    actor: who.actor
  });

  if (deps.cache) deps.cache.invalidatePrincipal(principalId);
  await (deps.audit || recordAuditEvent)(
    {
      channel: 'admin',
      eventType: 'role_change',
      principalId,
      actor: who.actor,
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

async function revokeUserRole(req, data = {}, deps = {}) {
  const db = deps.db || cds.db;
  const rawPrincipal = requireText(req, data.principalId, 'principalId');
  const principalCheck = validatePrincipalId(rawPrincipal);
  if (!principalCheck.valid) return rejectRequest(req, 400, principalCheck.error);

  const roleCode = requireText(req, data.roleCode, 'roleCode');
  const principalId = principalCheck.value;
  const who = actorOf(req);

  const result = await revokeHybridRecords({
    req,
    db,
    entityName: `${NS}.UserRole`,
    identityWhere: { principalId, role_code: roleCode },
    data,
    actor: who.actor
  });
  if (!result.deleted) return { deleted: false };

  if (deps.cache) deps.cache.invalidatePrincipal(principalId);
  await (deps.audit || recordAuditEvent)(
    {
      channel: 'admin',
      eventType: 'role_change',
      principalId,
      actor: who.actor,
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

async function getPrincipalAssignments(req, data = {}, deps = {}) {
  const db = deps.db || cds.db;
  const { SELECT } = cds.ql;
  const rawPrincipal = requireText(req, data.principalId, 'principalId');
  const principalCheck = validatePrincipalId(rawPrincipal);
  if (!principalCheck.valid) return rejectRequest(req, 400, principalCheck.error);

  const principalId = principalCheck.value;
  const now = deps.now || new Date();
  const [roles, scopes] = await Promise.all([
    db.run(
      SELECT.from(`${NS}.UserRole`)
        .columns('role.code as roleCode', 'status', 'validFrom', 'validTo')
        .where({ principalId, status: ASSIGNMENT_STATUSES.ACTIVE })
    ),
    db.run(
      SELECT.from(`${NS}.UserScope`)
        .columns('dimension', 'code', 'status', 'validFrom', 'validTo')
        .where({ principalId, status: ASSIGNMENT_STATUSES.ACTIVE })
    )
  ]);

  const activeRoles = [...new Set((roles || []).filter((r) => isAssignmentEffective(r, now)).map((r) => r.roleCode))];
  const scopePairs = new Map();
  for (const row of (scopes || []).filter((s) => isAssignmentEffective(s, now))) {
    scopePairs.set(`${row.dimension}:${row.code}`, { dimension: row.dimension, code: row.code });
  }

  return {
    principalId,
    roles: activeRoles.sort(),
    scopes: [...scopePairs.values()].sort((a, b) => `${a.dimension}:${a.code}`.localeCompare(`${b.dimension}:${b.code}`))
  };
}

module.exports = {
  assignUserRole,
  revokeUserRole,
  getPrincipalAssignments
};
