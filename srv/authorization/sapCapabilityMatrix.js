'use strict';

/**
 * sapCapabilityMatrix.js
 *
 * Authoritative interpreter mapping verified SAP S/4HANA PFCG data (AGR_1251 authorization objects/
 * fields/activities, AGR_TCODES/S_TCODE menus, and AGR_1252 organizational levels) to canonical
 * custom Fiori application roles and role-bound organizational scopes.
 *
 * Security invariants:
 *   1. Never grants privileged governance/admin roles (`Admin`, `SecurityAdmin`, `SecurityAuditor`,
 *      `BusinessAdmin`, `SapLogsReader`) or bypasses from SAP roles or profiles (`SAP_ALL`). A full wildcard
 *      transaction or service (`S_TCODE TCD='*'`, `S_SERVICE SRV_NAME='*'`) is not evidence of an app entry point, so
 *      an SAP_ALL-style role derives a business role only through explicit transactions / services (2026-12-09).
 *   2. Never grants blanket `Viewer` fallback to unmapped roles, nor an explicit-grant-only role
 *      (`EXPLICIT_GRANT_ONLY_ROLES`: `WarehouseManager`, 2026-12-09; `MaintenanceApprover`, 2026-12-31).
 *   3. Binds organizational scopes strictly per derived CAP role (F4) — never flattening `*` across modules.
 *   4. Uses exact authorization instance (`OBJECT` + `AUTH`) evaluation so `ACTVT` from one auth instance
 *      cannot combine with unrelated fields from another instance.
 *   5. Fail-closed org scope: an authorization instance whose organizational field is unmaintained (empty, or a
 *      `$VAR` org level with no AGR_1252 value) grants nothing, and a derived role whose organizational scope
 *      cannot be resolved from SAP (AGR_1252 org levels or literal org values of the justifying AGR_1251
 *      instances) is NOT granted (warning `SCOPE_UNRESOLVED`), because an empty scope would otherwise read as
 *      unrestricted downstream.
 *
 * Field -> dimension names follow the AGR_1252 `$VARBL` names already mapped in SapAuthorizationReader.js
 * (`$WERKS` -> WERKS, ...). That the literal AGR_1251 auth fields of the tracked objects carry these exact field
 * names is standard SAP but **Not verified** against a live AGR_1251 read in this environment.
 */

const { ALL } = require('../auth/roleScope');
const { evaluateUserSapReadiness } = require('../integration/s4hana/sapServiceRegistry');

/**
 * Business roles granted only explicitly, never derived from SAP data (permissions.json "sapSync": false).
 * WarehouseManager: same rights as WarehouseClerk, retirement candidate (role audit step 4, 2026-12-09).
 * MaintenanceApprover: an administrator names the approvers; SAP still checks each one's release right (2026-12-31).
 */
const EXPLICIT_GRANT_ONLY_ROLES = new Set(['WarehouseManager', 'MaintenanceApprover']);

const PRIVILEGED_NON_SYNC_ROLES = new Set([
  'Admin',
  'SecurityAdmin',
  'SecurityAuditor',
  'BusinessAdmin',
  'SapLogsReader'
]);

const ROLE_SCOPE_DIMENSIONS = Object.freeze({
  PurchasingManager: Object.freeze(['PLANT', 'COMPANY_CODE', 'PURCH_ORG', 'PURCH_GROUP']),
  SalesManager: Object.freeze(['PLANT', 'COMPANY_CODE', 'SALES_ORG', 'DIST_CHANNEL', 'DIVISION', 'SHIPPING_POINT']),
  SalesRepresentative: Object.freeze(['PLANT', 'COMPANY_CODE', 'SALES_ORG', 'DIST_CHANNEL', 'DIVISION', 'SHIPPING_POINT']),
  SalesRepresentativeNoBilling: Object.freeze(['PLANT', 'COMPANY_CODE', 'SALES_ORG', 'DIST_CHANNEL', 'DIVISION', 'SHIPPING_POINT']),
  WarehouseClerk: Object.freeze(['PLANT', 'WAREHOUSE', 'SHIPPING_POINT']),
  MaintenanceUser: Object.freeze(['PLANT', 'MAINT_PLANT', 'WORK_PLANT', 'PM_NOTIF_TYPE']),
  MaintenanceViewer: Object.freeze(['PLANT', 'MAINT_PLANT', 'WORK_PLANT', 'PM_NOTIF_TYPE']),
  Viewer: Object.freeze(['PLANT', 'WAREHOUSE'])
});

/** AGR_1251 organizational auth fields -> app scope dimension (see header note 5). */
const ORG_FIELD_TO_DIMENSION = Object.freeze({
  WERKS: 'PLANT',
  LGNUM: 'WAREHOUSE',
  BUKRS: 'COMPANY_CODE',
  EKORG: 'PURCH_ORG',
  EKGRP: 'PURCH_GROUP',
  VKORG: 'SALES_ORG',
  VTWEG: 'DIST_CHANNEL',
  SPART: 'DIVISION',
  VSTEL: 'SHIPPING_POINT',
  SWERK: 'MAINT_PLANT',
  IWERK: 'WORK_PLANT',
  QMART: 'PM_NOTIF_TYPE'
});

