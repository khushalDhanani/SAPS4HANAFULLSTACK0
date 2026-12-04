'use strict';

/**
 * The one permission source for UI and backend: srv/auth/permissions.json (audit step 4, 2026-12-04).
 *
 * - actionRoles(): write action -> the app roles that may perform it (Admin always may). The UI receives it through
 *   AuthService.getPermissions() and disables a blocked action with its message.
 * - readRoles(service): the roles of every read of a CDS application service, as its @requires says.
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
 * Reads and validates a permissions file.
 *
 * @param {string} [filePath]
 * @returns {{ actions: Object<string, {module: string, roles: string[], backend: string[]}>, services: Object<string, {module: string, read: string[]}> }}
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
  for (const [name, s] of Object.entries(data.services)) checkRoles(`services.${name}.read`, s && s.read);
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
 * @param {string} service - CDS service name without namespace, e.g. 'AIService'
 * @returns {string[]}
 */
function readRoles(service) {
  const entry = permissions().services[service];
  if (!entry) throw new Error(`srv/auth/permissions.json: no entry for service ${service}`);
  return entry.read.slice();
}

module.exports = { DEFAULT_PATH, loadPermissions, actionRoles, readRoles };
