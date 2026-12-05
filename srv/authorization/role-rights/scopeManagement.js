'use strict';

/**
 * RoleScope and UserScope administration handlers.
 */

const cds = require('@sap/cds');
const { validatePrincipalId, validateScopeEntry } = require('../../auth/authorization/policyValidator');
const { recordAuditEvent } = require('../audit/authorizationAudit');
const { rejectRequest, actorOf, requireText } = require('./roleManagement');
const { upsertHybridRecord, revokeHybridRecords } = require('./hybridLifecycle');

const NS = 'saps4hana.authorization';

async function setRoleScope(req, data = {}, deps = {}) {
  const db = deps.db || cds.db;
  const { SELECT } = cds.ql;
  const roleCode = requireText(req, data.roleCode, 'roleCode');
  const scopeCheck = validateScopeEntry({
    dimension: requireText(req, data.dimension, 'dimension'),
    code: requireText(req, data.code, 'code')
  });
  if (!scopeCheck.valid) return rejectRequest(req, 400, scopeCheck.error);

  const role = await db.run(SELECT.one.from(`${NS}.Role`).where({ code: roleCode }));
  if (!role) return rejectRequest(req, 404, `Role '${roleCode}' not found`);

  const { dimension, code } = scopeCheck.value;
  const who = actorOf(req);
  const result = await upsertHybridRecord({
    req,
    db,
    entityName: `${NS}.RoleScope`,
    identityWhere: { role_code: roleCode, dimension, code },
    data,
    actor: who.actor
  });

  if (deps.cache) deps.cache.bumpVersion();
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
      reason: result.existed ? 'ROLE_SCOPE_UPDATED' : 'ROLE_SCOPE_SET',
      details: {
        roleCode,
        dimension,
        code,
        source: result.meta.source,
        sapSystemId: result.meta.sapSystemId,
        sapClient: result.meta.sapClient,
        validFrom: result.meta.validFrom,
        validTo: result.meta.validTo
      }
    },
    { db }
  );

  return result.record;
}

async function removeRoleScope(req, data = {}, deps = {}) {
  const db = deps.db || cds.db;
  const roleCode = requireText(req, data.roleCode, 'roleCode');
  const scopeCheck = validateScopeEntry({
    dimension: requireText(req, data.dimension, 'dimension'),
    code: requireText(req, data.code, 'code')
  });
  if (!scopeCheck.valid) return rejectRequest(req, 400, scopeCheck.error);

  const { dimension, code } = scopeCheck.value;
  const who = actorOf(req);
  const result = await revokeHybridRecords({
    req,
    db,
    entityName: `${NS}.RoleScope`,
    identityWhere: { role_code: roleCode, dimension, code },
    data,
    actor: who.actor
  });
  if (!result.deleted) return { deleted: false };

  if (deps.cache) deps.cache.bumpVersion();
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
      details: { roleCode, dimension, code, revokedCount: result.revokedCount, reason: result.filter.reason }
    },
    { db }
  );

  return { deleted: true };
}

async function setUserScope(req, data = {}, deps = {}) {
  const db = deps.db || cds.db;
  const principalCheck = validatePrincipalId(requireText(req, data.principalId, 'principalId'));
  if (!principalCheck.valid) return rejectRequest(req, 400, principalCheck.error);

  const scopeCheck = validateScopeEntry({
    dimension: requireText(req, data.dimension, 'dimension'),
    code: requireText(req, data.code, 'code')
  });
  if (!scopeCheck.valid) return rejectRequest(req, 400, scopeCheck.error);

  const principalId = principalCheck.value;
  const { dimension, code } = scopeCheck.value;
  const who = actorOf(req);
  const result = await upsertHybridRecord({
    req,
    db,
    entityName: `${NS}.UserScope`,
    identityWhere: { principalId, dimension, code },
    data,
    actor: who.actor
  });

  if (deps.cache) deps.cache.invalidatePrincipal(principalId);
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
      reason: result.existed ? 'USER_SCOPE_UPDATED' : 'USER_SCOPE_SET',
      details: {
        principalId,
        dimension,
        code,
        source: result.meta.source,
        sapSystemId: result.meta.sapSystemId,
        sapClient: result.meta.sapClient,
        validFrom: result.meta.validFrom,
        validTo: result.meta.validTo
      }
    },
    { db }
  );

  return result.record;
}

async function removeUserScope(req, data = {}, deps = {}) {
  const db = deps.db || cds.db;
  const principalCheck = validatePrincipalId(requireText(req, data.principalId, 'principalId'));
  if (!principalCheck.valid) return rejectRequest(req, 400, principalCheck.error);

  const scopeCheck = validateScopeEntry({
    dimension: requireText(req, data.dimension, 'dimension'),
    code: requireText(req, data.code, 'code')
  });
  if (!scopeCheck.valid) return rejectRequest(req, 400, scopeCheck.error);

  const principalId = principalCheck.value;
  const { dimension, code } = scopeCheck.value;
  const who = actorOf(req);
  const result = await revokeHybridRecords({
    req,
    db,
    entityName: `${NS}.UserScope`,
    identityWhere: { principalId, dimension, code },
    data,
    actor: who.actor
  });
  if (!result.deleted) return { deleted: false };

  if (deps.cache) deps.cache.invalidatePrincipal(principalId);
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
      details: { principalId, dimension, code, revokedCount: result.revokedCount, reason: result.filter.reason }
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
