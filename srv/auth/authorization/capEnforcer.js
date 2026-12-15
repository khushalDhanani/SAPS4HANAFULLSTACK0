'use strict';

/**
 * Active database-backed CAP authorization enforcer (Choice 1 transitional strategy).
 *
 * Enforces database RoleRight, RightResource, and Right grants (plus populated RoleScope and
 * UserScope entries) BEFORE CAP service/action handlers and streaming Express handlers run.
 *
 * Security invariants:
 *   1. Always runs `AuthorizationEngine` in `enforce` mode — never defaults to shadow mode.
 *   2. Resolves caller identity and CAP roles strictly from verified server-side identity
 *      (`srv/auth/authorization/roleMapping.js`) and verifies mapped roles against active DB Role rows.
 *   3. Explicitly maps audited read-only/service-wide actions via allowlists; every unmapped or
 *      write action/entity mutation requires an explicit `(service.member, 'execute')` DB grant.
 *   4. Fails closed on missing right/resource mappings, unauthenticated users (401), untrusted
 *      identities (403), missing DB grants (403), or DB/catalogue lookup failures (403).
 */

const path = require('path');
const cds = require('@sap/cds');
const LOG = require('../../common/logger')('auth');
const loginPerfDiagnostics = require('../../common/loginPerfDiagnostics');
const { ensureAuthorizationSqliteSchema } = require('../../authorization/sqliteSchemaBootstrap');
const { ensureAuthorizationCatalogueSeeded } = require('../../authorization/catalogueSeed');
const {
  seedConfiguredLocalUserRoles,
  readEffectiveUserRoles,
  readSapUserDirectoryEntry,
  isSapUserLifecycleBlocked
} = require('../../authorization/userRoleSync');
const {
  getSharedAuthorizationCache,
  SHARED_VERSION_POLICY_CODE
} = require('./authorizationCache');
const {
  AuthorizationEngine,
  ENGINE_MODES,
  EVALUATION_STATUS,
  buildDecisionContract
} = require('./authorizationEngine');
const { isAssignmentEffective } = require('./policyValidator');
const { resolveIdentityContext } = require('./identityResolver');
const { resolveDbScope } = require('./scopeResolver');
const { withImpliedRoles } = require('../permissions');
const { runtimeMode } = require('../../common/runtimeMode');
const { setDbScope, clearDbScope } = require('../dbScopeContext');
const { mapCapRolesToDbRoles, verifyAuthenticatedPrincipal, PRINCIPAL_TRUST_STATUS } = require('./roleMapping');
const sapSessionStore = require('../sapSessionStore');

const NS = 'saps4hana.authorization';
const ROOT_DIR = path.resolve(__dirname, '../../..');

const EXEMPT_SERVICES = new Set(['AuthService']);
// Only these configured CAP remote proxies bypass app-side DB rights. New remote
// services must be reviewed and added deliberately; a naming suffix is not proof.
const EXTERNAL_PROXY_SERVICES = new Set([
  'C_PURCHASEORDER_FS_SRV',
  'MM_PUR_PO_MAINT_V2_SRV',
  'SD_F2370_INQY_WL_SRV',
  'SD_F2369_INQY_FS_SRV',
  'SD_F1873_SO_WL_SRV'
]);

/**
 * Baseline transitional role source ('mapped'). Effective runtime role source:
 *   - explicit APP_USER_ROLE_SOURCE ('mapped'|'hybrid'|'database'); self-hosted production starts only with 'database' (productionGuard.js);
 *   - self-hosted production default when unset: 'database'; BTP: 'mapped';
 *   - test/Jest default when unset: 'mapped';
 *   - local/self-hosted development default when unset: 'database' (UserRole authoritative).
 */
const ROLE_SOURCE = 'mapped';

/** @returns {'mapped'|'hybrid'|'database'} */
function effectiveRoleSource(env = process.env) {
  const override = String(env.APP_USER_ROLE_SOURCE || '').trim().toLowerCase();
  if (override === 'mapped' || override === 'hybrid' || override === 'database') {
    return override;
  }
  // Self-hosted production: the app database is the authority (ADR-0007); BTP keeps XSUAA-mapped roles until M4.
  if (runtimeMode(env) === 'selfhosted') return 'database';
  if (env.NODE_ENV === 'production') return 'mapped';
  if (env.NODE_ENV === 'test' || env.JEST_WORKER_ID) return 'mapped';
  if (env.NODE_ENV === 'development') return 'database';
  return ROLE_SOURCE;
}

/** @returns {boolean} whether database UserRole assignments currently change what a user can access */
function userRoleAssignmentsEnforced(env = process.env) {
  const source = effectiveRoleSource(env);
  return source === 'database' || source === 'hybrid';
}

function _withImpliedRoles(roles) {
  return withImpliedRoles(roles).sort();
}

/**
 * Audited read-only CAP actions that take POST to keep query arguments out of URLs/logs,
 * governed by their parent service's `read` right in DB (`RightResource.csv`).
 * Every other CAP action requires an explicit `${Service}.${action}` (`execute`) grant.
 */
const READ_ONLY_ACTION_RESOURCES = Object.freeze({
  'AIService.askAI': Object.freeze({ resource: 'AIService', operation: 'read' }),
  'AIService.chat': Object.freeze({ resource: 'AIService', operation: 'read' }),
  'HandlingUnitService.labels': Object.freeze({ resource: 'HandlingUnitService', operation: 'read' }),
  'QuarantineLabelService.listDocuments': Object.freeze({ resource: 'QuarantineLabelService', operation: 'read' }),
  'QuarantineLabelService.labelRows': Object.freeze({ resource: 'QuarantineLabelService', operation: 'read' }),
  'MibLabelService.readMibStickerData': Object.freeze({ resource: 'MibLabelService', operation: 'read' }),
  'MibLabelService.listTransferOrders': Object.freeze({ resource: 'MibLabelService', operation: 'read' })
});

const SERVICE_ORG_DIMENSIONS = Object.freeze({
  PurchaseOrderService: Object.freeze(['PLANT', 'COMPANY_CODE', 'PURCH_ORG', 'PURCH_GROUP']),
  SalesInquiryService: Object.freeze(['PLANT', 'COMPANY_CODE', 'SALES_ORG', 'DIST_CHANNEL', 'DIVISION', 'SHIPPING_POINT']),
  SalesOrderService: Object.freeze(['PLANT', 'COMPANY_CODE', 'SALES_ORG', 'DIST_CHANNEL', 'DIVISION', 'SHIPPING_POINT']),
  CustomerInvoiceService: Object.freeze(['PLANT', 'COMPANY_CODE', 'SALES_ORG', 'DIST_CHANNEL', 'DIVISION']),
  CustomerReturnService: Object.freeze(['PLANT', 'COMPANY_CODE', 'SALES_ORG', 'DIST_CHANNEL', 'DIVISION', 'SHIPPING_POINT']),
  OutboundDeliveryService: Object.freeze(['PLANT', 'SHIPPING_POINT', 'SALES_ORG']),
  HandlingUnitService: Object.freeze(['PLANT', 'WAREHOUSE']),
  PackingInstructionService: Object.freeze(['PLANT', 'WAREHOUSE']),
  QuarantineLabelService: Object.freeze(['PLANT']),
  MibLabelService: Object.freeze(['WAREHOUSE']),
  MaintenanceOrderService: Object.freeze(['PLANT', 'MAINT_PLANT', 'WORK_PLANT']),
  MaintenanceNotificationService: Object.freeze(['PLANT', 'MAINT_PLANT', 'WORK_PLANT', 'PM_NOTIF_TYPE']),
  MaintenanceService: Object.freeze(['PLANT', 'MAINT_PLANT', 'WORK_PLANT', 'PM_NOTIF_TYPE'])
});

const LOCATION_DIMENSIONS = Object.freeze(['PLANT', 'MAINT_PLANT', 'WORK_PLANT', 'WAREHOUSE']);

