'use strict';

/**
 * PM roles derived from one SAP PFCG role (AGR_1251 instances + menu transactions):
 * MaintenanceUser = notification create; MaintenanceViewer = display only (PM access fix 1, 2026-12-08).
 * Display transactions IW23/IW29/IW33/IW39 per TSTCT texts read from SAP (READ-ONLY, 2026-12-08).
 */

const { deriveCapabilitiesForSapRole } = require('../../../../srv/authorization/sapCapabilityMatrix');

const auth = (object, authKey, field, low, high = '') => ({ object, auth: authKey, field, low, high });
const derive = (entries, tcodes = []) => {
  const warnings = [];
  const grants = deriveCapabilitiesForSapRole({ agrName: 'Z_PM_TEST', entries, tcodes, warnings });
  return { roles: grants.map((g) => g.roleCode), grants, warnings };
};

describe('PM capability derivation: MaintenanceUser vs MaintenanceViewer', () => {
  test('I_QMEL display (IW23) with a maintenance plant gives MaintenanceViewer bounded to that plant and type', () => {
    const { grants } = derive([
      auth('I_QMEL', 'A1', 'TCD', 'IW23'), auth('I_QMEL', 'A1', 'QMART', 'M1'),
      auth('I_SWERK', 'B1', 'SWERK', '1120')
    ]);
    expect(grants).toEqual([expect.objectContaining({
      roleCode: 'MaintenanceViewer',
      dimensions: { MAINT_PLANT: ['1120'], PM_NOTIF_TYPE: ['M1'] }
    })]);
  });

  test('I_QMEL display list (IW29) also gives MaintenanceViewer', () => {
    expect(derive([
      auth('I_QMEL', 'A1', 'TCD', 'IW29'), auth('I_QMEL', 'A1', 'QMART', 'M2'),
      auth('I_SWERK', 'B1', 'SWERK', '1120')
    ]).roles).toEqual(['MaintenanceViewer']);
  });

  test.each(['IW23', 'IW29', 'IW33', 'IW39'])('display transaction %s with a PM org object gives MaintenanceViewer', (tcode) => {
    expect(derive([auth('S_TCODE', 'C1', 'TCD', tcode), auth('I_IWERK', 'B1', 'IWERK', '1120')]).roles)
      .toEqual(['MaintenanceViewer']);
  });

  test('create authorization gives MaintenanceUser only, never MaintenanceViewer as well', () => {
    expect(derive([
      auth('I_QMEL', 'A1', 'TCD', 'IW21'), auth('I_QMEL', 'A1', 'TCD', 'IW23'), auth('I_QMEL', 'A1', 'QMART', 'M1'),
      auth('I_SWERK', 'B1', 'SWERK', '1120')
    ]).roles).toEqual(['MaintenanceUser']);
  });

  test('a PM org object without any PM display or create transaction gives no PM role (e.g. I_IWERK in PS/MM roles)', () => {
    expect(derive([auth('I_IWERK', 'B1', 'IWERK', '1120')]).roles).toEqual([]);
  });

  test('a display transaction without any PM authorization object gives no PM role', () => {
    expect(derive([auth('S_TCODE', 'C1', 'TCD', 'IW39')]).roles).toEqual([]);
  });

  test('service-notification display (IW53/IW59) is not PM display', () => {
    expect(derive([
      auth('S_TCODE', 'C1', 'TCD', 'IW53'), auth('S_TCODE', 'C1', 'TCD', 'IW59'), auth('I_IWERK', 'B1', 'IWERK', '1120')
    ]).roles).toEqual([]);
  });

  test('fails closed: display authorization whose org scope cannot be resolved grants nothing', () => {
    const { roles, warnings } = derive([auth('I_QMEL', 'A1', 'TCD', 'IW23')]);
    expect(roles).toEqual([]);
    expect(warnings).toEqual(['SCOPE_UNRESOLVED:Z_PM_TEST->MaintenanceViewer']);
  });
});
