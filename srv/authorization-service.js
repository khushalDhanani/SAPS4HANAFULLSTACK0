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

    return super.init();
  }

  async _triggerSapSync(req, deps = {}) {
    const { requireAuthorizedCaller } = require('./authorization/role-rights/sodGuard');
    await requireAuthorizedCaller(req, { allowBusinessAdmin: false, resource: 'AuthorizationService.triggerSapSync', db: deps.db }, deps);
    const mode = req.data && req.data.mode ? String(req.data.mode) : 'auto';
    return runSyncCycle({
      db: deps.db,
      cache: deps.cache,
      mode,
      respectBackoff: false
    });
  }

  async _setPolicyMode(req, data = {}, deps = {}) {
    return setPolicyMode(req, data, deps);
  }
};