/** Authorization instances that justify each derived role; their org values bound the role's scope. */
const JUSTIFYING_OBJECTS = Object.freeze({
  PurchasingManager: Object.freeze([
    ['M_BEST_WRK', ['01', '02']], ['M_BEST_EKO', ['01', '02']], ['M_BEST_BSA', ['01', '02']], ['M_BEST_EKG', ['01', '02']]
  ]),
  SalesManager: Object.freeze([
    ['V_VBAK_VKO', ['01', '02']], ['V_VBAK_AAT', ['01', '02']], ['V_VBRK_VKO', ['01', '02', '06', '19']], ['V_VBRK_FKA', ['01', '02', '06', '19']]
  ]),
  SalesRepresentative: Object.freeze([
    ['V_VBAK_VKO', ['01', '02']], ['V_VBAK_AAT', ['01', '02']], ['V_VBRK_VKO', ['01', '02']], ['V_VBRK_FKA', ['01', '02']]
  ]),
  SalesRepresentativeNoBilling: Object.freeze([['V_VBAK_VKO', ['01', '02']], ['V_VBAK_AAT', ['01', '02']]]),
  WarehouseClerk: Object.freeze([['L_LGNUM', null], ['V_LIKP_VST', ['01', '02']]]),
  MaintenanceUser: Object.freeze([
    ['I_QMEL', null, { field: 'TCD', anyOf: ['IW21', 'IW22', '*'] }],
    ['I_SWERK', null],
    ['I_IWERK', null],
    ['I_AUART', null]
  ]),
  MaintenanceViewer: Object.freeze([['I_QMEL', null], ['I_SWERK', null], ['I_IWERK', null], ['I_AUART', null]]),
  Viewer: null // explicit role-map.json Viewer: every tracked instance of the role
});

/**
 * Transactions accepted as evidence that an SAP role works in the warehouse (WarehouseClerk), together with L_LGNUM
 * or V_LIKP_VST create/change. Verified READ-ONLY in TSTC on 2026-12-09 (HU02 RHU_CHANGE_EXISTING_HU, POP1/POP2
 * SAPLVHUPO, LT01 SAPML03T, LT10 RLS10034). `ZQUAR` was removed: no such transaction exists in TSTC and no SAP role
 * held it (the quarantine label transaction is ZQUARAN). LT10 and LT01 stay pending a business decision (see
 * WORKSTATUS.md 2026-12-09): ZWM_WM_ALL derives WarehouseClerk only through LT10.
 */
const WM_CORE_TCODES = new Set([
  'HU02', 'POP1', 'POP2', 'LT01', 'LT10'
]);

/**
 * Label-printing transactions: they authorize printing one label in SAP, not handling-unit, packing-instruction or
 * delivery work, so they are not evidence for the whole WarehouseClerk role (least privilege, 2026-12-09).
 * ZMIB = report ZMM_R_067, the MIB batch sticker the app's MibLabelService prints (TSTC, READ-ONLY 2026-12-09).
 */
const WM_LABEL_ONLY_TCODES = new Set(['ZMIB']);
const PO_WRITE_TCODES = new Set(['ME21N', 'ME22N', 'ME21', 'ME22']);
const PO_SERVICE_IDS = new Set([
  'ZMM_PUR_PO_MAINT_V2_SRV_0001',
  'MM_PUR_PO_MAINT_V2_SRV'
]);
const SD_SERVICE_IDS = new Set([
  'ZLORD_ODATA_ORDER_SRV_0001',
  'ZSD_F2651_CRT_CREATE_SRV_0001',
  'ZSD_CUSTOMER_INVOICES_CREATE_0001',
  'ZSD_CUSTOMER_INVOICES_MANAGE_0001',
  'LORD_ODATA_ORDER_SRV',
  'SD_F2651_CRT_CREATE_SRV',
  'SD_CUSTOMER_INVOICES_CREATE',
  'SD_CUSTOMER_INVOICES_MANAGE'
]);
const WM_SERVICE_IDS = new Set([
  'ZAPI_HANDLING_UNIT_0001',
  'ZC_HANDLINGUNITMONITOR_CDS_0001',
  'ZAPI_PACKINGINSTRUCTION_0001',
  'ZLE_SHP_QC_DLVNOREF_SRV_0001',
  'API_HANDLING_UNIT',
  'C_HANDLINGUNITMONITOR_CDS',
  'API_PACKINGINSTRUCTION',
  'LE_SHP_QC_DLVNOREF_SRV'
]);
const PM_CREATE_TCODES = new Set(['IW21', 'IW22', 'F1511A']);
const PM_WRITE_SERVICE_IDS = new Set([
  'ZAPI_MAINTNOTIFICATION_0001',
  'API_MAINTNOTIFICATION'
]);
const PM_READ_SERVICE_IDS = new Set([
  'ZAPI_MAINTNOTIFICATION_0001',
  'ZAPI_MAINTENANCEORDER_0002',
  'ZAPI_MAINTENANCEORDER_0001',
  'API_MAINTNOTIFICATION',
  'API_MAINTENANCEORDER;V=2',
  'API_MAINTENANCEORDER_V2'
]);
/**
 * Display transactions of what the app shows for PM (texts read from TSTCT, READ-ONLY, 2026-12-08): IW23 Display PM
 * Notification, IW29 Display Notifications, IW33 Display Maintenance Order, IW39 Display PM orders. Service
 * notifications (IW53/IW59) are another module and are not included.
 */
