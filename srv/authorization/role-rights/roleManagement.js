'use strict';

/**
 * Role catalog and role-right administration handlers with server-side SoD and approval checks.
 */

const cds = require('@sap/cds');
const { validateRoleRightAssignment, isAssignmentEffective } = require('../../auth/authorization/policyValidator');
const { CHANGE_ACTION_TYPES, isPrivilegedRole, isSensitiveRight } = require('../../auth/authorization/separationOfDuties');
const { withImpliedRoles } = require('../../auth/permissions');
const { recordAuditEvent } = require('../audit/authorizationAudit');
const { recordDeliberateRemoval } = require('../catalogueSeed');
const { rejectRequest, actorOf, requireText } = require('./sharedHelpers');
const { executeWithSodAndApproval, getRoleSensitivityInfo, isRightLinkedToSensitiveResource } = require('./sodGuard');

const NS = 'saps4hana.authorization';
const ROLE_CODE_PATTERN = /^[A-Za-z][A-Za-z0-9_]{1,79}$/;

async function applyUpsertRole(payload, actorInfo, deps = {}) {
  const db = deps.db || cds.db;
  const { SELECT, INSERT, UPDATE } = cds.ql;
  const { code, description } = payload;

  const existing = await db.run(SELECT.one.from(`${NS}.Role`).where({ code }));
  if (existing) {
    await db.run(UPDATE(`${NS}.Role`).set({ description }).where({ code }));
  } else {
    await db.run(INSERT.into(`${NS}.Role`).entries({ code, description }));
  }

  if (deps.cache) deps.cache.bumpVersion();
  const actor = (actorInfo && actorInfo.actor) || 'SYSTEM';
  const principalId = (actorInfo && actorInfo.principalId) || null;
  await (deps.audit || recordAuditEvent)(
    {
      channel: 'admin',
      eventType: 'role_change',
      principalId,
      actor,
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

async function applyGrantRoleRight(payload, actorInfo, deps = {}, req = null) {
  const db = deps.db || cds.db;
  const { SELECT, INSERT } = cds.ql;
  const { roleCode, rightCode } = payload;

  const [role, right] = await Promise.all([
    db.run(SELECT.one.from(`${NS}.Role`).where({ code: roleCode })),
    db.run(SELECT.one.from(`${NS}.Right`).columns('code', 'operation', 'module.code as moduleCode').where({ code: rightCode }))
  ]);
  if (!role) return rejectRequest(req, 404, `Role '${roleCode}' not found`);
  if (!right) return rejectRequest(req, 404, `Right '${rightCode}' not found`);

  const allRolesRaw = await db.run(SELECT.from(`${NS}.Role`).columns('code'));
  const allRoles = (Array.isArray(allRolesRaw) ? allRolesRaw : []).map((r) => r.code);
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
  const actor = (actorInfo && actorInfo.actor) || 'SYSTEM';
  const principalId = (actorInfo && actorInfo.principalId) || null;
  await (deps.audit || recordAuditEvent)(
    {
      channel: 'admin',
      eventType: 'role_change',
      principalId,
      actor,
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

async function applyRevokeRoleRight(payload, actorInfo, deps = {}) {
  const db = deps.db || cds.db;
  const { SELECT, DELETE } = cds.ql;
  const { roleCode, rightCode } = payload;

  const existing = await db.run(
    SELECT.one.from(`${NS}.RoleRight`).where({ role_code: roleCode, right_code: rightCode })
  );
  if (!existing) return { deleted: false };

  // Before the delete: the seed must not bring a revoked grant back, even if the audit log is purged later (audit F-18).
  await recordDeliberateRemoval(db, `${NS}.RoleRight`, [roleCode, rightCode]);
  await db.run(DELETE.from(`${NS}.RoleRight`).where({ role_code: roleCode, right_code: rightCode }));
  if (deps.cache) deps.cache.bumpVersion();

  const actor = (actorInfo && actorInfo.actor) || 'SYSTEM';
  const principalId = (actorInfo && actorInfo.principalId) || null;
  await (deps.audit || recordAuditEvent)(
    {
      channel: 'admin',
      eventType: 'role_change',
      principalId,
      actor,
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

async function upsertRole(req, data = {}, deps = {}) {
  return executeWithSodAndApproval({
    req,
    deps,
    allowBusinessAdmin: false,
    resource: 'AuthorizationService.upsertRole',
    actionType: CHANGE_ACTION_TYPES.UPSERT_ROLE,
    prepareFn: async () => {
      const code = requireText(req, data.code, 'code');
      if (!ROLE_CODE_PATTERN.test(code)) {
        return rejectRequest(req, 400, `Invalid role code '${code}'`);
      }
      const description = typeof data.description === 'string' ? data.description.trim().slice(0, 255) : '';
      return {
        targets: { targetRoleCode: code },
        payload: { code, description },
        requestReason: `Upsert role '${code}'`,
        stagedPreview: { code, description }
      };
    },
    applyFn: applyUpsertRole
  });
}

async function grantRoleRight(req, data = {}, deps = {}) {
  return executeWithSodAndApproval({
    req,
    deps,
    allowBusinessAdmin: false,
    resource: 'AuthorizationService.grantRoleRight',
    actionType: CHANGE_ACTION_TYPES.GRANT_ROLE_RIGHT,
    prepareFn: async (_caller, db) => {
      const roleCode = requireText(req, data.roleCode, 'roleCode');
      const rightCode = requireText(req, data.rightCode, 'rightCode');
      const [role, right] = await Promise.all([
        db.run(cds.ql.SELECT.one.from(`${NS}.Role`).where({ code: roleCode })),
        db.run(cds.ql.SELECT.one.from(`${NS}.Right`).columns('code', 'operation', 'module.code as moduleCode').where({ code: rightCode }))
      ]);
      if (!role) return rejectRequest(req, 404, `Role '${roleCode}' not found`);
      if (!right) return rejectRequest(req, 404, `Right '${rightCode}' not found`);

      const allRolesRaw = await db.run(cds.ql.SELECT.from(`${NS}.Role`).columns('code'));
      const allRoles = (Array.isArray(allRolesRaw) ? allRolesRaw : []).map((r) => r.code);
      const check = validateRoleRightAssignment({
        roleCode,
        rightCode,
        operation: right.operation,
        moduleCode: right.moduleCode,
        allowedRoles: allRoles
      });
      if (!check.valid) return rejectRequest(req, 400, check.error);

      return {
        targets: { targetRoleCode: roleCode, targetRightCode: rightCode },
        payload: { roleCode, rightCode },
        right,
        requestReason: `Grant '${rightCode}' to role '${roleCode}'`,
        stagedPreview: { role_code: roleCode, right_code: rightCode }
      };
    },
    buildSensitivityFn: async (prepared, _caller, db) => ({
      rightModuleCode: prepared.right && prepared.right.moduleCode,
      rightLinkedToSensitiveResource: await isRightLinkedToSensitiveResource(db, prepared.targets.targetRightCode)
    }),
    applyFn: (payload, actorInfo, innerDeps) => applyGrantRoleRight(payload, actorInfo, innerDeps, req)
  });
}

async function revokeRoleRight(req, data = {}, deps = {}) {
  return executeWithSodAndApproval({
    req,
    deps,
    allowBusinessAdmin: false,
    resource: 'AuthorizationService.revokeRoleRight',
    actionType: CHANGE_ACTION_TYPES.REVOKE_ROLE_RIGHT,
    prepareFn: async (_caller, db) => {
      const roleCode = requireText(req, data.roleCode, 'roleCode');
      const rightCode = requireText(req, data.rightCode, 'rightCode');
      const [existing, right] = await Promise.all([
        db.run(cds.ql.SELECT.one.from(`${NS}.RoleRight`).where({ role_code: roleCode, right_code: rightCode })),
        db.run(cds.ql.SELECT.one.from(`${NS}.Right`).columns('code', 'operation', 'module.code as moduleCode').where({ code: rightCode }))
      ]);
      return {
        targets: { targetRoleCode: roleCode, targetRightCode: rightCode },
        payload: { roleCode, rightCode },
        right,
        noopResult: !existing ? { deleted: false } : undefined,
        requestReason: `Revoke '${rightCode}' from role '${roleCode}'`,
        stagedPreview: { deleted: false }
      };
    },
    buildSensitivityFn: async (prepared, _caller, db) => {
      const rightCode = prepared.targets.targetRightCode;
      const roleCode = prepared.targets.targetRoleCode;
      if (isPrivilegedRole(roleCode) || isSensitiveRight({ code: rightCode, moduleCode: prepared.right && prepared.right.moduleCode })) {
        return {
          rightModuleCode: prepared.right && prepared.right.moduleCode,
          rightLinkedToSensitiveResource: true
        };
      }
      const [roleSensitivity, linkedSensitive] = await Promise.all([
        getRoleSensitivityInfo(db, roleCode),
        isRightLinkedToSensitiveResource(db, rightCode)
      ]);
      return {
        rightModuleCode: prepared.right && prepared.right.moduleCode,
        roleHoldsSensitiveRight: roleSensitivity.holdsSensitiveRight,
        rightLinkedToSensitiveResource: linkedSensitive
      };
    },
    applyFn: applyRevokeRoleRight
  });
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

  return roles.map((role) => {
    const effectiveRights = new Set();
    for (const effRole of withImpliedRoles([role.code])) {
      for (const right of rightsByRole.get(effRole) || []) effectiveRights.add(right);
    }
    return {
      roleCode: role.code,
      description: role.description || '',
      rights: [...effectiveRights].sort(),
      scopes: [...((scopesByRole.get(role.code) && scopesByRole.get(role.code).values()) || [])].sort((a, b) =>
        `${a.dimension}:${a.code}`.localeCompare(`${b.dimension}:${b.code}`)
      )
    };
  });
}

module.exports = {
  rejectRequest,
  actorOf,
  requireText,
  applyUpsertRole,
  applyGrantRoleRight,
  applyRevokeRoleRight,
  upsertRole,
  grantRoleRight,
  revokeRoleRight,
  getRoleMatrix
};
