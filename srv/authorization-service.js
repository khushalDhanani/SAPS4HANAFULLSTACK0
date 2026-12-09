'use strict';

const cds = require('@sap/cds');
const { getSharedAuthorizationCache } = require('./auth/authorization/authorizationCache');
const { recordAuditEvent } = require('./authorization/audit/authorizationAudit');
const { ensureAuthorizationSqliteSchema } = require('./authorization/sqliteSchemaBootstrap');
const {
  upsertRole,
  grantRoleRight,
  revokeRoleRight,
  getRoleMatrix
} = require('./authorization/role-rights/roleManagement');
const {
  upsertRight,
  linkRightResource,
  unlinkRightResource,
  validateCurrentPolicy
} = require('./authorization/role-rights/rightsManagement');
const {
  assignUserRole,
  revokeUserRole,
  getPrincipalAssignments
} = require('./authorization/role-rights/assignmentManagement');
const {
  setRoleScope,
  removeRoleScope,
  setUserScope,
  removeUserScope
} = require('./authorization/role-rights/scopeManagement');
const { setPolicyMode } = require('./authorization/role-rights/policyManagement');
const { approveChangeRequest, rejectChangeRequest } = require('./authorization/role-rights/changeApproval');
const { runSyncCycle } = require('./authorization/sapSyncScheduler');

