'use strict';

/**
 * Rights, resources, and policy snapshot validation handlers with server-side SoD checks.
 */

const cds = require('@sap/cds');
const { validatePolicySnapshot } = require('../../auth/authorization/policyValidator');
const { CHANGE_ACTION_TYPES } = require('../../auth/authorization/separationOfDuties');
const { recordAuditEvent } = require('../audit/authorizationAudit');
const { recordDeliberateRemoval } = require('../catalogueSeed');
const { rejectRequest, requireText } = require('./sharedHelpers');
const { executeWithSodAndApproval } = require('./sodGuard');

const NS = 'saps4hana.authorization';
const VALID_OPERATIONS = new Set(['read', 'execute']);

async function applyUpsertRight(payload, actorInfo, deps = {}, req = null) {
  const db = deps.db || cds.db;
  const { SELECT, INSERT, UPDATE } = cds.ql;
  const { code, operation, moduleCode, description } = payload;

  if (!VALID_OPERATIONS.has(operation)) {
    return rejectRequest(req, 400, `Unsupported operation '${operation}'; expected read or execute`);
  }

  const mod = await db.run(SELECT.one.from(`${NS}.Module`).where({ code: moduleCode }));
  if (!mod) return rejectRequest(req, 404, `Module '${moduleCode}' not found`);

  const existing = await db.run(SELECT.one.from(`${NS}.Right`).where({ code }));
  if (existing) {
    await db.run(
      UPDATE(`${NS}.Right`).set({ operation, module_code: moduleCode, description }).where({ code })
    );
  } else {
    await db.run(
      INSERT.into(`${NS}.Right`).entries({ code, operation, module_code: moduleCode, description })
    );
  }

  if (deps.cache) deps.cache.bumpVersion();
  const actor = (actorInfo && actorInfo.actor) || 'SYSTEM';
  const principalId = (actorInfo && actorInfo.principalId) || null;
  await (deps.audit || recordAuditEvent)(
    {
      channel: 'admin',
      eventType: 'policy_change',
      principalId,
      actor,
      resource: 'AuthorizationService.upsertRight',
      operation: 'execute',
      decision: 'ALLOW',
      legacyDecision: 'ALLOW',
      matched: true,
      reason: existing ? 'RIGHT_UPDATED' : 'RIGHT_CREATED',
      details: { rightCode: code, operation, moduleCode }
    },
    { db }
  );

  return db.run(SELECT.one.from(`${NS}.Right`).where({ code }));
}

async function applyLinkRightResource(payload, actorInfo, deps = {}, req = null) {
  const db = deps.db || cds.db;
  const { SELECT, INSERT } = cds.ql;
  const { rightCode, resourceCode } = payload;

  const [right, resource] = await Promise.all([
    db.run(SELECT.one.from(`${NS}.Right`).where({ code: rightCode })),
    db.run(SELECT.one.from(`${NS}.Resource`).where({ code: resourceCode }))
  ]);
  if (!right) return rejectRequest(req, 404, `Right '${rightCode}' not found`);
  if (!resource) return rejectRequest(req, 404, `Resource '${resourceCode}' not found`);

  const existing = await db.run(
    SELECT.one.from(`${NS}.RightResource`).where({ right_code: rightCode, resource_code: resourceCode })
  );
  if (!existing) {
    await db.run(
      INSERT.into(`${NS}.RightResource`).entries({ right_code: rightCode, resource_code: resourceCode })
    );
  }

  if (deps.cache) deps.cache.bumpVersion();
  const actor = (actorInfo && actorInfo.actor) || 'SYSTEM';
  const principalId = (actorInfo && actorInfo.principalId) || null;
  await (deps.audit || recordAuditEvent)(
    {
      channel: 'admin',
      eventType: 'policy_change',
      principalId,
      actor,
      resource: 'AuthorizationService.linkRightResource',
      operation: 'execute',
      decision: 'ALLOW',
      legacyDecision: 'ALLOW',
      matched: true,
      reason: existing ? 'RIGHT_RESOURCE_ALREADY_LINKED' : 'RIGHT_RESOURCE_LINKED',
      details: { rightCode, resourceCode }
    },
    { db }
  );

  return db.run(
    SELECT.one.from(`${NS}.RightResource`).where({ right_code: rightCode, resource_code: resourceCode })
  );
}

