'use strict';

/**
 * Role catalog and role-right administration handlers.
 */

const cds = require('@sap/cds');
const { resolveIdentityContext } = require('../../auth/authorization/identityResolver');
const { validateRoleRightAssignment, isAssignmentEffective } = require('../../auth/authorization/policyValidator');
const { recordAuditEvent } = require('../audit/authorizationAudit');

const NS = 'saps4hana.authorization';
const ROLE_CODE_PATTERN = /^[A-Za-z][A-Za-z0-9_]{1,79}$/;

function rejectRequest(req, status, message) {
  if (req && typeof req.reject === 'function') {
    return req.reject(status, message);
  }
  const err = new Error(message);
  err.statusCode = status;
  err.status = status;
  throw err;
}

function actorOf(req) {
  const identity = resolveIdentityContext(req);
  return {
    actor: identity.runtimeIdentity || 'SYSTEM',
    principalId: identity.principalId
  };
}

function requireText(req, value, fieldName) {
  const clean = typeof value === 'string' ? value.trim() : '';
  if (!clean) rejectRequest(req, 400, `${fieldName} is required`);
  return clean;
}

async function upsertRole(req, data = {}, deps = {}) {
  const db = deps.db || cds.db;
  const { SELECT, INSERT, UPDATE } = cds.ql;
  const code = requireText(req, data.code, 'code');
  if (!ROLE_CODE_PATTERN.test(code)) {
    return rejectRequest(req, 400, `Invalid role code '${code}'`);
  }
  const description = typeof data.description === 'string' ? data.description.trim().slice(0, 255) : '';

  const existing = await db.run(SELECT.one.from(`${NS}.Role`).where({ code }));
  if (existing) {
    await db.run(UPDATE(`${NS}.Role`).set({ description }).where({ code }));
  } else {
    await db.run(INSERT.into(`${NS}.Role`).entries({ code, description }));
  }

  if (deps.cache) deps.cache.bumpVersion();
  const who = actorOf(req);
  await (deps.audit || recordAuditEvent)(
    {
      channel: 'admin',
      eventType: 'role_change',
      principalId: who.principalId,
      actor: who.actor,
      resource: 'AuthorizationService.upsertRole',
      operation: 'execute',
      decision: 'ALLOW',
      legacyDecision: 'ALLOW',
      matched: true,
      reason: existing ? 'ROLE_UPDATED' : 'ROLE_CREATED',
      details: { roleCode: code }
    },
    { db }
  );

  return db.run(SELECT.one.from(`${NS}.Role`).where({ code }));
}

async function grantRoleRight(req, data = {}, deps = {}) {
  const db = deps.db || cds.db;
  const { SELECT, INSERT } = cds.ql;
  const roleCode = requireText(req, data.roleCode, 'roleCode');
  const rightCode = requireText(req, data.rightCode, 'rightCode');

  const [role, right] = await Promise.all([
    db.run(SELECT.one.from(`${NS}.Role`).where({ code: roleCode })),
    db.run(SELECT.one.from(`${NS}.Right`).columns('code', 'operation', 'module.code as moduleCode').where({ code: rightCode }))
  ]);
  if (!role) return rejectRequest(req, 404, `Role '${roleCode}' not found`);
  if (!right) return rejectRequest(req, 404, `Right '${rightCode}' not found`);

  const allRoles = (await db.run(SELECT.from(`${NS}.Role`).columns('code'))).map((r) => r.code);
  const check = validateRoleRightAssignment({
    roleCode,
    rightCode,
    operation: right.operation,
    moduleCode: right.moduleCode,
    allowedRoles: allRoles
  });
  if (!check.valid) return rejectRequest(req, 400, check.error);

  const existing = await db.run(
    SELECT.one.from(`${NS}.RoleRight`).where({ role_code: roleCode, right_code: rightCode })
  );
  if (!existing) {
    await db.run(INSERT.into(`${NS}.RoleRight`).entries({ role_code: roleCode, right_code: rightCode }));
  }

  if (deps.cache) deps.cache.bumpVersion();
  const who = actorOf(req);
  await (deps.audit || recordAuditEvent)(
    {
      channel: 'admin',
      eventType: 'role_change',
      principalId: who.principalId,
      actor: who.actor,
      resource: 'AuthorizationService.grantRoleRight',
      operation: 'execute',
      decision: 'ALLOW',
      legacyDecision: 'ALLOW',
      matched: true,
      reason: existing ? 'ROLE_RIGHT_ALREADY_EXISTS' : 'ROLE_RIGHT_GRANTED',
      details: { roleCode, rightCode }
    },
    { db }
  );

  return db.run(SELECT.one.from(`${NS}.RoleRight`).where({ role_code: roleCode, right_code: rightCode }));
}

