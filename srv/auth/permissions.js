'use strict';

/**
 * The one permission source for UI and backend: srv/auth/permissions.json (audit step 4, 2026-12-04).
 *
 * - actionRoles(): write action -> the app roles that may perform it (Admin always may). The UI receives it through
 *   AuthService.getPermissions() and disables a blocked action with its message.
 * - readRoles(service): the roles of every read of a CDS application service, as its @requires says.
 * - routeAccess(): UI route -> the app roles that may open its page (audit step 5): the read roles of the service the
 *   page reads, narrowed to the roles of its write action for a create page; an empty list for an 'open' route (any
 *   signed-in user). Computed from 'services' and 'actions', so no role is listed twice. The UI receives it through
 *   AuthService.getRouteAccess() and sends a user who may not open a page back to the dashboard.
 *
 * The CDS @requires annotations enforce every request; test/unit/auth/permissionsMatchCds.test.js fails when they
 * differ from this file. The file is read once and validated: an unknown role or a malformed entry stops the server
 * at the first call instead of silently allowing or refusing.
 */

const fs = require('fs');
const path = require('path');
const cds = require('@sap/cds');
const { KNOWN_ROLES } = require('./appUsers');
const LOG = require('../common/logger')('auth');

const DEFAULT_PATH = path.join(__dirname, 'permissions.json');
const AUTH_NS = 'saps4hana.authorization';
const VERSION_CHECK_TTL_MS = 250;
const _versionCheckState = new WeakMap();

/** Dashboard sections that are virtual tabs (not manifest routes), mapped to their governing read service. */
const VIRTUAL_SECTION_ROUTES = Object.freeze([
  Object.freeze({ route: 'sectionUserMaster', section: 'user-master', service: 'UserManagementService' }),
  Object.freeze({ route: 'sectionSapLogs', section: 'sap-logs', service: 'SapLogsService' })
]);

let cached = null;

function checkRoles(where, roles) {
  if (!Array.isArray(roles) || roles.some((r) => typeof r !== 'string' || !KNOWN_ROLES.includes(r))) {
    throw new Error(`srv/auth/permissions.json: ${where} must list known app roles (${KNOWN_ROLES.join(', ')})`);
  }
}

/**
 * Validates the role registry ('roles'): one entry per known app role, a description, and implied roles that are
 * known, not the role itself and never privileged governance roles.
 */
function checkRoleRegistry(roles) {
  if (!roles || typeof roles !== 'object' || Array.isArray(roles)) throw new Error('srv/auth/permissions.json: "roles" must be an object');
  const codes = Object.keys(roles);
  const missing = KNOWN_ROLES.filter((r) => !codes.includes(r));
  const unknown = codes.filter((r) => !KNOWN_ROLES.includes(r));
  if (missing.length || unknown.length) {
    throw new Error(`srv/auth/permissions.json: "roles" must list exactly the known app roles (missing: ${missing.join(', ') || '-'}; unknown: ${unknown.join(', ') || '-'})`);
  }
  for (const [code, entry] of Object.entries(roles)) {
    if (!entry || typeof entry.description !== 'string' || !entry.description.trim()) throw new Error(`srv/auth/permissions.json: roles.${code}.description is required`);
    checkRoles(`roles.${code}.implies`, entry.implies);
    if (entry.implies.includes(code)) throw new Error(`srv/auth/permissions.json: roles.${code} must not imply itself`);
    if (entry.implies.some((r) => ['Admin', 'SecurityAdmin', 'SecurityAuditor', 'BusinessAdmin'].includes(r))) {
      throw new Error(`srv/auth/permissions.json: roles.${code}.implies must not imply Admin or a governance role`);
    }
    if (typeof entry.neverDefault !== 'boolean' || typeof entry.sapSync !== 'boolean') {
      throw new Error(`srv/auth/permissions.json: roles.${code}.neverDefault and sapSync must be true or false`);
    }
  }
}

/**
 * Reads and validates a permissions file.
 *
 * @param {string} [filePath]
 * @returns {{ actions: Object<string, {module: string, roles: string[], backend: string[]}>, services: Object<string, {module: string, read: string[], write?: string[]}>, routes: Object<string, {open?: boolean, section?: string, service?: string, action?: string}> }}
 */
