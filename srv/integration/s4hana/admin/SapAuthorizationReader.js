'use strict';

/**
 * SapAuthorizationReader
 *
 * Reads S/4HANA user master lifecycle, PFCG role assignments, and AGR_1252 organizational scopes
 * strictly within srv/integration/s4hana/:
 *   1. RFC-first (full truth when SAP NW RFC SDK is available):
 *      - USR02 (BNAME, USTYP, UFLAG, GLTGV, GLTGB, TRDAT, LTIME — password hashes strictly excluded)
 *      - USER_ADDR (BNAME, NAME_TEXTC)
 *      - USH02 incremental change cursor via UserHistoryReader.readUSH02
 *      - AGR_USERS (UNAME, AGR_NAME, FROM_DAT, TO_DAT, EXCLUDE)
 *      - AGR_AGRS (composite -> single role expansion, best-effort)
 *      - AGR_1252 ($WERKS, $LGNUM organizational levels per mapped SAP role)
 *   2. HTTP OData fallback (/sap/opu/odata/iwfnd/USERSERVICE):
 *      - Used only when RFC is unavailable (e.g. hosts without NW RFC SDK).
 *      - Pages UserCollection + per-user /roles with bounded concurrency and transient retries.
 *      - Exposes users & PFCG roles only (no lock/validity/userType/org-level fields); caller marks
 *        lifecycleVerified=false rather than inventing unlocked/unexpired status.
 */

const { RfcClient } = require('../RfcClient');
const { S4HttpClient } = require('../S4HttpClient');
const { sapLiteral, readUSH02 } = require('./UserHistoryReader');
const LOG = require('../../../common/logger')('sap-auth-sync-reader');

const DEFAULT_PAGE_SIZE = 500;
const DEFAULT_HTTP_PAGE_SIZE = 200;
const DEFAULT_HTTP_CONCURRENCY = Math.min(20, Math.max(1, Number(process.env.SAP_SYNC_HTTP_CONCURRENCY) || 10));
const DEFAULT_RETRY_DELAYS_MS = [250, 750];
const MAX_TABLE_CALLS = 10000;

const PLANT_PATTERN = /^[A-Z0-9]{1,4}$/;
const WAREHOUSE_PATTERN = /^[A-Z0-9]{1,3}$/;

function sleep(ms) {
  if (!ms || ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    if (t && typeof t.unref === 'function') t.unref();
  });
}

function isTransientError(err) {
  const status = Number(err && (err.status || err.statusCode || err.response?.status));
  if ([429, 502, 503, 504].includes(status)) return true;
  const code = String((err && err.code) || '').toUpperCase();
  if (['ETIMEDOUT', 'ECONNRESET', 'ECONNREFUSED', 'EAI_AGAIN', 'RFC_TIMEOUT'].includes(code)) return true;
  return Boolean(err && err.timedOut === true);
}

async function withRetries(fn, { retryDelays = DEFAULT_RETRY_DELAYS_MS } = {}) {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      if (attempt >= retryDelays.length || !isTransientError(err)) {
        throw err;
      }
      await sleep(retryDelays[attempt]);
      attempt += 1;
    }
  }
}

/**
 * Formats an OData V2 `/Date(ms)/` literal or ISO date string into YYYYMMDD (UTC).
 */