/** True when the service shows plant or warehouse data and none of `populated` limits it there (EGM finding H6). */
function _lacksLocationScope(serviceName, populated) {
  const dims = (SERVICE_ORG_DIMENSIONS[serviceName] || []).filter((dim) => LOCATION_DIMENSIONS.includes(dim));
  // A plant also limits warehouse labels: scope.js derives the warehouses from it.
  if (dims.includes('WAREHOUSE')) dims.push('PLANT');
  return dims.length > 0 && !dims.some((dim) => populated.has(dim));
}

const PLANT_SCOPED_SERVICES = new Set([
  'PurchaseOrderService',
  'SalesInquiryService',
  'SalesOrderService',
  'CustomerInvoiceService',
  'CustomerReturnService',
  'OutboundDeliveryService',
  'HandlingUnitService',
  'PackingInstructionService',
  'QuarantineLabelService',
  'MaintenanceOrderService',
  'MaintenanceNotificationService',
  'MaintenanceService'
]);

const WAREHOUSE_SCOPED_SERVICES = new Set([
  'HandlingUnitService',
  'PackingInstructionService',
  'MibLabelService'
]);

const DIMENSION_FIELD_NAMES = Object.freeze({
  PLANT: new Set(['plant', 'werk', 'werks', 'productionplant', 'maintenanceplant', 'planningplant']),
  WAREHOUSE: new Set(['warehouse', 'warehousenumber', 'lgnum']),
  COMPANY_CODE: new Set(['companycode', 'bukrs']),
  PURCH_ORG: new Set(['purchasingorganization', 'purchorg', 'ekorg']),
  PURCH_GROUP: new Set(['purchasinggroup', 'purchgroup', 'ekgrp']),
  SALES_ORG: new Set(['salesorganization', 'salesorg', 'vkorg']),
  DIST_CHANNEL: new Set(['distributionchannel', 'distchannel', 'vtweg']),
  DIVISION: new Set(['division', 'organizationdivision', 'spart']),
  SHIPPING_POINT: new Set(['shippingpoint', 'vstel']),
  MAINT_PLANT: new Set(['maintenanceplant', 'swerk']),
  WORK_PLANT: new Set(['planningplant', 'maintenanceplanningplant', 'iwerk']),
  PM_NOTIF_TYPE: new Set(['notificationtype', 'qmart'])
});

const SERVICE_DIMENSION_FIELD_OVERRIDES = Object.freeze({
  MaintenanceOrderService: Object.freeze({
    WORK_PLANT: new Set(['plant', 'planningplant', 'maintenanceplanningplant', 'iwerk'])
  }),
  MaintenanceNotificationService: Object.freeze({
    WORK_PLANT: new Set(['plant', 'planningplant', 'maintenanceplanningplant', 'iwerk'])
  }),
  MaintenanceService: Object.freeze({
    WORK_PLANT: new Set(['plant', 'planningplant', 'maintenanceplanningplant', 'iwerk'])
  })
});

function _dimensionFieldSet(serviceName, dim) {
  const override = SERVICE_DIMENSION_FIELD_OVERRIDES[serviceName];
  if (override && override[dim]) return override[dim];
  return DIMENSION_FIELD_NAMES[dim];
}

const READ_ENTITY_EVENTS = new Set(['READ']);

const bootstrapPromisesByDb = new WeakMap();
const seedPromisesByDb = new WeakMap();
const localUserSeedPromisesByDb = new WeakMap();
let fallbackAuthDefsPromise = null;

function _shortName(name) {
  return String(name || '').split('.').pop().trim();
}

function _serviceOperations(srv) {
  if (!srv) return {};
  if (typeof srv.operations === 'function') return srv.operations() || {};
  return srv.operations || srv.actions || {};
}

async function _loadFallbackAuthDefinitions() {
  if (!fallbackAuthDefsPromise) {
    fallbackAuthDefsPromise = cds
      .load([
        path.join(ROOT_DIR, 'db/auth/authorization-schema.cds'),
        path.join(ROOT_DIR, 'srv/authorization-service.cds')
      ])
      .then((csn) => cds.linked(csn).definitions)
      .catch((err) => {
        fallbackAuthDefsPromise = null;
        throw err;
      });
  }
  return fallbackAuthDefsPromise;
}

async function _resolveAuthEntity(db, shortEntityName) {
  const fullName = `${NS}.${shortEntityName}`;
  const modelDefs = (db && db.model && db.model.definitions) || (cds.model && cds.model.definitions);
  if (modelDefs && modelDefs[fullName]) {
    return modelDefs[fullName];
  }
  const fallbackDefs = await _loadFallbackAuthDefinitions();
  if (!fallbackDefs || !fallbackDefs[fullName]) {
    throw new Error(`Authorization entity definition missing: ${fullName}`);
  }
  return fallbackDefs[fullName];
}

async function _ensureSqliteBootstrap(db) {
  if (!db || db.kind !== 'sqlite') return;
  let promise = bootstrapPromisesByDb.get(db);
  if (!promise) {
    promise = _runDetachedRead(db, (runner) =>
      ensureAuthorizationSqliteSchema({
        db: { kind: db.kind, model: db.model, run: (...args) => runner.run(...args) },
        rootDir: ROOT_DIR
      })
    ).catch((err) => {
      bootstrapPromisesByDb.delete(db);
      throw err;
    });
    bootstrapPromisesByDb.set(db, promise);
  }
  await promise;
}

function _addScopeValues(set, raw) {
  if (raw === undefined || raw === null) return;
  if (Array.isArray(raw)) {
    for (const item of raw) _addScopeValues(set, item);
    return;
  }
  if (typeof raw === 'object' && raw.val !== undefined) {
    _addScopeValues(set, raw.val);
    return;
  }
  if (typeof raw === 'string' || typeof raw === 'number') {
    const normalized = String(raw).trim().toUpperCase();
    if (normalized) set.add(normalized);
  }
}

function _extractFromWhere(where, targetFieldSet, outValues, depth = 0) {
  if (!Array.isArray(where) || depth > 8) return;
  for (let i = 0; i < where.length; i += 1) {
    const token = where[i];
    if (!token || typeof token !== 'object') continue;
    if (Array.isArray(token.xpr)) {
      _extractFromWhere(token.xpr, targetFieldSet, outValues, depth + 1);
      continue;
    }
    if (Array.isArray(token.ref) && token.ref.length > 0) {
      const refName = String(token.ref[token.ref.length - 1] || '').trim().toLowerCase();
      if (!targetFieldSet.has(refName)) continue;
      const op = String(where[i + 1] || '').trim().toLowerCase();
      const rhs = where[i + 2];
      if ((op === '=' || op === 'eq') && rhs) {
        _addScopeValues(outValues, rhs);
      } else if (op === 'in' && rhs && Array.isArray(rhs.list)) {
        _addScopeValues(outValues, rhs.list);
      }
    }
  }
}

function _extractDataFieldValues(obj, targetFieldSet, outValues, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 4) return;
  if (Array.isArray(obj)) {
    for (const entry of obj) _extractDataFieldValues(entry, targetFieldSet, outValues, depth + 1);
    return;
  }
  for (const [key, value] of Object.entries(obj)) {
    if (targetFieldSet.has(key.trim().toLowerCase())) {
      _addScopeValues(outValues, value);
    } else if (value && typeof value === 'object') {
      _extractDataFieldValues(value, targetFieldSet, outValues, depth + 1);
    }
  }
}

/**
 * Extracts requested PLANT / WAREHOUSE values from payload and query predicates for scoped services.
 * Only dimensions with populated database scopes are added to `scopeRequests`.
 *
 * @param {string} serviceName
 * @param {object} req
 * @param {Set<string>} populatedDimensions
 * @returns {Array<{ dimension: string, value: string }>}
 */
