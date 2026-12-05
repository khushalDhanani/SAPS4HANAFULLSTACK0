'use strict';

/**
 * RoleScope and UserScope administration handlers.
 */

const cds = require('@sap/cds');
const { validatePrincipalId, validateScopeEntry } = require('../../auth/authorization/policyValidator');
const { recordAuditEvent } = require('../audit/authorizationAudit');
const { rejectRequest, actorOf, requireText } = require('./roleManagement');

const NS = 'saps4hana.authorization';

async function setRoleScope(req, data = {}, deps = {}) {
  const db = deps.db || cds.db;
  const { SELECT, INSERT } = cds.ql;
  const roleCode = requireText(req, data.roleCode, 'roleCode');
  const scopeCheck = validateScopeEntry({
    dimension: requireText(req, data.dimension, 'dimension'),
    code: requireText(req, data.code, 'code')
  });
  if (!scopeCheck.valid) return rejectRequest(req, 400, scopeCheck.error);

  const role = await db.run(SELECT.one.from(`${NS}.Role`).where({ code: roleCode }));
  if (!role) return rejectRequest(req, 404, `Role '${roleCode}' not found`);

  const { dimension, code } = scopeCheck.value;
  const existing = await db.run(
    SELECT.one.from(`${NS}.RoleScope`).where({ role_code: roleCode, dimension, code })
  );
  if (!existing) {
    await db.run(INSERT.into(`${NS}.RoleScope`).entries({ role_code: roleCode, dimension, code }));
  }

  if (deps.cache) deps.cache.bumpVersion();
  const who = actorOf(req);
  await (deps.audit || recordAuditEvent)(
    {
      channel: 'admin',
      eventType: 'policy_change',
      principalId: who.principalId,
      actor: who.actor,
      resource: 'AuthorizationService.setRoleScope',
      operation: 'execute',
      decision: 'ALLOW',
      legacyDecision: 'ALLOW',
      matched: true,
      reason: existing ? 'ROLE_SCOPE_ALREADY_SET' : 'ROLE_SCOPE_SET',
      details: { roleCode, dimension, code }
    },
    { db }
  );

  return db.run(SELECT.one.from(`${NS}.RoleScope`).where({ role_code: roleCode, dimension, code }));
}

async function removeRoleScope(req, data = {}, deps = {}) {
  const db = deps.db || cds.db;
  const { SELECT, DELETE } = cds.ql;
  const roleCode = requireText(req, data.roleCode, 'roleCode');
  const scopeCheck = validateScopeEntry({
    dimension: requireText(req, data.dimension, 'dimension'),
    code: requireText(req, data.code, 'code')
  });
  if (!scopeCheck.valid) return rejectRequest(req, 400, scopeCheck.error);

  const { dimension, code } = scopeCheck.value;
  const existing = await db.run(
    SELECT.one.from(`${NS}.RoleScope`).where({ role_code: roleCode, dimension, code })
  );
  if (!existing) return { deleted: false };

  await db.run(DELETE.from(`${NS}.RoleScope`).where({ role_code: roleCode, dimension, code }));
  if (deps.cache) deps.cache.bumpVersion();

  const who = actorOf(req);
  await (deps.audit || recordAuditEvent)(
    {
      channel: 'admin',
      eventType: 'policy_change',
      principalId: who.principalId,
      actor: who.actor,
      resource: 'AuthorizationService.removeRoleScope',
      operation: 'execute',
      decision: 'ALLOW',
      legacyDecision: 'ALLOW',
      matched: true,
      reason: 'ROLE_SCOPE_REMOVED',
      details: { roleCode, dimension, code }
    },
    { db }
  );

  return { deleted: true };
}

async function setUserScope(req, data = {}, deps = {}) {
  const db = deps.db || cds.db;
  const { SELECT, INSERT } = cds.ql;
  const principalCheck = validatePrincipalId(requireText(req, data.principalId, 'principalId'));
  if (!principalCheck.valid) return rejectRequest(req, 400, principalCheck.error);

  const scopeCheck = validateScopeEntry({
    dimension: requireText(req, data.dimension, 'dimension'),
    code: requireText(req, data.code, 'code')
  });
  if (!scopeCheck.valid) return rejectRequest(req, 400, scopeCheck.error);

  const principalId = principalCheck.value;
  const { dimension, code } = scopeCheck.value;
  const existing = await db.run(
    SELECT.one.from(`${NS}.UserScope`).where({ principalId, dimension, code })
  );
  if (!existing) {
    await db.run(INSERT.into(`${NS}.UserScope`).entries({ principalId, dimension, code }));
  }

  if (deps.cache) deps.cache.invalidatePrincipal(principalId);
  const who = actorOf(req);
  await (deps.audit || recordAuditEvent)(
    {
      channel: 'admin',
      eventType: 'policy_change',
      principalId,
      actor: who.actor,
      resource: 'AuthorizationService.setUserScope',
      operation: 'execute',
      decision: 'ALLOW',
      legacyDecision: 'ALLOW',
      matched: true,
      reason: existing ? 'USER_SCOPE_ALREADY_SET' : 'USER_SCOPE_SET',
      details: { principalId, dimension, code }
    },
    { db }
  );

  return db.run(SELECT.one.from(`${NS}.UserScope`).where({ principalId, dimension, code }));
}

async function removeUserScope(req, data = {}, deps = {}) {
  const db = deps.db || cds.db;
  const { SELECT, DELETE } = cds.ql;
  const principalCheck = validatePrincipalId(requireText(req, data.principalId, 'principalId'));
  if (!principalCheck.valid) return rejectRequest(req, 400, principalCheck.error);

  const scopeCheck = validateScopeEntry({
    dimension: requireText(req, data.dimension, 'dimension'),
    code: requireText(req, data.code, 'code')
  });
  if (!scopeCheck.valid) return rejectRequest(req, 400, scopeCheck.error);

  const principalId = principalCheck.value;
  const { dimension, code } = scopeCheck.value;
  const existing = await db.run(
    SELECT.one.from(`${NS}.UserScope`).where({ principalId, dimension, code })
  );
  if (!existing) return { deleted: false };

  await db.run(DELETE.from(`${NS}.UserScope`).where({ principalId, dimension, code }));
  if (deps.cache) deps.cache.invalidatePrincipal(principalId);

  const who = actorOf(req);
  await (deps.audit || recordAuditEvent)(
    {
      channel: 'admin',
      eventType: 'policy_change',
      principalId,
      actor: who.actor,
      resource: 'AuthorizationService.removeUserScope',
      operation: 'execute',
      decision: 'ALLOW',
      legacyDecision: 'ALLOW',
      matched: true,
      reason: 'USER_SCOPE_REMOVED',
      details: { principalId, dimension, code }
    },
    { db }
  );

  return { deleted: true };
}

module.exports = {
  setRoleScope,
  removeRoleScope,
  setUserScope,
  removeUserScope
};
