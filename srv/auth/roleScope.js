'use strict';

/**
 * Plant and warehouse scope of a user who signs in with SAP, from config/role-scope.json (audit item M7).
 *
 * The file names, per SAP role, the plants (WERKS) and warehouse numbers (LGNUM) its holders may see in the plant- and
 * warehouse-scoped screens (srv/wm/handling-unit/plantScope.js, srv/wm/mib-label/warehouseScope.js). "*" means every
 * plant or warehouse, as in SAP. A user's scope is the union over the SAP roles valid today; a role that is not in the
 * file adds nothing, so a user with no listed role has no plant or warehouse (fail closed). Admin is unrestricted
 * regardless (plantScope / warehouseScope).
 *
 * The values were seeded on 2026-12-04 from the roles' organizational levels (AGR_1252) and authorization values
 * (AGR_1251), read READ-ONLY; see docs/architecture/sign-in-and-roles.md. A change to a role's org levels in SAP needs
 * the file updated.
 */

const fs = require('fs');
const path = require('path');

const DEFAULT_ROLE_SCOPE_PATH = path.resolve(__dirname, '../../config/role-scope.json');
const ALL = '*';
const PLANT_PATTERN = /^[A-Z0-9]{1,4}$/;
const WAREHOUSE_PATTERN = /^[A-Z0-9]{1,3}$/;

function _codes(list, pattern, where) {
  if (!Array.isArray(list)) throw new Error(`role-scope.json: ${where} must be an array`);
  const out = [];
  for (const raw of list) {
    const code = String(raw).trim().toUpperCase();
    if (code !== ALL && !pattern.test(code)) throw new Error(`role-scope.json: ${where} has an invalid code '${raw}'`);
    if (!out.includes(code)) out.push(code);
  }
  return out;
}

/**
 * Loads and validates config/role-scope.json.
 *
 * @param {string} [scopePath]
 * @param {object} [fsImpl]
 * @returns {Object.<string, {plants: string[], warehouses: string[]}>} empty when the file is absent
 * @throws on invalid JSON or an invalid code
 */
function loadRoleScope(scopePath = DEFAULT_ROLE_SCOPE_PATH, fsImpl = fs) {
  let text;
  try {
    text = fsImpl.readFileSync(scopePath, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') return {};
    throw e;
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(`role-scope.json at '${scopePath}' contains invalid JSON`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('role-scope.json must be a JSON object {"SAP_ROLE": {"plants": [...], "warehouses": [...]}}');
  }
  const result = {};
  for (const [role, entry] of Object.entries(parsed)) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error(`role-scope.json: ${role} must be an object`);
    result[role] = {
      plants: _codes(entry.plants || [], PLANT_PATTERN, `${role}.plants`),
      warehouses: _codes(entry.warehouses || [], WAREHOUSE_PATTERN, `${role}.warehouses`)
    };
  }
  return result;
}

/**
 * The union of the scopes of the given SAP roles. A "*" collapses that list to ["*"].
 *
 * @param {string[]} sapRoles - SAP role names valid today
 * @param {object} roleScope - result of loadRoleScope
 * @returns {{plants: string[], warehouses: string[]}}
 */
function scopeOfRoles(sapRoles, roleScope) {
  const plants = new Set();
  const warehouses = new Set();
  for (const name of sapRoles || []) {
    const entry = roleScope && roleScope[String(name).trim().toUpperCase()];
    if (!entry) continue;
    entry.plants.forEach((p) => plants.add(p));
    entry.warehouses.forEach((w) => warehouses.add(w));
  }
  const collapse = (set) => (set.has(ALL) ? [ALL] : [...set].sort());
  return { plants: collapse(plants), warehouses: collapse(warehouses) };
}

/** True when a scope attribute (Plant / WarehouseNumber) grants every value. */
function isUnrestricted(attr) {
  return [].concat(attr || []).some((v) => String(v).trim() === ALL);
}

module.exports = { DEFAULT_ROLE_SCOPE_PATH, ALL, loadRoleScope, scopeOfRoles, isUnrestricted };