function extractScopeRequests(serviceName, req, populatedDimensions) {
  if (!populatedDimensions || populatedDimensions.size === 0) return [];
  const rawShort = _shortName(serviceName);
  const dotIdx = String(serviceName || '').lastIndexOf('.');
  const candidate = dotIdx > 0 ? String(serviceName).slice(0, dotIdx).split('.').pop() : rawShort;
  const shortService = SERVICE_ORG_DIMENSIONS[rawShort]
    ? rawShort
    : (SERVICE_ORG_DIMENSIONS[candidate] ? candidate : '');
  if (!shortService) return [];
  const allowedServiceDims = SERVICE_ORG_DIMENSIONS[shortService];
  const requests = [];

  for (const dim of allowedServiceDims) {
    if (!populatedDimensions.has(dim)) continue;
    const fieldSet = _dimensionFieldSet(shortService, dim);
    if (!fieldSet) continue;
    const vals = new Set();
    _extractDataFieldValues(req && req.data, fieldSet, vals);
    _extractFromWhere(req && req.query && req.query.SELECT && req.query.SELECT.where, fieldSet, vals);
    for (const value of vals) {
      requests.push({ dimension: dim, value });
    }
  }

  return requests;
}

/**
 * Maps a CAP request event/target onto a database `(resource, operation)` pair cleanly and fail-closed.
 *
 * @param {object} srv
 * @param {object} req
 * @returns {{ exempt: boolean, reason?: string, serviceName: string, resource?: string, operation?: string }}
 */
function resolveCapOperation(srv, req) {
  const serviceName = _shortName((srv && srv.name) || (req && req.target && req.target._service && req.target._service.name));
  if (!serviceName) {
    return { exempt: false, serviceName: '', resource: 'unknown.unknown', operation: 'execute' };
  }
  if (EXEMPT_SERVICES.has(serviceName)) {
    return { exempt: true, reason: 'EXEMPT_SERVICE', serviceName };
  }
  if (EXTERNAL_PROXY_SERVICES.has(serviceName)) {
    return { exempt: true, reason: 'EXTERNAL_PROXY_SERVICE', serviceName };
  }

  const event = String((req && req.event) || '').trim();
  if (event === '$metadata' || event === 'METADATA') {
    return { exempt: true, reason: 'METADATA', serviceName };
  }

  const ops = _serviceOperations(srv);
  const boundOp = req && req.target && req.target.actions && req.target.actions[event];
  const unboundOp = ops && ops[event];
  const opDef = boundOp || unboundOp;

  if (opDef && opDef.kind === 'action') {
    const fullResource = `${serviceName}.${event}`;
    const mapped = READ_ONLY_ACTION_RESOURCES[fullResource];
    if (mapped) {
      return { exempt: false, serviceName, resource: mapped.resource, operation: mapped.operation };
    }
    return { exempt: false, serviceName, resource: fullResource, operation: 'execute' };
  }

  if (opDef && opDef.kind === 'function') {
    return { exempt: false, serviceName, resource: serviceName, operation: 'read' };
  }

  if (READ_ENTITY_EVENTS.has(event) && req && req.target) {
    return { exempt: false, serviceName, resource: serviceName, operation: 'read' };
  }

  if (event && event !== 'READ') {
    const targetSuffix = _shortName(req && req.target && req.target.name) || event;
    return { exempt: false, serviceName, resource: `${serviceName}.${targetSuffix}`, operation: 'execute' };
  }

  return { exempt: false, serviceName, resource: `${serviceName}.unknown`, operation: 'execute' };
}

/**
 * Seeds the authorization catalogue once per database when it is completely empty (any DB kind, incl. HANA);
 * see srv/authorization/catalogueSeed.js. A failure is not cached, so the next request retries (and fails closed).
 */
async function _ensureCatalogueSeed(db) {
  if (!db) return;
  let promise = seedPromisesByDb.get(db);
  if (!promise) {
    promise = ensureAuthorizationCatalogueSeeded({ db }).catch((err) => {
      seedPromisesByDb.delete(db);
      throw err;
    });
    seedPromisesByDb.set(db, promise);
  }
  await promise;
}

async function _ensureLocalUsersSeeded(db) {
  if (!db) return;
  let promise = localUserSeedPromisesByDb.get(db);
  if (!promise) {
    promise = seedConfiguredLocalUserRoles({ db }).catch((err) => {
      localUserSeedPromisesByDb.delete(db);
      throw err;
    });
    localUserSeedPromisesByDb.set(db, promise);
  }
  await promise;
}

/**
 * Prepares the authorization database at server start (SQLite additive schema, one-time catalogue seed, and
 * initial local configured UserRole seed when DB roles are enforced). Memoized; on failure the next request retries.
 */
async function prepareAuthorizationDatabase(db = cds.db) {
  await _ensureSqliteBootstrap(db);
  await _ensureCatalogueSeed(db);
  if (userRoleAssignmentsEnforced()) {
    await _ensureLocalUsersSeeded(db);
  }
}

function _hasCqnModelEntity(db, shortEntityName) {
  const fullName = `${NS}.${shortEntityName}`;
  const modelDefs = (db && db.model && db.model.definitions) || (cds.model && cds.model.definitions);
  return Boolean(modelDefs && modelDefs[fullName]);
}

function _runDetachedRead(db, fn) {
  if (db && typeof db.tx === 'function') {
    // Run authorization catalog reads in a short-lived detached transaction so CAP/SQLite
    // does not hold an outer connection across downstream handlers (e.g. LockNotifier inTx).
    return db.tx({ user: cds.User.privileged }, fn);
  }
  return fn(db);
}

