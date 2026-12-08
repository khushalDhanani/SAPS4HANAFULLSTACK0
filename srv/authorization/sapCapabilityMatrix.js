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
 *      `BusinessAdmin`, `SapLogsReader`) or bypasses from SAP roles or profiles (`SAP_ALL`).
 *   2. Never grants blanket `Viewer` fallback to unmapped roles.
 *   3. Binds organizational scopes strictly per derived CAP role (F4) — never flattening `*` across modules.
 *   4. Uses exact authorization instance (`OBJECT` + `AUTH`) evaluation so `ACTVT` from one auth instance
 *      cannot combine with unrelated fields from another instance.
 */

const { ALL } = require('../auth/roleScope');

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
  WarehouseManager: Object.freeze(['PLANT', 'WAREHOUSE', 'SHIPPING_POINT']),
  WarehouseClerk: Object.freeze(['PLANT', 'WAREHOUSE', 'SHIPPING_POINT']),
  MaintenanceUser: Object.freeze(['PLANT', 'MAINT_PLANT', 'WORK_PLANT', 'PM_NOTIF_TYPE']),
  Viewer: Object.freeze(['PLANT', 'WAREHOUSE'])
});

const WM_EXECUTION_TCODES = new Set([
  'HU02', 'HUMO', 'POP1', 'POP2', 'LT01', 'LT10', 'VL01N', 'VL02N', 'ZQUAR', 'ZMIB'
]);
const WM_MANAGER_TCODES = new Set(['HU02', 'HUMO', 'LT10', 'LS24', 'LS02N']);
const PM_CREATE_TCODES = new Set(['IW21', 'IW22', 'F1511A']);
const SALES_CREATE_TCODES = new Set(['VA01', 'VA02', 'VA11', 'VA12', 'VA21', 'VA22']);
const BILLING_WRITE_TCODES = new Set(['VF01', 'VF02', 'VF04', 'VF11', 'VFX3']);
const PO_WRITE_TCODES = new Set(['ME21N', 'ME22N', 'ME21', 'ME22']);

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

/**
 * Checks whether any authorization instance of `object` satisfies ALL field requirements.
 * `requirements`: Array<{ field: string, anyOf: string[] }>
 */
