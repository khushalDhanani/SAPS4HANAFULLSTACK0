'use strict';

/**
 * External-principal UserRole assignment management handlers.
 */

const cds = require('@sap/cds');
const { validatePrincipalId } = require('../../auth/authorization/policyValidator');
const { recordAuditEvent } = require('../audit/authorizationAudit');
const { rejectRequest, actorOf, requireText } = require('./roleManagement');

const NS = 'saps4hana.authorization';

async function assignUserRole(req, data = {}, deps = {}) {
  const db = deps.db || cds.db;
  const { SELECT, INSERT } = cds.ql;
  const rawPrincipal = requireText(req, data.principalId, 'principalId');
  const principalCheck = validatePrincipalId(rawPrincipal);
  if (!principalCheck.valid) return rejectRequest(req, 400, principalCheck.error);

  const roleCode = requireText(req, data.roleCode, 'roleCode');
  const role = await db.run(SELECT.one.from(`${NS}.Role`).where({ code: roleCode }));
  if (!role) return rejectRequest(req, 404, `Role '${roleCode}' not found`);

  const principalId = principalCheck.value;
  const existing = await db.run(
    SELECT.one.from(`${NS}.UserRole`).where({ principalId, role_code: roleCode })
  );
  if (!existing) {
    await db.run(INSERT.into(`${NS}.UserRole`).entries({ principalId, role_code: roleCode }));
  }

  if (deps.cache) deps.cache.invalidatePrincipal(principalId);
  const who = actorOf(req);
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
      reason: existing ? 'USER_ROLE_ALREADY_ASSIGNED' : 'USER_ROLE_ASSIGNED',
      details: { principalId, roleCode }
    },
    { db }
  );

  return db.run(SELECT.one.from(`${NS}.UserRole`).where({ principalId, role_code: roleCode }));
}

async function revokeUserRole(req, data = {}, deps = {}) {
  const db = deps.db || cds.db;
  const { SELECT, DELETE } = cds.ql;
  const rawPrincipal = requireText(req, data.principalId, 'principalId');
  const principalCheck = validatePrincipalId(rawPrincipal);
  if (!principalCheck.valid) return rejectRequest(req, 400, principalCheck.error);

  const roleCode = requireText(req, data.roleCode, 'roleCode');
  const principalId = principalCheck.value;

  const existing = await db.run(
    SELECT.one.from(`${NS}.UserRole`).where({ principalId, role_code: roleCode })
  );
  if (!existing) return { deleted: false };

  await db.run(DELETE.from(`${NS}.UserRole`).where({ principalId, role_code: roleCode }));
  if (deps.cache) deps.cache.invalidatePrincipal(principalId);

  const who = actorOf(req);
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
      details: { principalId, roleCode }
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
  const [roles, scopes] = await Promise.all([
    db.run(SELECT.from(`${NS}.UserRole`).columns('role.code as roleCode').where({ principalId })),
    db.run(SELECT.from(`${NS}.UserScope`).columns('dimension', 'code').where({ principalId }))
  ]);

  return {
    principalId,
    roles: roles.map((r) => r.roleCode).sort(),
    scopes: scopes.sort((a, b) => `${a.dimension}:${a.code}`.localeCompare(`${b.dimension}:${b.code}`))
  };
}

module.exports = {
  assignUserRole,
  revokeUserRole,
  getPrincipalAssignments
};