function _buildDbReaders(db, cache) {
  const { SELECT } = cds.ql;
  const useSqliteFallback = (shortEntityName) => db.kind === 'sqlite' && !_hasCqnModelEntity(db, shortEntityName);

  return {
    readActiveDbRoles: async () => {
      if (useSqliteFallback('Role')) {
        const rows = await _runDetachedRead(db, (runner) => runner.run('SELECT code FROM saps4hana_authorization_Role'));
        return (rows || []).map((r) => r.code).filter(Boolean);
      }
      const entity = await _resolveAuthEntity(db, 'Role');
      const rows = await _runDetachedRead(db, (runner) => runner.run(SELECT.from(entity).columns('code')));
      return (rows || []).map((r) => r.code).filter(Boolean);
    },
    readSharedAuthorizationVersion: async () => {
      const entity = await _resolveAuthEntity(db, 'AuthorizationPolicy');
      const row = await _runDetachedRead(db, (runner) =>
        runner.run(SELECT.one.from(entity).columns('version').where({ code: SHARED_VERSION_POLICY_CODE }))
      );
      return row && row.version ? String(row.version) : null;
    },
    readMatchingGrants: async (roles, resource, operation) => {
      const roleList = [...new Set((roles || []).map((r) => String(r || '').trim()).filter(Boolean))].sort();
      if (roleList.length === 0 || !resource) return [];
      const cacheKey = `${operation}:${resource}:${roleList.join(',')}`;
      return cache.getOrSet('right-grants', '__catalog__', cacheKey, async () => {
        if (useSqliteFallback('RoleRight') || useSqliteFallback('RightResource')) {
          const placeholders = roleList.map(() => '?').join(', ');
          const rows = await _runDetachedRead(db, (runner) =>
            runner.run(
              `SELECT rr.role_code AS roleCode, rr.right_code AS rightCode, rres.resource_code AS resourceCode ` +
              `FROM saps4hana_authorization_RoleRight rr ` +
              `JOIN saps4hana_authorization_RightResource rres ON rres.right_code = rr.right_code ` +
              `JOIN saps4hana_authorization_Right r ON r.code = rr.right_code ` +
              `WHERE rr.role_code IN (${placeholders}) AND rres.resource_code = ? AND r.operation = ?`,
              [...roleList, resource, operation]
            )
          );
          return rows || [];
        }

        const [roleRightEntity, rightResourceEntity] = await Promise.all([
          _resolveAuthEntity(db, 'RoleRight'),
          _resolveAuthEntity(db, 'RightResource')
        ]);
        const { roleRights, links } = await _runDetachedRead(db, async (runner) => {
          const rrRows = await runner.run(
            SELECT.from(roleRightEntity)
              .columns('role_code as roleCode', 'right_code as rightCode')
              .where({ role_code: { in: roleList } })
          );
          if (!rrRows || rrRows.length === 0) return { roleRights: [], links: [] };

          const rightCodes = [...new Set(rrRows.map((r) => r.rightCode).filter(Boolean))];
          if (rightCodes.length === 0) return { roleRights: rrRows, links: [] };

          const linkRows = await runner.run(
            SELECT.from(rightResourceEntity)
              .columns('right_code as rightCode', 'resource_code as resourceCode', 'right.operation as operation')
              .where({
                right_code: { in: rightCodes },
                resource_code: resource,
                'right.operation': operation
              })
          );
          return { roleRights: rrRows, links: linkRows || [] };
        });
        const validRights = new Set((links || []).map((l) => l.rightCode).filter(Boolean));
        return roleRights
          .filter((rr) => validRights.has(rr.rightCode))
          .map((rr) => ({ roleCode: rr.roleCode, rightCode: rr.rightCode, resourceCode: resource }));
      });
    },
    readRoleScopes: async (roles) => {
      const roleList = [...new Set((roles || []).map((r) => String(r || '').trim()).filter(Boolean))].sort();
      if (roleList.length === 0) return [];
      const raw = await cache.getOrSet('role-scopes', '__catalog__', roleList.join(','), async () => {
        if (useSqliteFallback('RoleScope')) {
          const placeholders = roleList.map(() => '?').join(', ');
          return _runDetachedRead(db, (runner) =>
            runner.run(
              `SELECT role_code, dimension, code, source, status, validFrom, validTo, revokedBy FROM saps4hana_authorization_RoleScope WHERE role_code IN (${placeholders})`,
              roleList
            )
          );
        }
        const entity = await _resolveAuthEntity(db, 'RoleScope');
        return _runDetachedRead(db, (runner) =>
          runner.run(
            SELECT.from(entity)
              .columns('role_code', 'dimension', 'code', 'source', 'status', 'validFrom', 'validTo', 'revokedBy')
              .where({ role_code: { in: roleList } })
          )
        );
      });
      const now = new Date();
      return (raw || []).filter((r) => isAssignmentEffective(r, now));
    },
    readUserScopes: async (principalId) => {
      const cleanId = String(principalId || '').trim();
      if (!cleanId) return [];
      const upperId = cleanId.toUpperCase();
      const raw = await cache.getOrSet('user-scopes', upperId, 'all', async () => {
        if (useSqliteFallback('UserScope')) {
          return _runDetachedRead(db, (runner) =>
            runner.run(
              'SELECT role_code, dimension, code, source, status, validFrom, validTo, revokedBy FROM saps4hana_authorization_UserScope WHERE UPPER(principalId) = ?',
              [upperId]
            )
          );
        }
        const entity = await _resolveAuthEntity(db, 'UserScope');
        const rows = await _runDetachedRead(db, (runner) =>
          runner.run(
            SELECT.from(entity)
              .columns('principalId', 'role_code', 'dimension', 'code', 'source', 'status', 'validFrom', 'validTo', 'revokedBy')
              .where({ principalId: upperId === cleanId ? cleanId : { in: [cleanId, upperId] } })
          )
        );
        return rows || [];
      });
      return raw || [];
    },
    readUserRoles: async (principalId) => {
      const roles = await readEffectiveUserRoles(db, principalId, cache);
      return _withImpliedRoles(roles);
    },
    readSapUserDirectory: async (principalId) => {
      const cleanId = String(principalId || '').trim().toUpperCase();
      if (!cleanId) return null;
      return cache.getOrSet('sap-user-dir', cleanId, 'row', () => readSapUserDirectoryEntry(db, cleanId));
    },
    resolvePrincipalAlias: async (identity) => {
      const subject = identity && identity.principalId ? String(identity.principalId).trim() : '';
      if (!subject) return null;
      return cache.getOrSet('principal-alias', subject, 'canonical', async () => {
        // The local SAP-password flow creates this attribute only after SAP login.
        // It is the canonical key used by SAP user-role synchronization.
        if (identity.principalSource === 'attr.local_principal_id') {
          return { principalId: subject.toUpperCase(), denialReason: null };
        }
        if (!_hasCqnModelEntity(db, 'PrincipalIdentityMap') && db.kind !== 'sqlite') {
          throw new Error('PrincipalIdentityMap is unavailable for external identity resolution');
        }
        let rows;
        if (useSqliteFallback('PrincipalIdentityMap')) {
          rows = await _runDetachedRead(db, (runner) => runner.run(
            'SELECT id, sapUsername, status FROM saps4hana_authorization_PrincipalIdentityMap WHERE externalSubject = ?',
            [subject]
          ));
        } else {
          const entity = await _resolveAuthEntity(db, 'PrincipalIdentityMap');
          rows = await _runDetachedRead(db, (runner) =>
            runner.run(SELECT.from(entity).columns('id', 'sapUsername', 'status').where({ externalSubject: subject }))
          );
        }
        const activeRows = (rows || []).filter((row) => String(row.status || '').toUpperCase() === 'ACTIVE');
        if (activeRows.length > 1) return { principalId: null, denialReason: 'IDENTITY_AMBIGUOUS' };
        if (activeRows.length !== 1) return { principalId: null, denialReason: 'IDENTITY_NOT_MAPPED' };
        const sapUsername = String(activeRows[0].sapUsername || '').trim().toUpperCase();
        return {
          principalId: sapUsername || null,
          denialReason: sapUsername ? null : 'IDENTITY_NOT_MAPPED'
        };
      });
    }
  };
}

function _rejectCapOrExpress(req, res, statusCode, message) {
  if (req && typeof req.reject === 'function') {
    return req.reject(statusCode, message);
  }
  if (res && typeof res.status === 'function' && typeof res.json === 'function') {
    const error = statusCode === 401 ? 'Unauthorized' : 'Forbidden';
    return res.status(statusCode).json({ error });
  }
  const err = new Error(message);
  err.code = statusCode;
  err.statusCode = statusCode;
  throw err;
}

/**
 * Resolves the caller's effective app roles exactly as enforcement does (identity alias, SAP lifecycle block,
 * role source). Returns `blocked: true` when the SAP user is locked/expired/deleted (fail closed).
 */
async function _resolveCallerRoles({ req, readers, cache }) {
  const sharedVersion = await readers.readSharedAuthorizationVersion();
  cache.syncSharedVersion(sharedVersion);
  const roleSource = effectiveRoleSource();
  const activeRoles = await cache.getOrSet('db-roles', '__catalog__', 'active', async () => {
    const rows = await readers.readActiveDbRoles();
    return [...new Set(rows || [])];
  });
  const identity = resolveIdentityContext(req);
  const aliasResolution = identity.principalStatus === 'RESOLVED' && identity.principalId
    ? await readers.resolvePrincipalAlias(identity, req && req.user)
    : null;
  const effectivePrincipal = aliasResolution && aliasResolution.principalId;
  const resolvedIdentity = effectivePrincipal
    ? { ...identity, principalId: effectivePrincipal }
    : { ...identity, principalId: null, principalStatus: 'UNRESOLVED_CANONICAL_PRINCIPAL' };
  const resolved = resolvedIdentity.principalStatus === 'RESOLVED' && resolvedIdentity.principalId;
  if (roleSource === 'database' && !resolved) {
    return {
      roles: [],
      blocked: false,
      identity: resolvedIdentity,
      roleSource,
      denialReason: (aliasResolution && aliasResolution.denialReason) || 'IDENTITY_NOT_MAPPED'
    };
  }
  if (resolved) {
    const dirRow = await readers.readSapUserDirectory(resolvedIdentity.principalId);
    if (isSapUserLifecycleBlocked(dirRow)) {
      return { roles: [], blocked: true, dirRow, identity: resolvedIdentity, roleSource };
    }
  }
  let roles = [];
  if (roleSource === 'database') {
    if (resolved) roles = await readers.readUserRoles(resolvedIdentity.principalId);
  } else {
    const preMap = mapCapRolesToDbRoles(req, { activeDbRoles: activeRoles });
    if (preMap.trusted) {
      roles = _withImpliedRoles(preMap.mappedDbRoles);
      if (roleSource === 'hybrid' && resolved) {
        roles = _withImpliedRoles([...roles, ...(await readers.readUserRoles(resolvedIdentity.principalId))]);
      }
    }
  }
  return { roles: [...new Set(roles || [])], blocked: false, identity: resolvedIdentity, roleSource };
}

