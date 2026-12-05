'use strict';

const cds = require('@sap/cds');
const { getSharedAuthorizationCache } = require('./auth/authorization/authorizationCache');
const { recordAuditEvent } = require('./authorization/audit/authorizationAudit');
const { ensureAuthorizationSqliteSchema } = require('./authorization/sqliteSchemaBootstrap');
const {
  rejectRequest,
  actorOf,
  requireText,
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

const NS = 'saps4hana.authorization';
const VALID_POLICY_MODES = new Set(['legacy', 'shadow', 'enforce']);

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

    return super.init();
  }

  async _setPolicyMode(req, data = {}, deps = {}) {
    const db = deps.db || cds.db;
    const { SELECT, INSERT, UPDATE } = cds.ql;
    const code = requireText(req, data.code, 'code');
    const mode = requireText(req, data.mode, 'mode').toLowerCase();
    if (!VALID_POLICY_MODES.has(mode)) {
      return rejectRequest(req, 400, `Unsupported policy mode '${mode}'; expected legacy, shadow, or enforce`);
    }

    const version = typeof data.version === 'string' && data.version.trim() ? data.version.trim().slice(0, 40) : '1.0.0';
    const description = typeof data.description === 'string' ? data.description.trim().slice(0, 255) : '';
    const active = typeof data.active === 'boolean' ? data.active : true;
    const who = actorOf(req);
    const updatedAt = new Date().toISOString();

    const existing = await db.run(SELECT.one.from(`${NS}.AuthorizationPolicy`).where({ code }));
    if (existing) {
      await db.run(
        UPDATE(`${NS}.AuthorizationPolicy`)
          .set({ mode, version, description, active, updatedAt, updatedBy: who.actor })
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
          updatedBy: who.actor
        })
      );
    }

    if (deps.cache) deps.cache.bumpVersion();
    await (deps.audit || recordAuditEvent)(
      {
        channel: 'admin',
        eventType: 'policy_change',
        principalId: who.principalId,
        actor: who.actor,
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
};