const PM_NOTIF_DISPLAY_TCODES = Object.freeze(['IW23', 'IW29']);
const PM_DISPLAY_TCODES = new Set([...PM_NOTIF_DISPLAY_TCODES, 'IW33', 'IW39']);
const SALES_CREATE_TCODES = new Set(['VA01', 'VA02', 'VA11', 'VA12', 'VA21', 'VA22']);

/** Column length of UserRole.externalRoleName (db/auth/authorization-schema.cds). */
const EXTERNAL_ROLE_NAME_MAX = 2000;

/**
 * The SAP roles that justify one app role, as stored in UserRole.externalRoleName: sorted, comma-separated, and only
 * whole names. Before the role audit (2026-12-08, D10) the list was cut at 80 characters, so a name could be stored
 * half and sign-in reconciliation (retainedSyncRoles) could not match it. A list longer than the column keeps the
 * names that fit whole; dropping a name can only make reconciliation revoke, never keep, a role.
 *
 * @param {Iterable<string>} names
 * @returns {string}
 */
function joinExternalRoleNames(names) {
  const sorted = [...new Set([...(names || [])].map((n) => String(n || '').trim()).filter(Boolean))].sort();
  let out = '';
  for (const name of sorted) {
    const next = out ? `${out},${name}` : name;
    if (next.length > EXTERNAL_ROLE_NAME_MAX) break;
    out = next;
  }
  return out;
}

function _norm(value) {
  return String(value == null ? '' : value).trim().toUpperCase();
}

function _matchPattern(actual, lowRaw, highRaw) {
  const low = _norm(lowRaw);
  const high = _norm(highRaw);
  const target = _norm(actual);
  if (!low || low === "''") return false;
  if (low === '*') return true;
  if (high && high !== low) {
    return target >= low && target <= high;
  }
  if (low.includes('*')) {
    const escaped = low.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
    return new RegExp(`^${escaped}$`).test(target);
  }
  return target === low;
}

/**
 * Indexes `AGR_1251` entries by `object -> Map<authKey, Array<{field, low, high}>>`.
 */
function indexAuthEntries(entries = []) {
  const byObject = new Map();
  for (const raw of entries || []) {
    const object = _norm(raw && raw.object);
    const auth = _norm((raw && raw.auth) || '__DEFAULT__');
    const field = _norm(raw && raw.field);
    if (!object || !field) continue;
    if (!byObject.has(object)) byObject.set(object, new Map());
    const authMap = byObject.get(object);
    if (!authMap.has(auth)) authMap.set(auth, []);
    authMap.get(auth).push({
      field,
      low: _norm(raw.low),
      high: _norm(raw.high)
    });
  }
  return byObject;
}

function _orgScopeDims(orgScope = {}) {
  const dims = { ...((orgScope && orgScope.dimensions) || {}) };
  if (!dims.PLANT && Array.isArray(orgScope && orgScope.plants) && orgScope.plants.length) dims.PLANT = orgScope.plants;
  if (!dims.WAREHOUSE && Array.isArray(orgScope && orgScope.warehouses) && orgScope.warehouses.length) dims.WAREHOUSE = orgScope.warehouses;
  return dims;
}

/**
 * Resolves the usable values of one org field row: a literal, `*`, a `LOW..HIGH` range, or a `$VAR` org level
 * resolved through AGR_1252. Empty / `''` / unresolved `$VAR` give no value (unmaintained = no authorization).
 */
function _resolveOrgRowValues(row, orgDims) {
  const low = row.low;
  if (!low || low === "''") return [];
  if (low.startsWith('$')) {
    const dim = ORG_FIELD_TO_DIMENSION[low.slice(1)];
    const vals = dim ? orgDims[dim] : null;
    return Array.isArray(vals) ? vals.map(_norm).filter(Boolean) : [];
  }
  if (low === '*') return ['*'];
  if (row.high && row.high !== low) return [`${low}..${row.high}`];
  return [low];
}

/** An instance is usable only when every org field it carries has at least one maintained value. */
function _instanceUsable(fieldRows, orgDims) {
  const orgFields = new Set(fieldRows.filter((r) => ORG_FIELD_TO_DIMENSION[r.field]).map((r) => r.field));
  for (const field of orgFields) {
    const ok = fieldRows.some((r) => r.field === field && _resolveOrgRowValues(r, orgDims).length > 0);
    if (!ok) return false;
  }
  return true;
}

/** Copy of the index without instances whose org fields are unmaintained (fail closed, header note 5). */
function _usableIndex(indexed, orgDims) {
  const out = new Map();
  for (const [object, authMap] of indexed.entries()) {
    const kept = new Map();
    for (const [auth, rows] of authMap.entries()) {
      if (_instanceUsable(rows, orgDims)) kept.set(auth, rows);
    }
    if (kept.size > 0) out.set(object, kept);
  }
  return out;
}