/**
 * Returns the subset of `resources` the caller holds a DB `read` right on (RoleRight -> Right -> RightResource),
 * using the same identity and role resolution as `authorizeCapRequest`. Fails closed: an unverifiable caller,
 * a blocked SAP user or a database error yields an empty set. Used to authorize cross-module aggregates (the
 * dashboard) per source module instead of through one module's service.
 */
async function readableResources({ req, resources = [], db = cds.db, cache = getSharedAuthorizationCache() } = {}) {
  const out = new Set();
  if (!db || typeof db.run !== 'function') return out;
  const principalCheck = verifyAuthenticatedPrincipal(req);
  if (!principalCheck.trusted) return out;
  try {
    await prepareAuthorizationDatabase(db);
    const readers = _buildDbReaders(db, cache);
    const caller = await _resolveCallerRoles({ req, readers, cache });
    if (caller.blocked || caller.roles.length === 0) return out;
    for (const resource of [...new Set(resources)]) {
      const grants = await readers.readMatchingGrants(caller.roles, resource, 'read');
      if (Array.isArray(grants) && grants.length > 0) out.add(resource);
    }
  } catch (err) {
    LOG.warn(`readableResources failed closed: ${err.message}`);
    out.clear();
  }
  return out;
}

async function _evaluateEnforcedDecision({ serviceName, req, resource, operation, db, cache }) {
  await prepareAuthorizationDatabase(db);
  const readers = _buildDbReaders(db, cache);
  const caller = await _resolveCallerRoles({ req, readers, cache });
  const { roleSource } = caller;
  const resolvedIdentity = caller.identity;
  if (caller.denialReason) {
    return {
      ...buildDecisionContract({
        allowed: false,
        principalId: null,
        resource,
        operation,
        policyVersion: cache.sharedVersion || cache.version,
        evaluationStatus: EVALUATION_STATUS.UNRESOLVED_PRINCIPAL,
        detailReason: caller.denialReason
      }),
      evaluationStatus: EVALUATION_STATUS.UNRESOLVED_PRINCIPAL,
      identity: resolvedIdentity
    };
  }
  if (caller.blocked) {
    return {
      ...buildDecisionContract({
        allowed: false,
        principalId: resolvedIdentity.principalId,
        resource,
        operation,
        policyVersion: cache.sharedVersion || cache.version,
        evaluationStatus: EVALUATION_STATUS.DENIED_RIGHT,
        detailReason: `SAP_USER_${String((caller.dirRow && caller.dirRow.directoryStatus) || 'LOCKED').toUpperCase()}`
      }),
      evaluationStatus: EVALUATION_STATUS.DENIED_RIGHT,
      identity: resolvedIdentity
    };
  }
  const scopeRoles = caller.roles;

  const engine = new AuthorizationEngine({
    mode: ENGINE_MODES.ENFORCE,
    roleSource,
    rightSource: 'database',
    scopeSource: 'database',
    resolvePrincipalId: () => resolvedIdentity.principalId,
    readActiveDbRoles: readers.readActiveDbRoles,
    readUserRoles: readers.readUserRoles,
    readMatchingGrants: readers.readMatchingGrants,
    readRoleScopes: readers.readRoleScopes,
    readUserScopes: readers.readUserScopes,
    cache
  });

  // Evaluate rights & F4 matchedRoles first without scope checks, then compute per-role F4 clamped scopes
  let rightProbe;
  let hasRight = false;
  if (scopeRoles.length > 0) {
    const matchingGrants = await readers.readMatchingGrants(scopeRoles, resource, operation);
    const matchedRoles = [...new Set((matchingGrants || []).map((g) => g.roleCode).filter(Boolean))].sort();
    hasRight = matchedRoles.length > 0;
    rightProbe = hasRight ? matchedRoles : scopeRoles;
  } else {
    rightProbe = scopeRoles;
  }

  const populatedDimensions = new Set();
  let dbScope = null;
  if (scopeRoles.length > 0) {
    const resolvedDb = await resolveDbScope({
      roles: scopeRoles,
      matchedRoles: rightProbe,
      principalId: resolvedIdentity.principalId,
      readRoleScopes: readers.readRoleScopes,
      readUserScopes: readers.readUserScopes
    });
    for (const [dim, dimInfo] of Object.entries(resolvedDb.dimensions || {})) {
      if (dimInfo && (dimInfo.explicitlyRevoked || (Array.isArray(dimInfo.codes) && dimInfo.codes.length > 0))) {
        populatedDimensions.add(dim);
      }
    }
    if (roleSource === 'database' && hasRight && !scopeRoles.includes('Admin') && _lacksLocationScope(serviceName, populatedDimensions)) {
      return {
        ...buildDecisionContract({
          allowed: false,
          principalId: resolvedIdentity.principalId,
          resource,
          operation,
          policyVersion: cache.sharedVersion || cache.version,
          evaluationStatus: EVALUATION_STATUS.DENIED_SCOPE,
          detailReason: 'MISSING_LOCATION_SCOPE'
        }),
        evaluationStatus: EVALUATION_STATUS.DENIED_SCOPE,
        missingLocationScope: true,
        identity: resolvedIdentity
      };
    }
    dbScope = _rowScopeFromResolved(rightProbe, resolvedDb);
    if (roleSource === 'mapped') dbScope = _narrowToMatchedRoleScope(dbScope, rightProbe, req && req.user);
  }

  const scopeRequests = extractScopeRequests(serviceName || resource, req, populatedDimensions);
  const evaluation = await engine.evaluate({
    req,
    resource,
    operation,
    scopeRequests
  });
  return evaluation && evaluation.allowed ? { ...evaluation, dbScope } : evaluation;
}

/**
 * Computes clamped DB row filter from `resolveDbScope` output (never returning null when `explicitlyRevoked` is true).
 */
function _rowScopeFromResolved(effectiveRoles, resolvedDb) {
  if (Array.isArray(effectiveRoles) && effectiveRoles.includes('Admin')) return null;
  if (!resolvedDb || !resolvedDb.dimensions) return null;
  const dims = resolvedDb.dimensions;
  const limitDim = (dim) => {
    const info = dims[dim];
    if (!info) return null;
    if (info.explicitlyRevoked) return [];
    if (info.unrestricted) return null;
    return Array.isArray(info.codes) ? info.codes : null;
  };
  return {
    plants: limitDim('PLANT'),
    warehouses: limitDim('WAREHOUSE'),
    dimensions: dims
  };
}

/**
 * Mapped mode: limits the row scope to the plant / warehouse scope the matched roles (those granting this resource)
 * hold on their own, from the per-role scope fixed at sign-in (user attr RoleScope, srv/auth/sapRoleMapper.js).
 * The session's Plant / WarehouseNumber attributes are the union over all of a user's roles, so without this a wide
 * scope held through one role (e.g. SalesManager '*') would widen what another role (WarehouseClerk 1120) shows.
 * A matched role without a recorded scope adds nothing (fail closed). Only narrows; no RoleScope attr -> unchanged.
 */