function hasObjectAuth(indexed, object, requirements = []) {
  const authMap = indexed.get(_norm(object));
  if (!authMap) return false;
  for (const fieldRows of authMap.values()) {
    const ok = requirements.every((req) => {
      const targetField = _norm(req.field);
      const candidates = fieldRows.filter((r) => r.field === targetField);
      if (candidates.length === 0) return false;
      return req.anyOf.some((expected) =>
        candidates.some((c) => _matchPattern(expected, c.low, c.high))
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

function _tcodeMatches(tcodes, expectedSet) {
  if (!tcodes || tcodes.size === 0) return false;
  if (tcodes.has('*')) return true;
  for (const candidate of expectedSet) {
    if (tcodes.has(candidate)) return true;
  }
  for (const held of tcodes) {
    if (!held.includes('*')) continue;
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
 * Interprets a single SAP PFCG role's `AGR_1251` entries, TCodes, and `AGR_1252` org levels
 * into canonical Fiori CAP role(s) and role-bound scopes.
 */
function deriveCapabilitiesForSapRole({
  agrName,
  entries = [],
  tcodes = [],
  orgScope = {},
  roleMap = null
} = {}) {
  const indexed = indexAuthEntries(entries);
  const heldTcodes = extractAllowedTcodes(indexed, tcodes);
  const hasCapabilityData = indexed.size > 0 || (tcodes && tcodes.length > 0);
  const derivedRoles = [];

  if (hasCapabilityData) {
    // 1. Purchasing Manager (MM Purchase Orders)
    const poWriteAuth =
      hasObjectAuth(indexed, 'M_BEST_WRK', [{ field: 'ACTVT', anyOf: ['01', '02'] }])
      || hasObjectAuth(indexed, 'M_BEST_EKO', [{ field: 'ACTVT', anyOf: ['01', '02'] }])
      || hasObjectAuth(indexed, 'M_BEST_BSA', [{ field: 'ACTVT', anyOf: ['01', '02'] }])
      || hasObjectAuth(indexed, 'M_BEST_EKG', [{ field: 'ACTVT', anyOf: ['01', '02'] }]);
    if (poWriteAuth || (_tcodeMatches(heldTcodes, PO_WRITE_TCODES) && poWriteAuth)) {
      derivedRoles.push('PurchasingManager');
    }

    // 2. Sales & Billing (SD Inquiries / Orders / Returns / Invoices / Billing)
    const salesDocWrite =
      hasObjectAuth(indexed, 'V_VBAK_VKO', [{ field: 'ACTVT', anyOf: ['01', '02'] }])
      || hasObjectAuth(indexed, 'V_VBAK_AAT', [{ field: 'ACTVT', anyOf: ['01', '02'] }]);
    const billingCreate =
      hasObjectAuth(indexed, 'V_VBRK_VKO', [{ field: 'ACTVT', anyOf: ['01', '02'] }])
      || hasObjectAuth(indexed, 'V_VBRK_FKA', [{ field: 'ACTVT', anyOf: ['01', '02'] }]);
    const billingManage =
      hasObjectAuth(indexed, 'V_VBRK_VKO', [{ field: 'ACTVT', anyOf: ['19', '06'] }])
      || hasObjectAuth(indexed, 'V_VBRK_FKA', [{ field: 'ACTVT', anyOf: ['19', '06'] }])
      || (_tcodeMatches(heldTcodes, new Set(['VF11', 'VFX3'])) && billingCreate);

    if (salesDocWrite) {
      if (billingManage && billingCreate) {
        derivedRoles.push('SalesManager');
      } else if (billingCreate || (_tcodeMatches(heldTcodes, BILLING_WRITE_TCODES) && (billingCreate || _tcodeMatches(heldTcodes, SALES_CREATE_TCODES)))) {
        derivedRoles.push('SalesRepresentative');
      } else {
        derivedRoles.push('SalesRepresentativeNoBilling');
      }
    }

    // 3. Warehouse & Outbound Logistics (WM Handling Units / Labels / Deliveries)
    // Require L_LGNUM or delivery create paired with genuine WM/shipping TCodes so Z_GENERAL_ALL_TCODE / LX02 never escalate.
    const hasLgnum = indexed.has('L_LGNUM');
    const hasDeliveryWrite = hasObjectAuth(indexed, 'V_LIKP_VST', [{ field: 'ACTVT', anyOf: ['01', '02'] }]);
    const hasWmExecTcode = _tcodeMatches(heldTcodes, WM_EXECUTION_TCODES);
    if ((hasLgnum && hasWmExecTcode) || (hasDeliveryWrite && hasWmExecTcode)) {
      const hasWmDelete = hasObjectAuth(indexed, 'V_LIKP_VST', [{ field: 'ACTVT', anyOf: ['06'] }]);
      if (hasWmDelete && _tcodeMatches(heldTcodes, WM_MANAGER_TCODES) && hasObjectAuth(indexed, 'L_LGNUM', [{ field: 'LGNUM', anyOf: ['*'] }])) {
        derivedRoles.push('WarehouseManager');
      } else {
        derivedRoles.push('WarehouseClerk');
      }
    }

    // 4. Plant Maintenance Notifications (PM)
    const pmQmelCreate =
      hasObjectAuth(indexed, 'I_QMEL', [{ field: 'TCD', anyOf: ['IW21', 'IW22', '*'] }])
      || (hasObjectAuth(indexed, 'I_QMEL', [{ field: 'TCD', anyOf: ['IW21', 'IW22'] }]));
    const pmPlantOrOrder = indexed.has('I_SWERK') || indexed.has('I_IWERK') || indexed.has('I_AUART') || indexed.has('I_QMEL');
    const pmTcodeCreate = _tcodeMatches(heldTcodes, PM_CREATE_TCODES);
    if (pmQmelCreate || (pmTcodeCreate && pmPlantOrOrder)) {
      derivedRoles.push('MaintenanceUser');
    }
  }

  // Respect explicit Viewer-only entries in config/role-map.json only when no write role was derived.
  const upperAgr = _norm(agrName);
  const explicitMapped = roleMap && (roleMap[upperAgr] || roleMap[agrName]);
  if (
    derivedRoles.length === 0
    && Array.isArray(explicitMapped)
    && explicitMapped.length === 1
    && explicitMapped[0] === 'Viewer'
  ) {
    derivedRoles.push('Viewer');
  }

  const pmTypes = extractAuthFieldValues(indexed, 'I_QMEL', 'QMART')
    .filter((v) => v && v !== '*');

  const grants = [];
  for (const capRole of derivedRoles) {
    if (PRIVILEGED_NON_SYNC_ROLES.has(capRole)) continue;
    grants.push({
      roleCode: capRole,
      externalRoleName: upperAgr,
      dimensions: _collectOrgDimensionsForRole(capRole, orgScope, pmTypes),
      evidence: {
        objects: [...indexed.keys()].sort(),
        tcodes: [...heldTcodes].sort()
      }
    });
  }

  return grants;
}

/**
 * Combines valid SAP role assignments across a user's active single roles, selecting MAX `validTo`
 * per CAP role (earliest `validFrom`) and unioning scopes **within each CAP role** (never flattening across roles).
 */
function deriveUserCapabilities({
  validEntries = [],
  capabilityMap = new Map(),
  agrScopeMap = new Map(),
  roleMap = null,
  hasCapabilityReader = false
} = {}) {
  const byCapRole = new Map();
  const evidenceRoles = new Set();

  for (const entry of validEntries || []) {
    const agrName = _norm(entry && entry.name);
    if (!agrName) continue;
    const capData = capabilityMap.get(agrName) || { entries: [], tcodes: [] };
    const orgScope = agrScopeMap.get(agrName) || {};

    let roleGrants = [];
    if (hasCapabilityReader) {
      roleGrants = deriveCapabilitiesForSapRole({
        agrName,
        entries: capData.entries || [],
        tcodes: capData.tcodes || [],
        orgScope,
        roleMap
      });
    } else if (roleMap) {
      // Legacy fallback only when test reader does not expose AGR_1251 capability reader
      const mapped = roleMap[agrName] || roleMap[entry.name] || [];
      for (const capRole of mapped) {
        if (!PRIVILEGED_NON_SYNC_ROLES.has(capRole)) {
          roleGrants.push({
            roleCode: capRole,
            externalRoleName: agrName,
            dimensions: _collectOrgDimensionsForRole(capRole, orgScope, []),
            evidence: { objects: [], tcodes: [] }
          });
        }
      }
    }

    for (const grant of roleGrants) {
      evidenceRoles.add(`${agrName}->${grant.roleCode}`);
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

  const roles = [];
  const roleScopes = [];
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
      externalRoleName: [...bucket.agrNames].sort().join(',').slice(0, 80),
      validFromYmd: bucket.minFrom,
      validToYmd: bucket.unboundedTo ? '' : bucket.maxTo,
      dimensions: dimObj
    });
  }

  roles.sort((a, b) => a.roleCode.localeCompare(b.roleCode));
  return {
    roles,
    roleScopes,
    summary: [...evidenceRoles].sort().join('; ')
  };
}

module.exports = {
  PRIVILEGED_NON_SYNC_ROLES,
  ROLE_SCOPE_DIMENSIONS,
  deriveCapabilitiesForSapRole,
  deriveUserCapabilities,
  indexAuthEntries,
  hasObjectAuth,
  extractAuthFieldValues,
  extractAllowedTcodes
};