async function revokeRoleRight(req, data = {}, deps = {}) {
  const db = deps.db || cds.db;
  const { SELECT, DELETE } = cds.ql;
  const roleCode = requireText(req, data.roleCode, 'roleCode');
  const rightCode = requireText(req, data.rightCode, 'rightCode');

  const existing = await db.run(
    SELECT.one.from(`${NS}.RoleRight`).where({ role_code: roleCode, right_code: rightCode })
  );
  if (!existing) return { deleted: false };

  await db.run(DELETE.from(`${NS}.RoleRight`).where({ role_code: roleCode, right_code: rightCode }));
  if (deps.cache) deps.cache.bumpVersion();

  const who = actorOf(req);
  await (deps.audit || recordAuditEvent)(
    {
      channel: 'admin',
      eventType: 'role_change',
      principalId: who.principalId,
      actor: who.actor,
      resource: 'AuthorizationService.revokeRoleRight',
      operation: 'execute',
      decision: 'ALLOW',
      legacyDecision: 'ALLOW',
      matched: true,
      reason: 'ROLE_RIGHT_REVOKED',
      details: { roleCode, rightCode }
    },
    { db }
  );

  return { deleted: true };
}

async function getRoleMatrix(deps = {}) {
  const db = deps.db || cds.db;
  const { SELECT } = cds.ql;
  const now = deps.now || new Date();
  const [roles, roleRights, roleScopes] = await Promise.all([
    db.run(SELECT.from(`${NS}.Role`).columns('code', 'description').orderBy('code')),
    db.run(SELECT.from(`${NS}.RoleRight`).columns('role.code as roleCode', 'right.code as rightCode')),
    db.run(SELECT.from(`${NS}.RoleScope`).columns('role.code as roleCode', 'dimension', 'code', 'status', 'validFrom', 'validTo'))
  ]);

  const rightsByRole = new Map();
  for (const row of roleRights) {
    if (!rightsByRole.has(row.roleCode)) rightsByRole.set(row.roleCode, []);
    rightsByRole.get(row.roleCode).push(row.rightCode);
  }

  const scopesByRole = new Map();
  for (const row of roleScopes.filter((s) => isAssignmentEffective(s, now))) {
    if (!scopesByRole.has(row.roleCode)) scopesByRole.set(row.roleCode, new Map());
    scopesByRole.get(row.roleCode).set(`${row.dimension}:${row.code}`, { dimension: row.dimension, code: row.code });
  }

  return roles.map((role) => ({
    roleCode: role.code,
    description: role.description || '',
    rights: (rightsByRole.get(role.code) || []).sort(),
    scopes: [...((scopesByRole.get(role.code) && scopesByRole.get(role.code).values()) || [])].sort((a, b) =>
      `${a.dimension}:${a.code}`.localeCompare(`${b.dimension}:${b.code}`)
    )
  }));
}

module.exports = {
  rejectRequest,
  actorOf,
  requireText,
  upsertRole,
  grantRoleRight,
  revokeRoleRight,
  getRoleMatrix
};
