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
const { ensureAuthorizationSqliteSchema } = require('../../authorization/sqliteSchemaBootstrap');
const { ensureAuthorizationCatalogueSeeded } = require('../../authorization/catalogueSeed');
const {
  seedConfiguredLocalUserRoles,
  readEffectiveUserRoles,
  readSapUserDirectoryEntry,
  isSapUserLifecycleBlocked
} = require('../../authorization/userRoleSync');
const { getSharedAuthorizationCache } = require('./authorizationCache');
const { AuthorizationEngine, ENGINE_MODES, EVALUATION_STATUS } = require('./authorizationEngine');
const { isAssignmentEffective } = require('./policyValidator');
const { resolveIdentityContext } = require('./identityResolver');
const { setDbScope, clearDbScope } = require('../dbScopeContext');
const { mapCapRolesToDbRoles, verifyAuthenticatedPrincipal, PRINCIPAL_TRUST_STATUS } = require('./roleMapping');

const NS = 'saps4hana.authorization';
const ROOT_DIR = path.resolve(__dirname, '../../..');

const EXEMPT_SERVICES = new Set(['AuthService']);

/**
 * Baseline transitional role source ('mapped'). Effective runtime role source:
 *   - production (BTP XSUAA): 'mapped' until target BTP exports/cutover;
 *   - test/Jest: 'mapped' unless APP_USER_ROLE_SOURCE is set explicitly;
 *   - local/self-hosted development: 'database' (UserRole authoritative).
 */
const ROLE_SOURCE = 'mapped';

