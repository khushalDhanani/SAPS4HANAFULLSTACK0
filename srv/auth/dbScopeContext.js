'use strict';

/**
 * The database plant / warehouse scope of the request user (scan finding #5, 2026-12-08).
 *
 * srv/auth/authorization/capEnforcer.js reads the effective RoleScope / UserScope rows of the caller before every
 * CAP handler and records the result here, keyed by the request's user object. srv/auth/scope.js reads it back so
 * plantScope / warehouseScope narrow the rows a service returns, not only the plant or warehouse a request names.
 *
 * A dimension is recorded only when DB rows exist for it:
 *   plants / warehouses: string[] -> the DB codes (upper-case) the user is limited to
 *   null / missing                -> no DB limit for that dimension ("*" row, Admin, or no rows)
 * DB scopes only narrow: they never widen what the XSUAA / sign-in session attributes allow.
 */

const contexts = new WeakMap();
const dimContexts = new WeakMap();
const populatedDims = new WeakMap();

const _isObject = (value) => value !== null && (typeof value === 'object' || typeof value === 'function');

function _cleanList(list) {
  if (!Array.isArray(list)) return null;
  return [...new Set(list.map((code) => String(code || '').trim().toUpperCase()).filter(Boolean))];
}

/**
 * @param {object} user  the CAP request user (req.user)
 * @param {{ plants?: string[]|null, warehouses?: string[]|null, dimensions?: object|null }|null} scope
 */
function setDbScope(user, scope) {
  if (!_isObject(user)) return;
  if (!scope) {
    clearDbScope(user);
    return;
  }
  const plants = _cleanList(scope.plants);
  const warehouses = _cleanList(scope.warehouses);
  if (plants === null && warehouses === null) {
    contexts.delete(user);
  } else {
    contexts.set(user, Object.freeze({ plants, warehouses }));
  }

  populatedDims.delete(user);
  if (scope.dimensions && typeof scope.dimensions === 'object') {
    const cleanDims = {};
    populatedDims.set(user, new Set(Object.entries(scope.dimensions).filter(([, val]) => val)
      .map(([dim]) => String(dim).trim().toUpperCase())));
    for (const [dim, val] of Object.entries(scope.dimensions)) {
      const cleanDim = String(dim || '').trim().toUpperCase();
      if (!cleanDim || !val || val.unrestricted) continue;
      if (Array.isArray(val.codes)) {
        cleanDims[cleanDim] = Object.freeze(_cleanList(val.codes) || []);
      }
    }
    if (Object.keys(cleanDims).length > 0) {
      dimContexts.set(user, Object.freeze(cleanDims));
    } else {
      dimContexts.delete(user);
    }
  } else {
    dimContexts.delete(user);
  }
}

/**
 * @param {object} user
 * @returns {{ plants: string[]|null, warehouses: string[]|null }|null}
 */
function getDbScope(user) {
  return _isObject(user) ? contexts.get(user) || null : null;
}

function getDbDimensionScope(user, dimension) {
  if (!_isObject(user)) return null;
  const dims = dimContexts.get(user);
  if (!dims) return null;
  const key = String(dimension || '').trim().toUpperCase();
  return Object.prototype.hasOwnProperty.call(dims, key) ? dims[key] : null;
}

/** True when the database holds any value for the dimension, "*" included. getDbDimensionScope answers null for both "*" and no value. */
function hasDbDimension(user, dimension) {
  return Boolean(_isObject(user) && populatedDims.get(user)?.has(String(dimension || '').trim().toUpperCase()));
}

function clearDbScope(user) {
  if (_isObject(user)) {
    contexts.delete(user);
    dimContexts.delete(user);
    populatedDims.delete(user);
  }
}

module.exports = { setDbScope, getDbScope, getDbDimensionScope, hasDbDimension, clearDbScope };
