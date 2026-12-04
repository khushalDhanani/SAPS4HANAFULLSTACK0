'use strict';

const path = require('path');
const cds = require('@sap/cds');
const xsSecurity = require('../../../xs-security.json');

const ROOT = path.join(__dirname, '..', '..', '..');
const PSEUDO_ROLES = new Set(['any', 'authenticated-user', 'identified-user', 'system-user', 'internal-user']);

describe('Unit: CDS roles match xs-security.json', () => {
  let definitions;

  beforeAll(async () => {
    ({ definitions } = await cds.load(path.join(ROOT, 'srv')));
  });

  test('every @requires role is a scope that can be granted', () => {
    const scopes = new Set(xsSecurity.scopes.map((s) => s.name.replace('$XSAPPNAME.', '')));
    const undefinedRoles = [];
    const check = (name, def) => {
      for (const role of [].concat(def['@requires'] || [])) {
        if (!PSEUDO_ROLES.has(role) && !scopes.has(role)) undefinedRoles.push(`${name}: ${role}`);
      }
    };
    for (const [name, def] of Object.entries(definitions)) {
      check(name, def);
      for (const [action, actionDef] of Object.entries(def.actions || {})) check(`${name}/${action}`, actionDef);
    }
    expect(undefinedRoles).toEqual([]);
  });

  test('cancelBillingDocument stays limited to SalesManager and Admin', () => {
    expect(definitions['CustomerInvoiceService.cancelBillingDocument']['@requires']).toEqual(['SalesManager', 'Admin']);
  });

  test('SalesRepresentativeNoBilling has its own scope and no SalesRepresentative scope', () => {
    const roleTemplate = xsSecurity['role-templates'].find((role) => role.name === 'SalesRepresentativeNoBilling');
    expect(roleTemplate['scope-references']).toEqual([
      '$XSAPPNAME.Viewer',
      '$XSAPPNAME.SalesRepresentativeNoBilling'
    ]);
    expect(roleTemplate['scope-references']).not.toContain('$XSAPPNAME.SalesRepresentative');

    const roleCollection = xsSecurity['role-collections'].find((role) => role.name === 'SAPS4HANA_SalesRepresentativeNoBilling');
    expect(roleCollection['role-template-references']).toEqual(['$XSAPPNAME.SalesRepresentativeNoBilling']);
  });

  test('MaintenanceUser has PM notification create and reads only, and Viewer cannot create notifications', () => {
    const createRoles = definitions['saps4hana.pm.MaintenanceNotificationService.createNotification']['@requires'];
    expect(createRoles).toContain('MaintenanceUser');
    expect(createRoles).not.toContain('Viewer');

    const createPmRoles = definitions['saps4hana.pm.MaintenanceNotificationService.createPMNotification']['@requires'];
    expect(createPmRoles).toContain('MaintenanceUser');
    expect(createPmRoles).not.toContain('Viewer');

    const aliasRoles = definitions['saps4hana.pm.MaintenanceService.createPMNotification']['@requires'];
    expect(aliasRoles).toContain('MaintenanceUser');
    expect(aliasRoles).not.toContain('Viewer');

    for (const fnName of ['getNotificationDetail', 'getValueHelps', 'searchPlants', 'searchEquipment', 'searchFunctionalLocations', 'searchUsers', 'list']) {
      expect(definitions[`saps4hana.pm.MaintenanceNotificationService.${fnName}`]['@requires']).toContain('MaintenanceUser');
    }

    const otherMaintenanceUserRefs = [];
    const checkOther = (name, def) => {
      if (name.startsWith('saps4hana.pm.MaintenanceNotificationService') || name.startsWith('saps4hana.pm.MaintenanceService')) return;
      if ([].concat(def['@requires'] || []).includes('MaintenanceUser')) otherMaintenanceUserRefs.push(name);
    };
    for (const [name, def] of Object.entries(definitions)) {
      checkOther(name, def);
      for (const [action, actionDef] of Object.entries(def.actions || {})) checkOther(`${name}/${action}`, actionDef);
    }
    expect(otherMaintenanceUserRefs).toEqual([]);
  });
});
