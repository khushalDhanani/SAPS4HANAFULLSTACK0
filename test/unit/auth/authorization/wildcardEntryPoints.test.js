'use strict';

/**
 * Role audit (2026-12-09): a full wildcard transaction (S_TCODE TCD='*') or OData service (S_SERVICE SRV_NAME='*') is
 * not evidence that an SAP role uses an app, so an SAP_ALL-style role derives a business role only through explicit
 * transactions / services. Partial patterns (e.g. VA0*) and explicit codes still count. Test fixtures, not real SAP data.
 */

const { deriveCapabilitiesForSapRole } = require('../../../../srv/authorization/sapCapabilityMatrix');

const auth = (object, authKey, field, low, high = '') => ({ object, auth: authKey, field, low, high });
const derive = (entries, tcodes = [], gatewayServices = []) =>
  deriveCapabilitiesForSapRole({ agrName: 'Z_FX_WIDE', entries, tcodes, gatewayServices, orgScope: { plants: ['1110'], warehouses: ['W01'] } })
    .map((g) => g.roleCode).sort();

// Write authorization for every tracked module, with all organizational values maintained.
const WRITE_DATA = [
  auth('M_BEST_WRK', 'A1', 'ACTVT', '01'), auth('M_BEST_WRK', 'A1', 'WERKS', '1110'),
  auth('V_VBAK_VKO', 'A2', 'ACTVT', '01'), auth('V_VBAK_VKO', 'A2', 'VKORG', '1000'),
  auth('V_VBRK_VKO', 'A3', 'ACTVT', '01'), auth('V_VBRK_VKO', 'A3', 'VKORG', '1000'),
  auth('L_LGNUM', 'A4', 'LGNUM', 'W01'),
  auth('V_LIKP_VST', 'A5', 'ACTVT', '01'),
  auth('I_SWERK', 'A6', 'SWERK', '1110')
];

describe('wildcard entry points are not evidence of app use', () => {
  test('S_TCODE TCD="*" alone derives no business role', () => {
    expect(derive([...WRITE_DATA, auth('S_TCODE', 'T1', 'TCD', '*')])).toEqual([]);
  });

  test('a "*" menu transaction alone derives no business role', () => {
    expect(derive(WRITE_DATA, ['*'])).toEqual([]);
  });

  test('S_SERVICE SRV_NAME="*" alone derives no business role', () => {
    expect(derive([...WRITE_DATA, auth('S_SERVICE', 'S1', 'SRV_NAME', '*')])).toEqual([]);
    expect(derive(WRITE_DATA, [], ['*'])).toEqual([]);
  });

  test('wildcard I_QMEL TCD="*" with a wildcard transaction gives no MaintenanceUser, only display', () => {
    // Display rests on the notification authorization itself (PM access fix 1), not on an entry point.
    expect(derive([auth('I_QMEL', 'Q1', 'TCD', '*'), auth('I_SWERK', 'Q2', 'SWERK', '1110')], ['*'])).toEqual(['MaintenanceViewer']);
  });

  test('the same authorization data with explicit transactions derives the roles', () => {
    expect(derive(WRITE_DATA, ['ME21N', 'VA01', 'HU02', 'IW21'])).toEqual(['MaintenanceUser', 'PurchasingManager', 'SalesRepresentative', 'WarehouseClerk']);
  });

  test('a partial transaction pattern still counts', () => {
    expect(derive([...WRITE_DATA, auth('S_TCODE', 'T1', 'TCD', 'VA0*')])).toEqual(['SalesRepresentative']);
  });

  test('an explicit transaction next to the wildcard still counts', () => {
    expect(derive(WRITE_DATA, ['*', 'ME21N'])).toEqual(['PurchasingManager']);
  });

  test('an explicit OData service still counts', () => {
    expect(derive(WRITE_DATA, [], ['MM_PUR_PO_MAINT_V2_SRV'])).toEqual(['PurchasingManager']);
  });
});