function loadPermissions(filePath = DEFAULT_PATH) {
  const data = JSON.parse(fs.readFileSync(filePath, 'utf8'));
  if (!data || typeof data.actions !== 'object' || typeof data.services !== 'object') {
    throw new Error('srv/auth/permissions.json: "actions" and "services" are required');
  }
  for (const [name, a] of Object.entries(data.actions)) {
    checkRoles(`actions.${name}.roles`, a && a.roles);
    if (a.roles.includes('Admin')) throw new Error(`srv/auth/permissions.json: actions.${name} lists Admin; Admin may always act`);
    if (!Array.isArray(a.backend) || a.backend.length === 0) throw new Error(`srv/auth/permissions.json: actions.${name}.backend is required`);
  }
  for (const [name, s] of Object.entries(data.services)) {
    checkRoles(`services.${name}.read`, s && s.read);
    if (s && s.write !== undefined) checkRoles(`services.${name}.write`, s.write);
    if (s && s.delegatedWrite !== undefined) {
      if (!s.delegatedWrite || typeof s.delegatedWrite !== 'object' || Array.isArray(s.delegatedWrite)) {
        throw new Error(`srv/auth/permissions.json: services.${name}.delegatedWrite must be an object`);
      }
      checkRoles(`services.${name}.delegatedWrite.roles`, s.delegatedWrite.roles);
      if (s.delegatedWrite.roles.includes('Admin')) {
        throw new Error(`srv/auth/permissions.json: services.${name}.delegatedWrite.roles must not grant Admin`);
      }
      if (!Array.isArray(s.delegatedWrite.actions) || s.delegatedWrite.actions.length === 0 ||
          s.delegatedWrite.actions.some((act) => typeof act !== 'string' || !act.trim())) {
        throw new Error(`srv/auth/permissions.json: services.${name}.delegatedWrite.actions must be a non-empty list of action names`);
      }
    }
  }
  if (data.roles !== undefined) checkRoleRegistry(data.roles);
  if (!data.routes || typeof data.routes !== 'object') throw new Error('srv/auth/permissions.json: "routes" is required');
  for (const [name, r] of Object.entries(data.routes)) {
    if (r && r.open === true) {
      if (r.service || r.action) throw new Error(`srv/auth/permissions.json: routes.${name} is open and names no service or action`);
      continue;
    }
    const service = r && data.services[r.service];
    if (!service || service.read.length === 0) throw new Error(`srv/auth/permissions.json: routes.${name}.service must name a service with read roles`);
    if (typeof r.section !== 'string' || !r.section) throw new Error(`srv/auth/permissions.json: routes.${name}.section is required`);
    if (r.action !== undefined) {
      const action = data.actions[r.action];
      if (!action) throw new Error(`srv/auth/permissions.json: routes.${name}.action ${r.action} is not in "actions"`);
      if (action.roles.some((role) => !service.read.includes(role))) {
        throw new Error(`srv/auth/permissions.json: routes.${name}: every role of ${r.action} must also read ${r.service}`);
      }
    }
  }
  return data;
}

function permissions() {
  if (!cached) cached = loadPermissions();
  return cached;
}

/** @returns {Object<string, string[]>} write action -> app roles (without Admin) */
function actionRoles() {
  const out = {};
  for (const [name, a] of Object.entries(permissions().actions)) out[name] = a.roles.slice();
  return out;
}

/**
 * @param {string} service - CDS service name without namespace, e.g. 'PurchaseOrderService'
 * @returns {string[]}
 */
function readRoles(service) {
  const entry = permissions().services[service];
  if (!entry) throw new Error(`srv/auth/permissions.json: no entry for service ${service}`);
  return entry.read.slice();
}

/**
 * @returns {Array<{route: string, section: string, roles: string[]}>} every UI route with the app roles that may open
 *   it; roles is empty for an open route (any signed-in user) and section is empty for it
 */
function routeAccess() {
  const data = permissions();
  return Object.entries(data.routes).map(([route, r]) => {
    if (r.open) return { route, section: '', roles: [] };
    const read = data.services[r.service].read;
    const roles = r.action ? read.filter((role) => role === 'Admin' || data.actions[r.action].roles.includes(role)) : read.slice();
    return { route, section: r.section, roles };
  });
}

/** @returns {Object<string, object>} the role registry: app role code -> its one definition */
function roleRegistry() {
  return permissions().roles || {};
}

/**
 * The roles plus every role they imply (registry 'implies', e.g. Admin -> SapLogsReader): the one place role
 * inheritance is applied. Order is kept; implied roles are appended once. Implication is one level deep: the
 * registry check forbids implying a governance role, and no implied role implies further roles today.
 *
 * @param {string[]} roles
 * @returns {string[]}
 */
function withImpliedRoles(roles) {
  const registry = roleRegistry();
  const out = [...new Set((roles || []).filter(Boolean))];
  for (const role of [...out]) {
    for (const implied of (registry[role] && registry[role].implies) || []) {
      if (!out.includes(implied)) out.push(implied);
    }
  }
  return out;
}

