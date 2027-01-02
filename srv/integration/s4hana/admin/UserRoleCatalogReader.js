'use strict';

/**
 * UserRoleCatalogReader
 *
 * Strictly READ-ONLY PFCG role catalog reader via RFC_READ_TABLE.
 * Verified on DS4/220 (2027-01-02):
 *   - AGR_DEFINE: MANDT, AGR_NAME, PARENT_AGR (>5,000 rows; always filter server-side with ROWCOUNT)
 *   - AGR_TEXTS:  MANDT, AGR_NAME, SPRAS, LINE, TEXT (LINE = '00000' holds role title; SPRAS = 'E' English)
 *   - AGR_AGRS:   MANDT, AGR_NAME, CHILD_AGR (presence of rows marks a composite role)
 *
 * NOTE: DS4/220 RFC_READ_TABLE rejects nested parenthesized WHERE clauses with OPTION_NOT_VALID.
 * All chunked OR queries stay flat and <= 72 characters per OPTIONS.TEXT line.
 */

const { preserveSapError, sapAuthFailureStatus } = require('../S4HttpErrors');
const { sapLiteral } = require('./UserHistoryReader');

const DEFAULT_MAX_ROWS = 50;
const MAX_CATALOG_ROWS = 200;
const MAX_OPTION_LINE = 72;
const ROLE_NAME_PATTERN = /^[A-Z0-9_:/.-]{1,30}$/;
const SEARCH_PATTERN = /^[A-Z0-9_:/.*-]{0,30}$/;

const trim = (value) => String(value == null ? '' : value).trim();