function _narrowToMatchedRoleScope(dbScope, matchedRoles, user) {
  const byRole = user && user.attr && user.attr.RoleScope;
  if (!byRole || typeof byRole !== 'object' || Array.isArray(byRole)) return dbScope;
  if (!Array.isArray(matchedRoles) || matchedRoles.includes('Admin')) return dbScope;
  const bound = (key) => {
    const codes = new Set();
    for (const role of matchedRoles) {
      const own = Object.prototype.hasOwnProperty.call(byRole, role) ? byRole[role] : null;
      for (const code of (own && Array.isArray(own[key]) ? own[key] : [])) {
        const clean = String(code || '').trim().toUpperCase();
        if (clean) codes.add(clean);
      }
    }
    return codes.has('*') ? null : [...codes].sort();
  };
  const intersect = (current, limit) => {
    if (limit === null) return current;
    if (current === null || current === undefined) return limit;
    return current.filter((code) => limit.includes(String(code).trim().toUpperCase()));
  };
  const base = dbScope || { plants: null, warehouses: null };
  return {
    ...base,
    plants: intersect(base.plants, bound('plants')),
    warehouses: intersect(base.warehouses, bound('warehouses'))
  };
}

function _rowScope(mappedDbRoles, rows) {
  if (mappedDbRoles.includes('Admin')) return null;
  const codes = { PLANT: new Set(), WAREHOUSE: new Set() };
  for (const row of rows) {
    const dim = String((row && row.dimension) || '').trim().toUpperCase();
    const code = String((row && row.code) || '').trim().toUpperCase();
    if (codes[dim] && code) codes[dim].add(code);
  }
  const limit = (set) => (set.size === 0 || set.has('*') ? null : [...set].sort());
  return { plants: limit(codes.PLANT), warehouses: limit(codes.WAREHOUSE) };
}

/**
 * Actively enforces DB RoleRight/RightResource and populated DB RoleScope/UserScope on a CAP
 * service/action request BEFORE any service handler runs.
 */
async function authorizeCapRequest({ srv, req, db = cds.db, cache = getSharedAuthorizationCache() } = {}) {
  const target = resolveCapOperation(srv, req);
  if (target.exempt) return { allowed: true, exempt: true, reason: target.reason };
  clearDbScope(req && req.user);

  const principalCheck = verifyAuthenticatedPrincipal(req);
  if (principalCheck.status === PRINCIPAL_TRUST_STATUS.UNAUTHENTICATED) {
    return _rejectCapOrExpress(req, null, 401, 'Unauthorized');
  }
  if (!principalCheck.trusted) {
    LOG.warn(
      `capEnforcer denied ${target.resource} (${target.operation}): untrusted principal reason=${principalCheck.reason}`
    );
    return _rejectCapOrExpress(req, null, 403, 'Forbidden');
  }

  if (!db || typeof db.run !== 'function') {
    LOG.warn(`capEnforcer denied ${target.resource} (${target.operation}): authorization database unavailable`);
    return _rejectCapOrExpress(req, null, 403, 'Forbidden');
  }

  let evaluation;
  try {
    evaluation = await _evaluateEnforcedDecision({
      serviceName: target.serviceName,
      req,
      resource: target.resource,
      operation: target.operation,
      db,
      cache
    });
  } catch (err) {
    LOG.warn(`capEnforcer failed closed for ${target.resource} (${target.operation}): ${err.message}`);
    return _rejectCapOrExpress(req, null, 403, 'Forbidden');
  }

  if (!evaluation.allowed) {
    if (evaluation.evaluationStatus === EVALUATION_STATUS.UNAUTHENTICATED) {
      return _rejectCapOrExpress(req, null, 401, 'Unauthorized');
    }
    let message = evaluation.evaluationStatus === EVALUATION_STATUS.DENIED_SCOPE ? 'Access denied by authorization scope' : 'Forbidden';
    if (evaluation.missingLocationScope) message = 'Your role has no plant or warehouse assigned for this app. Ask an administrator to add it.';
    LOG.warn(
      `capEnforcer denied ${target.resource} (${target.operation}) for user=${evaluation.identity?.runtimeIdentity || 'unknown'} ` +
      `status=${evaluation.evaluationStatus} reason=${evaluation.reason}`
    );
    return _rejectCapOrExpress(req, null, 403, message);
  }

  setDbScope(req.user, evaluation.dbScope);
  return evaluation;
}

function _rowMatchesAllowed(row, allowedByDim, serviceName = '', { denyMissing = false } = {}) {
  if (!row || typeof row !== 'object') return !denyMissing;
  for (const [dim, allowedList] of Object.entries(allowedByDim)) {
    if (!Array.isArray(allowedList)) continue;
    const fieldSet = _dimensionFieldSet(serviceName, dim);
    if (!fieldSet) continue;
    const foundValues = new Set();
    _extractDataFieldValues(row, fieldSet, foundValues, 0);
    if (foundValues.size === 0) {
      if (denyMissing) return false;
      continue;
    }
    for (const v of foundValues) {
      const ok = allowedList.some((pat) => {
        if (pat === '*') return true;
        if (pat.includes('..')) {
          const [low, high] = pat.split('..');
          return v >= low && v <= high;
        }
        if (pat.includes('*')) {
          const esc = pat.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
          return new RegExp(`^${esc}$`).test(v);
        }
        return v === pat;
      });
      if (!ok) return false;
    }
  }
  return true;
}

/** The element definitions of a CDS type/element, following a named type; null when unknown. */
function _elementsOf(def) {
  if (!def) return null;
  if (def.elements) return def.elements;
  const named = def.type && cds.model && cds.model.definitions && cds.model.definitions[def.type];
  return (named && named.elements) || null;
}

/** The elements a read result declares: the READ target, or the return type of the function / read-only action. */
function _resultElements(srv, req) {
  const event = String((req && req.event) || '');
  if (event === 'READ') return _elementsOf(req && req.target);
  const op = (req && req.target && req.target.actions && req.target.actions[event]) || _serviceOperations(srv)[event];
  const returns = op && op.returns;
  return returns ? _elementsOf(returns.items || returns) : null;
}

/** Lower-case element names; null (unknown) keeps every dimension, so an unknown shape fails closed. */
function _declaredNames(elements) {
  return elements ? new Set(Object.keys(elements).map((k) => k.toLowerCase())) : null;
}

/** The scoped dimensions this result shape declares a field for (all of them when the shape is unknown). */
function _declaredDimensions(allowedByDim, declared, serviceName) {
  if (!declared) return allowedByDim;
  const out = {};
  for (const [dim, list] of Object.entries(allowedByDim)) {
    const fieldSet = _dimensionFieldSet(serviceName, dim);
    if (fieldSet && [...fieldSet].some((f) => declared.has(f))) out[dim] = list;
  }
  return out;
}

/** The user's DB-recorded org scope per dimension of this service; null when no dimension is limited. */
function _scopedByDim(user, serviceName) {
  const dims = SERVICE_ORG_DIMENSIONS[serviceName];
  if (!dims || dims.length === 0) return null;
  const { getDbScope, getDbDimensionScope } = require('../dbScopeContext');
  const baseDb = getDbScope(user);
  const scopedByDim = {};
  for (const dim of dims) {
    let list = getDbDimensionScope(user, dim);
    if (list === null && dim === 'PLANT' && baseDb && Array.isArray(baseDb.plants)) list = baseDb.plants;
    if (list === null && dim === 'WAREHOUSE' && baseDb && Array.isArray(baseDb.warehouses)) list = baseDb.warehouses;
    if (Array.isArray(list)) scopedByDim[dim] = list;
  }
  return Object.keys(scopedByDim).length ? scopedByDim : null;
}

