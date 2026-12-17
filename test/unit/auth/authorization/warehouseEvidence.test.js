'use strict';

/**
 * WarehouseClerk evidence (2026-12-09, LT10 / ZMIB task). A label-printing transaction (ZMIB) alone no longer grants
 * the whole WarehouseClerk role; the non-existent `ZQUAR` is not evidence; the WM execution transactions and WM OData
 * services that remain evidence still grant it, and each grant records which evidence justified it. Test fixtures only.
 */

const fs = require('node:fs');
const path = require('node:path');
const {
  deriveCapabilitiesForSapRole,
  deriveUserCapabilities,
  WM_CORE_TCODES,
  WM_LABEL_ONLY_TCODES
} = require('../../../../srv/authorization/sapCapabilityMatrix');

const PERMISSIONS = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../../../../srv/auth/permissions.json'), 'utf8'));

const auth = (object, authKey, field, low) => ({ object, auth: authKey, field, low, high: '' });
// Warehouse / delivery authorization that, with execution evidence, justifies WarehouseClerk.
const WM_AUTH = [auth('L_LGNUM', 'W1', 'LGNUM', 'W01'), auth('V_LIKP_VST', 'W2', 'ACTVT', '01')];
const ORG = { plants: ['1130'], warehouses: ['W12'] };

function role({ tcodes = [], entries = [], services = [], orgScope = ORG, warnings = [] } = {}) {
  return deriveCapabilitiesForSapRole({ agrName: 'Z_FX_WM', entries: [...WM_AUTH, ...entries], tcodes, gatewayServices: services, orgScope, warnings });
}

function user(assignments, { enforce = false } = {}) {
  return deriveUserCapabilities({
    validEntries: assignments.map((a) => ({ name: a.name, validFrom: '20200101', validTo: '99991231' })),
    capabilityMap: new Map(assignments.map((a) => [a.name, { entries: [...WM_AUTH, ...(a.entries || [])], tcodes: a.tcodes || [], gatewayServices: a.services || [], serviceAuthScanned: true }])),
    agrScopeMap: new Map(assignments.map((a) => [a.name, a.org || ORG])),
    hasCapabilityReader: true,
    requireSServiceForSync: enforce
  });
}

describe('label-printing transactions are not evidence for the whole WarehouseClerk role', () => {
  test('ZMIB alone does not grant WarehouseClerk, and the refusal is recorded as a warning', () => {
    const warnings = [];
    expect(role({ tcodes: ['ZMIB'], warnings })).toEqual([]);
    expect(warnings).toEqual(['WAREHOUSECLERK_NOT_DERIVED_LABEL_ONLY:Z_FX_WM']);
    expect(role({ entries: [auth('S_TCODE', 'T1', 'TCD', 'ZMIB')] })).toEqual([]);
    expect([...WM_LABEL_ONLY_TCODES]).toEqual(['ZMIB']);
    expect(WM_CORE_TCODES.has('ZMIB')).toBe(false);
  });

  test('a label-only SAP role gives no role that may write handling units or create deliveries', () => {
    const derived = user([{ name: 'Z_FX_LABEL', tcodes: ['ZMIB'] }]).roles.map((r) => r.roleCode);
    const writers = new Set([...PERMISSIONS.actions.wmHandlingUnitWrite.roles, ...PERMISSIONS.actions.leCreateDelivery.roles]);
    expect(derived.filter((r) => writers.has(r))).toEqual([]);
  });

  test('ZQUAR (not a transaction in SAP) and ZQUARAN are not WarehouseClerk evidence', () => {
    expect(WM_CORE_TCODES.has('ZQUAR')).toBe(false);
    expect(role({ tcodes: ['ZQUAR'] })).toEqual([]);
    expect(role({ tcodes: ['ZQUARAN'] })).toEqual([]);
  });
});

