'use strict';

/**
 * The one plant and warehouse scope helper of the backend (audit step 6, 2026-12-04). Every WM and LE check of a
 * user's plants or warehouses goes through here; no other file reads the user's Plant or Warehouse attributes.
 *
 * The scope comes from the authenticated user, never from the browser: Admin is unrestricted; a SAP sign-in user
 * gets the Plant and WarehouseNumber attributes derived at sign-in from the SAP authorization data of their roles
 * (srv/auth/sapRoleMapper.js, srv/auth/sessionCookie.js), a mock or XSUAA user from its own attributes. "*" means every plant or warehouse, as
 * SAP's own "*" authorization value. MM, SD and PM have no plant scope in the app; they rely on SAP's own checks.
 *
 * Database RoleScope / UserScope rows (srv/auth/dbScopeContext.js, recorded by capEnforcer before each handler)
 * narrow both scopes further: the result is the intersection, and a "*" attribute becomes the DB list. With no DB
 * rows for a dimension the attribute scope applies unchanged (scan finding #5, 2026-12-08).
 *
 * Until 2026-12-04 this lived in srv/wm/handling-unit/plantScope.js, srv/wm/readScope.js and
 * srv/wm/mib-label/warehouseScope.js, with copies in the LE outbound delivery code.
 */

const { httpError } = require('../integration/s4hana/sapKey');
const { getDbScope } = require('./dbScopeContext');

const ALL = '*';
const LGNUM_PATTERN = /^[A-Z0-9]{1,3}$/;

/**
 * The seven confirmed SAP Plant (WERKS) to Warehouse (LGNUM) pairs from T320 (READ-ONLY RFC_READ_TABLE, 2026-12-04,
 * audit L4). Used only when a user has no warehouse attribute of their own. Plant 1000 has no T320 row and is not
 * mapped.
 */
const DEFAULT_PLANT_TO_WAREHOUSE = Object.freeze({
  '1110': Object.freeze(['W10']),
  '1120': Object.freeze(['W01']),
  '1130': Object.freeze(['W12']),
  '1600': Object.freeze(['W01']),
  '1610': Object.freeze(['W02']),
  '1640': Object.freeze(['W05']),
  '2100': Object.freeze(['W26'])
});

const isAdmin = (user) => Boolean(user && typeof user.is === 'function' && user.is('Admin'));

/**
 * Narrows an attribute scope by the DB scope of one dimension. null = unrestricted on that side.
 *
 * @param {string[]|null} attributeScope
 * @param {string[]|null|undefined} dbScope
 * @returns {string[]|null}
 */
function narrowByDbScope(attributeScope, dbScope) {
  if (!Array.isArray(dbScope)) return attributeScope;
  if (attributeScope === null) return [...dbScope];
  return attributeScope.filter((code) => dbScope.includes(code));
}

// ---------------------------------------------------------------------------------------------------------------
// Plants
// ---------------------------------------------------------------------------------------------------------------

/**
 * The plant codes of the user's Plant attribute, trimmed and upper-cased, blanks dropped ("*" kept as is).
 *
 * @param {object} user  the CAP request user (req.user)
 * @returns {string[]}
 */
function ownPlants(user) {
  const attr = user && user.attr && user.attr.Plant;
  return [].concat(attr || []).map((p) => String(p).trim().toUpperCase()).filter(Boolean);
}

/**
 * The plants a user may access.
 *   null  -> Admin, or a Plant attribute holding "*" (all plants)
 *   []    -> no plants (a non-Admin with no, empty, or blank Plant attribute sees nothing)
 *   [..]  -> exactly those plant codes, trimmed + upper-cased (a malformed value simply matches no real plant)
 *
 * @param {object} user  the CAP request user (req.user)
 * @returns {string[]|null}
 */
function plantScope(user) {
  if (isAdmin(user)) return null;
  const plants = ownPlants(user);
  return narrowByDbScope(plants.includes(ALL) ? null : plants, getDbScope(user)?.plants);
}

