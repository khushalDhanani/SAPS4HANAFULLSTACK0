'use strict';

/**
 * Role audit step 4 (2026-12-09): WarehouseManager holds the same rights as WarehouseClerk, so it is no longer derived
 * from SAP data. SAP data that used to give WarehouseManager (delivery delete V_LIKP_VST 06, all warehouses L_LGNUM *,
 * a manager transaction) now gives WarehouseClerk; WarehouseManager remains for explicit grants. Test fixtures only.
 */

const {
  deriveCapabilitiesForSapRole,
  EXPLICIT_GRANT_ONLY_ROLES,
  PRIVILEGED_NON_SYNC_ROLES
} = require('../../../../srv/authorization/sapCapabilityMatrix');

const auth = (object, authKey, field, low, high = '') => ({ object, auth: authKey, field, low, high });
const derive = (entries, tcodes = []) =>
  deriveCapabilitiesForSapRole({ agrName: 'Z_FX_WM_MGR', entries, tcodes, gatewayServices: [], orgScope: { plants: ['1120'], warehouses: ['W01'] } });

// The authorization data the former WarehouseManager branch required.
const MANAGER_DATA = [
  auth('L_LGNUM', 'A1', 'LGNUM', '*'),
  auth('V_LIKP_VST', 'A2', 'ACTVT', '01'),
  auth('V_LIKP_VST', 'A2', 'ACTVT', '02'),
  auth('V_LIKP_VST', 'A2', 'ACTVT', '06')
];

describe('WarehouseManager is not derived from SAP data', () => {
  test('manager-level SAP data gives WarehouseClerk, with its scope', () => {
    const grants = derive(MANAGER_DATA, ['HU02', 'LT10', 'LS02N', 'HUMO']);
    expect(grants.map((g) => g.roleCode)).toEqual(['WarehouseClerk']);
    expect(grants[0].dimensions.WAREHOUSE).toBeDefined();
  });

  test('WarehouseManager is an explicit-grant-only business role, not a privileged one', () => {
    expect([...EXPLICIT_GRANT_ONLY_ROLES]).toEqual(['WarehouseManager', 'MaintenanceApprover']);
    expect(PRIVILEGED_NON_SYNC_ROLES.has('WarehouseManager')).toBe(false);
  });
});

describe('registry', () => {
  test('WarehouseManager stays a known role for explicit grants, marked as not derived', () => {
    const registry = require('../../../../srv/auth/permissions.json').roles;
    expect(registry.WarehouseManager).toMatchObject({ sapSync: false, status: 'retirementCandidate' });
  });
});