/** Org dimension values carried by the instances that justify `capRole`. */
function _justifyingOrgValues(indexed, capRole, orgDims) {
  const spec = JUSTIFYING_OBJECTS[capRole];
  const pairs = spec || [...indexed.keys()].map((o) => [o, null]);
  const out = {};
  for (const [object, actvts, fieldFilter] of pairs) {
    const authMap = indexed.get(object);
    if (!authMap) continue;
    for (const rows of authMap.values()) {
      if (actvts) {
        const acts = rows.filter((r) => r.field === 'ACTVT');
        if (!actvts.some((a) => acts.some((r) => _matchPattern(a, r.low, r.high)))) continue;
      }
      if (fieldFilter) {
        const filterField = _norm(fieldFilter.field);
        const candidates = rows.filter((r) => r.field === filterField);
        if (!fieldFilter.anyOf.some((a) => candidates.some((r) => _matchPattern(a, r.low, r.high)))) continue;
      }
      for (const r of rows) {
        const dim = ORG_FIELD_TO_DIMENSION[r.field];
        if (!dim) continue;
        for (const v of _resolveOrgRowValues(r, orgDims)) {
          if (!out[dim]) out[dim] = new Set();
          out[dim].add(v);
        }
      }
    }
  }
  return Object.fromEntries(Object.entries(out).map(([d, set]) => [d, [...set]]));
}

/**
 * Checks whether any authorization instance of `object` satisfies ALL field requirements.
 * `requirements`: Array<{ field: string, anyOf: string[] }>
 */
function hasObjectAuth(indexed, object, requirements = [], options = {}) {
  const authMap = indexed.get(_norm(object));
  if (!authMap) return false;
  const exactOnly = Boolean(options && options.exactOnly);
  for (const fieldRows of authMap.values()) {
    const ok = requirements.every((req) => {
      const targetField = _norm(req.field);
      const candidates = fieldRows.filter((r) => r.field === targetField);
      if (candidates.length === 0) return false;
      return req.anyOf.some((expected) =>
        candidates.some((c) => {
          if (exactOnly && c.low && String(c.low).includes('*')) return false;
          return _matchPattern(expected, c.low, c.high);
        })
      );
    });
    if (ok) return true;
  }
  return false;
}

function extractAuthFieldValues(indexed, object, field) {
  const authMap = indexed.get(_norm(object));
  if (!authMap) return [];
  const targetField = _norm(field);
  const values = new Set();
  for (const fieldRows of authMap.values()) {
    for (const r of fieldRows) {
      if (r.field !== targetField || !r.low || r.low === "''") continue;
      if (r.low === '*') {
        values.add('*');
      } else if (r.high && r.high !== r.low) {
        values.add(`${r.low}..${r.high}`);
      } else {
        values.add(r.low);
      }
    }
  }
  if (values.has('*')) return ['*'];
  return [...values].sort();
}

function extractAllowedTcodes(indexed, menuTcodes = []) {
  const set = new Set((menuTcodes || []).map(_norm).filter(Boolean));
  for (const tcode of extractAuthFieldValues(indexed, 'S_TCODE', 'TCD')) {
    if (tcode) set.add(tcode);
  }
  return set;
}

/**
 * Whether the role holds one of the expected transactions. A full wildcard (`S_TCODE TCD='*'`) is NOT evidence that
 * the role uses a given app (role audit, 2026-12-09): it reaches every transaction, as an SAP_ALL-style role does, so
 * it would make every such role every app role. Explicit codes and partial patterns (e.g. `VA0*`) still count.
 */
function _tcodeMatches(tcodes, expectedSet) {
  if (!tcodes || tcodes.size === 0) return false;
  for (const candidate of expectedSet) {
    if (tcodes.has(candidate)) return true;
  }
  for (const held of tcodes) {
    if (held === '*' || !held.includes('*')) continue;
    for (const candidate of expectedSet) {
      if (_matchPattern(candidate, held, '')) return true;
    }
  }
  return false;
}

function _collectOrgDimensionsForRole(capRole, roleOrgScope = {}, pmTypes = []) {
  const allowedDims = ROLE_SCOPE_DIMENSIONS[capRole] || ['PLANT', 'WAREHOUSE'];
  const srcDims = (roleOrgScope && roleOrgScope.dimensions) || {};
  const result = {};
  for (const dim of allowedDims) {
    if (dim === 'PM_NOTIF_TYPE') {
      if (Array.isArray(pmTypes) && pmTypes.length > 0) {
        result[dim] = pmTypes.includes(ALL) ? [ALL] : [...new Set(pmTypes)].sort();
      }
      continue;
    }
    const vals = srcDims[dim]
      || (dim === 'PLANT' ? roleOrgScope.plants : null)
      || (dim === 'WAREHOUSE' ? roleOrgScope.warehouses : null)
      || [];
    const clean = [...new Set((vals || []).map(_norm).filter(Boolean))];
    if (clean.length > 0) {
      result[dim] = clean.includes(ALL) ? [ALL] : clean.sort();
    }
  }
  return result;
}

/**
 * Whether the role holds one of the expected OData services. A full wildcard (`S_SERVICE SRV_NAME='*'`) is NOT evidence
 * that the role uses a given app, for the same reason as a wildcard transaction (_tcodeMatches).
 */
