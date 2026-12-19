/**
 * Shared Query Filter and Parameter Extraction Utilities for CAP Handlers
 *
 * Provides centralized extraction of OData filter parameters and primary keys
 * across req.data, req.params, req.query.SELECT.where, and raw OData $filter options.
 */

/**
 * Normalizes a raw where-clause token value to a clean string or primitive value.
 *
 * @param {any} val
 * @returns {string|any}
 */
function _normalizeValue(val) {
  if (val === undefined || val === null) return '';
  if (typeof val === 'object') {
    return val.val !== undefined ? String(val.val).trim() : (val.ref ? String(val.ref[0]).trim() : '');
  }
  return String(val).replace(/^['"]|['"]$/g, '').trim();
}

/**
 * Extracts a single filter parameter value from a CAP request.
 *
 * Checks in order:
 *  1. req.data[fieldName]
 *  2. req.params (as object { fieldName: val } or first primitive parameter)
 *  3. req.query.SELECT.where array
 *  4. The raw $filter in the request URL (rawFilterOf)
 *
 * @param {import('@sap/cds').Request} req - The CAP request object
 * @param {string} fieldName - The parameter name to extract (e.g., 'Plant', 'Warehouse', 'OrderNo')
 * @returns {string|null} The extracted parameter value or null if not found
 */
function extractFilterParam(req, fieldName) {
  if (!req || !fieldName) return null;

  // 1. Direct payload in req.data
  if (req.data && req.data[fieldName] !== undefined && req.data[fieldName] !== null) {
    const s = String(req.data[fieldName]).trim();
    if (s !== '') return s;
  }

  // 2. Bound key parameters in req.params (e.g. ['0000000010'] or [{ SalesInquiry: '0000000010' }])
  if (Array.isArray(req.params) && req.params.length > 0) {
    const firstParam = req.params[0];
    if (firstParam && typeof firstParam === 'object' && firstParam[fieldName] !== undefined && firstParam[fieldName] !== null) {
      const s = String(firstParam[fieldName]).trim();
      if (s !== '') return s;
    } else if ((typeof firstParam === 'string' || typeof firstParam === 'number') && req.params.length === 1) {
      const s = String(firstParam).trim();
      if (s !== '') return s;
    }
  }

  // 3. CAP SELECT.where AST array
  const where = req.query?.SELECT?.where;
  if (Array.isArray(where)) {
    for (let i = 0; i < where.length; i++) {
      const token = where[i];
      const isMatch = (token === fieldName) || (token && typeof token === 'object' && token.ref && token.ref[0] === fieldName);
      if (isMatch && (where[i + 1] === '=' || where[i + 1] === '==') && where[i + 2] !== undefined) {
        const val = _normalizeValue(where[i + 2]);
        if (val !== '') return val;
      }
    }
  }

  // 4. The raw $filter in the request URL
  const rawFilter = rawFilterOf(req);
  if (rawFilter) {
    const re = new RegExp(`${fieldName}\\s+eq\\s+['"]?([^'"&\\s)]+)['"]?`, 'i');
    const m = rawFilter.match(re);
    if (m && m[1]) return m[1].trim();
  }

  return null;
}

/**
 * Extracts multiple filter parameters from a CAP request in a single call.
 *
 * @param {import('@sap/cds').Request} req - The CAP request object
 * @param {string[]} fieldNames - List of parameter names to extract
 * @returns {Record<string, string>} An object mapping each fieldName to its extracted string value (or empty string if not found)
 */
function extractFilterParams(req, fieldNames) {
  const result = {};
  if (!Array.isArray(fieldNames)) return result;

  for (const field of fieldNames) {
    result[field] = extractFilterParam(req, field) || '';
  }
  return result;
}

/**
 * Extracts If-Match or ETag concurrency tokens from a CAP request or options object.
 *
 * Checks in order:
 *  1. req.ifMatch / req.etag
 *  2. req.headers['if-match'] / req.headers['If-Match']
 *  3. req.req.headers['if-match'] / req.req.headers['If-Match'] (Express IncomingMessage)
 *  4. req._.req.headers['if-match'] / req._.req.headers['If-Match']
 *  5. req.data.ETag / req.data.etag / req.data['@odata.etag']
 *
 * @param {import('@sap/cds').Request|Object} req
 * @returns {string|null} The extracted If-Match / ETag string or null
 */
function extractIfMatch(req) {
  if (!req || typeof req !== 'object') return null;

  // 1. Direct property on options/req
  if (typeof req.ifMatch === 'string' && req.ifMatch.trim() !== '') return req.ifMatch.trim();
  if (typeof req.etag === 'string' && req.etag.trim() !== '') return req.etag.trim();

  // 2. req.headers (Express normalized headers or CAP headers)
  if (req.headers && typeof req.headers === 'object') {
    const h = req.headers['if-match'] || req.headers['If-Match'];
    if (typeof h === 'string' && h.trim() !== '') return h.trim();
  }

  // 3. Express req on req.req or req._.req
  const httpReq = req.req || req._?.req;
  if (httpReq && httpReq.headers && typeof httpReq.headers === 'object') {
    const h = httpReq.headers['if-match'] || httpReq.headers['If-Match'];
    if (typeof h === 'string' && h.trim() !== '') return h.trim();
  }

  // 4. In req.data (payload property)
  if (req.data && typeof req.data === 'object') {
    const d = req.data.ETag || req.data.etag || req.data['@odata.etag'];
    if (typeof d === 'string' && d.trim() !== '') return d.trim();
  }

  return null;
}

/**
 * The page a CAP request asks for: `top` (rows, or null for all) and `skip`, from SELECT.limit (CAP's parsed $top / $skip).
 *
 * @param {import('@sap/cds').Request} req
 * @returns {{ top: number|null, skip: number }}
 */
function pagingOf(req) {
  const limitObj = req?.query?.SELECT?.limit;
  let rows = null;
  let offset = 0;

  if (limitObj) {
    if (limitObj.rows !== undefined) {
      rows = typeof limitObj.rows === 'object' && limitObj.rows !== null && 'val' in limitObj.rows
        ? Number(limitObj.rows.val)
        : Number(limitObj.rows);
    }
    if (limitObj.offset !== undefined) {
      offset = typeof limitObj.offset === 'object' && limitObj.offset !== null && 'val' in limitObj.offset
        ? Number(limitObj.offset.val)
        : Number(limitObj.offset);
    }
  }

  return { top: rows !== null && !isNaN(rows) && rows >= 0 ? rows : null, skip: Math.max(0, offset || 0) };
}

const countRequested = (req) => Boolean(req?.query?.SELECT?.count);

/**
 * A page that SAP already cut: sets the OData $count to SAP's total when the request asked for it.
 *
 * @param {Array} rows
 * @param {number} count - total rows matching the filter in SAP
 * @param {import('@sap/cds').Request} req
 * @returns {Array}
 */
function withCount(rows, count, req) {
  if (countRequested(req)) rows.$count = count;
  return rows;
}

/**
 * Applies pagination ($top, $skip) and @odata.count to an array of results based on req.query.
 *
 * @param {Array} items
 * @param {import('@sap/cds').Request} req
 * @returns {Array}
 */
function applyPaging(items, req) {
  if (!Array.isArray(items)) return items;

  const totalCount = items.$count !== undefined ? items.$count : items.length;
  const { top: rows, skip: offset } = pagingOf(req);

  let result = items;
  if (rows !== null && !isNaN(rows) && rows >= 0) {
    const start = Math.max(0, offset || 0);
    result = items.slice(start, start + rows);
  } else if (offset > 0) {
    result = items.slice(offset);
  }

  // Preserve or set $count if count was requested or already present
  if (countRequested(req) || items.$count !== undefined) {
    result.$count = totalCount;
  }

  return result;
}

/**
 * Formats a value as an OData string literal (Edm.String).
 * Encloses the value in single quotes and escapes embedded single quotes by doubling them (' -> '').
 *
 * @param {any} val - The input value to format as an OData string literal
 * @returns {string} The escaped OData string literal, e.g. "'O''Neill'"
 */
function odataString(val) {
  if (val === undefined || val === null) return "''";
  return `'${String(val).replace(/'/g, "''")}'`;
}

/**
 * The request URL, decoded, for reading `$filter` text that CAP's parsed query does not keep as written
 * (a `contains(...)` term, an `ne` exclusion). CAP 10 sets no `req._queryOptions`; a bare '%' never gets here,
 * because CAP answers 400 first (test/integration/sdRawFilter.test.js).
 *
 * @param {import('@sap/cds').Request} req
 * @returns {string}
 */
function rawFilterOf(req) {
  return req?.req?.url ? decodeURIComponent(req.req.url) : '';
}

/**
 * A request URL for the log with every OData string value blanked ('…'), plain or URL-encoded (%27):
 * a $filter can hold what the user typed into a search, such as a customer name. The structure stays readable.
 *
 * @param {string} url
 * @returns {string}
 */
function withoutLiterals(url) {
  return String(url ?? '')
    .replace(/'(?:[^']|'')*'/g, "'…'")
    .replace(/%27(?:(?!%27).|%27%27)*%27/gi, "'…'");
}

const { applyWhere, compileWhere } = require('./cqnFilterEvaluator');

module.exports = {
  pagingOf,
  withCount,
  extractFilterParam,
  extractFilterParams,
  extractIfMatch,
  applyPaging,
  applyWhere,
  compileWhere,
  odataString,
  rawFilterOf,
  withoutLiterals
};
