'use strict';

const path = require('path');
const cds = require('@sap/cds');
const { roles: ROLE_REGISTRY } = require('../../../srv/auth/permissions.json');

const ROOT = path.join(__dirname, '..', '..', '..');
const PSEUDO_ROLES = new Set(['any', 'authenticated-user', 'identified-user', 'system-user', 'internal-user']);

describe('Unit: CDS roles match the role registry (srv/auth/permissions.json)', () => {
  let definitions;

  beforeAll(async () => {
    ({ definitions } = await cds.load(path.join(ROOT, 'srv')));
  });

  test('every @requires role is a role that can be granted', () => {
    const granted = new Set(Object.keys(ROLE_REGISTRY));
    const undefinedRoles = [];
    const check = (name, def) => {
      for (const role of [].concat(def['@requires'] || [])) {
        if (!PSEUDO_ROLES.has(role) && !granted.has(role)) undefinedRoles.push(`${name}: ${role}`);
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

  test('SalesRepresentativeNoBilling does not imply SalesRepresentative', () => {
    expect(ROLE_REGISTRY.SalesRepresentativeNoBilling.implies).toEqual([]);
  });

  test('MaintenanceUser has PM notification create, PM reads only, and Viewer cannot create notifications', () => {
    const createRoles = definitions['saps4hana.pm.MaintenanceNotificationService.createNotification']['@requires'];
    expect(createRoles).toContain('MaintenanceUser');
    expect(createRoles).not.toContain('Viewer');

    for (const fnName of ['getNotificationDetail', 'getValueHelps', 'searchPlants', 'searchEquipment', 'searchFunctionalLocations', 'searchUsers', 'list']) {
      expect(definitions[`saps4hana.pm.MaintenanceNotificationService.${fnName}`]['@requires']).toContain('MaintenanceUser');
    }

    const otherMaintenanceUserRefs = [];
    const checkOther = (name, def) => {
      if (name.startsWith('saps4hana.pm.MaintenanceNotificationService')) return;
      if ([].concat(def['@requires'] || []).includes('MaintenanceUser')) otherMaintenanceUserRefs.push(name);
    };
    for (const [name, def] of Object.entries(definitions)) {
      checkOther(name, def);
      for (const [action, actionDef] of Object.entries(def.actions || {})) checkOther(`${name}/${action}`, actionDef);
    }
    // Audit F8 (2026-12-08): MaintenanceUser also reads maintenance orders, and nothing else.
    // Amended 2026-12-11 (repository owner): MaintenanceUser may also create maintenance orders (pmCreateOrder).
    // Amended 2026-12-15 (repository owner): and process orders, upload and review supplier drawings, and use their searches.
    // DashboardService only returns the figures of modules the caller may read (PM counts for this role).
    expect(otherMaintenanceUserRefs.sort()).toEqual([
      'DashboardService',
      'saps4hana.pm.MaintenanceOrderService.addComponent',
      'saps4hana.pm.MaintenanceOrderService.addOperation',
      'saps4hana.pm.MaintenanceOrderService.createOrder',
      'saps4hana.pm.MaintenanceOrderService.getComponentDefaults',
      'saps4hana.pm.MaintenanceOrderService.getDetail',
      'saps4hana.pm.MaintenanceOrderService.getDrawingAuditLog',
      'saps4hana.pm.MaintenanceOrderService.getDrawingContent',
      'saps4hana.pm.MaintenanceOrderService.getGatePass',
      'saps4hana.pm.MaintenanceOrderService.getMaterialDefaults',
      'saps4hana.pm.MaintenanceOrderService.getMetrics',
      'saps4hana.pm.MaintenanceOrderService.getOperationDefaults',
      'saps4hana.pm.MaintenanceOrderService.getSapDrawingContent',
      'saps4hana.pm.MaintenanceOrderService.getValueHelps',
      'saps4hana.pm.MaintenanceOrderService.list',
      'saps4hana.pm.MaintenanceOrderService.listDrawings',
      'saps4hana.pm.MaintenanceOrderService.listSapDrawings',
      'saps4hana.pm.MaintenanceOrderService.maintainAccountAssignment',
      'saps4hana.pm.MaintenanceOrderService.releaseOrder',
      'saps4hana.pm.MaintenanceOrderService.requestGatePass',
      'saps4hana.pm.MaintenanceOrderService.reviewDrawing',
      'saps4hana.pm.MaintenanceOrderService.scheduleOrder',
      'saps4hana.pm.MaintenanceOrderService.searchCostCenters',
      'saps4hana.pm.MaintenanceOrderService.searchEquipment',
      'saps4hana.pm.MaintenanceOrderService.searchFunctionalLocations',
      'saps4hana.pm.MaintenanceOrderService.searchMaterials',
      'saps4hana.pm.MaintenanceOrderService.searchNotifications',
      'saps4hana.pm.MaintenanceOrderService.searchPlants',
      'saps4hana.pm.MaintenanceOrderService.searchPurchasing',
      'saps4hana.pm.MaintenanceOrderService.searchStorageLocations',
      'saps4hana.pm.MaintenanceOrderService.searchUsers',
      'saps4hana.pm.MaintenanceOrderService.searchWorkCenters',
      'saps4hana.pm.MaintenanceOrderService.tecoOrder',
      'saps4hana.pm.MaintenanceOrderService.uploadDrawing',
    ]);
  });

  test('SecurityAdmin, SecurityAuditor and BusinessAdmin are separate roles and enforce AuthorizationService boundaries', () => {
    for (const role of ['SecurityAdmin', 'SecurityAuditor', 'BusinessAdmin']) expect(ROLE_REGISTRY[role].implies).toEqual([]);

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