/**
 * For a write action that names its target by key only (e.g. a billing document number), the payload carries no org
 * value for extractScopeRequests to check. The handler reads the target from SAP first and asks here: every scoped
 * dimension the row has a field for must hold an in-scope value; a present but empty field fails closed.
 */
function rowInWriteScope({ srv, req, row } = {}) {
  const user = req && req.user;
  if (!user || (typeof user.is === 'function' && user.is('Admin'))) return true;
  const serviceName = _shortName(srv && srv.name);
  const scopedByDim = _scopedByDim(user, serviceName);
  if (!scopedByDim) return true;
  const allowedByDim = _declaredDimensions(scopedByDim, _declaredNames(row && typeof row === 'object' ? row : null), serviceName);
  return _rowMatchesAllowed(row, allowedByDim, serviceName, { denyMissing: true });
}

/**
 * Post-handler result scope filter enforcing DB-derived org bounds across MM/SD/LE/WM/PM read responses.
 * Runs on reads only (resolveCapOperation 'read'): a write action's result is never refused after SAP saved it; its
 * scope is checked before the call (extractScopeRequests). A dimension applies only where the result's CDS type
 * declares a field for it. List rows: in 'enforce' a row without a value for an applied dimension is dropped.
 * A single object is refused only when it carries an out-of-scope value.
 */
function filterCapResultByScope({ srv, req, result, mode = process.env.CAP_SCOPE_ROW_MODE || 'enforce' } = {}) {
  if (result === null || result === undefined || typeof result !== 'object') return result;
  const user = req && req.user;
  if (!user || (typeof user.is === 'function' && user.is('Admin'))) return result;
  const operation = resolveCapOperation(srv, req);
  if (operation.exempt || operation.operation !== 'read') return result;

  const serviceName = _shortName((srv && srv.name) || (req && req.target && req.target._service && req.target._service.name));
  const scopedByDim = _scopedByDim(user, serviceName);
  if (!scopedByDim) return result;

  const elements = _resultElements(srv, req);
  const enforceMissing = String(mode || 'shadow').trim().toLowerCase() === 'enforce';
  const filterRows = (rows, rowElements) => {
    const allowedByDim = _declaredDimensions(scopedByDim, _declaredNames(rowElements), serviceName);
    if (Object.keys(allowedByDim).length === 0) return rows;
    let wouldDenyMissing = 0;
    const filtered = rows.filter((row) => {
      const currentMatch = _rowMatchesAllowed(row, allowedByDim, serviceName);
      const scopedMatch = _rowMatchesAllowed(row, allowedByDim, serviceName, { denyMissing: true });
      if (currentMatch && !scopedMatch) wouldDenyMissing += 1;
      return enforceMissing ? scopedMatch : currentMatch;
    });
    if (!enforceMissing && wouldDenyMissing > 0) {
      LOG.info(`CAP row-scope shadow service=${serviceName} dimensions=${Object.keys(allowedByDim).join(',')} wouldDenyMissingScope=${wouldDenyMissing} rows=${rows.length}`);
    }
    return filtered;
  };

  if (Array.isArray(result)) {
    if (result.length === 1 && result[0] && Object.keys(result[0]).join() === '$count') {
      const countDims = _declaredDimensions(scopedByDim, _declaredNames(elements), serviceName);
      if (Object.keys(countDims).length > 0) {
        return _rejectCapOrExpress(req, null, 403, 'Count query is not allowed on scope-restricted entities without an SAP-side filter');
      }
      return result;
    }
    const filtered = filterRows(result, elements);
    // OData $count rides on the array; keep it, less the rows dropped here.
    if (typeof result.$count === 'number') filtered.$count = Math.max(0, result.$count - (result.length - filtered.length));
    return filtered;
  }
  for (const listKey of ['items', 'Items', 'Documents', 'TransferOrders', 'value']) {
    if (Array.isArray(result[listKey])) {
      const listElement = elements ? elements[listKey] : null;
      const rowElements = listElement ? _elementsOf(listElement.items || listElement) : null;
      const filtered = filterRows(result[listKey], rowElements);
      const dropped = result[listKey].length - filtered.length;
      // Counts stay SAP's total less the rows dropped here, never the page size: the list can still load more.
      const out = { ...result, [listKey]: filtered };
      if (typeof result.totalCount === 'number') out.totalCount = Math.max(0, result.totalCount - dropped);
      if (typeof result.TotalCount === 'number') out.TotalCount = Math.max(0, result.TotalCount - dropped);
      if (elements && elements.scopeFilteredCount) out.scopeFilteredCount = dropped;
      return out;
    }
  }
  const allowedByDim = _declaredDimensions(scopedByDim, _declaredNames(elements), serviceName);
  if (!_rowMatchesAllowed(result, allowedByDim, serviceName)) {
    return _rejectCapOrExpress(req, null, 403, 'Access denied by authorization scope');
  }
  return result;
}

/**
 * Registers filterCapResultByScope on a service. CAP ignores an after-handler's return value and answers with
 * req.results, so the filtered value is written back there.
 */
function registerRowScopeFilter(srv) {
  srv.after('*', (_results, req) => { req.results = filterCapResultByScope({ srv, req, result: req.results }); });
}

/**
 * Actively enforces DB RoleRight/RightResource on Express streaming routes such as POST /ai/chat/stream.
 */
async function authorizeExpressRequest({
  req,
  res,
  resource,
  operation = 'read',
  db = cds.db,
  cache = getSharedAuthorizationCache()
} = {}) {
  if (!req || !req.user || req.user._is_anonymous || !req.user.id || String(req.user.id).toLowerCase() === 'anonymous' ||
      typeof req.user.is !== 'function' || req.user.is('authenticated-user') !== true) {
    _rejectCapOrExpress(null, res, 401, 'Unauthorized');
    return { allowed: false, statusCode: 401, reason: 'UNAUTHENTICATED' };
  }

  clearDbScope(req.user);
  if (!db || typeof db.run !== 'function') {
    LOG.warn(`capEnforcer express guard denied ${resource}: authorization database unavailable`);
    _rejectCapOrExpress(null, res, 403, 'Forbidden');
    return { allowed: false, statusCode: 403, reason: 'AUTH_DB_UNAVAILABLE' };
  }

  let evaluation;
  try {
    evaluation = await _evaluateEnforcedDecision({
      serviceName: _shortName(resource),
      req,
      resource,
      operation,
      db,
      cache
    });
  } catch (err) {
    LOG.warn(`capEnforcer express guard failed closed for ${resource}: ${err.message}`);
    _rejectCapOrExpress(null, res, 403, 'Forbidden');
    return { allowed: false, statusCode: 403, reason: 'AUTH_EVALUATION_ERROR' };
  }

  if (!evaluation.allowed) {
    const statusCode = evaluation.evaluationStatus === EVALUATION_STATUS.UNAUTHENTICATED ? 401 : 403;
    if (statusCode === 403) {
      LOG.warn(
        `capEnforcer express guard denied ${resource} (${operation}) for user=${evaluation.identity?.runtimeIdentity || 'unknown'} ` +
        `status=${evaluation.evaluationStatus} reason=${evaluation.reason}`
      );
    }
    _rejectCapOrExpress(null, res, statusCode, statusCode === 401 ? 'Unauthorized' : 'Forbidden');
    return { allowed: false, statusCode, evaluation };
  }

  setDbScope(req.user, evaluation.dbScope);
  return evaluation;
}

/**
 * Attaches active DB authorization enforcement to the front of a CAP ApplicationService handler chain.
 */
