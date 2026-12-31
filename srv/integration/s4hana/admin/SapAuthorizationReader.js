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
const loginPerfDiagnostics = require('../../../common/loginPerfDiagnostics');

const DEFAULT_PAGE_SIZE = 500;
const DEFAULT_HTTP_PAGE_SIZE = 200;
const DEFAULT_HTTP_CONCURRENCY = Math.min(20, Math.max(1, Number(process.env.SAP_SYNC_HTTP_CONCURRENCY) || 10));
const DEFAULT_RETRY_DELAYS_MS = [250, 750];
const MAX_TABLE_CALLS = 10000;
const SERVICE_NAME_TTL_MS = 60 * 60 * 1000;

const PLANT_PATTERN = /^[A-Z0-9*]{1,4}$/;
const WAREHOUSE_PATTERN = /^[A-Z0-9*]{1,3}$/;
const ORG_VALUE_PATTERN = /^[A-Z0-9_*./-]{1,20}$/;

const AGR1252_VARBL_TO_DIMENSION = Object.freeze({
  '$WERKS': 'PLANT',
  '$LGNUM': 'WAREHOUSE',
  '$BUKRS': 'COMPANY_CODE',
  '$EKORG': 'PURCH_ORG',
  '$EKGRP': 'PURCH_GROUP',
  '$VKORG': 'SALES_ORG',
  '$VTWEG': 'DIST_CHANNEL',
  '$SPART': 'DIVISION',
  '$VSTEL': 'SHIPPING_POINT',
  '$SWERK': 'MAINT_PLANT',
  '$IWERK': 'WORK_PLANT'
});

const TRACKED_AUTH_OBJECTS = Object.freeze([
  'M_BEST_BSA', 'M_BEST_EKO', 'M_BEST_WRK', 'M_BEST_EKG', 'M_BANF_BSA',
  'V_VBAK_AAT', 'V_VBAK_VKO', 'V_VBRK_VKO', 'V_VBRK_FKA', 'V_LIKP_VST',
  'L_LGNUM', 'L_TCODE', 'I_QMEL', 'I_AUART', 'I_SWERK', 'I_IWERK',
  'S_TCODE', 'S_SERVICE', 'S_RFC', 'S_USER_GRP', 'S_ADMI_FCD', 'RSAU_LOG'
]);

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
  const code = String((err && (err.code || err.key || err.name)) || '').toUpperCase();
  if ([
    'ETIMEDOUT',
    'ECONNRESET',
    'ECONNREFUSED',
    'EAI_AGAIN',
    'RFC_TIMEOUT',
    'RFC_COMMUNICATION_FAILURE',
    'RFC_CLOSED', // SAP closed the shared connection between two reads (sapnwrfc.h)
    'RFC_ABAP_RUNTIME_FAILURE'
  ].includes(code)) {
    return true;
  }
  return Boolean(err && err.timedOut === true);
}

