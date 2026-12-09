'use strict';

/**
 * Authorization policy mode governance handler with SecurityAdmin & four-eyes approval guard.
 */

const cds = require('@sap/cds');
const { CHANGE_ACTION_TYPES } = require('../../auth/authorization/separationOfDuties');
const { recordAuditEvent } = require('../audit/authorizationAudit');
const { rejectRequest, requireText } = require('./sharedHelpers');
const { executeWithSodAndApproval } = require('./sodGuard');
const { SHARED_VERSION_POLICY_CODE } = require('../../auth/authorization/authorizationCache');

const NS = 'saps4hana.authorization';
const VALID_POLICY_MODES = new Set(['legacy', 'shadow', 'enforce']);

function normalizePolicyPayload(req, data = {}) {
  const code = requireText(req, data.code, 'code');
  if (code === SHARED_VERSION_POLICY_CODE) {
    return rejectRequest(req, 400, 'This authorization policy code is reserved for internal cache coordination');
  }
  const mode = requireText(req, data.mode, 'mode').toLowerCase();
  if (!VALID_POLICY_MODES.has(mode)) {
    return rejectRequest(req, 400, `Unsupported policy mode '${mode}'; expected legacy, shadow, or enforce`);
  }
  const version = typeof data.version === 'string' && data.version.trim() ? data.version.trim().slice(0, 40) : '1.0.0';
  const description = typeof data.description === 'string' ? data.description.trim().slice(0, 255) : '';
  const active = typeof data.active === 'boolean' ? data.active : true;
  return { code, mode, version, description, active };
}

async function applySetPolicyMode(payload, actorInfo, deps = {}) {
  const db = deps.db || cds.db;
  const { SELECT, INSERT, UPDATE } = cds.ql;
  const updatedAt = new Date().toISOString();
  const actor = (actorInfo && actorInfo.actor) || 'SYSTEM';
  const principalId = (actorInfo && actorInfo.principalId) || null;
  const { code, mode, version, description, active } = payload;

  const existing = await db.run(SELECT.one.from(`${NS}.AuthorizationPolicy`).where({ code }));
  if (existing) {
    await db.run(
      UPDATE(`${NS}.AuthorizationPolicy`)
        .set({ mode, version, description, active, updatedAt, updatedBy: actor })
        .where({ code })
    );
  } else {
    await db.run(
      INSERT.into(`${NS}.AuthorizationPolicy`).entries({
        code,
        mode,
        version,
        description,
        active,
        updatedAt,
        updatedBy: actor
      })
    );
  }

  if (deps.cache) deps.cache.bumpVersion();
  await (deps.audit || recordAuditEvent)(
    {
      channel: 'admin',
      eventType: 'policy_change',
      principalId,
      actor,
      resource: 'AuthorizationService.setPolicyMode',
      operation: 'execute',
      decision: 'ALLOW',
      legacyDecision: 'ALLOW',
      matched: true,
      reason: existing ? 'POLICY_UPDATED' : 'POLICY_CREATED',
      details: { code, mode, version, active }
    },
    { db }
  );

  return db.run(SELECT.one.from(`${NS}.AuthorizationPolicy`).where({ code }));
}

async function setPolicyMode(req, data = {}, deps = {}) {
  return executeWithSodAndApproval({
    req,
    deps,
    allowBusinessAdmin: false,
    resource: 'AuthorizationService.setPolicyMode',
    actionType: CHANGE_ACTION_TYPES.SET_POLICY_MODE,
    prepareFn: async () => {
      const payload = normalizePolicyPayload(req, data);
      return {
        targets: { targetPolicyCode: payload.code },
        payload,
        requestReason: payload.description || `Set policy '${payload.code}' mode=${payload.mode}`,
        stagedPreview: {
          code: payload.code,
          mode: payload.mode,
          version: payload.version,
          description: payload.description,
          active: payload.active
        }
      };
    },
    applyFn: applySetPolicyMode
  });
}

module.exports = {
  VALID_POLICY_MODES,
  normalizePolicyPayload,
  applySetPolicyMode,
  setPolicyMode
};
