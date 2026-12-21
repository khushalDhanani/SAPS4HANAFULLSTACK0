'use strict';

/**
 * RoleScope and UserScope administration handlers with server-side SoD,
 * self-escalation prevention, delegated BusinessAdmin boundaries, and 4-eyes approval.
 */

const cds = require('@sap/cds');
const {
  validatePrincipalId,
  validateScopeEntry,
  validateHybridMetadata,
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
const {
  executeWithSodAndApproval,
  getRoleSensitivityInfo,
  getPrincipalActiveRoles
} = require('./sodGuard');

const NS = 'saps4hana.authorization';

function _pickHybridGrantData(meta) {
  return {
    source: meta.source,
    sapSystemId: meta.sapSystemId,
    sapClient: meta.sapClient,
    status: meta.status,
    validFrom: meta.validFrom,
    validTo: meta.validTo,
    reason: meta.reason
  };
}

function _pickHybridRevokeData(filters) {
  return {
    ...(filters.id ? { id: filters.id } : {}),
    ...(filters.source
      ? {
          source: filters.source,
          sapSystemId: filters.sapSystemId,
          sapClient: filters.sapClient
        }
      : {}),
    ...(filters.reason ? { reason: filters.reason } : {})
  };
}

async function applySetRoleScope(payload, actorInfo, deps = {}, req = null) {
  const db = deps.db || cds.db;
  const { SELECT } = cds.ql;
  const { roleCode, dimension, code, grantData } = payload;

  const role = await db.run(SELECT.one.from(`${NS}.Role`).where({ code: roleCode }));
  if (!role) return rejectRequest(req, 404, `Role '${roleCode}' not found`);

  const actor = (actorInfo && actorInfo.actor) || 'SYSTEM';
  const principalId = (actorInfo && actorInfo.principalId) || null;
  const result = await upsertHybridRecord({
    req,
    db,
    entityName: `${NS}.RoleScope`,
    identityWhere: { role_code: roleCode, dimension, code },
    data: grantData,
    actor
  });

  if (deps.cache) deps.cache.bumpVersion();
  await (deps.audit || recordAuditEvent)(
    {
      channel: 'admin',
      eventType: 'policy_change',
      principalId,
      actor,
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

async function applyRemoveRoleScope(payload, actorInfo, deps = {}, req = null) {
  const db = deps.db || cds.db;
  const { roleCode, dimension, code, revokeData } = payload;
  const actor = (actorInfo && actorInfo.actor) || 'SYSTEM';
  const principalId = (actorInfo && actorInfo.principalId) || null;

  const result = await revokeHybridRecords({
    req,
    db,
    entityName: `${NS}.RoleScope`,
    identityWhere: { role_code: roleCode, dimension, code },
    data: revokeData,
    actor
  });
  if (!result.deleted) return { deleted: false };

  if (deps.cache) deps.cache.bumpVersion();
  await (deps.audit || recordAuditEvent)(
    {
      channel: 'admin',
      eventType: 'policy_change',
      principalId,
      actor,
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

async function applySetUserScope(payload, actorInfo, deps = {}, req = null) {
  const db = deps.db || cds.db;
  const { principalId, roleCode = '', dimension, code, grantData } = payload;
  const actor = (actorInfo && actorInfo.actor) || 'SYSTEM';
  const cleanRoleCode = String(roleCode || '').trim();

  const result = await upsertHybridRecord({
    req,
    db,
    entityName: `${NS}.UserScope`,
    identityWhere: { principalId, role_code: cleanRoleCode, dimension, code },
    data: grantData,
    actor
  });

  if (deps.cache) deps.cache.invalidatePrincipal(principalId);
  await (deps.audit || recordAuditEvent)(
    {
      channel: 'admin',
      eventType: 'policy_change',
      principalId,
      actor,
      resource: 'AuthorizationService.setUserScope',
      operation: 'execute',
      decision: 'ALLOW',
      legacyDecision: 'ALLOW',
      matched: true,
      reason: result.existed ? 'USER_SCOPE_UPDATED' : 'USER_SCOPE_SET',
      details: {
        principalId,
        roleCode: cleanRoleCode,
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

async function applyRemoveUserScope(payload, actorInfo, deps = {}, req = null) {
  const db = deps.db || cds.db;
  const { principalId, roleCode = '', dimension, code, revokeData } = payload;
  const actor = (actorInfo && actorInfo.actor) || 'SYSTEM';
  const identityWhere = { principalId, dimension, code };
  if (roleCode) identityWhere.role_code = String(roleCode).trim();

  const result = await revokeHybridRecords({
    req,
    db,
    entityName: `${NS}.UserScope`,
    identityWhere,
    data: revokeData,
    actor
  });
  if (!result.deleted) return { deleted: false };

  if (deps.cache) deps.cache.invalidatePrincipal(principalId);
  await (deps.audit || recordAuditEvent)(
    {
      channel: 'admin',
      eventType: 'policy_change',
      principalId,
      actor,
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

async function setRoleScope(req, data = {}, deps = {}) {
  return executeWithSodAndApproval({
    req,
    deps,
    allowBusinessAdmin: true,
    resource: 'AuthorizationService.setRoleScope',
    actionType: CHANGE_ACTION_TYPES.SET_ROLE_SCOPE,
    prepareFn: async (_caller, db) => {
      const roleCode = requireText(req, data.roleCode, 'roleCode');
      const scopeCheck = validateScopeEntry({
        dimension: requireText(req, data.dimension, 'dimension'),
        code: requireText(req, data.code, 'code')
      });
      if (!scopeCheck.valid) return rejectRequest(req, 400, scopeCheck.error);

      const role = await db.run(cds.ql.SELECT.one.from(`${NS}.Role`).where({ code: roleCode }));
      if (!role) return rejectRequest(req, 404, `Role '${roleCode}' not found`);

      const metaCheck = validateHybridMetadata(data);
      if (!metaCheck.valid) return rejectRequest(req, 400, metaCheck.error);
      if (metaCheck.value.status !== ASSIGNMENT_STATUSES.ACTIVE) {
        return rejectRequest(req, 400, 'Grant operations only accept status ACTIVE; use revoke/remove actions to revoke');
      }

      const { dimension, code } = scopeCheck.value;
      const grantData = _pickHybridGrantData(metaCheck.value);
      return {
        targets: { targetRoleCode: roleCode },
        payload: { roleCode, dimension, code, grantData },
        requestReason: metaCheck.value.reason || `Set scope ${dimension}:${code} on role '${roleCode}'`,
        stagedPreview: {
          role_code: roleCode,
          dimension,
          code,
          source: metaCheck.value.source,
          status: 'PENDING_APPROVAL'
        }
      };
    },
    buildSensitivityFn: async (prepared, _caller, db) => {
      const sensitivity = await getRoleSensitivityInfo(db, prepared.targets.targetRoleCode);
      return { roleHoldsSensitiveRight: sensitivity.holdsSensitiveRight };
    },
    applyFn: (payload, actorInfo, innerDeps) => applySetRoleScope(payload, actorInfo, innerDeps, req)
  });
}

async function removeRoleScope(req, data = {}, deps = {}) {
  return executeWithSodAndApproval({
    req,
    deps,
    allowBusinessAdmin: true,
    resource: 'AuthorizationService.removeRoleScope',
    actionType: CHANGE_ACTION_TYPES.REMOVE_ROLE_SCOPE,
    prepareFn: async (_caller, db) => {
      const roleCode = requireText(req, data.roleCode, 'roleCode');
      const scopeCheck = validateScopeEntry({
        dimension: requireText(req, data.dimension, 'dimension'),
        code: requireText(req, data.code, 'code')
      });
      if (!scopeCheck.valid) return rejectRequest(req, 400, scopeCheck.error);

      const { dimension, code } = scopeCheck.value;
      const match = await findMatchingActiveHybridRecords({
        req,
        db,
        entityName: `${NS}.RoleScope`,
        identityWhere: { role_code: roleCode, dimension, code },
        data
      });

      const revokeData = _pickHybridRevokeData(match.filters);
      return {
        targets: { targetRoleCode: roleCode },
        payload: { roleCode, dimension, code, revokeData },
        noopResult: match.list.length === 0 ? { deleted: false } : undefined,
        requestReason: match.filters.reason || `Remove scope ${dimension}:${code} from role '${roleCode}'`,
        stagedPreview: { deleted: false }
      };
    },
    buildSensitivityFn: async (prepared, _caller, db) => {
      const sensitivity = await getRoleSensitivityInfo(db, prepared.targets.targetRoleCode);
      return { roleHoldsSensitiveRight: sensitivity.holdsSensitiveRight };
    },
    applyFn: (payload, actorInfo, innerDeps) => applyRemoveRoleScope(payload, actorInfo, innerDeps, req)
  });
}

async function setUserScope(req, data = {}, deps = {}) {
  return executeWithSodAndApproval({
    req,
    deps,
    allowBusinessAdmin: true,
    resource: 'AuthorizationService.setUserScope',
    actionType: CHANGE_ACTION_TYPES.SET_USER_SCOPE,
    prepareFn: async (_caller, db) => {
      const principalCheck = validatePrincipalId(requireText(req, data.principalId, 'principalId'));
      if (!principalCheck.valid) return rejectRequest(req, 400, principalCheck.error);

      const scopeCheck = validateScopeEntry({
        dimension: requireText(req, data.dimension, 'dimension'),
        code: requireText(req, data.code, 'code')
      });
      if (!scopeCheck.valid) return rejectRequest(req, 400, scopeCheck.error);

      const metaCheck = validateHybridMetadata(data);
      if (!metaCheck.valid) return rejectRequest(req, 400, metaCheck.error);
      if (metaCheck.value.status !== ASSIGNMENT_STATUSES.ACTIVE) {
        return rejectRequest(req, 400, 'Grant operations only accept status ACTIVE; use revoke/remove actions to revoke');
      }

      const principalId = principalCheck.value;
      const roleCode = String((data && (data.roleCode || data.role_code)) || '').trim();
      const { dimension, code } = scopeCheck.value;

      // Enforce <= SAP upper bound on MANUAL user scope writes whenever SAP_SYNC scopes exist for the principal+dimension
      if (metaCheck.value.source === 'MANUAL' && db) {
        const rawSapRows = await db.run(
          cds.ql.SELECT.from(`${NS}.UserScope`)
            .columns('role_code', 'code', 'status')
            .where({ principalId: principalId.toUpperCase(), dimension, source: 'SAP_SYNC', status: ASSIGNMENT_STATUSES.ACTIVE })
        ); // a failed read must stop the grant: an unknown SAP ceiling is not "no ceiling"
        const sapRows = Array.isArray(rawSapRows) ? rawSapRows : [];
        const relevantSap = sapRows.filter((r) => !r.role_code || !roleCode || r.role_code === roleCode);
        if (relevantSap.length > 0 && !relevantSap.some((r) => r.code === '*' || r.code === code)) {
          return rejectRequest(req, 403, `Manual user scope ${dimension}:${code} exceeds active SAP authorization ceiling (${relevantSap.map((r) => r.code).join(', ')})`);
        }
      }

      const grantData = _pickHybridGrantData(metaCheck.value);
      return {
        targets: { targetPrincipalId: principalId },
        payload: { principalId, roleCode, dimension, code, grantData },
        requestReason: metaCheck.value.reason || `Set scope ${dimension}:${code} for '${principalId}'`,
        stagedPreview: {
          principalId,
          role_code: roleCode,
          dimension,
          code,
          source: metaCheck.value.source,
          status: 'PENDING_APPROVAL'
        }
      };
    },
    buildSensitivityFn: async (prepared, _caller, db) => {
      const targetPrincipalRoles = await getPrincipalActiveRoles(db, prepared.targets.targetPrincipalId);
      // Roles are verifiable only from active UserRole rows; none means unknown (possibly privileged in BTP/SAP).
      return { targetPrincipalRoles, targetPrincipalRolesVerified: targetPrincipalRoles.length > 0 };
    },
    applyFn: (payload, actorInfo, innerDeps) => applySetUserScope(payload, actorInfo, innerDeps, req)
  });
}

async function removeUserScope(req, data = {}, deps = {}) {
  return executeWithSodAndApproval({
    req,
    deps,
    allowBusinessAdmin: true,
    resource: 'AuthorizationService.removeUserScope',
    actionType: CHANGE_ACTION_TYPES.REMOVE_USER_SCOPE,
    prepareFn: async (_caller, db) => {
      const principalCheck = validatePrincipalId(requireText(req, data.principalId, 'principalId'));
      if (!principalCheck.valid) return rejectRequest(req, 400, principalCheck.error);

      const scopeCheck = validateScopeEntry({
        dimension: requireText(req, data.dimension, 'dimension'),
        code: requireText(req, data.code, 'code')
      });
      if (!scopeCheck.valid) return rejectRequest(req, 400, scopeCheck.error);

      const principalId = principalCheck.value;
      const roleCode = String((data && (data.roleCode || data.role_code)) || '').trim();
      const { dimension, code } = scopeCheck.value;
      const identityWhere = { principalId, dimension, code };
      if (roleCode) identityWhere.role_code = roleCode;
      const match = await findMatchingActiveHybridRecords({
        req,
        db,
        entityName: `${NS}.UserScope`,
        identityWhere,
        data
      });

      const revokeData = _pickHybridRevokeData(match.filters);
      return {
        targets: { targetPrincipalId: principalId },
        payload: { principalId, roleCode, dimension, code, revokeData },
        noopResult: match.list.length === 0 ? { deleted: false } : undefined,
        requestReason: match.filters.reason || `Remove scope ${dimension}:${code} from '${principalId}'`,
        stagedPreview: { deleted: false }
      };
    },
    buildSensitivityFn: async (prepared, _caller, db) => {
      const targetPrincipalRoles = await getPrincipalActiveRoles(db, prepared.targets.targetPrincipalId);
      // Roles are verifiable only from active UserRole rows; none means unknown (possibly privileged in BTP/SAP).
      return { targetPrincipalRoles, targetPrincipalRolesVerified: targetPrincipalRoles.length > 0 };
    },
    applyFn: (payload, actorInfo, innerDeps) => applyRemoveUserScope(payload, actorInfo, innerDeps, req)
  });
}

module.exports = {
  applySetRoleScope,
  applyRemoveRoleScope,
  applySetUserScope,
  applyRemoveUserScope,
  setRoleScope,
  removeRoleScope,
  setUserScope,
  removeUserScope
};
