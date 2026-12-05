'use strict';

/**
 * Rights, resources, and policy snapshot validation handlers.
 */

const cds = require('@sap/cds');
const { validatePolicySnapshot } = require('../../auth/authorization/policyValidator');
const { recordAuditEvent } = require('../audit/authorizationAudit');
const { rejectRequest, actorOf, requireText } = require('./roleManagement');

const NS = 'saps4hana.authorization';
const VALID_OPERATIONS = new Set(['read', 'execute']);

async function upsertRight(req, data = {}, deps = {}) {
  const db = deps.db || cds.db;
  const { SELECT, INSERT, UPDATE } = cds.ql;
  const code = requireText(req, data.code, 'code');
  const operation = requireText(req, data.operation, 'operation').toLowerCase();
  const moduleCode = requireText(req, data.moduleCode, 'moduleCode');
  const description = typeof data.description === 'string' ? data.description.trim().slice(0, 255) : '';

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
  const who = actorOf(req);
  await (deps.audit || recordAuditEvent)(
    {
      channel: 'admin',
      eventType: 'policy_change',
      principalId: who.principalId,
      actor: who.actor,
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

async function linkRightResource(req, data = {}, deps = {}) {
  const db = deps.db || cds.db;
  const { SELECT, INSERT } = cds.ql;
  const rightCode = requireText(req, data.rightCode, 'rightCode');
  const resourceCode = requireText(req, data.resourceCode, 'resourceCode');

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
  const who = actorOf(req);
  await (deps.audit || recordAuditEvent)(
    {
      channel: 'admin',
      eventType: 'policy_change',
      principalId: who.principalId,
      actor: who.actor,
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

async function unlinkRightResource(req, data = {}, deps = {}) {
  const db = deps.db || cds.db;
  const { SELECT, DELETE } = cds.ql;
  const rightCode = requireText(req, data.rightCode, 'rightCode');
  const resourceCode = requireText(req, data.resourceCode, 'resourceCode');

  const existing = await db.run(
    SELECT.one.from(`${NS}.RightResource`).where({ right_code: rightCode, resource_code: resourceCode })
  );
  if (!existing) return { deleted: false };

  await db.run(
    DELETE.from(`${NS}.RightResource`).where({ right_code: rightCode, resource_code: resourceCode })
  );
  if (deps.cache) deps.cache.bumpVersion();

  const who = actorOf(req);
  await (deps.audit || recordAuditEvent)(
    {
      channel: 'admin',
      eventType: 'policy_change',
      principalId: who.principalId,
      actor: who.actor,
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
  upsertRight,
  linkRightResource,
  unlinkRightResource,
  validateCurrentPolicy
};