function formatODataDateToYmd(raw) {
  if (raw === null || raw === undefined || raw === '') return '';
  const text = String(raw).trim();
  const match = text.match(/\/Date\((-?\d+)(?:[+-]\d{4})?\)\//);
  let date;
  if (match) {
    const ms = Number(match[1]);
    if (!Number.isFinite(ms)) return '';
    // SAP unlimited end date 9999-12-31
    if (ms >= 253402214400000) return '99991231';
    date = new Date(ms);
  } else if (/^\d{8}$/.test(text.replace(/-/g, ''))) {
    return text.replace(/-/g, '');
  } else {
    const parsed = Date.parse(text);
    if (!Number.isFinite(parsed)) return '';
    date = new Date(parsed);
  }
  if (Number.isNaN(date.getTime())) return '';
  const y = date.getUTCFullYear();
  if (y <= 1900) return '';
  const m = String(date.getUTCMonth() + 1).padStart(2, '0');
  const d = String(date.getUTCDate()).padStart(2, '0');
  return `${y}${m}${d}`;
}

/**
 * Safely splits an `IN (...)` batch of SAP strings into <=72-char WHERE lines for RFC_READ_TABLE.
 */
function buildOrWhere(field, values = []) {
  const clean = [...new Set(values.map((v) => sapLiteral(v)).filter(Boolean))];
  if (clean.length === 0) return [];
  return clean.map((val, idx) => `${idx === 0 ? '( ' : 'OR '}${field} = '${val}'`).concat([')']);
}

async function readPagedTable(rfc, {
  table,
  fields,
  where = [],
  pageSize = DEFAULT_PAGE_SIZE,
  getSorted = false,
  retryDelays = DEFAULT_RETRY_DELAYS_MS
} = {}) {
  const all = [];
  let rowSkips = 0;
  let calls = 0;
  let previousSig = '';

  while (true) {
    if (++calls > MAX_TABLE_CALLS) {
      throw new Error(`${table} read exceeded max safe call limit (${MAX_TABLE_CALLS})`);
    }
    const rows = await withRetries(
      () => rfc.readTable(table, fields, where, pageSize, rowSkips, getSorted, { allowSystemCredentials: true }),
      { retryDelays }
    );
    if (!Array.isArray(rows) || rows.length === 0) break;

    const sig = JSON.stringify(rows);
    if (sig === previousSig) {
      throw new Error(`${table} paging stalled at rowSkips=${rowSkips}`);
    }
    previousSig = sig;
    all.push(...rows);
    if (rows.length < pageSize) break;
    rowSkips += rows.length;
  }
  return all;
}

class SapAuthorizationReader {
  constructor({ rfcClient, httpClient, pageSize = DEFAULT_PAGE_SIZE, httpConcurrency = DEFAULT_HTTP_CONCURRENCY, retryDelays = DEFAULT_RETRY_DELAYS_MS } = {}) {
    this._rfc = rfcClient || new RfcClient();
    this._http = httpClient || new S4HttpClient();
    this._pageSize = pageSize;
    this._httpConcurrency = httpConcurrency;
    this._retryDelays = retryDelays;
  }

  isRfcAvailable() {
    return Boolean(this._rfc && typeof this._rfc.isAvailable === 'function' && this._rfc.isAvailable());
  }

  /**
   * Reads USR02 (named non-hash columns only) and USER_ADDR full names via RFC_READ_TABLE.
   * When 1..25 usernames are passed (incremental USH02 delta), filters SAP directly via OR batches.
   */
  async readAllUsersViaRfc({ usernames = [] } = {}) {
    const usr02Fields = ['BNAME', 'USTYP', 'UFLAG', 'GLTGV', 'GLTGB', 'TRDAT', 'LTIME'];
    const where = Array.isArray(usernames) && usernames.length > 0 && usernames.length <= 25
      ? buildOrWhere('BNAME', usernames)
      : [];
    const [usrRows, addrRows] = await Promise.all([
      readPagedTable(this._rfc, {
        table: 'USR02',
        fields: usr02Fields,
        where,
        pageSize: this._pageSize,
        getSorted: true,
        retryDelays: this._retryDelays
      }),
      readPagedTable(this._rfc, {
        table: 'USER_ADDR',
        fields: ['BNAME', 'NAME_TEXTC'],
        where,
        pageSize: this._pageSize,
        getSorted: true,
        retryDelays: this._retryDelays
      }).catch((err) => {
        LOG.warn('USER_ADDR read failed; continuing without full names:', err.message);
        return [];
      })
    ]);

    const nameMap = new Map();
    for (const row of addrRows || []) {
      const bname = String(row.BNAME || '').trim().toUpperCase();
      if (bname) nameMap.set(bname, String(row.NAME_TEXTC || '').trim());
    }

    const users = [];
    const seen = new Set();
    for (const row of usrRows || []) {
      const username = String(row.BNAME || '').trim().toUpperCase();
      if (!username || seen.has(username)) continue;
      seen.add(username);
      const uflag = Number(row.UFLAG) || 0;
      users.push({
        username,
        fullName: nameMap.get(username) || '',
        userType: String(row.USTYP || '').trim().toUpperCase(),
        uflag,
        isLocked: uflag !== 0,
        validFrom: String(row.GLTGV || '').trim(),
        validTo: String(row.GLTGB || '').trim(),
        lastLogonDate: String(row.TRDAT || '').trim(),
        lifecycleVerified: true
      });
    }
    return users;
  }

  /**
   * Reads incremental USH02 user-master change records after the given cursor.
   */
  async readUserMasterDeltaViaRfc(cursor = null) {
    const rfcAdapter = {
      readTable: (table, fields, where, rowCount, rowSkips, getSorted) =>
        withRetries(
          () => this._rfc.readTable(table, fields, where, rowCount, rowSkips, getSorted, { allowSystemCredentials: true }),
          { retryDelays: this._retryDelays }
        )
    };
    return readUSH02(rfcAdapter, cursor);
  }

  /**
   * Reads active PFCG user-role assignments (`AGR_USERS`) and expands composite roles (`AGR_AGRS`) best-effort.
   * Rows with `EXCLUDE = 'X'` are ignored cleanly.
   */
  async readUserRolesViaRfc({ usernames = [] } = {}) {
    const rolesByUser = new Map();
    const fields = ['UNAME', 'AGR_NAME', 'FROM_DAT', 'TO_DAT', 'EXCLUDE'];

    let agrUserRows = [];
    if (Array.isArray(usernames) && usernames.length > 0 && usernames.length <= 25) {
      const where = buildOrWhere('UNAME', usernames);
      agrUserRows = await readPagedTable(this._rfc, {
        table: 'AGR_USERS',
        fields,
        where,
        pageSize: this._pageSize,
        getSorted: true,
        retryDelays: this._retryDelays
      });
    } else {
      agrUserRows = await readPagedTable(this._rfc, {
        table: 'AGR_USERS',
        fields,
        pageSize: this._pageSize,
        getSorted: true,
        retryDelays: this._retryDelays
      });
    }

    const compositeChildren = new Map();
    try {
      const compRows = await readPagedTable(this._rfc, {
        table: 'AGR_AGRS',
        fields: ['AGR_NAME', 'CHILD_AGR'],
        pageSize: this._pageSize,
        getSorted: true,
        retryDelays: this._retryDelays
      });
      for (const row of compRows || []) {
        const parent = String(row.AGR_NAME || '').trim().toUpperCase();
        const child = String(row.CHILD_AGR || '').trim().toUpperCase();
        if (!parent || !child) continue;
        if (!compositeChildren.has(parent)) compositeChildren.set(parent, []);
        compositeChildren.get(parent).push(child);
      }
    } catch (err) {
      LOG.warn('AGR_AGRS composite role expansion unavailable; using direct AGR_USERS rows:', err.message);
    }

    for (const row of agrUserRows || []) {
      if (String(row.EXCLUDE || '').trim().toUpperCase() === 'X') continue;
      const uname = String(row.UNAME || '').trim().toUpperCase();
      const agrName = String(row.AGR_NAME || '').trim().toUpperCase();
      if (!uname || !agrName) continue;
      if (!rolesByUser.has(uname)) rolesByUser.set(uname, []);
      const baseEntry = {
        name: agrName,
        validFrom: String(row.FROM_DAT || '').trim(),
        validTo: String(row.TO_DAT || '').trim()
      };
      rolesByUser.get(uname).push(baseEntry);

      const children = compositeChildren.get(agrName);
      if (children) {
        for (const childAgr of children) {
          rolesByUser.get(uname).push({
            name: childAgr,
            validFrom: baseEntry.validFrom,
            validTo: baseEntry.validTo
          });
        }
      }
    }

    return rolesByUser;
  }

  /**
   * Reads `AGR_1252` organizational levels (`$WERKS`, `$LGNUM`) per SAP role.
   * Returns `Map<roleNameUpper, { plants: string[], warehouses: string[] }>`.
   */
  async readRoleOrgScopesViaRfc(roleNames = []) {
    const cleanRoles = [...new Set((roleNames || []).map((r) => String(r || '').trim().toUpperCase()).filter(Boolean))];
    const scopeMap = new Map();
    if (cleanRoles.length === 0) return scopeMap;

    const rows = [];
    for (let i = 0; i < cleanRoles.length; i += 20) {
      const batch = cleanRoles.slice(i, i + 20);
      const batchRows = await readPagedTable(this._rfc, {
        table: 'AGR_1252',
        fields: ['AGR_NAME', 'VARBL', 'LOW', 'HIGH'],
        where: buildOrWhere('AGR_NAME', batch),
        pageSize: this._pageSize,
        getSorted: true,
        retryDelays: this._retryDelays
      });
      rows.push(...batchRows);
    }

    const temp = new Map();
    for (const r of rows) {
      const role = String(r.AGR_NAME || '').trim().toUpperCase();
      const varbl = String(r.VARBL || '').trim().toUpperCase();
      const low = String(r.LOW || '').trim().toUpperCase();
      if (!role || !low) continue;
      if (!temp.has(role)) temp.set(role, { plants: new Set(), warehouses: new Set() });
      const bucket = temp.get(role);

      if (varbl === '$WERKS' && (low === '*' || PLANT_PATTERN.test(low))) {
        bucket.plants.add(low);
      } else if (varbl === '$LGNUM' && (low === '*' || WAREHOUSE_PATTERN.test(low))) {
        bucket.warehouses.add(low);
      }
    }

    const collapse = (set) => (set.has('*') ? ['*'] : [...set].sort());
    for (const [role, bucket] of temp.entries()) {
      scopeMap.set(role, {
        plants: collapse(bucket.plants),
        warehouses: collapse(bucket.warehouses)
      });
    }
    return scopeMap;
  }

  /**
   * HTTP OData fallback via verified `/sap/opu/odata/iwfnd/USERSERVICE` endpoint.
   * Lists users and fetches `/UserCollection('<USER>')/roles` with bounded concurrency.
   * Lifecycle flags remain `lifecycleVerified: false` because USERSERVICE does not expose USR02 fields.
   */
  async readAllUsersAndRolesViaHttp({ pageSize = DEFAULT_HTTP_PAGE_SIZE } = {}) {
    const users = [];
    for (let skip = 0; skip < 10000; skip += pageSize) {
      const path = `/sap/opu/odata/iwfnd/USERSERVICE/UserCollection?$select=username,firstname,lastname,fullname&$top=${pageSize}&$skip=${skip}&$format=json`;
      const resp = await withRetries(
        () => this._http.get(path, { allowSystemCredentials: true, headers: { Accept: 'application/json' } }),
        { retryDelays: this._retryDelays }
      );
      const rows = (resp && resp.data && resp.data.d && resp.data.d.results) || [];
      for (const row of rows) {
        const username = String(row.username || '').trim().toUpperCase();
        if (!username) continue;
        users.push({
          username,
          fullName: String(row.fullname || [row.firstname, row.lastname].filter(Boolean).join(' ') || '').trim(),
          userType: '',
          uflag: 0,
          isLocked: false,
          validFrom: '',
          validTo: '',
          lifecycleVerified: false
        });
      }
      if (rows.length < pageSize) break;
    }

    const rolesByUser = new Map();
    let idx = 0;
    const workerCount = Math.min(this._httpConcurrency, Math.max(1, users.length));
    const worker = async () => {
      while (idx < users.length) {
        const current = users[idx++];
        const encoded = encodeURIComponent(current.username).replace(/'/g, "''");
        const rolesPath = `/sap/opu/odata/iwfnd/USERSERVICE/UserCollection('${encoded}')/roles?$format=json`;
        const resp = await withRetries(
          () => this._http.get(rolesPath, { allowSystemCredentials: true, headers: { Accept: 'application/json' } }),
          { retryDelays: this._retryDelays }
        );
        const results = (resp && resp.data && resp.data.d && resp.data.d.results) || [];
        rolesByUser.set(
          current.username,
          results
            .map((r) => ({
              name: String(r.agr_name || '').trim().toUpperCase(),
              description: String(r.agr_text || '').trim(),
              validFrom: formatODataDateToYmd(r.from_dat),
              validTo: formatODataDateToYmd(r.to_dat)
            }))
            .filter((r) => Boolean(r.name))
        );
      }
    };

    await Promise.all(Array.from({ length: workerCount }, () => worker()));
    return { users, rolesByUser };
  }
}

module.exports = {
  SapAuthorizationReader,
  DEFAULT_PAGE_SIZE,
  DEFAULT_HTTP_PAGE_SIZE,
  DEFAULT_HTTP_CONCURRENCY,
  DEFAULT_RETRY_DELAYS_MS,
  formatODataDateToYmd,
  buildOrWhere,
  readPagedTable,
  isTransientError,
  withRetries
};