/**
 * Expands a role list with every registry role that implies any role already in the list
 * (e.g. ['SapLogsReader'] -> ['SapLogsReader', 'Admin']).
 *
 * @param {string[]} roles
 * @returns {string[]}
 */
function expandImpliedReaders(roles) {
  const out = new Set((roles || []).filter(Boolean));
  const registry = roleRegistry();
  for (const [code, entry] of Object.entries(registry)) {
    if (Array.isArray(entry && entry.implies) && entry.implies.some((imp) => out.has(imp))) {
      out.add(code);
    }
  }
  return [...out].sort();
}

function _isDbPolicyEnforced(useDatabase) {
  if (useDatabase !== undefined) return Boolean(useDatabase);
  // Lazy require avoids a circular load with capEnforcer.js (which imports withImpliedRoles).
  const { userRoleAssignmentsEnforced } = require('./authorization/capEnforcer');
  return userRoleAssignmentsEnforced();
}

function _effectivePolicyEntity(db, shortName) {
  const fullName = `${AUTH_NS}.${shortName}`;
  const modelDefs = (db && db.model && db.model.definitions) || (cds.model && cds.model.definitions);
  return (modelDefs && modelDefs[fullName]) || fullName;
}

async function _readEffectivePolicyMap(db, cache) {
  const load = async () => {
    const run = async (runner) => {
      const { SELECT } = cds.ql;
      const roleRightEntity = _effectivePolicyEntity(db, 'RoleRight');
      const rightResourceEntity = _effectivePolicyEntity(db, 'RightResource');
      const [roleRights, links] = await Promise.all([
        runner.run(SELECT.from(roleRightEntity).columns('role_code as roleCode', 'right_code as rightCode')),
        runner.run(SELECT.from(rightResourceEntity).columns('right_code as rightCode', 'resource_code as resourceCode', 'right.operation as operation'))
      ]);
      const resourcesByRight = new Map();
      for (const link of links || []) {
        if (!link || !link.rightCode || !link.resourceCode || !link.operation) continue;
        const key = link.rightCode;
        if (!resourcesByRight.has(key)) resourcesByRight.set(key, []);
        resourcesByRight.get(key).push({ resource: link.resourceCode, op: String(link.operation).toLowerCase() });
      }
      const grants = {}; // `${op}:${resource}` -> Set<roleCode>
      for (const rr of roleRights || []) {
        if (!rr || !rr.roleCode || !rr.rightCode) continue;
        const targets = resourcesByRight.get(rr.rightCode);
        if (!targets) continue;
        for (const t of targets) {
          const gk = `${t.op}:${t.resource}`;
          if (!grants[gk]) grants[gk] = [];
          if (!grants[gk].includes(rr.roleCode)) grants[gk].push(rr.roleCode);
        }
      }
      // Expand registry implications (e.g. Admin -> SapLogsReader) on every grant key so UI matches capEnforcer.
      for (const [gk, list] of Object.entries(grants)) {
        grants[gk] = expandImpliedReaders(list);
      }
      return grants;
    };
    return (db && typeof db.tx === 'function')
      ? db.tx({ user: cds.User.privileged }, run)
      : run(db);
  };

  if (cache && typeof cache.getOrSet === 'function') {
    if (typeof cache.syncSharedVersion === 'function') {
      const now = Date.now();
      const prevCheck = _versionCheckState.get(cache);
      const cacheVersion = cache.version;
      const shouldCheckVersion = !prevCheck ||
        prevCheck.cacheVersion !== cacheVersion ||
        (now - prevCheck.checkedAt) >= VERSION_CHECK_TTL_MS;
      if (shouldCheckVersion) {
        try {
          const policyEntity = _effectivePolicyEntity(db, 'AuthorizationPolicy');
          const { SHARED_VERSION_POLICY_CODE } = require('./authorization/authorizationCache');
          const runVer = (runner) => runner.run(cds.ql.SELECT.one.from(policyEntity).columns('version').where({ code: SHARED_VERSION_POLICY_CODE }));
          const verRow = await ((db && typeof db.tx === 'function') ? db.tx({ user: cds.User.privileged }, runVer) : runVer(db));
          cache.syncSharedVersion(verRow && verRow.version ? String(verRow.version) : null);
          _versionCheckState.set(cache, { checkedAt: Date.now(), cacheVersion: cache.version });
        } catch (err) {
          LOG.warn(`permissions: failed to read shared authz version: ${err.message}`);
          throw err;
        }
      }
    }
    return cache.getOrSet('effective-policy', '__catalog__', 'grants', load);
  }
  return load();
}

