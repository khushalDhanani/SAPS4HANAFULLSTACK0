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
      '$XSAPPNAME.SalesRepresentativeNoBilling'
    ]);
    expect(roleTemplate['scope-references']).not.toContain('$XSAPPNAME.SalesRepresentative');

    const roleCollection = xsSecurity['role-collections'].find((role) => role.name === 'SAPS4HANA_SalesRepresentativeNoBilling');
    expect(roleCollection['role-template-references']).toEqual(['$XSAPPNAME.SalesRepresentativeNoBilling']);
  });

  test('MaintenanceUser has PM notification create, PM and AI reads only, and Viewer cannot create notifications', () => {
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
    // Audit F8 (2026-12-08): MaintenanceUser also reads maintenance orders and the AI service, and nothing else.
    // Amended 2026-12-11 (repository owner): MaintenanceUser may also create maintenance orders (pmCreateOrder).
    // Amended 2026-12-15 (repository owner): and process orders, upload and review supplier drawings, and use their searches.
    // DashboardService only returns the figures of modules the caller may read (PM counts for this role).
    expect(otherMaintenanceUserRefs.sort()).toEqual([
      'AIService',
      'AIService.askAI',
      'AIService.chat',
      'DashboardService',
      'saps4hana.pm.MaintenanceOrderService.addComponent',
      'saps4hana.pm.MaintenanceOrderService.addOperation',
      'saps4hana.pm.MaintenanceOrderService.createOrder',
      'saps4hana.pm.MaintenanceOrderService.getDetail',
      'saps4hana.pm.MaintenanceOrderService.getDrawingAuditLog',
      'saps4hana.pm.MaintenanceOrderService.getDrawingContent',
      'saps4hana.pm.MaintenanceOrderService.getMetrics',
      'saps4hana.pm.MaintenanceOrderService.getValueHelps',
      'saps4hana.pm.MaintenanceOrderService.list',
      'saps4hana.pm.MaintenanceOrderService.listDrawings',
      'saps4hana.pm.MaintenanceOrderService.maintainAccountAssignment',
      'saps4hana.pm.MaintenanceOrderService.releaseOrder',
      'saps4hana.pm.MaintenanceOrderService.reviewDrawing',
      'saps4hana.pm.MaintenanceOrderService.scheduleOrder',
      'saps4hana.pm.MaintenanceOrderService.searchCostCenters',
      'saps4hana.pm.MaintenanceOrderService.searchEquipment',
      'saps4hana.pm.MaintenanceOrderService.searchFunctionalLocations',
      'saps4hana.pm.MaintenanceOrderService.searchMaterials',
      'saps4hana.pm.MaintenanceOrderService.searchNotifications',
      'saps4hana.pm.MaintenanceOrderService.searchPlants',
      'saps4hana.pm.MaintenanceOrderService.searchStorageLocations',
      'saps4hana.pm.MaintenanceOrderService.searchWorkCenters',
      'saps4hana.pm.MaintenanceOrderService.tecoOrder',
      'saps4hana.pm.MaintenanceOrderService.uploadDrawing',
    ]);
  });

  test('SecurityAdmin, SecurityAuditor, and BusinessAdmin have separate XSUAA definitions and enforce AuthorizationService boundaries', () => {
    const scopeNames = xsSecurity.scopes.map((s) => s.name);
    expect(scopeNames).toContain('$XSAPPNAME.SecurityAdmin');
    expect(scopeNames).toContain('$XSAPPNAME.SecurityAuditor');
    expect(scopeNames).toContain('$XSAPPNAME.BusinessAdmin');

    const adminTemplate = xsSecurity['role-templates'].find((r) => r.name === 'Admin');
    expect(adminTemplate['scope-references']).not.toContain('$XSAPPNAME.SecurityAdmin');
    expect(adminTemplate['scope-references']).not.toContain('$XSAPPNAME.SecurityAuditor');
    expect(adminTemplate['scope-references']).not.toContain('$XSAPPNAME.BusinessAdmin');

    const secAdminTemplate = xsSecurity['role-templates'].find((r) => r.name === 'SecurityAdmin');
    expect(secAdminTemplate['scope-references']).toEqual(['$XSAPPNAME.SecurityAdmin', '$XSAPPNAME.SecurityAuditor']);
    expect(secAdminTemplate['scope-references']).not.toContain('$XSAPPNAME.Admin');
    expect(secAdminTemplate['scope-references']).not.toContain('$XSAPPNAME.BusinessAdmin');

    const secAuditorTemplate = xsSecurity['role-templates'].find((r) => r.name === 'SecurityAuditor');
    expect(secAuditorTemplate['scope-references']).toEqual(['$XSAPPNAME.SecurityAuditor']);
    expect(secAuditorTemplate['scope-references']).not.toContain('$XSAPPNAME.SecurityAdmin');

    const bizAdminTemplate = xsSecurity['role-templates'].find((r) => r.name === 'BusinessAdmin');
    expect(bizAdminTemplate['scope-references']).toEqual(['$XSAPPNAME.BusinessAdmin']);
    expect(bizAdminTemplate['scope-references']).not.toContain('$XSAPPNAME.SecurityAdmin');
    expect(bizAdminTemplate['scope-references']).not.toContain('$XSAPPNAME.Admin');

    const secAdminCollection = xsSecurity['role-collections'].find((c) => c.name === 'SAPS4HANA_SecurityAdmin');
    expect(secAdminCollection['role-template-references']).toEqual(['$XSAPPNAME.SecurityAdmin']);
    const secAuditorCollection = xsSecurity['role-collections'].find((c) => c.name === 'SAPS4HANA_SecurityAuditor');
    expect(secAuditorCollection['role-template-references']).toEqual(['$XSAPPNAME.SecurityAuditor']);
    const bizAdminCollection = xsSecurity['role-collections'].find((c) => c.name === 'SAPS4HANA_BusinessAdmin');
    expect(bizAdminCollection['role-template-references']).toEqual(['$XSAPPNAME.BusinessAdmin']);

    expect(definitions.AuthorizationService['@requires']).toEqual(['SecurityAdmin', 'SecurityAuditor', 'BusinessAdmin']);
    const delegatedActions = new Set([
      'AuthorizationService.assignUserRole',
      'AuthorizationService.revokeUserRole',
      'AuthorizationService.setRoleScope',
      'AuthorizationService.removeRoleScope',
      'AuthorizationService.setUserScope',
      'AuthorizationService.removeUserScope'
    ]);
    for (const [name, def] of Object.entries(definitions)) {
      if (name.startsWith('AuthorizationService.') && def.kind === 'action') {
        if (delegatedActions.has(name)) {
          expect(def['@requires']).toEqual(['SecurityAdmin', 'BusinessAdmin']);
        } else {
          expect(def['@requires']).toEqual('SecurityAdmin');
        }
      }
    }
  });
});