/**
 * The warehouse execution evidence a role holds, as sorted codes: WM_CORE_TCODES held in the menu / S_TCODE
 * (explicit or partial pattern, never a full '*') or as an exact L_TCODE value, and WM OData services held. Empty when
 * there is none. Same evidence as before 2026-12-09, now named so a grant records why it was made.
 */
function _warehouseEvidence(indexed, heldTcodes, roleGatewayServices) {
  const basis = new Set();
  for (const code of WM_CORE_TCODES) {
    if (_tcodeMatches(heldTcodes, new Set([code]))) basis.add(code);
    else if (hasObjectAuth(indexed, 'L_TCODE', [{ field: 'TCD', anyOf: [code] }], { exactOnly: true })) basis.add(code);
  }
  for (const id of WM_SERVICE_IDS) {
    if (_hasServiceMatch(roleGatewayServices, new Set([id]))) basis.add(`S_SERVICE:${id}`);
  }
  return [...basis].sort();
}

function _hasServiceMatch(roleGatewayServices, expectedSet, patternRe = null) {
  if (!roleGatewayServices || roleGatewayServices.size === 0) return false;
  for (const svc of roleGatewayServices) {
    if (expectedSet.has(svc)) return true;
    if (patternRe && patternRe.test(svc)) return true;
  }
  return false;
}

const SD_SERVICE_PREFIX_RE = /^Z?(?:LORD_|SD_F2651|SD_F3893|SD_CUSTOMER_INVOICES_(?:CREATE|MANAGE))/;

/**
 * Interprets a single SAP PFCG role's `AGR_1251` entries, TCodes, `S_SERVICE` grants, and `AGR_1252` org levels
 * into canonical Fiori CAP role(s) and role-bound scopes.
 */