function _rolesWithAllExecuteTargets(grantsMap, backendTargets) {
  const targets = Array.isArray(backendTargets) ? backendTargets : [];
  if (targets.length === 0) return [];
  let allowed = null;
  for (const res of targets) {
    const set = new Set(grantsMap[`execute:${res}`] || []);
    allowed = allowed === null ? set : new Set([...allowed].filter((r) => set.has(r)));
    if (allowed.size === 0) return [];
  }
  return [...allowed].sort();
}

/**
 * Effective action permissions for AuthService.getPermissions().
 * In database/hybrid mode, derives exact roles from live DB RoleRight/RightResource (exact: true;
 * fails closed to [] on DB error). In mapped mode, returns the canonical permissions.json catalogue.
 */
async function effectiveActionRoles({ db = cds.db, cache = null, useDatabase } = {}) {
  const data = permissions();
  if (!_isDbPolicyEnforced(useDatabase)) {
    return Object.entries(data.actions).map(([action, entry]) => ({ action, roles: entry.roles.slice(), exact: false }));
  }
  if (!db || typeof db.run !== 'function') {
    LOG.warn('permissions: authorization DB unavailable; effectiveActionRoles failing closed');
    return Object.keys(data.actions).map((action) => ({ action, roles: [], exact: true }));
  }
  try {
    const grants = await _readEffectivePolicyMap(db, cache);
    return Object.entries(data.actions).map(([action, entry]) => ({
      action,
      roles: _rolesWithAllExecuteTargets(grants, entry.backend),
      exact: true
    }));
  } catch (err) {
    LOG.warn(`permissions: effectiveActionRoles failed closed: ${err.message}`);
    return Object.keys(data.actions).map((action) => ({ action, roles: [], exact: true }));
  }
}

function _virtualAdminSectionRoutes(readRolesForService) {
  return VIRTUAL_SECTION_ROUTES.map(({ route, section, service }) => ({
    route,
    section,
    roles: readRolesForService(service),
    open: false
  }));
}

/**
 * Effective route & virtual admin-section permissions for AuthService.getRouteAccess().
 * Includes `user-master` and `sap-logs` derived from UserManagementService and SapLogsService read rights
 * so the frontend holds zero hardcoded role arrays. Fails closed (open: false, roles: []) on DB error in database/hybrid mode.
 */
async function effectiveRouteAccess({ db = cds.db, cache = null, useDatabase } = {}) {
  const data = permissions();
  if (!_isDbPolicyEnforced(useDatabase)) {
    const readFor = (service) => expandImpliedReaders((data.services[service] && data.services[service].read) || []);
    const manifestRoutes = Object.entries(data.routes).map(([route, r]) => {
      if (r.open) return { route, section: '', roles: [], open: true };
      const read = readFor(r.service);
      const roles = r.action
        ? read.filter((role) => role === 'Admin' || data.actions[r.action].roles.includes(role))
        : read.slice();
      return { route, section: r.section, roles, open: false };
    });
    return [...manifestRoutes, ..._virtualAdminSectionRoutes(readFor)];
  }
  const failClosedRoutes = () => [
    ...Object.entries(data.routes).map(([route, r]) => (
      r.open ? { route, section: '', roles: [], open: true } : { route, section: r.section, roles: [], open: false }
    )),
    ...VIRTUAL_SECTION_ROUTES.map(({ route, section }) => ({ route, section, roles: [], open: false }))
  ];
  if (!db || typeof db.run !== 'function') {
    LOG.warn('permissions: authorization DB unavailable; effectiveRouteAccess failing closed');
    return failClosedRoutes();
  }
  try {
    const grants = await _readEffectivePolicyMap(db, cache);
    const readFor = (service) => (grants[`read:${service}`] || []).slice();
    const manifestRoutes = Object.entries(data.routes).map(([route, r]) => {
      if (r.open) return { route, section: '', roles: [], open: true };
      const read = readFor(r.service);
      if (!r.action) return { route, section: r.section, roles: read, open: false };
      const actionEntry = data.actions[r.action];
      const canAct = new Set(_rolesWithAllExecuteTargets(grants, actionEntry && actionEntry.backend));
      return { route, section: r.section, roles: read.filter((role) => canAct.has(role)), open: false };
    });
    return [...manifestRoutes, ..._virtualAdminSectionRoutes(readFor)];
  } catch (err) {
    LOG.warn(`permissions: effectiveRouteAccess failed closed: ${err.message}`);
    return failClosedRoutes();
  }
}

module.exports = {
  DEFAULT_PATH,
  VIRTUAL_SECTION_ROUTES,
  loadPermissions,
  actionRoles,
  readRoles,
  routeAccess,
  roleRegistry,
  withImpliedRoles,
  expandImpliedReaders,
  effectiveActionRoles,
  effectiveRouteAccess
};