function sanitizeRolePattern(search) {
  const clean = trim(search).toUpperCase().replace(/['"]/g, '');
  if (!clean) return '';
  if (!SEARCH_PATTERN.test(clean)) {
    throw Object.assign(new Error('search contains invalid characters for SAP role names'), { status: 400 });
  }
  const core = clean.replace(/\*/g, '%');
  return core.includes('%') ? core : `%${core}%`;
}

/**
 * Builds flat OR WHERE lines (each <= 72 chars) accepted by DS4/220 RFC_READ_TABLE.
 * @param {string} field
 * @param {string[]} values
 * @returns {string[]}
 */
function buildFlatOrOptions(field, values) {
  const clean = [...new Set((values || []).map((v) => trim(v).toUpperCase()).filter(Boolean))];
  if (!clean.length) return [];
  const lines = [];
  let current = '';
  for (const val of clean) {
    const clause = `${field} = '${sapLiteral(val)}'`;
    const candidate = current ? `${current} OR ${clause}` : clause;
    if (candidate.length <= MAX_OPTION_LINE) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      // DS4/220 RFC_READ_TABLE concatenates OPTIONS lines without inserting whitespace.
      current = lines.length > 0 ? ` OR ${clause}` : clause;
    }
  }
  if (current) lines.push(current);
  return lines;
}

/** Splits values into batches small enough for a flat RFC_READ_TABLE OR query. */
function chunkRoleNames(names, batchSize = 15) {
  const unique = [...new Set((names || []).map((n) => trim(n).toUpperCase()).filter(Boolean))];
  const batches = [];
  for (let i = 0; i < unique.length; i += batchSize) {
    batches.push(unique.slice(i, i + batchSize));
  }
  return batches;
}

function handleTableError(err, table) {
  if (err && (err.status === 403 || err.code === 'SAP_TABLE_NOT_AUTHORIZED' || sapAuthFailureStatus(err))) {
    throw preserveSapError(err, err.message || `Not authorized to read SAP table ${table}`, { fallbackStatus: 403 });
  }
  throw Object.assign(new Error(`Failed to read SAP role table ${table}: ${err.message || err}`), {
    status: 502,
    cause: err,
  });
}

async function readRowsFromCall(call, table, fields, whereLines, rowCount = 0) {
  const params = {
    QUERY_TABLE: table,
    DELIMITER: '|',
    FIELDS: fields.map((FIELDNAME) => ({ FIELDNAME })),
    OPTIONS: (whereLines || []).map((TEXT) => ({ TEXT })),
  };
  if (rowCount > 0) params.ROWCOUNT = rowCount;

  let res;
  try {
    res = await call('RFC_READ_TABLE', params);
  } catch (err) {
    if (err && (err.key === 'TABLE_WITHOUT_DATA' || String(err.message || '').includes('TABLE_WITHOUT_DATA'))) {
      return [];
    }
    handleTableError(err, table);
  }
  const returnedFields = (res && res.FIELDS ? res.FIELDS : fields.map((FIELDNAME) => ({ FIELDNAME })))
    .map((f) => trim(f.FIELDNAME));
  return (res && res.DATA ? res.DATA : []).map((entry) => {
    const parts = String(entry.WA || '').split('|');
    const row = {};
    returnedFields.forEach((name, idx) => {
      row[name] = trim(parts[idx]);
    });
    return row;
  });
}

async function readDescriptionsAndComposites(call, roleNames) {
  const descriptions = new Map();
  const composites = new Set();
  for (const batch of chunkRoleNames(roleNames)) {
    const where = buildFlatOrOptions('AGR_NAME', batch);
    // Run sequentially: node-rfc shares one stateful connection per session.
    const textRows = await readRowsFromCall(call, 'AGR_TEXTS', ['AGR_NAME', 'SPRAS', 'LINE', 'TEXT'], where);
    const compRows = await readRowsFromCall(call, 'AGR_AGRS', ['AGR_NAME', 'CHILD_AGR'], where);
    for (const row of textRows) {
      const name = trim(row.AGR_NAME).toUpperCase();
      if (!name) continue;
      const lang = trim(row.SPRAS).toUpperCase();
      const line = trim(row.LINE);
      if (lang === 'E' && line === '00000' && row.TEXT) {
        descriptions.set(name, trim(row.TEXT));
      } else if (!descriptions.has(name) && line === '00000' && row.TEXT) {
        descriptions.set(name, trim(row.TEXT));
      }
    }
    for (const row of compRows) {
      const parent = trim(row.AGR_NAME).toUpperCase();
      if (parent && trim(row.CHILD_AGR)) composites.add(parent);
    }
  }
  return { descriptions, composites };
}

function classifyRole(parentRole, isComposite) {
  if (isComposite) return 'composite';
  if (parentRole) return 'derived';
  return 'single';
}

/**
 * Search available PFCG roles from AGR_DEFINE, enriched with AGR_TEXTS and AGR_AGRS.
 * @param {object} rfc
 * @param {{search?: string, maxRows?: number, roleType?: string}} [params]
 * @returns {Promise<Array<{name: string, description: string, roleType: string, parentRole: string}>>}
 */
async function listAvailableRoles(rfc, { search = '', maxRows = DEFAULT_MAX_ROWS, roleType = '' } = {}) {
  const limit = Math.min(Math.max(Number(maxRows) || DEFAULT_MAX_ROWS, 1), MAX_CATALOG_ROWS);
  const typeFilter = trim(roleType).toLowerCase();
  if (typeFilter && !['single', 'composite', 'derived'].includes(typeFilter)) {
    throw Object.assign(new Error('roleType must be single, composite, or derived'), { status: 400 });
  }
  const likePattern = sanitizeRolePattern(search);
  const where = likePattern ? [`AGR_NAME LIKE '${sapLiteral(likePattern)}'`] : [];
  // Fetch extra rows when filtering by roleType so callers still get up to `limit` matching rows.
  const fetchLimit = typeFilter ? Math.min(limit * 3, 500) : limit;

  return rfc.session(async (call) => {
    const defRows = await readRowsFromCall(call, 'AGR_DEFINE', ['AGR_NAME', 'PARENT_AGR'], where, fetchLimit);
    const names = defRows.map((r) => trim(r.AGR_NAME).toUpperCase()).filter(Boolean);
    if (!names.length) return [];

    const { descriptions, composites } = await readDescriptionsAndComposites(call, names);
    const roles = defRows
      .map((row) => {
        const name = trim(row.AGR_NAME).toUpperCase();
        const parentRole = trim(row.PARENT_AGR).toUpperCase();
        const type = classifyRole(parentRole, composites.has(name));
        return {
          name,
          description: descriptions.get(name) || '',
          roleType: type,
          parentRole,
        };
      })
      .filter((r) => r.name && (!typeFilter || r.roleType === typeFilter))
      .sort((a, b) => a.name.localeCompare(b.name))
      .slice(0, limit);
    return roles;
  });
}

/**
 * Verifies a single PFCG role exists in AGR_DEFINE inside an existing RFC session.
 * Never creates or modifies role definitions.
 * @param {Function} call - active RFC session caller
 * @param {string} roleName
 * @returns {Promise<{name: string, description: string, roleType: string, parentRole: string}>}
 */
async function verifyRoleExistsInCall(call, roleName) {
  const cleanName = trim(roleName).toUpperCase();
  if (!ROLE_NAME_PATTERN.test(cleanName)) {
    throw Object.assign(new Error('roleName contains invalid characters'), { status: 400 });
  }
  const defRows = await readRowsFromCall(
    call,
    'AGR_DEFINE',
    ['AGR_NAME', 'PARENT_AGR'],
    [`AGR_NAME = '${sapLiteral(cleanName)}'`],
    1
  );
  if (!defRows.length) {
    throw Object.assign(new Error(`SAP PFCG role '${cleanName}' does not exist`), { status: 404 });
  }
  const { descriptions, composites } = await readDescriptionsAndComposites(call, [cleanName]);
  const parentRole = trim(defRows[0].PARENT_AGR).toUpperCase();
  return {
    name: cleanName,
    description: descriptions.get(cleanName) || '',
    roleType: classifyRole(parentRole, composites.has(cleanName)),
    parentRole,
  };
}

module.exports = {
  DEFAULT_MAX_ROWS,
  MAX_CATALOG_ROWS,
  ROLE_NAME_PATTERN,
  sanitizeRolePattern,
  buildFlatOrOptions,
  chunkRoleNames,
  readRowsFromCall,
  classifyRole,
  listAvailableRoles,
  verifyRoleExistsInCall,
};