function deriveCapabilitiesForSapRole({
  agrName,
  entries = [],
  tcodes = [],
  gatewayServices = [],
  orgScope = {},
  roleMap = null,
  warnings = null
} = {}) {
  const orgDims = _orgScopeDims(orgScope);
  const indexed = _usableIndex(indexAuthEntries(entries), orgDims);
  const heldTcodes = extractAllowedTcodes(indexed, tcodes);
  const roleGatewayServices = new Set([
    ...(gatewayServices || []).map(_norm).filter(Boolean),
    ...extractAuthFieldValues(indexed, 'S_SERVICE', 'SRV_NAME').map(_norm).filter(Boolean)
  ]);
  const hasCapabilityData = indexed.size > 0 || (tcodes && tcodes.length > 0);
  const derivedRoles = [];
  // Per derived role, the transactions / services that justified it (audit trail; WarehouseClerk only so far).
  const roleBasis = {};

  if (hasCapabilityData) {
    // 1. Purchasing Manager (MM Purchase Orders): require ME21N/ME22N/ME21/ME22 or PO OData S_SERVICE so
    // Z_GENERAL_ALL_TCODE, PS, PM, and SD roles holding M_BEST_* for PR/STO integration checks never escalate.
    const poWriteAuth =
      hasObjectAuth(indexed, 'M_BEST_WRK', [{ field: 'ACTVT', anyOf: ['01', '02'] }])
      || hasObjectAuth(indexed, 'M_BEST_EKO', [{ field: 'ACTVT', anyOf: ['01', '02'] }])
      || hasObjectAuth(indexed, 'M_BEST_BSA', [{ field: 'ACTVT', anyOf: ['01', '02'] }])
      || hasObjectAuth(indexed, 'M_BEST_EKG', [{ field: 'ACTVT', anyOf: ['01', '02'] }]);
    const hasPoEntrypoint = _tcodeMatches(heldTcodes, PO_WRITE_TCODES) || _hasServiceMatch(roleGatewayServices, PO_SERVICE_IDS);
    if (poWriteAuth && hasPoEntrypoint) {
      derivedRoles.push('PurchasingManager');
    }

    // 2. Sales & Billing (SD Inquiries / Orders / Returns / Invoices / Billing): require SD create TCodes or SD S_SERVICE
    const salesDocWrite =
      hasObjectAuth(indexed, 'V_VBAK_VKO', [{ field: 'ACTVT', anyOf: ['01', '02'] }])
      || hasObjectAuth(indexed, 'V_VBAK_AAT', [{ field: 'ACTVT', anyOf: ['01', '02'] }]);
    const hasSdEntrypoint = _tcodeMatches(heldTcodes, SALES_CREATE_TCODES) || _hasServiceMatch(roleGatewayServices, SD_SERVICE_IDS, SD_SERVICE_PREFIX_RE);
    const billingCreate =
      hasObjectAuth(indexed, 'V_VBRK_VKO', [{ field: 'ACTVT', anyOf: ['01', '02'] }])
      || hasObjectAuth(indexed, 'V_VBRK_FKA', [{ field: 'ACTVT', anyOf: ['01', '02'] }]);
    const billingManage =
      hasObjectAuth(indexed, 'V_VBRK_VKO', [{ field: 'ACTVT', anyOf: ['19', '06'] }])
      || hasObjectAuth(indexed, 'V_VBRK_FKA', [{ field: 'ACTVT', anyOf: ['19', '06'] }])
      || (_tcodeMatches(heldTcodes, new Set(['VF11', 'VFX3'])) && billingCreate);

    if (salesDocWrite && hasSdEntrypoint) {
      if (billingManage && billingCreate) {
        derivedRoles.push('SalesManager');
      } else if (billingCreate) {
        derivedRoles.push('SalesRepresentative');
      } else {
        derivedRoles.push('SalesRepresentativeNoBilling');
      }
    }

    // 3. Warehouse & Outbound Logistics (WM Handling Units / Labels / Deliveries)
    // Require explicit WM execution transactions (WM_CORE_TCODES, in the menu / S_TCODE or as an exact L_TCODE) or WM
    // OData services, paired with L_LGNUM or V_LIKP_VST 01/02, so Purchasing (VL01N/VL02N), PP staging, and HUMO
    // display roles never escalate. A label-printing transaction alone (WM_LABEL_ONLY_TCODES) is not enough.
    const hasLgnum = indexed.has('L_LGNUM');
    const hasDeliveryWrite = hasObjectAuth(indexed, 'V_LIKP_VST', [{ field: 'ACTVT', anyOf: ['01', '02'] }]);
    const wmBasis = _warehouseEvidence(indexed, heldTcodes, roleGatewayServices);
    if ((hasLgnum || hasDeliveryWrite) && wmBasis.length > 0) {
      // WarehouseManager is not derived (role audit step 4, 2026-12-09): it holds the same rights as WarehouseClerk,
      // so SAP data that matched it gives WarehouseClerk; WarehouseManager remains for explicit grants only.
      derivedRoles.push('WarehouseClerk');
      roleBasis.WarehouseClerk = wmBasis;
    } else if ((hasLgnum || hasDeliveryWrite) && _tcodeMatches(heldTcodes, WM_LABEL_ONLY_TCODES) && Array.isArray(warnings)) {
      // Audit trail for the refusal: warehouse authorization with only a label transaction as evidence.
      warnings.push(`WAREHOUSECLERK_NOT_DERIVED_LABEL_ONLY:${_norm(agrName)}`);
    }

    // 4. Plant Maintenance Notifications (PM)
    // Wildcard I_QMEL TCD='*' only grants create when paired with explicit PM create TCode or notification S_SERVICE,
    // preventing display-all profiles (e.g. ZSAP_ALL_DISPLAY) from escalating into MaintenanceUser.
    const pmPlantOrOrder = indexed.has('I_SWERK') || indexed.has('I_IWERK') || indexed.has('I_AUART') || indexed.has('I_QMEL');
    const pmTcodeCreate = _tcodeMatches(heldTcodes, PM_CREATE_TCODES);
    const pmServiceWrite = _hasServiceMatch(roleGatewayServices, PM_WRITE_SERVICE_IDS);
    const pmServiceRead = _hasServiceMatch(roleGatewayServices, PM_READ_SERVICE_IDS);
    const pmQmelExplicitCreate = hasObjectAuth(indexed, 'I_QMEL', [{ field: 'TCD', anyOf: ['IW21', 'IW22'] }], { exactOnly: true });
    const pmQmelWildcardCreate = hasObjectAuth(indexed, 'I_QMEL', [{ field: 'TCD', anyOf: ['*'] }]) && (pmTcodeCreate || pmServiceWrite);
    if (pmQmelExplicitCreate || pmQmelWildcardCreate || ((pmTcodeCreate || pmServiceWrite) && pmPlantOrOrder)) {
      derivedRoles.push('MaintenanceUser');
    } else {
      // 4b. PM display only (read-only role): display authorization on notifications, or a PM display
      // transaction / OData read service held together with a PM authorization object. Never granted with MaintenanceUser.
      const pmQmelDisplay = hasObjectAuth(indexed, 'I_QMEL', [{ field: 'TCD', anyOf: PM_NOTIF_DISPLAY_TCODES }]);
      const pmTcodeDisplay = _tcodeMatches(heldTcodes, PM_DISPLAY_TCODES);
      if (pmQmelDisplay || ((pmTcodeDisplay || pmServiceRead) && pmPlantOrOrder)) {
        derivedRoles.push('MaintenanceViewer');
      }
    }
  }

  // Respect explicit Viewer-only entries in config/role-map.json only when no write role was derived.
  const upperAgr = _norm(agrName);
  const explicitMapped = roleMap && roleMap[upperAgr];
  if (
    derivedRoles.length === 0
    && Array.isArray(explicitMapped)
    && explicitMapped.length === 1
    && explicitMapped[0] === 'Viewer'
  ) {
    derivedRoles.push('Viewer');
  }

  const grants = [];
  for (const capRole of derivedRoles) {
    if (PRIVILEGED_NON_SYNC_ROLES.has(capRole) || EXPLICIT_GRANT_ONLY_ROLES.has(capRole)) continue;
    // Role scope = AGR_1252 org levels of the role ∪ org values of the instances that justify it.
    const merged = { ...orgDims };
    for (const [dim, vals] of Object.entries(_justifyingOrgValues(indexed, capRole, orgDims))) {
      merged[dim] = [...new Set([...(merged[dim] || []), ...vals])];
    }
    const pmTypes = merged.PM_NOTIF_TYPE || [];
    delete merged.PM_NOTIF_TYPE;
    const dimensions = _collectOrgDimensionsForRole(capRole, { dimensions: merged }, pmTypes);
    if (Object.keys(dimensions).length === 0) {
      if (Array.isArray(warnings)) warnings.push(`SCOPE_UNRESOLVED:${upperAgr}->${capRole}`);
      continue;
    }
    grants.push({
      roleCode: capRole,
      externalRoleName: upperAgr,
      dimensions,
      evidence: {
        objects: [...indexed.keys()].sort(),
        tcodes: [...heldTcodes].sort(),
        basis: roleBasis[capRole] || []
      }
    });
  }

  return grants;
}