/** @returns {'mapped'|'hybrid'|'database'} */
function effectiveRoleSource(env = process.env) {
  if (env.NODE_ENV === 'production') return 'mapped';
  const override = String(env.APP_USER_ROLE_SOURCE || '').trim().toLowerCase();
  if (override === 'mapped' || override === 'hybrid' || override === 'database') {
    return override;
  }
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
  const out = [...new Set((roles || []).filter(Boolean))];
  if (out.includes('Admin') && !out.includes('SapLogsReader')) {
    out.push('SapLogsReader');
  }
  return out.sort();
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

/**
 * Explicitly enumerated actions governed by the parent service's coarse DB right
 * (`UserManagementService` -> `Admin` only). Any newly added action outside this allowlist
 * defaults to `${Service}.${action}` (`execute`) and fails closed until seeded in DB.
 * These three are SAP writes (user lock/unlock) behind a right whose operation reads "read" (audit F7, 2026-12-08). They
 * stay mapped here because the catalogue seed never reaches an existing database and no AuthorizationService action
 * creates a Resource row, so a switch to `execute` would refuse every lock. Instead, the right's seed description says
 * it allows lock and unlock; on an existing database a SecurityAdmin sets the same text with `upsertRight`.
 */
const SERVICE_WIDE_RIGHT_ACTIONS = Object.freeze({
  'UserManagementService.lockUser': Object.freeze({ resource: 'UserManagementService', operation: 'read' }),
  'UserManagementService.unlockUser': Object.freeze({ resource: 'UserManagementService', operation: 'read' }),
  'UserManagementService.notifySapLock': Object.freeze({ resource: 'UserManagementService', operation: 'read' })
});

const PLANT_SCOPED_SERVICES = new Set([
  'OutboundDeliveryService',
  'HandlingUnitService',
  'QuarantineLabelService'
]);

const WAREHOUSE_SCOPED_SERVICES = new Set([
  'HandlingUnitService',
  'MibLabelService'
]);

const PLANT_FIELD_NAMES = new Set(['plant', 'werk', 'werks', 'planningplant', 'maintenanceplant']);
const WAREHOUSE_FIELD_NAMES = new Set(['warehouse', 'warehousenumber', 'lgnum']);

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
  const shortService = PLANT_SCOPED_SERVICES.has(rawShort) || WAREHOUSE_SCOPED_SERVICES.has(rawShort)
    ? rawShort
    : candidate;
  const requests = [];

  if (populatedDimensions.has('PLANT') && PLANT_SCOPED_SERVICES.has(shortService)) {
    const plants = new Set();
    _extractDataFieldValues(req && req.data, PLANT_FIELD_NAMES, plants);
    _extractFromWhere(req && req.query && req.query.SELECT && req.query.SELECT.where, PLANT_FIELD_NAMES, plants);
    for (const value of plants) {
      requests.push({ dimension: 'PLANT', value });
    }
  }

  if (populatedDimensions.has('WAREHOUSE') && WAREHOUSE_SCOPED_SERVICES.has(shortService)) {
    const warehouses = new Set();
    _extractDataFieldValues(req && req.data, WAREHOUSE_FIELD_NAMES, warehouses);
    _extractFromWhere(req && req.query && req.query.SELECT && req.query.SELECT.where, WAREHOUSE_FIELD_NAMES, warehouses);
    for (const value of warehouses) {
      requests.push({ dimension: 'WAREHOUSE', value });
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
  if (/_SRV$/i.test(serviceName)) {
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
    const mapped = READ_ONLY_ACTION_RESOURCES[fullResource] || SERVICE_WIDE_RIGHT_ACTIONS[fullResource];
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
              `SELECT dimension, code, status, validFrom, validTo FROM saps4hana_authorization_RoleScope WHERE role_code IN (${placeholders})`,
              roleList
            )
          );
        }
        const entity = await _resolveAuthEntity(db, 'RoleScope');
        return _runDetachedRead(db, (runner) =>
          runner.run(
            SELECT.from(entity)
              .columns('dimension', 'code', 'status', 'validFrom', 'validTo')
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
      const raw = await cache.getOrSet('user-scopes', cleanId, 'all', async () => {
        if (useSqliteFallback('UserScope')) {
          return _runDetachedRead(db, (runner) =>
            runner.run(
              'SELECT dimension, code, status, validFrom, validTo FROM saps4hana_authorization_UserScope WHERE principalId = ?',
              [cleanId]
            )
          );
        }
        const entity = await _resolveAuthEntity(db, 'UserScope');
        return _runDetachedRead(db, (runner) =>
          runner.run(
            SELECT.from(entity)
              .columns('dimension', 'code', 'status', 'validFrom', 'validTo')
              .where({ principalId: cleanId })
          )
        );
      });
      const now = new Date();
      return (raw || []).filter((r) => isAssignmentEffective(r, now));
    },
    readUserRoles: async (principalId) => {
      const roles = await readEffectiveUserRoles(db, principalId, cache);
      return _withImpliedRoles(roles);
    },
    readSapUserDirectory: async (principalId) => {
      const cleanId = String(principalId || '').trim().toUpperCase();
      if (!cleanId) return null;
      return cache.getOrSet('sap-user-dir', cleanId, 'row', () => readSapUserDirectoryEntry(db, cleanId));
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

async function _evaluateEnforcedDecision({ serviceName, req, resource, operation, db, cache }) {
  await prepareAuthorizationDatabase(db);
  const readers = _buildDbReaders(db, cache);
  const roleSource = effectiveRoleSource();

  // Determine whether DB scopes are populated for this caller so Choice 1 preserves existing
  // runtime plant/warehouse behavior while RoleScope/UserScope remain empty, and actively enforces
  // DB scope boundaries whenever RoleScope or UserScope rows are populated.
  const activeRoles = await cache.getOrSet('db-roles', '__catalog__', 'active', async () => {
    const rows = await readers.readActiveDbRoles();
    return [...new Set(rows || [])];
  });
  const identity = resolveIdentityContext(req);
  let scopeRoles = [];
  if (roleSource === 'database') {
    if (identity.principalStatus === 'RESOLVED' && identity.principalId) {
      const dirRow = await readers.readSapUserDirectory(identity.principalId);
      if (isSapUserLifecycleBlocked(dirRow)) {
        return {
          allowed: false,
          evaluationStatus: EVALUATION_STATUS.DENIED_RIGHT,
          reason: `SAP_USER_${String(dirRow.directoryStatus || 'LOCKED').toUpperCase()}`,
          identity
        };
      }
      scopeRoles = await readers.readUserRoles(identity.principalId);
    }
  } else {
    const preMap = mapCapRolesToDbRoles(req, { activeDbRoles: activeRoles });
    if (preMap.trusted) {
      scopeRoles = preMap.mappedDbRoles;
      if (roleSource === 'hybrid' && identity.principalStatus === 'RESOLVED' && identity.principalId) {
        const dbRoles = await readers.readUserRoles(identity.principalId);
        scopeRoles = [...new Set([...scopeRoles, ...dbRoles])];
      }
    }
  }

  const populatedDimensions = new Set();
  let dbScope = null;
  if (scopeRoles.length > 0) {
    const [roleScopeRows, userScopeRows] = await Promise.all([
      readers.readRoleScopes(scopeRoles),
      identity.principalId ? readers.readUserScopes(identity.principalId) : []
    ]);
    for (const row of [...(roleScopeRows || []), ...(userScopeRows || [])]) {
      const dim = String((row && row.dimension) || '').trim().toUpperCase();
      if (dim) populatedDimensions.add(dim);
    }
    dbScope = _rowScope(scopeRoles, [...(roleScopeRows || []), ...(userScopeRows || [])]);
  }

  const scopeRequests = extractScopeRequests(serviceName || resource, req, populatedDimensions);
  const engine = new AuthorizationEngine({
    mode: ENGINE_MODES.ENFORCE,
    roleSource,
    rightSource: 'database',
    scopeSource: 'database',
    readActiveDbRoles: readers.readActiveDbRoles,
    readUserRoles: readers.readUserRoles,
    readMatchingGrants: readers.readMatchingGrants,
    readRoleScopes: readers.readRoleScopes,
    readUserScopes: readers.readUserScopes,
    cache
  });

  const evaluation = await engine.evaluate({
    req,
    resource,
    operation,
    scopeRequests
  });
  return evaluation && evaluation.allowed ? { ...evaluation, dbScope } : evaluation;
}

/**
 * The row filter of the caller's effective DB RoleScope / UserScope rows (scan finding #5): per dimension the codes
 * the caller is limited to, or null when there is no limit (no rows, a "*" row, or the Admin role). Recorded on the
 * request user for srv/auth/scope.js; readers already drop REVOKED and expired rows.
 */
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
    const message = evaluation.evaluationStatus === EVALUATION_STATUS.DENIED_SCOPE
      ? 'Access denied by authorization scope'
      : 'Forbidden';
    LOG.warn(
      `capEnforcer denied ${target.resource} (${target.operation}) for user=${evaluation.identity?.runtimeIdentity || 'unknown'} ` +
      `status=${evaluation.evaluationStatus} reason=${evaluation.reason}`
    );
    return _rejectCapOrExpress(req, null, 403, message);
  }

  setDbScope(req.user, evaluation.dbScope);
  return evaluation;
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
  if (EXEMPT_SERVICES.has(serviceName) || /_SRV$/i.test(serviceName)) return false;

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
  return async function applyDatabaseUserRoles(req, _res, next) {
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
        const dirRow = await readers.readSapUserDirectory(identity.principalId);
        if (isSapUserLifecycleBlocked(dirRow)) {
          blockedStatus = String(dirRow.directoryStatus || 'LOCKED').toUpperCase();
          effectiveRoles = [];
          nextAttr.Plant = [];
          nextAttr.WarehouseNumber = [];
        } else {
          effectiveRoles = _withImpliedRoles(await readEffectiveUserRoles(targetDb, identity.principalId, targetCache));
          if (effectiveRoles.length > 0 && !effectiveRoles.includes('Admin')) {
            const [roleScopeRows, userScopeRows] = await Promise.all([
              readers.readRoleScopes(effectiveRoles),
              readers.readUserScopes(identity.principalId)
            ]);
            const allScopeRows = [...(roleScopeRows || []), ...(userScopeRows || [])];
            const plantSet = new Set();
            const whSet = new Set();
            let hasPlantRow = false;
            let hasWhRow = false;
            for (const row of allScopeRows) {
              const dim = String((row && row.dimension) || '').trim().toUpperCase();
              const code = String((row && row.code) || '').trim().toUpperCase();
              if (dim === 'PLANT' && code) {
                hasPlantRow = true;
                plantSet.add(code);
              } else if (dim === 'WAREHOUSE' && code) {
                hasWhRow = true;
                whSet.add(code);
              }
            }
            if (hasPlantRow) {
              nextAttr.Plant = plantSet.has('*') ? ['*'] : [...plantSet].sort();
            }
            if (hasWhRow) {
              nextAttr.WarehouseNumber = whSet.has('*') ? ['*'] : [...whSet].sort();
            }
          }
        }
      } catch (err) {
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
  };
}

module.exports = {
  EXEMPT_SERVICES,
  ROLE_SOURCE,
  effectiveRoleSource,
  userRoleAssignmentsEnforced,
  prepareAuthorizationDatabase,
  applyDatabaseUserRolesMiddleware,
  READ_ONLY_ACTION_RESOURCES,
  SERVICE_WIDE_RIGHT_ACTIONS,
  PLANT_SCOPED_SERVICES,
  WAREHOUSE_SCOPED_SERVICES,
  extractScopeRequests,
  resolveCapOperation,
  authorizeCapRequest,
  authorizeExpressRequest,
  installCapDbAuthorization
};