/**
 * For the plant selectors (getPlantContext): the user's plants. An Admin (unrestricted) may still have a Plant
 * attribute, which pre-selects it.
 *
 * @param {object} user
 * @returns {{plants: string[], unrestricted: boolean}}
 */
function plantContext(user) {
  const scope = plantScope(user);
  return { plants: scope === null ? ownPlants(user) : scope, unrestricted: scope === null };
}

function plantClause(allowedPlants) {
  if (allowedPlants.length === 0) return [{ val: 1 }, '=', { val: 0 }];
  return [
    { ref: ['Plant'] },
    'in',
    { list: allowedPlants.map((plant) => ({ val: plant })) }
  ];
}

/** Add the authenticated user's plant scope to an OData SELECT CQN. */
function applyPlantScope(query, allowedPlants) {
  if (allowedPlants === null) return query;
  const select = query?.SELECT;
  if (!select) throw new TypeError('ReservationEntries READ requires a SELECT query');
  const clause = plantClause(allowedPlants);
  select.where = select.where?.length
    ? [{ xpr: select.where }, 'and', { xpr: clause }]
    : clause;
  return query;
}

function isPlantAllowed(plant, allowedPlants) {
  if (allowedPlants === null) return true;
  const normalized = String(plant || '').trim().toUpperCase();
  return Boolean(normalized) && allowedPlants.includes(normalized);
}

/**
 * For a non-Admin: every plant readPlants() reports from SAP must be in the user's scope. A plant named by the request
 * proves nothing, so a plant that cannot be read refuses the action (503) rather than letting it through.
 *
 * options.read (audit F11, 2026-12-08): the same check before a read. No plant at all then means the document does not
 * exist (404 "<What> was not found in S/4HANA."), and the 503 text does not speak of posting.
 *
 * @param {object} user
 * @param {() => Promise<string[]>} readPlants
 * @param {string} what  e.g. "delivery 80000001"
 * @param {{read?: boolean}} [options]
 */
async function assertPlantsInScope(user, readPlants, what, options = {}) {
  const allowedPlants = plantScope(user);
  if (allowedPlants === null) return;
  const refuse = (status, message) => Object.assign(new Error(message), { status, statusCode: status, $sanitize: false }); // see srv/common/visibleError.js
  const unreadable = options.read
    ? `The plant of ${what} could not be read from SAP. Try again.`
    : `The plant of ${what} could not be read from SAP; nothing was posted (NOT posted). Try again.`;
  let plants;
  try {
    plants = await readPlants();
  } catch (err) {
    if (err.status >= 400 && err.status < 500) throw err;
    throw refuse(503, unreadable);
  }
  if (options.read && !plants.length) {
    throw refuse(404, `${what.charAt(0).toUpperCase()}${what.slice(1)} was not found in S/4HANA.`);
  }
  if (!plants.length || plants.some((plant) => !String(plant || '').trim())) {
    throw refuse(503, unreadable);
  }
  const outside = plants.find((plant) => !isPlantAllowed(plant, allowedPlants));
  if (outside) throw refuse(403, `Plant ${outside} is outside the authenticated user's plant scope`);
}

// ---------------------------------------------------------------------------------------------------------------
// Warehouses (Material Issued To Batch Sticker)
// ---------------------------------------------------------------------------------------------------------------

/**
 * Extracts and normalizes warehouse strings into a clean, unique array of 1-3 alphanumeric codes.
 *
 * @param {string|string[]} rawValues
 * @returns {string[]}
 */
function normalizeWarehouses(rawValues) {
  const list = Array.isArray(rawValues) ? rawValues : [rawValues];
  const normalized = [];
  for (const item of list) {
    if (item === null || item === undefined) continue;
    const s = String(item).trim().toUpperCase();
    if (LGNUM_PATTERN.test(s) && !normalized.includes(s)) {
      normalized.push(s);
    }
  }
  return normalized;
}

