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
const { KNOWN_ROLES } = require('./appUsers');

const DEFAULT_PATH = path.join(__dirname, 'permissions.json');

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
 * @returns {{ actions: Object<string, {module: string, roles: string[], backend: string[], ui?: boolean}>, services: Object<string, {module: string, read: string[], write?: string[]}>, routes: Object<string, {open?: boolean, section?: string, service?: string, action?: string}> }}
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
    if (a.ui !== undefined && typeof a.ui !== 'boolean') throw new Error(`srv/auth/permissions.json: actions.${name}.ui must be true or false`);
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
 * @param {string} service - CDS service name without namespace, e.g. 'AuthorizationService'
 * @returns {string[]}
 */
function writeRoles(service) {
  const entry = permissions().services[service];
  if (!entry) throw new Error(`srv/auth/permissions.json: no entry for service ${service}`);
  return (Array.isArray(entry.write) ? entry.write : entry.read).slice();
}

/**
 * @param {string} service - CDS service name without namespace, e.g. 'AuthorizationService'
 * @returns {{ roles: string[], actions: string[] }|null}
 */
function delegatedWriteConfig(service) {
  const entry = permissions().services[service];
  if (!entry) throw new Error(`srv/auth/permissions.json: no entry for service ${service}`);
  if (!entry.delegatedWrite) return null;
  return {
    roles: entry.delegatedWrite.roles.slice(),
    actions: entry.delegatedWrite.actions.slice()
  };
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

module.exports = { DEFAULT_PATH, loadPermissions, actionRoles, readRoles, writeRoles, delegatedWriteConfig, routeAccess, roleRegistry, withImpliedRoles };
