'use strict';

/**
 * The UI copy of the write roles (AuthUserHelper.ACTION_ROLES) must equal the CDS @requires of the backend actions
 * it guards, which always enforce (audit findings H1/H3, 2026-12-04). Also: Viewer never writes, each module role
 * writes only in its own module, and every UI action is bound to a button that says why it is blocked.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const cds = require('@sap/cds');

const ROOT = path.resolve(__dirname, '../../..');
const WEBAPP = path.join(ROOT, 'app/fiori-app/webapp');

// UI action -> the backend actions it calls (service.action as in the compiled model).
const BACKEND = {
  mmCreatePurchaseOrder: ['PurchaseOrderService.createPurchaseOrder'],
  sdCreateSalesInquiry: ['SalesInquiryService.createSalesInquiry'],
  sdCreateSalesOrder: ['SalesOrderService.createSalesOrder'],
  sdCreateCustomerReturn: ['CustomerReturnService.createCustomerReturn'],
  sdReleaseInvoice: ['CustomerInvoiceService.releaseInvoiceToAccounting'],
  sdCancelInvoice: ['CustomerInvoiceService.cancelBillingDocument'],
  leCreateDelivery: ['OutboundDeliveryService.createOutboundDelivery', 'OutboundDeliveryService.createDeliveryWithoutRef'],
  leCreateBillingDocument: ['OutboundDeliveryService.createBillingDocument'],
  wmHandlingUnitWrite: ['HandlingUnitService.create', 'HandlingUnitService.pack', 'HandlingUnitService.unpack', 'HandlingUnitService.remove'],
  wmPackingInstructionCreate: ['PackingInstructionService.create'],
  wmLabels: ['QuarantineLabelService.generateLabels', 'QuarantineLabelService.listDocuments', 'MibLabelService.generateMibSticker', 'MibLabelService.listTransferOrders'],
  pmCreateNotification: ['MaintenanceNotificationService.createNotification', 'MaintenanceNotificationService.createPMNotification', 'MaintenanceService.createPMNotification']
};

const MODULE_ROLES = {
  mm: ['PurchasingManager'],
  sd: ['SalesRepresentative', 'SalesManager'],
  le: ['SalesRepresentative', 'SalesManager', 'WarehouseClerk', 'WarehouseManager'],
  wm: ['WarehouseClerk', 'WarehouseManager'],
  pm: ['MaintenanceUser']
};

function loadHelper() {
  let exported;
  const file = path.join(WEBAPP, 'service/AuthUserHelper.js');
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { sap: { ui: { define: (_n, factory) => { exported = factory(); } } } });
  return exported;
}

// Service.action, matched with or without the service's namespace.
function findDefinition(model, name) {
  const full = Object.keys(model.definitions).filter((k) => k === name || k.endsWith(`.${name}`));
  if (full.length !== 1) return {};
  return { def: model.definitions[full[0]], service: model.definitions[full[0].slice(0, full[0].lastIndexOf('.'))] };
}

function rolesOf(model, name) {
  const { def, service } = findDefinition(model, name);
  if (!def) throw new Error(`${name} is not in the CDS model`);
  return [].concat(def['@requires'] || service['@requires'] || []);
}

function viewFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return viewFiles(p);
    return /\.(view|fragment)\.xml$/.test(e.name) ? [p] : [];
  });
}

describe('UI write roles match the CDS @requires', () => {
  const helper = loadHelper();
  let model;
  beforeAll(async () => { model = await cds.load(path.join(ROOT, 'srv')); });

  test('every UI action is mapped to backend actions, and back', () => {
    expect(Object.keys(helper.ACTION_ROLES).sort()).toEqual(Object.keys(BACKEND).sort());
  });

  test.each(Object.keys(BACKEND))('%s: UI roles + Admin equal the CDS @requires of every backend action', (action) => {
    const ui = [...helper.ACTION_ROLES[action], 'Admin'].sort();
    for (const backend of BACKEND[action]) {
      expect({ backend, roles: rolesOf(model, backend).sort() }).toEqual({ backend, roles: ui });
    }
  });

  test('Viewer, SapLogsReader and authenticated-user may not perform any write action', () => {
    for (const [action, roles] of Object.entries(helper.ACTION_ROLES)) {
      for (const role of ['Viewer', 'SapLogsReader', 'authenticated-user', 'any']) {
        expect({ action, role, allowed: roles.includes(role) }).toEqual({ action, role, allowed: false });
      }
    }
  });

  test('each module role writes only in its own module', () => {
    for (const [action, roles] of Object.entries(helper.ACTION_ROLES)) {
      const module = action.slice(0, 2);
      for (const role of roles) {
        expect({ action, role, allowed: MODULE_ROLES[module].includes(role) }).toEqual({ action, role, allowed: true });
      }
    }
  });

  test('every write action of the application services requires a role other than Viewer', () => {
    const offenders = [];
    for (const [name, def] of Object.entries(model.definitions)) {
      if (def.kind !== 'action') continue;
      const serviceName = name.slice(0, name.lastIndexOf('.'));
      const service = model.definitions[serviceName];
      if (!service || service.kind !== 'service' || service['@cds.external'] || /AuthService$/.test(serviceName)) continue;
      const roles = [].concat(def['@requires'] || service['@requires'] || []);
      // Read-style actions (they change nothing in SAP) may be open to Viewer.
      const readOnly = /(^|\.)(askAI|chat|labels|checkATP|readMibStickerData|labelRows)$/.test(name);
      if (!readOnly && (roles.length === 0 || roles.some((r) => ['Viewer', 'authenticated-user', 'any'].includes(r)))) offenders.push(`${name}: ${roles}`);
    }
    expect(offenders).toEqual([]);
  });

  test('can() refuses an unknown action and a missing user (fail closed), and Admin may do everything', () => {
    expect(helper.can({ scopes: ['Admin'] }, 'notAnAction')).toBe(false);
    expect(helper.can(null, 'mmCreatePurchaseOrder')).toBe(false);
    for (const action of Object.keys(helper.ACTION_ROLES)) expect(helper.can({ scopes: ['$XSAPPNAME.Admin'] }, action)).toBe(true);
    expect(Object.values(helper.permissions({ scopes: ['Viewer'] })).every((v) => v === false)).toBe(true);
  });

  test('the views bind every UI action, each with its i18n message', () => {
    const xml = viewFiles(path.join(WEBAPP, 'modules')).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
    const i18n = fs.readFileSync(path.join(WEBAPP, 'i18n/i18n.properties'), 'utf8');
    for (const action of Object.keys(helper.ACTION_ROLES)) {
      if (action === 'pmCreateNotification') continue; // PM views use their own canCreate model, fed by the same helper
      expect({ action, bound: xml.includes(`\${auth>/perm/${action}} === true`) }).toEqual({ action, bound: true });
      expect({ action, message: new RegExp(`^noPerm_${action}=.+`, 'm').test(i18n) }).toEqual({ action, message: true });
    }
  });
});
