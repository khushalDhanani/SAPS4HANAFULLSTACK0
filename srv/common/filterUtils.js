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

const _isWord = (token, word) => typeof token === 'string' && token.toLowerCase() === word;

/** The where tokens with every '(' ... ')' run turned into one { xpr } token, as CAP's own parser writes it. */
function _groupParentheses(tokens) {
  const levels = [[]];
  for (const token of tokens) {
    if (token === '(') levels.push([]);
    else if (token === ')' && levels.length > 1) {
      const xpr = levels.pop();
      levels[levels.length - 1].push({ xpr });
    } else levels[levels.length - 1].push(token);
  }
  return levels[0];
}

function _unsupportedFilter(fieldName) {
  return Object.assign(new Error(`The filter on ${fieldName} is not supported: give one value, without "or", "not" or "in".`), { status: 400, statusCode: 400, code: '400' });
}

/**
 * Collects the values `fieldName` must equal. A caller can pass on one value only, so a comparison that does not hold
 * for every row (inside an "or" or "not", or an "in" list) is refused: using its first value returned wrong rows.
 */
function _collectEquals(tokens, fieldName, mustHold, values) {
  const always = mustHold && !tokens.some((token) => _isWord(token, 'or'));
  tokens.forEach((token, i) => {
    const holds = always && !_isWord(tokens[i - 1], 'not');
    if (Array.isArray(token?.xpr)) {
      _collectEquals(_groupParentheses(token.xpr), fieldName, holds, values);
      return;
    }
    if (token !== fieldName && token?.ref?.[0] !== fieldName) return;
    const operator = tokens[i + 1];
    if (_isWord(operator, 'in')) throw _unsupportedFilter(fieldName);
    if ((operator !== '=' && operator !== '==') || tokens[i + 2] === undefined) return;
    if (!holds) throw _unsupportedFilter(fieldName);
    const value = _normalizeValue(tokens[i + 2]);
    if (value !== '') values.add(value);
  });
}

const _badFilter = (message) => Object.assign(new Error(message), { status: 400, statusCode: 400, code: '400' });

/**
 * Refuses (400) a $filter the handler cannot apply. Without it the unknown part was dropped and too many rows came back.
 * Reads CAP's parsed where; "or" may join contains(...) terms only, as the search fields of the lists do.
 *
 * @param {import('@sap/cds').Request} req
 * @param {{ equals?: string[], notEquals?: Object<string, string[]|true>, contains?: string[] }} supported - the fields per
 *   comparison; for notEquals the values the handler knows, or true for any
 */
function assertFilterSupported(req, { equals = [], notEquals = {}, contains = [] }) {
  const fieldOf = (token) => token?.ref?.[token.ref.length - 1];

  /** Checks one level; returns how many parts of it hold a contains(...) term. */
  const check = (list, underOr) => {
    const tokens = _groupParentheses(list);
    const or = tokens.some((t) => _isWord(t, 'or'));
    if (tokens.some((t) => _isWord(t, 'not'))) throw _badFilter('A filter with "not" is not supported here.');
    let searches = 0;
    for (let i = 0; i < tokens.length; i++) {
      const token = tokens[i];
      if (Array.isArray(token?.xpr)) {
        if (check(token.xpr, underOr || or)) searches++;
      } else if (token?.func) {
        const arg = token.args?.[0];
        const field = fieldOf(arg?.func ? arg.args?.[0] : arg);
        if (String(token.func).toLowerCase() !== 'contains' || !contains.includes(field)) {
          throw _badFilter(`Filtering with ${token.func}(${field || ''}) is not supported here.`);
        }
        searches++;
      } else if (token?.ref) {
        const field = fieldOf(token);
        const operator = tokens[i + 1];
        const value = _normalizeValue(tokens[i + 2]);
        const known = notEquals[field];
        const ok = operator === '=' ? equals.includes(field) && value !== ''
          : (operator === '!=' || operator === '<>') && (known === true || Boolean(known?.includes(value)));
        if (!ok || underOr || or) throw _badFilter(`This filter on ${field} is not supported here.`);
        i += 2;
      }
    }
    if (searches > 1 && tokens.some((t) => _isWord(t, 'and'))) throw _badFilter('Only one search term is supported in a filter.');
    return searches;
  };

  const where = req?.query?.SELECT?.where;
  if (Array.isArray(where) && where.length > 0) check(where, false);
}

/**
 * Sorts rows computed here by the request's $orderby, before the page is cut. Empty values come first, as in SAP.
 *
 * @param {Array<Object>} items
 * @param {import('@sap/cds').Request} req
 * @returns {Array<Object>}
 */
function applyOrderBy(items, req) {
  const order = (req?.query?.SELECT?.orderBy || []).filter((o) => o?.ref);
  if (!Array.isArray(items) || order.length === 0) return items;
  return [...items].sort((a, b) => {
    for (const { ref, sort } of order) {
      const field = ref[ref.length - 1];
      const [x, y] = [String(a[field] ?? ''), String(b[field] ?? '')];
      if (x !== y) return (x < y ? -1 : 1) * (sort === 'desc' ? -1 : 1);
    }
    return 0;
  });
}

/**
 * The key of a request for one document: read by key, or a $filter that is only `key eq value`. Any other filter gives
 * null, so the caller reads the list with the whole filter.
 *
 * @param {import('@sap/cds').Request} req
 * @param {string} keyName
 * @returns {string|null}
 */
function extractKeyLookup(req, keyName) {
  const where = req?.query?.SELECT?.where;
  if (Array.isArray(where) && where.length > 0 && !(where.length === 3 && where[1] === '=')) return null;
  return extractFilterParam(req, keyName);
}

/**
 * Extracts a single filter parameter value from a CAP request.
 *
 * Checks in order:
 *  1. req.data[fieldName]
 *  2. req.params (as object { fieldName: val } or first primitive parameter)
 *  3. req.query.SELECT.where array
 *  4. The raw $filter in the request URL (rawFilterOf), when there is no parsed where
 *
 * Throws a 400 error when the where compares the field in a way one value cannot stand for ("or", "not", "in").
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

  // 3. CAP SELECT.where AST array: CAP's parsed $filter, so the URL is not read again
  const where = req.query?.SELECT?.where;
  if (Array.isArray(where) && where.length > 0) {
    const values = new Set();
    _collectEquals(_groupParentheses(where), fieldName, true, values);
    if (values.size > 1) throw _unsupportedFilter(fieldName);
    return values.size ? [...values][0] : null;
  }

  // 4. The raw $filter in the request URL
  const rawFilter = rawFilterOf(req);
  if (rawFilter) {
    const re = new RegExp(`\\b${fieldName}\\s+eq\\s+['"]?([^'"&\\s)]+)['"]?`, 'i');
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
  extractKeyLookup,
  assertFilterSupported,
  applyOrderBy,
  extractIfMatch,
  applyPaging,
  applyWhere,
  compileWhere,
  odataString,
  rawFilterOf,
  withoutLiterals
};