/**
 * Combines valid SAP role assignments across a user's active single roles, selecting MAX `validTo`
 * per CAP role (earliest `validFrom`) and unioning scopes **within each CAP role** (never flattening across roles).
 */
/**
 * One role per family (role audit step 2, 2026-12-09): within a family a narrower role's rights are a subset of the
 * wider role's (srv/authorization/seed RoleRight and permissions.json; test/unit/auth/authorization/roleFamilies.test.js
 * keeps that true). Each entry lists narrower roles first.
 */
const ROLE_FAMILIES = Object.freeze([
  Object.freeze(['SalesRepresentativeNoBilling', 'SalesRepresentative', 'SalesManager']),
  Object.freeze(['MaintenanceViewer', 'MaintenanceUser'])
]);

/** True when every value of `narrow` for a dimension is covered by `wide` ('*' covers all). */
function _scopeCovers(wide, narrow) {
  for (const [dim, codes] of Object.entries(narrow || {})) {
    const held = (wide && wide[dim]) || [];
    if (held.includes(ALL)) continue;
    if (codes.includes(ALL)) return false;
    if (!codes.every((c) => held.includes(c))) return false;
  }
  return true;
}

/** True when the wider role is valid at least whenever the narrower one is. */
function _validityCovers(wide, narrow) {
  const from = (r) => r.validFromYmd || '00000000';
  const to = (r) => r.validToYmd || '99991231';
  return from(wide) <= from(narrow) && to(wide) >= to(narrow);
}

/**
 * The derived roles that add nothing: a narrower role of a family whose wider role is also derived and covers its
 * scope and validity. When the wider role does not cover them (e.g. a narrower role on another plant), both stay,
 * so no data access is lost.
 */
function _subsumedRoleCodes(roles) {
  const byCode = new Map(roles.map((r) => [r.roleCode, r]));
  const out = new Set();
  for (const family of ROLE_FAMILIES) {
    family.forEach((narrowCode, i) => {
      const narrow = byCode.get(narrowCode);
      if (!narrow) return;
      for (const wideCode of family.slice(i + 1)) {
        const wide = byCode.get(wideCode);
        if (wide && _scopeCovers(wide.dimensions, narrow.dimensions) && _validityCovers(wide, narrow)) {
          out.add(narrowCode);
          return;
        }
      }
    });
  }
  return out;
}