/**
 * The warehouse numbers the user may access (Finding SEC-01):
 *   - Admin -> null (unrestricted).
 *   - Non-Admin: the explicit warehouse attribute (WarehouseNumber, Warehouse, LGNUM; "*" -> null); without one, the
 *     warehouses of the user's plants from the Plant -> Warehouse mapping (T320). A Plant code is NEVER treated as a
 *     warehouse code. Neither -> [] (fail closed).
 *   - Warehouse numbers are upper-cased, trimmed and must match /^[A-Z0-9]{1,3}$/.
 *
 * @param {object} user - The CAP request user (req.user)
 * @param {object} [plantToWarehouseMap=DEFAULT_PLANT_TO_WAREHOUSE] - Authoritative plant-to-warehouse mapping
 * @returns {string[]|null} - Array of authorized warehouse numbers, or null for unrestricted Admin
 */
function warehouseScope(user, plantToWarehouseMap = DEFAULT_PLANT_TO_WAREHOUSE) {
  if (isAdmin(user)) return null;
  return narrowByDbScope(attributeWarehouseScope(user, plantToWarehouseMap), getDbScope(user)?.warehouses);
}

function attributeWarehouseScope(user, plantToWarehouseMap) {
  if (!user || !user.attr) return [];

  // 1. Explicit user warehouse attributes (WarehouseNumber, Warehouse, LGNUM)
  const explicitWh = user.attr.WarehouseNumber || user.attr.Warehouse || user.attr.LGNUM;
  if (explicitWh !== undefined && explicitWh !== null) {
    if ([].concat(explicitWh).some((w) => String(w).trim() === ALL)) return null;
    const warehouses = normalizeWarehouses(explicitWh);
    if (warehouses.length > 0) return warehouses;
  }

  // 2. Server-side mapping from the user's plants (T320 configuration)
  const plants = ownPlants(user);
  if (plants.length > 0) {
    const derived = new Set();
    const map = plantToWarehouseMap || DEFAULT_PLANT_TO_WAREHOUSE;
    for (const plant of plants) {
      const mappedWarehouses = map[plant];
      if (Array.isArray(mappedWarehouses)) {
        for (const wh of mappedWarehouses) {
          const cleanWh = String(wh).trim().toUpperCase();
          if (LGNUM_PATTERN.test(cleanWh)) derived.add(cleanWh);
        }
      }
    }
    return Array.from(derived);
  }

  // 3. Non-Admin with no warehouse or mapped plant attributes is authorized for no warehouses
  return [];
}

/**
 * Checks whether a specific warehouse is permitted under the given warehouse scope.
 *
 * @param {string} warehouse - Requested warehouse number (e.g. 'W01')
 * @param {string[]|null} allowedWarehouses - Authorized scope (null = unrestricted Admin)
 * @returns {boolean}
 */
function isWarehouseAllowed(warehouse, allowedWarehouses) {
  if (allowedWarehouses === null) return true;
  if (!Array.isArray(allowedWarehouses)) return false;
  const normalized = String(warehouse || '').trim().toUpperCase();
  return Boolean(normalized) && allowedWarehouses.includes(normalized);
}

/**
 * Asserts that the requested warehouse is permitted; throws HTTP 403 if unauthorized.
 *
 * @param {string} warehouse - Requested warehouse number
 * @param {string[]|null} allowedWarehouses - Authorized scope (null = unrestricted Admin)
 * @throws {Error} - 403 Forbidden if not authorized
 */
function assertWarehouseAllowed(warehouse, allowedWarehouses) {
  if (!isWarehouseAllowed(warehouse, allowedWarehouses)) {
    const clean = String(warehouse || '').trim().toUpperCase();
    const err = httpError(403, `Warehouse ${clean || '(none)'} is outside the user's authorized warehouse scope.`);
    err.statusCode = 403;
    err.$sanitize = false;
    throw err;
  }
}

module.exports = {
  ownPlants,
  narrowByDbScope,
  plantScope,
  plantContext,
  applyPlantScope,
  isPlantAllowed,
  assertPlantsInScope,
  warehouseScope,
  isWarehouseAllowed,
  assertWarehouseAllowed,
  DEFAULT_PLANT_TO_WAREHOUSE
};