module.exports = class AuthorizationServiceHandler extends cds.ApplicationService {
  async init() {
    this.cache = this.cache || getSharedAuthorizationCache();
    this._ensureSchema = () => {
      if (!this._schemaPromise) {
        const db = this.db || cds.db;
        this._schemaPromise = ensureAuthorizationSqliteSchema({ db }).catch((err) => {
          this._schemaPromise = null;
          throw err;
        });
      }
      return this._schemaPromise;
    };

    const deps = () => ({ db: this.db || cds.db, cache: this.cache, audit: recordAuditEvent });

    this.before('*', async () => {
      await this._ensureSchema();
    });
    if (typeof cds.once === 'function') {
      cds.once('served', () => {
        this._ensureSchema().catch(() => {});
      });
    }

    this.on('getRoleMatrix', () => getRoleMatrix(deps()));
    this.on('validateCurrentPolicy', () => validateCurrentPolicy(deps()));
    this.on('getPrincipalAssignments', (req) => getPrincipalAssignments(req, req.data, deps()));

    this.on('upsertRole', (req) => upsertRole(req, req.data, deps()));
    this.on('grantRoleRight', (req) => grantRoleRight(req, req.data, deps()));
    this.on('revokeRoleRight', (req) => revokeRoleRight(req, req.data, deps()));

    this.on('upsertRight', (req) => upsertRight(req, req.data, deps()));
    this.on('linkRightResource', (req) => linkRightResource(req, req.data, deps()));
    this.on('unlinkRightResource', (req) => unlinkRightResource(req, req.data, deps()));

    this.on('assignUserRole', (req) => assignUserRole(req, req.data, deps()));
    this.on('revokeUserRole', (req) => revokeUserRole(req, req.data, deps()));

    this.on('setRoleScope', (req) => setRoleScope(req, req.data, deps()));
    this.on('removeRoleScope', (req) => removeRoleScope(req, req.data, deps()));
    this.on('setUserScope', (req) => setUserScope(req, req.data, deps()));
    this.on('removeUserScope', (req) => removeUserScope(req, req.data, deps()));

    this.on('setPolicyMode', (req) => this._setPolicyMode(req, req.data, deps()));
    this.on('approveChangeRequest', (req) => approveChangeRequest(req, req.data, deps()));
    this.on('rejectChangeRequest', (req) => rejectChangeRequest(req, req.data, deps()));
    this.on('triggerSapSync', (req) => this._triggerSapSync(req, deps()));
    this.on('reconcilePrincipalIdentity', (req) => this._reconcilePrincipalIdentity(req, deps()));
    this.on('revokePrincipalIdentity', (req) => this._revokePrincipalIdentity(req, deps()));

    return super.init();
  }

  async _triggerSapSync(req, deps = {}) {
    const { requireAuthorizedCaller } = require('./authorization/role-rights/sodGuard');
    const caller = await requireAuthorizedCaller(req, { allowBusinessAdmin: false, resource: 'AuthorizationService.triggerSapSync', db: deps.db }, deps);
    const mode = req.data && req.data.mode ? String(req.data.mode) : 'auto';
    return runSyncCycle({
      db: deps.db,
      cache: deps.cache,
      mode,
      actor: (caller && caller.principalId) || (caller && caller.actor) || 'SecurityAdmin',
      respectBackoff: false
    });
  }

  async _reconcilePrincipalIdentity(req, deps = {}) {
    const { requireAuthorizedCaller } = require('./authorization/role-rights/sodGuard');
    const caller = await requireAuthorizedCaller(req, { allowBusinessAdmin: false, resource: 'AuthorizationService.reconcilePrincipalIdentity', db: deps.db }, deps);
    const db = deps.db || cds.db;
    const { origin = 'xsuaa', externalSubject = '', sapUsername = '', verifiedEmail = '', sapSystemId = '', sapClient = '', notes = '' } = req.data || {};
    const cleanSubject = String(externalSubject || '').trim();
    const cleanSapUser = String(sapUsername || '').trim().toUpperCase();
    if (!cleanSubject || !cleanSapUser) {
      return req.reject(400, 'externalSubject and sapUsername are required');
    }
    const cleanOrigin = String(origin || 'xsuaa').trim().toLowerCase() || 'xsuaa';
    const nowIso = new Date().toISOString();
    const crypto = require('node:crypto');
    const { SELECT, INSERT, UPDATE } = cds.ql;
    const entity = 'saps4hana.authorization.PrincipalIdentityMap';
    const actorId = (caller && (caller.principalId || caller.actor)) || 'SecurityAdmin';

    let record;
    await db.tx({ user: cds.User.privileged }, async (tx) => {
      const existingRows = await tx.run(SELECT.from(entity).where({ origin: cleanOrigin, externalSubject: cleanSubject }));
      if (Array.isArray(existingRows) && existingRows.length > 1) {
        return req.reject(409, 'Identity mapping is ambiguous; resolve duplicate records before reconciliation');
      }
      const existing = Array.isArray(existingRows) ? existingRows[0] : existingRows;
      const payload = {
        origin: cleanOrigin,
        externalSubject: cleanSubject,
        verifiedEmail: String(verifiedEmail || '').trim().toLowerCase(),
        sapSystemId: String(sapSystemId || process.env.S4_SYSTEM_NAME || 'S4_DEV').trim().toUpperCase(),
        sapClient: String(sapClient || process.env.S4_CLIENT || '000').trim(),
        sapUsername: cleanSapUser,
        status: 'ACTIVE',
        verifiedAt: nowIso,
        verifiedBy: actorId,
        notes: String(notes || '').slice(0, 255)
      };
      if (existing) {
        await tx.run(UPDATE(entity).set(payload).where({ id: existing.id }));
        record = { ...existing, ...payload };
      } else {
        const id = crypto.randomUUID();
        record = { id, ...payload };
        await tx.run(INSERT.into(entity).entries(record));
      }
      await recordAuditEvent({
        channel: 'admin',
        eventType: 'policy_change',
        principalId: cleanSapUser,
        actor: actorId,
        resource: 'AuthorizationService.reconcilePrincipalIdentity',
        operation: 'execute',
        decision: 'ALLOW',
        legacyDecision: 'ALLOW',
        matched: true,
        reason: existing ? 'PRINCIPAL_IDENTITY_UPDATED' : 'PRINCIPAL_IDENTITY_RECONCILED',
        details: { origin: cleanOrigin, externalSubject: cleanSubject, sapUsername: cleanSapUser }
      }, { db: tx });
    });

    if (deps.cache) {
      deps.cache.invalidatePrincipal(cleanSubject);
      deps.cache.invalidatePrincipal(cleanSapUser);
    }
    return record;
  }

  async _revokePrincipalIdentity(req, deps = {}) {
    const { requireAuthorizedCaller } = require('./authorization/role-rights/sodGuard');
    const caller = await requireAuthorizedCaller(req, { allowBusinessAdmin: false, resource: 'AuthorizationService.revokePrincipalIdentity', db: deps.db }, deps);
    const db = deps.db || cds.db;
    const id = req.data && req.data.id;
    const reason = String((req.data && req.data.reason) || 'Revoked by SecurityAdmin').slice(0, 255);
    if (!id) return req.reject(400, 'id is required');
    const actorId = (caller && (caller.principalId || caller.actor)) || 'SecurityAdmin';
    const { SELECT, UPDATE } = cds.ql;
    const entity = 'saps4hana.authorization.PrincipalIdentityMap';
    const existing = await db.tx({ user: cds.User.privileged }, (tx) => tx.run(SELECT.one.from(entity).where({ id })));
    if (!existing) return { deleted: false, message: 'Identity mapping not found' };
    await db.tx({ user: cds.User.privileged }, async (tx) => {
      await tx.run(UPDATE(entity).set({ status: 'REVOKED', notes: reason }).where({ id }));
      await recordAuditEvent({
        channel: 'admin',
        eventType: 'policy_change',
        principalId: existing.sapUsername,
        actor: actorId,
        resource: 'AuthorizationService.revokePrincipalIdentity',
        operation: 'execute',
        decision: 'ALLOW',
        legacyDecision: 'ALLOW',
        matched: true,
        reason: 'PRINCIPAL_IDENTITY_REVOKED',
        details: { id, externalSubject: existing.externalSubject, sapUsername: existing.sapUsername, reason }
      }, { db: tx });
    });
    if (deps.cache) {
      deps.cache.invalidatePrincipal(existing.externalSubject);
      deps.cache.invalidatePrincipal(existing.sapUsername);
    }
    return { deleted: true, message: `Identity mapping revoked (${existing.externalSubject} -> ${existing.sapUsername})` };
  }

  async _setPolicyMode(req, data = {}, deps = {}) {
    return setPolicyMode(req, data, deps);
  }
};