function installCapDbAuthorization(srv, options = {}) {
  if (!srv || typeof srv.prepend !== 'function' || typeof srv.before !== 'function') return false;
  if (!(srv instanceof cds.ApplicationService)) return false;
  const serviceName = _shortName(srv.name);
  if (EXEMPT_SERVICES.has(serviceName) || EXTERNAL_PROXY_SERVICES.has(serviceName)) return false;

  srv.prepend(() => {
    srv.before('*', async (req) => {
      await authorizeCapRequest({
        srv,
        req,
        db: options.db || cds.db,
        cache: options.cache || getSharedAuthorizationCache()
      });
    });
  });
  return true;
}

/**
 * Express / CAP pre-auth middleware: when DB UserRole enforcement is active, replaces `req.user`'s roles with the
 * principal's effective active `UserRole` rows (plus implied `SapLogsReader` for `Admin`) BEFORE CAP `@requires` runs.
 */
function applyDatabaseUserRolesMiddleware(options = {}) {
  async function applyDatabaseUserRoles(req, _res, next, diagnosticState = null) {
    if (!userRoleAssignmentsEnforced()) return next();
    if (!req || !req.user || req.user._is_anonymous || !req.user.id || String(req.user.id).toLowerCase() === 'anonymous') {
      return next();
    }
    if (req._dbUserRolesApplied) {
      if (cds.context) cds.context.user = req.user;
      return next();
    }

    const identity = resolveIdentityContext({ user: req.user });
    if (identity.principalStatus !== 'RESOLVED' || !identity.principalId) {
      return next();
    }

    const targetDb = options.db || cds.db;
    const targetCache = options.cache || getSharedAuthorizationCache();
    const nextAttr = req.user.attr && typeof req.user.attr === 'object' ? { ...req.user.attr } : {};
    let effectiveRoles = [];
    let blockedStatus = null;
    if (targetDb && typeof targetDb.run === 'function') {
      try {
        await prepareAuthorizationDatabase(targetDb);
        const readers = _buildDbReaders(targetDb, targetCache);
        targetCache.syncSharedVersion(await readers.readSharedAuthorizationVersion());
        const aliasResolution = await readers.resolvePrincipalAlias(identity, req.user);
        const resolvedPrincipal = aliasResolution && aliasResolution.principalId;
        const dirRow = await readers.readSapUserDirectory(resolvedPrincipal);
        if (isSapUserLifecycleBlocked(dirRow)) {
          blockedStatus = String(dirRow.directoryStatus || 'LOCKED').toUpperCase();
          effectiveRoles = [];
          nextAttr.Plant = [];
          nextAttr.WarehouseNumber = [];
          nextAttr.PmNotificationTypes = [];
          nextAttr.PmNotificationTypesCheck = 'OK';
        } else {
          const roleSource = effectiveRoleSource();
          const session = req.user.sapSessionId ? sapSessionStore.getSession(req.user.sapSessionId) : null;
          const suppressStaleSapRoles = Boolean(session && session.sapRoleLookupUnavailable);
          const dbRoles = await readEffectiveUserRoles(
            targetDb, resolvedPrincipal, targetCache, new Date(),
            suppressStaleSapRoles ? { excludeSources: ['SAP_SYNC'] } : {}
          );
          let combinedRoles = dbRoles;
          if (roleSource === 'hybrid') {
            const activeRows = await targetCache.getOrSet('db-roles', '__catalog__', 'active', async () => {
              const rows = await readers.readActiveDbRoles();
              return [...new Set(rows || [])];
            });
            const preMap = mapCapRolesToDbRoles({ user: req.user }, { activeDbRoles: activeRows || [] });
            if (preMap.trusted && preMap.mappedDbRoles.length > 0) {
              combinedRoles = [...dbRoles, ...preMap.mappedDbRoles];
            }
          }
          effectiveRoles = _withImpliedRoles(combinedRoles);
          if (effectiveRoles.length > 0 && !effectiveRoles.includes('Admin')) {
            const resolvedDb = await resolveDbScope({
              roles: effectiveRoles,
              principalId: resolvedPrincipal,
              readRoleScopes: readers.readRoleScopes,
              readUserScopes: readers.readUserScopes
            });
            const plantInfo = resolvedDb.dimensions && resolvedDb.dimensions.PLANT;
            const whInfo = resolvedDb.dimensions && resolvedDb.dimensions.WAREHOUSE;
            const pmInfo = resolvedDb.dimensions && resolvedDb.dimensions.PM_NOTIF_TYPE;
            if (plantInfo) {
              nextAttr.Plant = plantInfo.explicitlyRevoked ? [] : (plantInfo.unrestricted ? ['*'] : plantInfo.codes);
            } else if (roleSource === 'database') {
              // In database mode never fall back to static config/role-scope.json attributes (including '*') when no DB PLANT rows exist.
              nextAttr.Plant = [];
            }
            if (whInfo) {
              nextAttr.WarehouseNumber = whInfo.explicitlyRevoked ? [] : (whInfo.unrestricted ? ['*'] : whInfo.codes);
            } else if (roleSource === 'database') {
              nextAttr.WarehouseNumber = [];
            }
            if (pmInfo && !pmInfo.unrestricted) {
              if (nextAttr.PmNotificationTypesCheck === 'FAILED') {
                nextAttr.PmNotificationTypes = [];
              } else if (Array.isArray(nextAttr.PmNotificationTypes) && nextAttr.PmNotificationTypesCheck === 'OK') {
                const allowedSet = new Set(pmInfo.codes.map((c) => String(c || '').trim().toUpperCase()));
                nextAttr.PmNotificationTypes = nextAttr.PmNotificationTypes.filter((c) => allowedSet.has(String(c || '').trim().toUpperCase()));
              } else {
                nextAttr.PmNotificationTypes = pmInfo.codes;
                nextAttr.PmNotificationTypesCheck = 'OK';
              }
            }
          }
        }
      } catch (err) {
        if (diagnosticState) diagnosticState.error = err;
        LOG.warn(`Failed to resolve DB UserRole assignments for '${identity.principalId}': ${err.message}`);
        effectiveRoles = [];
      }
    }

    const roleMap = {};
    for (const r of effectiveRoles) roleMap[r] = 1;
    const dbUser = new cds.User({
      id: req.user.id,
      roles: roleMap,
      attr: nextAttr,
      sapSessionId: req.user.sapSessionId
    });
    if (blockedStatus) dbUser._sapLifecycleBlocked = blockedStatus;
    if (req.user.sapSessionId) dbUser.sapSessionId = req.user.sapSessionId;
    req.user = dbUser;
    req._dbUserRolesApplied = true;
    if (cds.context) cds.context.user = dbUser;
    return next();
  }

  return function applyDatabaseUserRolesWithDiagnostics(req, res, next) {
    const diagnosticContext = loginPerfDiagnostics.contextFromRequest(req);
    if (!diagnosticContext || !loginPerfDiagnostics.isEnabled()) return applyDatabaseUserRoles(req, res, next);
    const diagnosticState = { error: null };
    return loginPerfDiagnostics.runWithContext(diagnosticContext, () => loginPerfDiagnostics.measure(
      'auth.middleware.database_roles',
      () => applyDatabaseUserRoles(req, res, next, diagnosticState),
      { outcome: () => diagnosticState.error ? 'failure' : 'success', eventError: () => diagnosticState.error }
    ));
  };
}

module.exports = {
  EXEMPT_SERVICES,
  EXTERNAL_PROXY_SERVICES,
  ROLE_SOURCE,
  effectiveRoleSource,
  userRoleAssignmentsEnforced,
  buildAuthorizationDbReaders: _buildDbReaders,
  prepareAuthorizationDatabase,
  applyDatabaseUserRolesMiddleware,
  READ_ONLY_ACTION_RESOURCES,
  PLANT_SCOPED_SERVICES,
  WAREHOUSE_SCOPED_SERVICES,
  extractScopeRequests,
  resolveCapOperation,
  authorizeCapRequest,
  filterCapResultByScope,
  rowInWriteScope,
  registerRowScopeFilter,
  readableResources,
  authorizeExpressRequest,
  installCapDbAuthorization
};