function deriveUserCapabilities({
  validEntries = [],
  capabilityMap = new Map(),
  agrScopeMap = new Map(),
  roleMap = null,
  hasCapabilityReader = false,
  requireSServiceForSync = false,
  evaluateServiceReadiness = null
} = {}) {
  const byCapRole = new Map();
  const evidenceRoles = new Set();
  const warnings = [];
  const heldGatewayServices = new Set();
  let sawServiceScan = evaluateServiceReadiness === true;
  let sawServiceScanFailed = false;

  for (const entry of validEntries || []) {
    const agrName = _norm(entry && entry.name);
    if (!agrName) continue;
    const capData = capabilityMap.get(agrName) || { entries: [], tcodes: [] };
    const orgScope = agrScopeMap.get(agrName) || {};
    if (capData.serviceAuthScanWarning) {
      sawServiceScanFailed = true;
      warnings.push(capData.serviceAuthScanWarning);
    }
    if (capData.serviceAuthScanned) sawServiceScan = true;
    for (const svc of capData.gatewayServices || []) {
      const cleanSvc = _norm(svc);
      if (cleanSvc) heldGatewayServices.add(cleanSvc);
    }
    for (const rawEntry of capData.entries || []) {
      if (_norm(rawEntry && rawEntry.object) === 'S_SERVICE' && _norm(rawEntry && rawEntry.field) === 'SRV_NAME') {
        if (!sawServiceScanFailed) sawServiceScan = true;
        const low = _norm(rawEntry.low);
        if (low && low !== "''") heldGatewayServices.add(low);
      }
    }

    let roleGrants = [];
    if (hasCapabilityReader) {
      roleGrants = deriveCapabilitiesForSapRole({
        agrName,
        entries: capData.entries || [],
        tcodes: capData.tcodes || [],
        gatewayServices: capData.gatewayServices || [],
        orgScope,
        roleMap,
        warnings
      });
    } else if (roleMap) {
      // Legacy fallback only when test reader does not expose AGR_1251 capability reader
      const mapped = roleMap[agrName] || []; // agrName is upper case, as are role-map.json keys
      for (const capRole of mapped) {
        if (!PRIVILEGED_NON_SYNC_ROLES.has(capRole) && !EXPLICIT_GRANT_ONLY_ROLES.has(capRole)) {
          const dimensions = _collectOrgDimensionsForRole(capRole, orgScope, []);
          if (Object.keys(dimensions).length === 0) {
            warnings.push(`SCOPE_UNRESOLVED:${agrName}->${capRole}`);
            continue;
          }
          roleGrants.push({
            roleCode: capRole,
            externalRoleName: agrName,
            dimensions,
            evidence: { objects: [], tcodes: [] }
          });
        }
      }
    }

    for (const grant of roleGrants) {
      const basis = grant.evidence && Array.isArray(grant.evidence.basis) ? grant.evidence.basis : [];
      evidenceRoles.add(`${agrName}->${grant.roleCode}${basis.length ? `[${basis.join(',')}]` : ''}`);
      if (!byCapRole.has(grant.roleCode)) {
        byCapRole.set(grant.roleCode, {
          roleCode: grant.roleCode,
          agrNames: new Set(),
          minFrom: '',
          maxTo: '',
          unboundedTo: false,
          dimensions: new Map()
        });
      }
      const bucket = byCapRole.get(grant.roleCode);
      bucket.agrNames.add(agrName);

      const fromStr = String(entry.validFrom || '').trim().replace(/-/g, '');
      const toStr = String(entry.validTo || '').trim().replace(/-/g, '');
      if (fromStr && fromStr !== '00000000' && (!bucket.minFrom || fromStr < bucket.minFrom)) {
        bucket.minFrom = fromStr;
      }
      if (!toStr || toStr === '00000000' || toStr === '99991231') {
        bucket.unboundedTo = true;
        bucket.maxTo = '99991231';
      } else if (!bucket.unboundedTo && (!bucket.maxTo || toStr > bucket.maxTo)) {
        bucket.maxTo = toStr;
      }

      for (const [dim, codes] of Object.entries(grant.dimensions || {})) {
        if (!bucket.dimensions.has(dim)) bucket.dimensions.set(dim, new Set());
        const dimSet = bucket.dimensions.get(dim);
        for (const c of codes) dimSet.add(c);
      }
    }
  }

  let roles = [];
  let roleScopes = [];
  for (const bucket of byCapRole.values()) {
    const dimObj = {};
    for (const [dim, set] of bucket.dimensions.entries()) {
      const vals = set.has(ALL) ? [ALL] : [...set].sort();
      if (vals.length > 0) {
        dimObj[dim] = vals;
        for (const code of vals) {
          roleScopes.push({ roleCode: bucket.roleCode, dimension: dim, code });
        }
      }
    }
    roles.push({
      roleCode: bucket.roleCode,
      externalRoleName: joinExternalRoleNames(bucket.agrNames),
      validFromYmd: bucket.minFrom,
      validToYmd: bucket.unboundedTo ? '' : bucket.maxTo,
      dimensions: dimObj
    });
  }

  // Roles dropped because the user lacks their SAP Gateway services (S_SERVICE), with the missing service IDs:
  // the sync names this as the revoke reason instead of "no longer assigned".
  const serviceBlockedRoles = {};
  if (sawServiceScanFailed && requireSServiceForSync && roles.length > 0) {
    warnings.push('SAP_S_SERVICE_ENFORCE_SKIPPED_USOBHASH_UNAVAILABLE');
  }
  if (!sawServiceScanFailed && (sawServiceScan || requireSServiceForSync) && roles.length > 0) {
    const readiness = evaluateUserSapReadiness({
      derivedRoles: roles.map((r) => r.roleCode),
      heldGatewayServices,
      enforce: Boolean(requireSServiceForSync)
    });
    for (const w of readiness.warnings) warnings.push(w);
    if (requireSServiceForSync && readiness.blockedRoles.length > 0) {
      const blocked = new Set(readiness.blockedRoles);
      for (const roleCode of blocked) serviceBlockedRoles[roleCode] = readiness.missingByRole[roleCode] || [];
      roles = roles.filter((r) => !blocked.has(r.roleCode));
      roleScopes = roleScopes.filter((s) => !blocked.has(s.roleCode));
    }
  }

  const subsumed = _subsumedRoleCodes(roles);
  if (subsumed.size > 0) {
    roles = roles.filter((r) => !subsumed.has(r.roleCode));
    roleScopes = roleScopes.filter((sc) => !subsumed.has(sc.roleCode));
  }

  roles.sort((a, b) => a.roleCode.localeCompare(b.roleCode));
  return {
    roles,
    roleScopes,
    warnings: [...new Set(warnings)].sort(),
    serviceBlockedRoles,
    summary: [...evidenceRoles].sort().join('; ')
  };
}

module.exports = {
  EXTERNAL_ROLE_NAME_MAX,
  joinExternalRoleNames,
  PRIVILEGED_NON_SYNC_ROLES,
  EXPLICIT_GRANT_ONLY_ROLES,
  WM_CORE_TCODES,
  WM_LABEL_ONLY_TCODES,
  ROLE_FAMILIES,
  ROLE_SCOPE_DIMENSIONS,
  ORG_FIELD_TO_DIMENSION,
  deriveCapabilitiesForSapRole,
  deriveUserCapabilities,
  indexAuthEntries,
  hasObjectAuth,
  extractAuthFieldValues,
  extractAllowedTcodes
};