describe('the remaining warehouse evidence still grants WarehouseClerk and records why', () => {
  test.each(['HU02', 'POP1', 'POP2', 'LT01', 'LT10'])('%s in the role menu grants WarehouseClerk with that basis', (code) => {
    const grants = role({ tcodes: [code] });
    expect(grants.map((g) => g.roleCode)).toEqual(['WarehouseClerk']);
    expect(grants[0].evidence.basis).toEqual([code]);
  });

  test('an exact L_TCODE value counts; a pattern in L_TCODE does not', () => {
    expect(role({ entries: [auth('L_TCODE', 'L1', 'TCD', 'LT10')] })[0].evidence.basis).toEqual(['LT10']);
    expect(role({ entries: [auth('L_TCODE', 'L1', 'TCD', 'LT*')] })).toEqual([]);
  });

  test('a WM OData service counts and is named in the basis', () => {
    const grants = role({ services: ['ZAPI_HANDLING_UNIT_0001'] });
    expect(grants[0].evidence.basis).toEqual(['S_SERVICE:ZAPI_HANDLING_UNIT_0001']);
  });

  test('ZMIB next to real evidence keeps WarehouseClerk; the basis names only the real evidence', () => {
    const grants = role({ tcodes: ['ZMIB', 'HU02'] });
    expect(grants[0].evidence.basis).toEqual(['HU02']);
  });

  test('the user summary names the evidence of each WarehouseClerk grant', () => {
    expect(user([{ name: 'Z_FX_STOCK', tcodes: ['LT10'] }]).summary).toBe('Z_FX_STOCK->WarehouseClerk[LT10]');
  });

  test('plant and warehouse scope come from the AGR_1252 org levels and justifying instances', () => {
    const grants = role({ tcodes: ['HU02'], orgScope: { plants: ['1120'], warehouses: ['W01'] } });
    expect(grants[0].dimensions).toMatchObject({ PLANT: ['1120'], WAREHOUSE: ['W01'] });
  });
});

describe('several SAP roles of one user', () => {
  test('a label-only role adds no scope to WarehouseClerk granted by another role', () => {
    const result = user([
      { name: 'Z_FX_LABEL', tcodes: ['ZMIB'], org: { plants: ['1600'], warehouses: ['W26'] } },
      { name: 'Z_FX_STOCK', tcodes: ['LT10'], org: { plants: ['1110'], warehouses: ['W01'] } }
    ]);
    const wc = result.roles.find((r) => r.roleCode === 'WarehouseClerk');
    expect(wc.dimensions.PLANT).toEqual(['1110']);
    expect(wc.dimensions.WAREHOUSE).toEqual(['W01']);
    expect(wc.externalRoleName).toBe('Z_FX_STOCK');
    expect(result.warnings).toContain('WAREHOUSECLERK_NOT_DERIVED_LABEL_ONLY:Z_FX_LABEL');
  });

  test('two roles with real evidence combine their scopes', () => {
    const wc = user([
      { name: 'Z_FX_A', tcodes: ['HU02'], org: { plants: ['1110'], warehouses: ['W01'] } },
      { name: 'Z_FX_B', tcodes: ['POP1'], org: { plants: ['1130'], warehouses: ['W12'] } }
    ]).roles.find((r) => r.roleCode === 'WarehouseClerk');
    expect(wc.dimensions.PLANT).toEqual(['1110', '1130']);
    expect(wc.dimensions.WAREHOUSE).toEqual(['W01', 'W12']);
  });
});

describe('missing warehouse OData services', () => {
  test('warn mode keeps the role and reports every missing service', () => {
    const result = user([{ name: 'Z_FX_STOCK', tcodes: ['LT10'] }]);
    expect(result.roles.map((r) => r.roleCode)).toEqual(['WarehouseClerk']);
    expect(result.warnings).toEqual(expect.arrayContaining([
      'SAP_MISSING_ODATA_SERVICE:WarehouseClerk->ZAPI_HANDLING_UNIT_0001',
      'SAP_MISSING_ODATA_SERVICE:WarehouseClerk->ZAPI_PACKINGINSTRUCTION_0001'
    ]));
  });

  test('a missing service never adds a role, and enforce mode withholds the role', () => {
    expect(user([{ name: 'Z_FX_LABEL', tcodes: ['ZMIB'] }]).roles).toEqual([]);
    expect(user([{ name: 'Z_FX_STOCK', tcodes: ['LT10'] }], { enforce: true }).roles).toEqual([]);
  });
});
