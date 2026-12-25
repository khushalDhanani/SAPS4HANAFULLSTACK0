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

const _clean = (v) => String(v || '').trim().toUpperCase();

/** True for a scope value that stands for several codes: '11*' or '1100..1199' ('*' alone means every code). */
function isPattern(code) {
  const c = _clean(code);
  return c.includes('*') || c.includes('..');
}

/** Whether one real code falls under a scope value: the code itself, '*', a pattern ('11*') or a range ('1100..1199'). */
function codeMatches(value, pattern) {
  const val = _clean(value);
  const pat = _clean(pattern);
  if (!val || !pat) return false;
  if (pat === ALL) return true;
  if (pat.includes('..')) {
    const [low, high] = pat.split('..');
    return Boolean(low && high && val >= low && val <= high);
  }
  if (pat.includes('*')) {
    const escaped = pat.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    return new RegExp(`^${escaped}$`).test(val);
  }
  return val === pat;
}

/** Whether every code of scope value `inner` surely falls under `outer`. When in doubt: false, which refuses. */
function _isWithin(inner, outer) {
  if (outer === ALL || inner === outer) return true;
  if (!isPattern(inner)) return codeMatches(inner, outer);
  if (inner.includes('..')) {
    const [low, high] = inner.split('..');
    if (outer.includes('..')) return codeMatches(low, outer) && codeMatches(high, outer);
    // Between two codes that both start with the prefix there are only codes that start with it.
    return /^[^*]+\*$/.test(outer) && codeMatches(low, outer) && codeMatches(high, outer);
  }
  return /^[^*]+\*$/.test(inner) && /^[^*]+\*$/.test(outer) && inner.startsWith(outer.slice(0, -1));
}

/**
 * The scope values allowed by both lists, in the order of the first. A value is kept only when it lies completely inside
 * the other list, so the result never allows more than either ('11*' with '1100..2000' gives nothing).
 */
function intersectCodes(first, second) {
  const a = [...new Set((first || []).map(_clean).filter(Boolean))];
  const b = [...new Set((second || []).map(_clean).filter(Boolean))];
  const kept = a.filter((c) => b.some((o) => _isWithin(c, o)));
  return [...kept, ...b.filter((c) => !kept.includes(c) && a.some((o) => _isWithin(c, o)))];
}

module.exports = { DEFAULT_ROLE_SCOPE_PATH, ALL, loadRoleScope, isUnrestricted, isPattern, codeMatches, intersectCodes };
