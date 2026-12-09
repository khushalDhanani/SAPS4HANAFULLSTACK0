'use strict';

/**
 * Plant and warehouse scope of the explicit Viewer overrides of config/role-map.json, from config/role-scope.json
 * (audit item M7).
 *
 * Sign-in no longer reads this file: since role audit step 1 (2026-12-09) a signing-in user's roles and scope are
 * derived from the SAP authorization data of their roles (srv/auth/sapRoleMapper.js, sapCapabilityMatrix.js). The
 * file is read only by the SAP sync where SAP gives no AGR_1252 data (srv/authorization/userRoleSync.js snapshot
 * scopes), and then only for the SAP roles of role-map.json. "*" means every plant or warehouse, as in SAP; an empty
 * list grants none (fail closed).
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

/** True when a scope attribute (Plant / WarehouseNumber) grants every value. */
function isUnrestricted(attr) {
  return [].concat(attr || []).some((v) => String(v).trim() === ALL);
}

module.exports = { DEFAULT_ROLE_SCOPE_PATH, ALL, loadRoleScope, isUnrestricted };