async function applyUnlinkRightResource(payload, actorInfo, deps = {}) {
  const db = deps.db || cds.db;
  const { SELECT, DELETE } = cds.ql;
  const { rightCode, resourceCode } = payload;

  const existing = await db.run(
    SELECT.one.from(`${NS}.RightResource`).where({ right_code: rightCode, resource_code: resourceCode })
  );
  if (!existing) return { deleted: false };

  // Before the delete: the seed must not bring an unlinked pair back, even if the audit log is purged later (audit F-18).
  await recordDeliberateRemoval(db, `${NS}.RightResource`, [rightCode, resourceCode]);
  await db.run(
    DELETE.from(`${NS}.RightResource`).where({ right_code: rightCode, resource_code: resourceCode })
  );
  if (deps.cache) deps.cache.bumpVersion();

  const actor = (actorInfo && actorInfo.actor) || 'SYSTEM';
  const principalId = (actorInfo && actorInfo.principalId) || null;
  await (deps.audit || recordAuditEvent)(
    {
      channel: 'admin',
      eventType: 'policy_change',
      principalId,
      actor,
      resource: 'AuthorizationService.unlinkRightResource',
      operation: 'execute',
      decision: 'ALLOW',
      legacyDecision: 'ALLOW',
      matched: true,
      reason: 'RIGHT_RESOURCE_UNLINKED',
      details: { rightCode, resourceCode }
    },
    { db }
  );

  return { deleted: true };
}

async function upsertRight(req, data = {}, deps = {}) {
  return executeWithSodAndApproval({
    req,
    deps,
    allowBusinessAdmin: false,
    resource: 'AuthorizationService.upsertRight',
    actionType: CHANGE_ACTION_TYPES.UPSERT_RIGHT,
    prepareFn: async (_caller, db) => {
      const code = requireText(req, data.code, 'code');
      const operation = requireText(req, data.operation, 'operation').toLowerCase();
      const moduleCode = requireText(req, data.moduleCode, 'moduleCode');
      const description = typeof data.description === 'string' ? data.description.trim().slice(0, 255) : '';

      if (!VALID_OPERATIONS.has(operation)) {
        return rejectRequest(req, 400, `Unsupported operation '${operation}'; expected read or execute`);
      }

      const mod = await db.run(cds.ql.SELECT.one.from(`${NS}.Module`).where({ code: moduleCode }));
      if (!mod) return rejectRequest(req, 404, `Module '${moduleCode}' not found`);

      return {
        targets: { targetRightCode: code },
        payload: { code, operation, moduleCode, description },
        rightModuleCode: moduleCode,
        requestReason: `Upsert right '${code}' (${operation}, module=${moduleCode})`,
        stagedPreview: { code, operation, module_code: moduleCode, description }
      };
    },
    buildSensitivityFn: async (prepared) => ({
      rightModuleCode: prepared.rightModuleCode
    }),
    applyFn: (payload, actorInfo, innerDeps) => applyUpsertRight(payload, actorInfo, innerDeps, req)
  });
}

