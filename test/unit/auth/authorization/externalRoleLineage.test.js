'use strict';

/**
 * Role audit 2026-12-08, D10: UserRole.externalRoleName lists the SAP roles that justify an SAP_SYNC app role. It was
 * cut at 80 characters, so names were stored half ("Z_PURCHASE_GROUP_") and sign-in reconciliation could not match
 * them. These tests pin whole-name storage and the sign-in match on a long list.
 */

const { joinExternalRoleNames, EXTERNAL_ROLE_NAME_MAX } = require('../../../../srv/authorization/sapCapabilityMatrix');
const { retainedSyncRoles } = require('../../../../srv/authorization/userRoleSync');

const LONG_LIST = [
  'Z_GENERAL_ALL_TCODE', 'Z_PURCHASE_GROUP_L1', 'Z_PURCHASE_GROUP_L1_101_HOD', 'Z_PURCHASE_GROUP_L2',
  'Z_PURCHASE_GROUP_L3', 'ZMM_PUR_STR_CHEMICAL', 'ZMM_PUR_STR_ENG_ASCL', 'Z_PLANT_MAINTENANCE_GROUP_L3'
];

const syncRow = (role, externalRoleName) => ({ role_code: role, source: 'SAP_SYNC', status: 'ACTIVE', grantReason: '', externalRoleName });

describe('Unit: SAP role lineage of SAP_SYNC rows (externalRoleName)', () => {
  test('keeps every name whole, sorted and de-duplicated, beyond the former 80-character limit', () => {
    const joined = joinExternalRoleNames([...LONG_LIST, 'Z_PURCHASE_GROUP_L2', ' ']);
    expect(joined.length).toBeGreaterThan(80);
    expect(joined.split(',')).toEqual([...LONG_LIST].sort());
  });

  test('a list longer than the column keeps only whole names', () => {
    const many = Array.from({ length: 200 }, (_, i) => `Z_ROLE_${String(i).padStart(3, '0')}_ABCDEFGHIJKLMNOP`);
    const joined = joinExternalRoleNames(many);
    expect(joined.length).toBeLessThanOrEqual(EXTERNAL_ROLE_NAME_MAX);
    for (const name of joined.split(',')) expect(many).toContain(name);
  });

  test('sign-in keeps a role whose only still-assigned source SAP role is last in a long list', () => {
    const row = syncRow('PurchasingManager', joinExternalRoleNames(LONG_LIST));
    expect(retainedSyncRoles([row], ['Z_PURCHASE_GROUP_L3'])).toEqual(['PurchasingManager']);
  });

  test('sign-in still revokes a role when none of its source SAP roles is assigned', () => {
    const row = syncRow('PurchasingManager', joinExternalRoleNames(LONG_LIST));
    expect(retainedSyncRoles([row], ['Z_SALES_GROUP_L1'])).toEqual([]);
  });

  test('a half-stored legacy name never matches a different SAP role (no prefix match)', () => {
    const legacy = syncRow('PurchasingManager', 'Z_GENERAL_ALL_TCODE,Z_PURCHASE_GROUP_');
    expect(retainedSyncRoles([legacy], ['Z_PURCHASE_GROUP_L2'])).toEqual([]);
  });
});