function expandAgrRangeOrPattern(dimension, lowRaw, highRaw) {
  const low = String(lowRaw || '').trim().toUpperCase();
  const high = String(highRaw || '').trim().toUpperCase();
  if (!low || low === "''") return [];
  if (low === '*') return ['*'];

  const isValidCode = (val) => {
    if (dimension === 'PLANT') return PLANT_PATTERN.test(val);
    if (dimension === 'WAREHOUSE') return WAREHOUSE_PATTERN.test(val);
    return ORG_VALUE_PATTERN.test(val);
  };

  if (!high || high === low) {
    return isValidCode(low) ? [low] : [];
  }

  // Expand bounded numeric ranges cleanly (e.g. 1110..1130 -> up to 50 values)
  if (/^\d+$/.test(low) && /^\d+$/.test(high) && low.length === high.length) {
    const start = Number(low);
    const end = Number(high);
    if (Number.isInteger(start) && Number.isInteger(end) && end >= start && (end - start) <= 50) {
      const expanded = [];
      for (let n = start; n <= end; n += 1) {
        const val = String(n).padStart(low.length, '0');
        if (isValidCode(val)) expanded.push(val);
      }
      if (expanded.length > 0) return expanded;
    }
  }

  const bounds = `${low}..${high}`;
  if (bounds.length <= 20 && ORG_VALUE_PATTERN.test(low) && ORG_VALUE_PATTERN.test(high)) {
    return [bounds];
  }
  return [low, high].filter(isValidCode);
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
    this._serviceNames = new Map(); // S_SERVICE hash -> { names, until }: the same for every user, so not kept per session
  }

  /** Runs `fn(reader)` with a reader whose RFC reads share one SAP connection. */
  async withSharedConnection(fn) {
    return this._rfc.withSharedConnection((rfc) => {
      const reader = Object.create(this);
      reader._rfc = rfc;
      return fn(reader);
    }, { allowSystemCredentials: true });
  }

  isRfcAvailable() {
    return Boolean(this._rfc && typeof this._rfc.isAvailable === 'function' && this._rfc.isAvailable());
  }

  /**
   * Reads USR02 (named non-hash columns only), USER_ADDR full names, and optional UST04 profiles.
   * Batches OR WHERE clauses in chunks of <=25 when explicit usernames are supplied.
   */
  async readAllUsersViaRfc({ usernames = [] } = {}) {
    const usr02Fields = ['BNAME', 'USTYP', 'UFLAG', 'GLTGV', 'GLTGB', 'TRDAT', 'LTIME'];
    const cleanNames = Array.isArray(usernames) ? [...new Set(usernames.map((u) => String(u || '').trim().toUpperCase()).filter(Boolean))] : [];
    const batches = cleanNames.length > 0
      ? Array.from({ length: Math.ceil(cleanNames.length / 25) }, (_, idx) => cleanNames.slice(idx * 25, (idx + 1) * 25))
      : [null];

    const usrRows = [];
    const addrRows = [];
    const profileRows = [];
    for (const batch of batches) {
      const where = batch ? buildOrWhere('BNAME', batch) : [];
      const [uRows, aRows, pRows] = await Promise.all([
        readPagedTable(this._rfc, {
          table: 'USR02',
          fields: usr02Fields,
          where,
          pageSize: this._pageSize,
          getSorted: true,
          retryDelays: this._retryDelays
        }),
        // One unpaged read: USER_ADDR is a view, so SAP refuses GET_SORTED on it, and ROWSKIPS needs GET_SORTED.
        withRetries(
          () => this._rfc.readTable('USER_ADDR', ['BNAME', 'NAME_TEXTC'], where, 0, 0, false, { allowSystemCredentials: true }),
          { retryDelays: this._retryDelays }
        ).catch((err) => {
          LOG.warn('USER_ADDR read failed; continuing without full names:', err.message);
          return [];
        }),
        readPagedTable(this._rfc, {
          table: 'UST04',
          fields: ['BNAME', 'PROFILE'],
          where,
          pageSize: this._pageSize,
          getSorted: true,
          retryDelays: this._retryDelays
        }).catch((err) => {
          LOG.warn('UST04 read failed; continuing without profiles, so SAP_ALL holders are not flagged:', err.message);
          return [];
        })
      ]);
      usrRows.push(...(uRows || []));
      addrRows.push(...(aRows || []));
      profileRows.push(...(pRows || []));
    }

    const nameMap = new Map();
    for (const row of addrRows) {
      const bname = String(row.BNAME || '').trim().toUpperCase();
      if (bname) nameMap.set(bname, String(row.NAME_TEXTC || '').trim());
    }

    const profileMap = new Map();
    for (const row of profileRows) {
      const bname = String(row.BNAME || '').trim().toUpperCase();
      const profn = String(row.PROFILE || '').trim().toUpperCase();
      if (!bname || !profn) continue;
      if (!profileMap.has(bname)) profileMap.set(bname, new Set());
      profileMap.get(bname).add(profn);
    }

    const users = [];
    const seen = new Set();
    for (const row of usrRows) {
      const username = String(row.BNAME || '').trim().toUpperCase();
      if (!username || seen.has(username)) continue;
      seen.add(username);
      const uflag = Number(row.UFLAG) || 0;
      const profiles = profileMap.has(username) ? [...profileMap.get(username)].sort() : [];
      users.push({
        username,
        fullName: nameMap.get(username) || '',
        email: '',
        userType: String(row.USTYP || '').trim().toUpperCase(),
        uflag,
        isLocked: uflag !== 0,
        validFrom: String(row.GLTGV || '').trim(),
        validTo: String(row.GLTGB || '').trim(),
        lastLogonDate: String(row.TRDAT || '').trim(),
        profiles,
        lifecycleVerified: true
      });
    }
    return users;
  }

  /**
   * Reads incremental USH02 user-master change records after the given cursor.
   */
  async readUserMasterDeltaViaRfc(cursor = null, options = {}) {
    const rfcAdapter = {
      readTable: (table, fields, where, rowCount, rowSkips, getSorted) =>
        withRetries(
          () => this._rfc.readTable(table, fields, where, rowCount, rowSkips, getSorted, { allowSystemCredentials: true }),
          { retryDelays: this._retryDelays }
        )
    };
    return readUSH02(rfcAdapter, cursor, options);
  }

  /**
   * Reads active PFCG user-role assignments (`AGR_USERS`) and expands composite roles (`AGR_AGRS`) transitively.
   * Fails closed on AGR_AGRS errors so partial composite expansion never silently drops roles.
   */
  async readUserRolesViaRfc({ usernames = [] } = {}) {
    const rolesByUser = new Map();
    const fields = ['UNAME', 'AGR_NAME', 'FROM_DAT', 'TO_DAT', 'EXCLUDE'];
    const cleanNames = Array.isArray(usernames) ? [...new Set(usernames.map((u) => String(u || '').trim().toUpperCase()).filter(Boolean))] : [];

    const agrUserRows = [];
    if (cleanNames.length > 0) {
      for (let i = 0; i < cleanNames.length; i += 25) {
        const batch = cleanNames.slice(i, i + 25);
        const batchRows = await readPagedTable(this._rfc, {
          table: 'AGR_USERS',
          fields,
          where: buildOrWhere('UNAME', batch),
          pageSize: this._pageSize,
          getSorted: true,
          retryDelays: this._retryDelays
        });
        agrUserRows.push(...(batchRows || []));
      }
    } else {
      const rows = await readPagedTable(this._rfc, {
        table: 'AGR_USERS',
        fields,
        pageSize: this._pageSize,
        getSorted: true,
        retryDelays: this._retryDelays
      });
      agrUserRows.push(...(rows || []));
    }

    const compositeChildren = new Map();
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

    const expandTransitiveChildren = (rootRole) => {
      const expanded = [];
      const visited = new Set([rootRole]);
      const queue = [{ name: rootRole, depth: 0 }];
      while (queue.length > 0) {
        const { name, depth } = queue.shift();
        if (depth >= 10) continue;
        const directChildren = compositeChildren.get(name) || [];
        for (const child of directChildren) {
          if (visited.has(child)) continue;
          visited.add(child);
          expanded.push(child);
          queue.push({ name: child, depth: depth + 1 });
        }
      }
      return expanded;
    };

    for (const row of agrUserRows) {
      if (String(row.EXCLUDE || '').trim().toUpperCase() === 'X') continue;
      const uname = String(row.UNAME || '').trim().toUpperCase();
      const agrName = String(row.AGR_NAME || '').trim().toUpperCase();
      if (!uname || !agrName) continue;
      if (!rolesByUser.has(uname)) rolesByUser.set(uname, []);
      const baseEntry = {
        name: agrName,
        validFrom: String(row.FROM_DAT || '').trim(),
        validTo: String(row.TO_DAT || '').trim(),
        viaComposite: ''
      };
      rolesByUser.get(uname).push(baseEntry);

      for (const childAgr of expandTransitiveChildren(agrName)) {
        rolesByUser.get(uname).push({
          name: childAgr,
          validFrom: baseEntry.validFrom,
          validTo: baseEntry.validTo,
          viaComposite: agrName
        });
      }
    }

    return rolesByUser;
  }

  /**
   * Resolves SAP S_SERVICE SRV_NAME hash tokens via `USOBHASH` (`PGMID = 'R3TR'`, `OBJECT IN ('IWSG', 'IWSV')`)
   * to actual SAP Gateway technical service IDs (e.g. `ZAPI_MAINTNOTIFICATION_0001`) and external service names.
   * Sets `ok: false` if any `USOBHASH` query fails so callers fail closed without mistaking a read failure for empty grants.
   * This reader remembers found names for SERVICE_NAME_TTL_MS; a hash without a name is asked again every time.
   */
  async readServiceHashesViaRfc(hashNames = []) {
    const cleanHashes = [...new Set(
      (hashNames || []).map((h) => String(h || '').trim().toUpperCase()).filter((h) => h && h !== '*')
    )];
    const resolved = new Map();
    const unknown = [];
    for (const hash of cleanHashes) {
      const known = this._serviceNames.get(hash);
      if (known && Date.now() < known.until) resolved.set(hash, known.names);
      else unknown.push(hash);
    }

    let ok = true;
    for (let i = 0; i < unknown.length; i += 25) {
      const batch = unknown.slice(i, i + 25);
      let rows = [];
      try {
        rows = await readPagedTable(this._rfc, {
          table: 'USOBHASH',
          fields: ['NAME', 'PGMID', 'OBJECT', 'OBJ_NAME'],
          where: buildOrWhere('NAME', batch),
          pageSize: this._pageSize,
          getSorted: false,
          retryDelays: this._retryDelays
        });
      } catch (err) {
        ok = false;
        LOG.warn('USOBHASH read failed; S_SERVICE hashes unresolved:', err.message);
        continue;
      }

      for (const row of rows || []) {
        const hash = String(row.NAME || '').trim().toUpperCase();
        const pgmid = String(row.PGMID || '').trim().toUpperCase();
        const objType = String(row.OBJECT || '').trim().toUpperCase();
        const objName = String(row.OBJ_NAME || '').trim().toUpperCase();
        if (!hash || !objName) continue;
        if (pgmid && pgmid !== 'R3TR') continue;
        if (objType && !['IWSG', 'IWSV', 'IWSA'].includes(objType)) continue;
        if (!resolved.has(hash)) resolved.set(hash, new Set());
        const target = resolved.get(hash);
        target.add(objName);
        // SAP IWSV OBJ_NAME packs external name + 4-digit version suffix (e.g. "API_MAINTNOTIFICATION       0001")
        const tokens = objName.split(/\s+/).filter(Boolean);
        if (tokens.length > 1) {
          target.add(tokens[0]);
        }
      }
    }
    for (const hash of unknown) {
      if (resolved.has(hash)) this._serviceNames.set(hash, { names: resolved.get(hash), until: Date.now() + SERVICE_NAME_TTL_MS });
    }

    return { resolved, ok };
  }

  /**
   * Reads `AGR_1251` authorization objects/fields/values and `AGR_TCODES` menus,
   * and resolves `S_SERVICE` (`USOBHASH`) + `S_RFC` entitlements per SAP single role.
   */
  async readRoleCapabilitiesViaRfc(roleNames = []) {
    return loginPerfDiagnostics.measure('sap.rfc.role_capabilities', () => this._readRoleCapabilitiesViaRfc(roleNames));
  }

  async _readRoleCapabilitiesViaRfc(roleNames = []) {
    const cleanRoles = [...new Set((roleNames || []).map((r) => String(r || '').trim().toUpperCase()).filter(Boolean))];
    const capMap = new Map();
    for (const role of cleanRoles) {
      capMap.set(role, {
        entries: [],
        tcodes: [],
        gatewayServices: [],
        rfcFunctions: [],
        serviceAuthScanned: true
      });
    }
    if (cleanRoles.length === 0) return capMap;

    const authObjWhere = buildOrWhere('OBJECT', TRACKED_AUTH_OBJECTS);
    const rawSrvNamesByRole = new Map();
    const allSrvHashes = new Set();
    for (let i = 0; i < cleanRoles.length; i += 20) {
      const batch = cleanRoles.slice(i, i + 20);
      const roleWhere = buildOrWhere('AGR_NAME', batch);
      const combinedWhere = roleWhere.concat(['AND'], authObjWhere);
      // Both reads must succeed: roles derived without their transactions would look unjustified and be revoked.
      const [authRows, tcodeRows] = await Promise.all([
        readPagedTable(this._rfc, {
          table: 'AGR_1251',
          fields: ['AGR_NAME', 'OBJECT', 'AUTH', 'FIELD', 'LOW', 'HIGH', 'DELETED'],
          where: combinedWhere,
          pageSize: this._pageSize,
          getSorted: true,
          retryDelays: this._retryDelays
        }),
        readPagedTable(this._rfc, {
          table: 'AGR_TCODES',
          fields: ['AGR_NAME', 'TCODE', 'EXCLUDE'],
          where: roleWhere,
          pageSize: this._pageSize,
          getSorted: true,
          retryDelays: this._retryDelays
        })
      ]);

      for (const r of authRows || []) {
        if (String(r.DELETED || '').trim().toUpperCase() === 'X') continue;
        const role = String(r.AGR_NAME || '').trim().toUpperCase();
        if (!role || !capMap.has(role)) continue;
        const obj = String(r.OBJECT || '').trim().toUpperCase();
        const field = String(r.FIELD || '').trim().toUpperCase();
        const low = String(r.LOW || '').trim();
        const high = String(r.HIGH || '').trim();
        capMap.get(role).entries.push({
          object: obj,
          auth: String(r.AUTH || '').trim().toUpperCase(),
          field,
          low,
          high
        });
        if (obj === 'S_SERVICE' && field === 'SRV_NAME' && low && low !== "''") {
          const cleanLow = low.toUpperCase();
          if (!rawSrvNamesByRole.has(role)) rawSrvNamesByRole.set(role, new Set());
          rawSrvNamesByRole.get(role).add(cleanLow);
          if (cleanLow !== '*') allSrvHashes.add(cleanLow);
        }
        if (obj === 'S_RFC' && field === 'RFC_NAME' && low && low !== "''") {
          const cleanRfc = low.toUpperCase();
          const list = capMap.get(role).rfcFunctions;
          if (!list.includes(cleanRfc)) list.push(cleanRfc);
        }
      }

      for (const t of tcodeRows || []) {
        if (String(t.EXCLUDE || '').trim().toUpperCase() === 'X') continue;
        const role = String(t.AGR_NAME || '').trim().toUpperCase();
        const tcode = String(t.TCODE || '').trim().toUpperCase();
        if (role && tcode && capMap.has(role) && !capMap.get(role).tcodes.includes(tcode)) {
          capMap.get(role).tcodes.push(tcode);
        }
      }
    }

    if (allSrvHashes.size > 0) {
      const { resolved: hashMap, ok: usobhashOk } = await this.readServiceHashesViaRfc([...allSrvHashes]);
      for (const [role, capEntry] of capMap.entries()) {
        if (!usobhashOk) {
          capEntry.serviceAuthScanned = false;
          capEntry.serviceAuthScanWarning = 'USOBHASH_READ_UNAVAILABLE';
        }
        const srvTokens = rawSrvNamesByRole.get(role);
        if (!srvTokens) continue;
        const out = new Set();
        for (const token of srvTokens) {
          if (token === '*') {
            out.add('*');
          } else if (hashMap.has(token)) {
            for (const svcName of hashMap.get(token)) out.add(svcName);
          } else if (/^(Z?[A-Z0-9_/]+_\d{4}|\/.*|[A-Z0-9_]+_SRV)$/.test(token)) {
            out.add(token);
          }
        }
        capEntry.gatewayServices = [...out].sort();
      }
    } else {
      for (const [role, srvTokens] of rawSrvNamesByRole.entries()) {
        if (srvTokens.has('*')) capMap.get(role).gatewayServices = ['*'];
      }
    }

    return capMap;
  }

  /**
   * Reads `AGR_1252` organizational levels (`$WERKS`, `$LGNUM`, `$BUKRS`, `$EKORG`, `$EKGRP`,
   * `$VKORG`, `$VTWEG`, `$SPART`, `$VSTEL`, `$SWERK`, `$IWERK`) per SAP role, honoring `HIGH` ranges
   * and wildcards. Initializes an empty entry for every queried role so empty AGR_1252 never falls back to JSON.
   */
  async readRoleOrgScopesViaRfc(roleNames = []) {
    return loginPerfDiagnostics.measure('sap.rfc.role_org_scopes', () => this._readRoleOrgScopesViaRfc(roleNames));
  }

  async _readRoleOrgScopesViaRfc(roleNames = []) {
    const cleanRoles = [...new Set((roleNames || []).map((r) => String(r || '').trim().toUpperCase()).filter(Boolean))];
    const scopeMap = new Map();
    if (cleanRoles.length === 0) return scopeMap;

    const emptyBucket = () => Object.fromEntries(Object.values(AGR1252_VARBL_TO_DIMENSION).map((dim) => [dim, new Set()]));
    const temp = new Map();
    for (const role of cleanRoles) temp.set(role, emptyBucket());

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

    for (const r of rows) {
      const role = String(r.AGR_NAME || '').trim().toUpperCase();
      const varbl = String(r.VARBL || '').trim().toUpperCase();
      const dim = AGR1252_VARBL_TO_DIMENSION[varbl];
      if (!role || !dim) continue;
      if (!temp.has(role)) temp.set(role, emptyBucket());
      const bucket = temp.get(role);
      const codes = expandAgrRangeOrPattern(dim, r.LOW, r.HIGH);
      for (const code of codes) bucket[dim].add(code);
    }

    const collapse = (set) => (set.has('*') ? ['*'] : [...set].sort());
    for (const [role, bucket] of temp.entries()) {
      const dimensions = {};
      for (const dim of Object.values(AGR1252_VARBL_TO_DIMENSION)) {
        const vals = collapse(bucket[dim]);
        if (vals.length > 0) dimensions[dim] = vals;
      }
      scopeMap.set(role, {
        plants: collapse(bucket.PLANT),
        warehouses: collapse(bucket.WAREHOUSE),
        dimensions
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
    for (let skip = 0; skip < 100000; skip += pageSize) {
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
  AGR1252_VARBL_TO_DIMENSION,
  TRACKED_AUTH_OBJECTS,
  expandAgrRangeOrPattern,
  formatODataDateToYmd,
  buildOrWhere,
  readPagedTable,
  isTransientError,
  withRetries
};