async function linkRightResource(req, data = {}, deps = {}) {
  return executeWithSodAndApproval({
    req,
    deps,
    allowBusinessAdmin: false,
    resource: 'AuthorizationService.linkRightResource',
    actionType: CHANGE_ACTION_TYPES.LINK_RIGHT_RESOURCE,
    prepareFn: async (_caller, db) => {
      const rightCode = requireText(req, data.rightCode, 'rightCode');
      const resourceCode = requireText(req, data.resourceCode, 'resourceCode');
      const [right, resObj] = await Promise.all([
        db.run(cds.ql.SELECT.one.from(`${NS}.Right`).columns('code', 'module.code as moduleCode').where({ code: rightCode })),
        db.run(cds.ql.SELECT.one.from(`${NS}.Resource`).columns('code', 'module.code as moduleCode').where({ code: resourceCode }))
      ]);
      if (!right) return rejectRequest(req, 404, `Right '${rightCode}' not found`);
      if (!resObj) return rejectRequest(req, 404, `Resource '${resourceCode}' not found`);

      return {
        targets: { targetRightCode: rightCode, targetResourceCode: resourceCode },
        payload: { rightCode, resourceCode },
        rightModuleCode: right.moduleCode || resObj.moduleCode,
        requestReason: `Link right '${rightCode}' to resource '${resourceCode}'`,
        stagedPreview: { right_code: rightCode, resource_code: resourceCode }
      };
    },
    buildSensitivityFn: async (prepared) => ({
      rightModuleCode: prepared.rightModuleCode
    }),
    applyFn: (payload, actorInfo, innerDeps) => applyLinkRightResource(payload, actorInfo, innerDeps, req)
  });
}

async function unlinkRightResource(req, data = {}, deps = {}) {
  return executeWithSodAndApproval({
    req,
    deps,
    allowBusinessAdmin: false,
    resource: 'AuthorizationService.unlinkRightResource',
    actionType: CHANGE_ACTION_TYPES.UNLINK_RIGHT_RESOURCE,
    prepareFn: async (_caller, db) => {
      const rightCode = requireText(req, data.rightCode, 'rightCode');
      const resourceCode = requireText(req, data.resourceCode, 'resourceCode');
      const [existing, right] = await Promise.all([
        db.run(cds.ql.SELECT.one.from(`${NS}.RightResource`).where({ right_code: rightCode, resource_code: resourceCode })),
        db.run(cds.ql.SELECT.one.from(`${NS}.Right`).columns('code', 'module.code as moduleCode').where({ code: rightCode }))
      ]);
      return {
        targets: { targetRightCode: rightCode, targetResourceCode: resourceCode },
        payload: { rightCode, resourceCode },
        rightModuleCode: right && right.moduleCode,
        noopResult: !existing ? { deleted: false } : undefined,
        requestReason: `Unlink right '${rightCode}' from resource '${resourceCode}'`,
        stagedPreview: { deleted: false }
      };
    },
    buildSensitivityFn: async (prepared) => ({
      rightModuleCode: prepared.rightModuleCode
    }),
    applyFn: applyUnlinkRightResource
  });
}

async function validateCurrentPolicy(deps = {}) {
  const db = deps.db || cds.db;
  const { SELECT } = cds.ql;

  const [roles, rights, roleRights, roleScopes, userRoles] = await Promise.all([
    db.run(SELECT.from(`${NS}.Role`).columns('code')),
    db.run(SELECT.from(`${NS}.Right`).columns('code', 'operation', 'module.code as moduleCode')),
    db.run(SELECT.from(`${NS}.RoleRight`).columns('role.code as roleCode', 'right.code as rightCode')),
    db.run(
      SELECT.from(`${NS}.RoleScope`).columns(
        'role.code as roleCode',
        'dimension',
        'code',
        'source',
        'sapSystemId',
        'sapClient',
        'status',
        'validFrom',
        'validTo'
      )
    ),
    db.run(
      SELECT.from(`${NS}.UserRole`).columns(
        'principalId',
        'role.code as roleCode',
        'source',
        'sapSystemId',
        'sapClient',
        'status',
        'validFrom',
        'validTo',
        'externalRoleName'
      )
    )
  ]);

  return validatePolicySnapshot({ roles, rights, roleRights, roleScopes, userRoles });
}

module.exports = {
  applyUpsertRight,
  applyLinkRightResource,
  applyUnlinkRightResource,
  upsertRight,
  linkRightResource,
  unlinkRightResource,
  validateCurrentPolicy
};
