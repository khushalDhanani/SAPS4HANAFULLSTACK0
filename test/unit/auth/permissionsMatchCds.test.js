'use strict';

/**
 * srv/auth/permissions.json is the one permission source for UI and backend (audit step 4, 2026-12-04; before that
 * findings H1/H3: the UI copy of the write roles had to equal the CDS @requires). This test keeps every CDS
 * @requires of the application services equal to the file:
 *   - every write action: the roles of its UI action + Admin;
 *   - every other entity, function and action (reads): the service's read roles;
 *   - every application service is in the file, and every backend action named in the file exists.
 * Also: Viewer never writes, each module role writes only in its own module, the UI holds no role list of its own
 * (it receives the file through AuthService.getPermissions()), and every UI action is bound to a button that says
 * why it is blocked.
 */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const crypto = require('crypto');
const cds = require('@sap/cds');
const { loadPermissions, DEFAULT_PATH } = require('../../../srv/auth/permissions');

const ROOT = path.resolve(__dirname, '../../..');
const WEBAPP = path.join(ROOT, 'app/fiori-app/webapp');
const PERMISSIONS = loadPermissions(DEFAULT_PATH);

const SECURITY_BASELINE_DIGESTS = {
  // Refreshed 2027-01-02 (D4/D5/D6 + EGM R1 design-1-1/design-1-5):
  // - srv/auth/permissions.json: 9fae1bf22cb5946b8026c30304355764ce59bc87d51bc077b7010466805af2aa -> 47a8c7fafdf87b4449d1ac56cb865288c5eea08a162164596d40cddd43b47e79 (ordersDueForDelivery section sd -> le)
  // - srv/auth/permissions.js:   a26c614c880d0939cea1ff432135ab0f336ca400ecb8dcc4f2dadaaf0b7240e8 -> 1526fc5b1a133e64bf556f38815429e13bdd9ff3fcaf844583b35c026cf08d22 -> 3eb4fc62878ffabd743c7b220660c2bff9c28e32fe0f2675d17042623c3f8fd7 (open flag on getRouteAccess + 250ms throttle on AuthorizationPolicy version check)
  'srv/auth/permissions.json': '47a8c7fafdf87b4449d1ac56cb865288c5eea08a162164596d40cddd43b47e79',
  'srv/auth/permissions.js': '3eb4fc62878ffabd743c7b220660c2bff9c28e32fe0f2675d17042623c3f8fd7',
  'config/role-map.json': '394163771265a2505d055212d6540a4ee4a01926b1d213702d4993e0c276ea7b',
  'config/role-scope.json': 'aad9d5714d71b20dc24b358c4156342fcc9f4ab570461e4899d6255da2e2ad8d',
  'srv/auth/appUsers.js': '743de7194382f4434720cc228e01a6360bb4da41e6c6783b02b557929efb9060',
  'srv/auth/sapRoleMapper.js': '477f20d4d6cd64afe9fa6f07d1b69e98c8e87ec36ca9e9100065bd4506cfb059',
  'srv/auth/scope.js': '1ff4c9c4fc99ddf680e232abe23c5d560e1dd673ab3ce83148bb1147c6ed5e83',
  'srv/auth/roleScope.js': '774f8fa778d849799410aa6622d2d0e67a34d6f68c75cba6858c16bed1ba91ef'
};

const SERVICE_REQUIRES_BASELINE = {
  AuthorizationService: ['BusinessAdmin', 'SecurityAdmin', 'SecurityAuditor'],
  AuthService: ['any'],
  CustomerInvoiceService: ['authenticated-user'],
  DashboardService: ['Admin', 'MaintenanceUser', 'MaintenanceViewer', 'PurchasingManager', 'SalesManager', 'SalesRepresentative', 'SalesRepresentativeNoBilling', 'Viewer', 'WarehouseClerk', 'WarehouseManager'],
  CustomerReturnService: ['authenticated-user'],
  PurchaseOrderService: ['authenticated-user'],
  SalesInquiryService: ['authenticated-user'],
  SalesOrderService: ['authenticated-user'],
  SapLogsService: ['SapLogsReader'],
  'saps4hana.le.OutboundDeliveryService': ['authenticated-user'],
  'saps4hana.pm.MaintenanceNotificationService': ['authenticated-user'],
  'saps4hana.pm.MaintenanceOrderService': ['authenticated-user'],
  'saps4hana.wm.HandlingUnitService': ['authenticated-user'],
  'saps4hana.wm.MibLabelService': ['Admin', 'WarehouseClerk', 'WarehouseManager'],
  'saps4hana.wm.PackingInstructionService': ['authenticated-user'],
  'saps4hana.wm.QuarantineLabelService': ['authenticated-user'],
  UserManagementService: ['Admin']
};

const MODULE_ROLES = {
  mm: ['PurchasingManager'],
  sd: ['SalesRepresentative', 'SalesRepresentativeNoBilling', 'SalesManager'],
  le: ['SalesRepresentative', 'SalesRepresentativeNoBilling', 'SalesManager', 'WarehouseClerk', 'WarehouseManager'],
  wm: ['WarehouseClerk', 'WarehouseManager'],
  pm: ['MaintenanceUser', 'MaintenanceApprover']
};

function loadHelper() {
  let exported;
  const file = path.join(WEBAPP, 'service/AuthUserHelper.js');
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { sap: { ui: { define: (_n, factory) => { exported = factory(); } } } });
  return exported;
}

const shortName = (qualified) => qualified.slice(qualified.lastIndexOf('.') + 1);

/** The application services of the compiled model (not the imported SAP models, not AuthService). */
function appServices(model) {
  return Object.entries(model.definitions)
    .filter(([, def]) => def.kind === 'service' && !def['@cds.external'])
    .map(([name]) => name)
    .filter((name) => !/(^|\.)AuthService$/.test(name));
}

function serviceRequires(model) {
  return Object.fromEntries(Object.entries(model.definitions)
    .filter(([, def]) => def.kind === 'service' && def['@requires'])
    .map(([name, def]) => [name, [].concat(def['@requires']).sort()])
    .sort(([a], [b]) => a.localeCompare(b)));
}

/** Every entity, function and action of a service with the roles that apply to it. */
function membersOf(model, serviceName) {
  const service = model.definitions[serviceName];
  return Object.entries(model.definitions)
    .filter(([name, def]) => name.startsWith(`${serviceName}.`) && !name.slice(serviceName.length + 1).includes('.') &&
      ['entity', 'function', 'action'].includes(def.kind))
    .map(([name, def]) => ({ name: `${shortName(serviceName)}.${name.slice(serviceName.length + 1)}`, kind: def.kind,
      roles: [].concat(def['@requires'] || service['@requires'] || []).sort() }));
}

describe('srv/auth/permissions.json matches the CDS @requires of every application service', () => {
  const writes = new Map(); // 'Service.action' -> UI action
  for (const [action, entry] of Object.entries(PERMISSIONS.actions)) for (const b of entry.backend) writes.set(b, action);
  let model;
  let services;
  beforeAll(async () => {
    model = await cds.load(path.join(ROOT, 'srv'));
    services = appServices(model);
  });

  test('every application service is in the file, and every service in the file exists', () => {
    const inModel = services.map(shortName).sort();
    expect(inModel).toEqual(Object.keys(PERMISSIONS.services).sort());
  });

  test('every backend action named in the file exists in the model', () => {
    const all = new Set(services.flatMap((s) => membersOf(model, s).map((m) => m.name)));
    expect([...writes.keys()].filter((b) => !all.has(b))).toEqual([]);
  });

  test('every entity, function and action has the roles the file gives it', () => {
    const mismatches = [];
    for (const serviceName of services) {
      const svcCfg = PERMISSIONS.services[shortName(serviceName)];
      const expectedRead = [...svcCfg.read].sort();
      const expectedWrite = Array.isArray(svcCfg.write) ? [...svcCfg.write].sort() : null;
      const delegated = svcCfg.delegatedWrite && Array.isArray(svcCfg.delegatedWrite.actions)
        ? { actions: new Set(svcCfg.delegatedWrite.actions), roles: [...svcCfg.delegatedWrite.roles].sort() }
        : null;
      for (const m of membersOf(model, serviceName)) {
        const action = writes.get(m.name);
        const memberName = m.name.slice(m.name.indexOf('.') + 1);
        const isDelegated = m.kind === 'action' && delegated && delegated.actions.has(memberName);
        const expected = action
          ? [...PERMISSIONS.actions[action].roles, 'Admin'].sort()
          : (isDelegated ? delegated.roles : (m.kind === 'action' && expectedWrite ? expectedWrite : expectedRead));
        if (JSON.stringify(m.roles) !== JSON.stringify(expected)) {
          mismatches.push(`${m.name} (${action ? `write ${action}` : 'read'}): CDS [${m.roles}] vs file [${expected}]`);
        }
      }
    }
    expect(mismatches).toEqual([]);
  });

  test('all service-level @requires declarations match the frozen security baseline', () => {
    expect(serviceRequires(model)).toEqual(SERVICE_REQUIRES_BASELINE);
  });

  test('the security configuration and auth implementation files match the frozen baseline', () => {
    const changed = Object.entries(SECURITY_BASELINE_DIGESTS)
      .filter(([file, expected]) => {
        const content = fs.readFileSync(path.join(ROOT, file), 'utf8').replace(/\r\n/g, '\n');
        const actual = crypto.createHash('sha256').update(content).digest('hex');
        return actual !== expected;
      })
      .map(([file]) => file);
    expect(changed).toEqual([]);
  });

  test('MaintenanceUser reads maintenance orders, notifications and the dashboard, and no other business module (audit F8, 2026-12-08)', () => {
    const readable = Object.entries(PERMISSIONS.services)
      .filter(([, entry]) => (entry.read || []).includes('MaintenanceUser'))
      .map(([service]) => service)
      .sort();
    expect(readable).toEqual(['DashboardService', 'MaintenanceNotificationService', 'MaintenanceOrderService']);
  });

  test('MaintenanceViewer reads maintenance orders, notifications and the dashboard, and holds no action (PM access fix 1, 2026-12-08)', () => {
    const readable = Object.entries(PERMISSIONS.services)
      .filter(([, entry]) => (entry.read || []).includes('MaintenanceViewer'))
      .map(([service]) => service)
      .sort();
    expect(readable).toEqual(['DashboardService', 'MaintenanceNotificationService', 'MaintenanceOrderService']);
    const actions = Object.entries(PERMISSIONS.actions)
      .filter(([, entry]) => (entry.roles || []).includes('MaintenanceViewer'))
      .map(([action]) => action);
    expect(actions).toEqual([]);
  });

  test('SalesRepresentativeNoBilling keeps sales actions but is excluded from billing creation', () => {
    expect(PERMISSIONS.actions.sdCreateSalesInquiry.roles).toContain('SalesRepresentativeNoBilling');
    expect(PERMISSIONS.actions.leCreateDelivery.roles).toContain('SalesRepresentativeNoBilling');
    expect(PERMISSIONS.actions.sdCreateBillingDocument).toMatchObject({ module: 'sd', backend: ['OutboundDeliveryService.createBillingDocument'] });
    expect(PERMISSIONS.actions.sdCreateBillingDocument.roles).not.toContain('SalesRepresentativeNoBilling');
    expect(PERMISSIONS.actions.sdCreateBillingDocument.roles).toEqual(['SalesRepresentative', 'SalesManager']);
    expect(PERMISSIONS.actions.leCreateBillingDocument).toEqual(PERMISSIONS.actions.sdCreateBillingDocument);
    expect(PERMISSIONS.actions.leCreateBillingDocument.module).toBe('sd');
  });

  test('billing right seed keeps the same roles, uses the SD right, and retains the legacy database right mapping', () => {
    const seedDir = path.join(ROOT, 'srv/authorization/seed');
    const roleRights = fs.readFileSync(path.join(seedDir, 'saps4hana.authorization-RoleRight.csv'), 'utf8')
      .trim().split(/\r?\n/).slice(1).map((row) => row.split(','));
    const canonicalRoles = roleRights.filter(([, right]) => right === 'sdCreateBillingDocument').map(([role]) => role).sort();
    expect(canonicalRoles).toEqual(['Admin', 'SalesManager', 'SalesRepresentative']);
    expect(roleRights.some(([, right]) => right === 'leCreateBillingDocument')).toBe(false);

    const rights = fs.readFileSync(path.join(seedDir, 'saps4hana.authorization-Right.csv'), 'utf8');
    const links = fs.readFileSync(path.join(seedDir, 'saps4hana.authorization-RightResource.csv'), 'utf8');
    expect(rights).toMatch(/^leCreateBillingDocument,execute,sd,Legacy alias for sdCreateBillingDocument$/m);
    expect(links).toMatch(/^leCreateBillingDocument,OutboundDeliveryService\.createBillingDocument$/m);
    expect(links).toMatch(/^sdCreateBillingDocument,OutboundDeliveryService\.createBillingDocument$/m);
  });

  test('Viewer, SapLogsReader and authenticated-user may not perform any write action', () => {
    for (const [action, entry] of Object.entries(PERMISSIONS.actions)) {
      for (const role of ['Viewer', 'SapLogsReader', 'authenticated-user', 'any']) {
        expect({ action, role, allowed: entry.roles.includes(role) }).toEqual({ action, role, allowed: false });
      }
    }
  });

  test('each module role writes only in its own module', () => {
    for (const [action, entry] of Object.entries(PERMISSIONS.actions)) {
      const actionModule = action === 'leCreateBillingDocument' ? 'sd' : action.slice(0, 2);
      expect(actionModule).toBe(entry.module);
      for (const role of entry.roles) {
        expect({ action, role, allowed: MODULE_ROLES[entry.module].includes(role) }).toEqual({ action, role, allowed: true });
      }
    }
  });

  test('every action open to Viewer is a read-style action that changes nothing in SAP', () => {
    const offenders = [];
    for (const serviceName of services) {
      const svcCfg = PERMISSIONS.services[shortName(serviceName)];
      // Admin governance services (user management, authorization) are not opened to any module role.
      if (JSON.stringify(svcCfg.read) === '["Admin"]') continue;
      if (svcCfg.module === 'admin' && !svcCfg.read.includes('Viewer') && Array.isArray(svcCfg.write)) continue;
      for (const m of membersOf(model, serviceName)) {
        if (m.kind !== 'action' || writes.has(m.name)) continue;
        const readOnly = /\.(labels|readMibStickerData|labelRows|listDocuments|listTransferOrders)$/.test(m.name);
        if (!readOnly) offenders.push(`${m.name}: an action that is not in "actions" of srv/auth/permissions.json`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe('srv/auth/permissions.json "routes" covers every UI5 route (audit step 5)', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(WEBAPP, 'manifest.json'), 'utf8'));
  const routeNames = manifest['sap.ui5'].routing.routes.map((r) => r.name);

  test('every manifest route is in the file, and every route in the file exists', () => {
    expect(Object.keys(PERMISSIONS.routes).sort()).toEqual([...routeNames].sort());
  });

  test('only login, the empty hash and the dashboard are open to any signed-in user', () => {
    expect(Object.keys(PERMISSIONS.routes).filter((r) => PERMISSIONS.routes[r].open).sort()).toEqual(['dashboard', 'default', 'login']);
  });

  test('every side navigation section of a page exists in the shell', () => {
    const appView = fs.readFileSync(path.join(WEBAPP, 'view/App.view.xml'), 'utf8');
    for (const r of Object.values(PERMISSIONS.routes).filter((e) => !e.open)) {
      expect({ section: r.section, inNav: appView.includes(`visible="{auth>/section/${r.section}}"`) }).toEqual({ section: r.section, inNav: true });
    }
  });

  test('every dashboard tile or button that opens a page has visible= bound to that page permission', () => {
    const controller = fs.readFileSync(path.join(ROOT, 'app/fiori-app/webapp/controller/Dashboard.controller.js'), 'utf8');
    const handlerRoute = {};
    for (const m of controller.matchAll(/(onNavigateTo\w+): function \(\) \{ this\.getOwnerComponent\(\)\.getRouter\(\)\.navTo\("(\w+)"\)/g)) handlerRoute[m[1]] = m[2];
    const view = fs.readFileSync(path.join(ROOT, 'app/fiori-app/webapp/view/Dashboard.view.xml'), 'utf8');
    const unbound = [];
    let checked = 0;
    for (const m of view.matchAll(/<(?:GenericTile|Button)\b[^<]*?press="\.(onNavigateTo\w+)"[^<]*/g)) {
      const route = handlerRoute[m[1]];
      if (!route) continue;
      checked++;
      const hasVisible = new RegExp(`visible="\\{(?:=[^"}]*)?(?:\\$\\{)?auth>/route/${route}\\b`).test(m[0]);
      if (!hasVisible && !m[0].includes('visible="false"')) unbound.push(`${m[1]} -> ${route}`);
    }
    expect(checked).toBeGreaterThan(15);
    expect(unbound).toEqual([]);
  });
});

describe('the UI takes the write roles from the backend', () => {
  const helper = loadHelper();

  test('the UI holds no role list of its own: nothing is allowed before the list is loaded (fail closed)', () => {
    expect(helper.ACTION_ROLES).toEqual({});
    expect(helper.can({ scopes: ['Admin'] }, 'mmCreatePurchaseOrder')).toBe(false);
  });

  test('getPermissions() returns the actions of the file, and the UI applies them', async () => {
    const AuthServiceHandler = require('../../../srv/auth-service');
    const handler = new AuthServiceHandler();
    const registered = {};
    handler.on = (event, fn) => { registered[event] = fn; };
    jest.spyOn(cds.ApplicationService.prototype, 'init').mockResolvedValue();
    await handler.init();
    const entries = await registered.getPermissions({});
    expect(Object.fromEntries(entries.map((e) => [e.action, e.roles])))
      .toEqual(Object.fromEntries(Object.entries(PERMISSIONS.actions).map(([a, e]) => [a, e.roles])));

    helper.setActionRoles(entries);
    expect(helper.can({ scopes: ['$XSAPPNAME.PurchasingManager'] }, 'mmCreatePurchaseOrder')).toBe(true);
    expect(helper.can({ scopes: ['$XSAPPNAME.Viewer'] }, 'mmCreatePurchaseOrder')).toBe(false);
    expect(helper.can({ scopes: ['Admin'] }, 'notAnAction')).toBe(false);
    for (const action of Object.keys(PERMISSIONS.actions)) expect(helper.can({ scopes: ['$XSAPPNAME.Admin'] }, action)).toBe(true);
    expect(Object.values(helper.permissions({ scopes: ['Viewer'] })).every((v) => v === false)).toBe(true);

    // Page permissions (audit step 5): the UI opens a page only for the roles getRouteAccess() gives it.
    expect(helper.canOpenRoute({ scopes: ['Admin'] }, 'purchaseOrders')).toBe(false); // not loaded yet: fail closed
    const routes = await registered.getRouteAccess({});
    helper.setRouteAccess(routes);
    const viewer = { scopes: ['$XSAPPNAME.Viewer'] };
    const logsOnly = { scopes: ['SapLogsReader'] };
    expect(helper.canOpenRoute(viewer, 'purchaseOrders')).toBe(true);
    expect(helper.canOpenRoute(viewer, 'createPurchaseOrder')).toBe(false);
    expect(helper.canOpenRoute(viewer, 'wmQuarantineLabels')).toBe(false);
    expect(helper.canOpenRoute({ scopes: ['WarehouseClerk'] }, 'wmQuarantineLabels')).toBe(true);
    expect(helper.canOpenRoute(viewer, 'notARoute')).toBe(false);
    expect(helper.canOpenRoute(logsOnly, 'dashboard')).toBe(true);
    expect(helper.canOpenRoute(null, 'dashboard')).toBe(false);
    expect(helper.sections(logsOnly)).toEqual({ mm: false, sd: false, le: false, ewm: false, pm: false, admin: false, 'user-master': false, 'sap-logs': true });
    expect(helper.sections(viewer)).toEqual({ mm: true, sd: true, le: true, ewm: true, pm: true, admin: false, 'user-master': false, 'sap-logs': false });
    expect(helper.sections({ scopes: ['MaintenanceUser'] })).toEqual({ mm: false, sd: false, le: false, ewm: false, pm: true, admin: false, 'user-master': false, 'sap-logs': false });
    expect(helper.sections({ scopes: ['WarehouseClerk'] })).toEqual({ mm: false, sd: false, le: true, ewm: true, pm: false, admin: false, 'user-master': false, 'sap-logs': false });
    expect(helper.sections({ scopes: ['Admin'] }).admin).toBe(false);
    expect(helper.sections({ scopes: ['Admin'] })['user-master']).toBe(true);
    expect(helper.sections({ scopes: ['Admin'] })['sap-logs']).toBe(true);
    expect(helper.sections({ scopes: ['SecurityAdmin'] })).toEqual({ mm: false, sd: false, le: false, ewm: false, pm: false, admin: true, 'user-master': false, 'sap-logs': false });
    expect(helper.sections({ scopes: ['SecurityAuditor'] })).toEqual({ mm: false, sd: false, le: false, ewm: false, pm: false, admin: true, 'user-master': false, 'sap-logs': false });
    expect(helper.sections({ scopes: ['BusinessAdmin'] })).toEqual({ mm: false, sd: false, le: false, ewm: false, pm: false, admin: true, 'user-master': false, 'sap-logs': false });
    expect(helper.canOpenRoute({ scopes: ['Admin'] }, 'roleRights')).toBe(false);
    expect(helper.canOpenRoute({ scopes: ['SecurityAdmin'] }, 'roleRights')).toBe(true);
    expect(helper.canOpenRoute({ scopes: ['SecurityAuditor'] }, 'roleRights')).toBe(true);
    expect(helper.canOpenRoute({ scopes: ['BusinessAdmin'] }, 'roleRights')).toBe(true);
    expect(helper.canOpenRoute({ scopes: ['SecurityAdmin'] }, 'purchaseOrders')).toBe(false);
    expect(helper.canOpenRoute({ scopes: ['BusinessAdmin'] }, 'purchaseOrders')).toBe(false);
    for (const r of routes.filter((entry) => entry.route !== 'roleRights')) {
      expect(helper.canOpenRoute({ scopes: ['Admin'] }, r.route)).toBe(true);
    }
    jest.restoreAllMocks();
  });

  test('the views bind every UI action, each with its i18n message', () => {
    const viewFiles = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) return viewFiles(p);
      return /\.(view|fragment)\.xml$/.test(e.name) ? [p] : [];
    });
    const xml = viewFiles(path.join(WEBAPP, 'modules')).map((f) => fs.readFileSync(f, 'utf8')).join('\n');
    const i18n = fs.readFileSync(path.join(WEBAPP, 'i18n/i18n.properties'), 'utf8');
    for (const action of Object.keys(PERMISSIONS.actions)) {
      if (action === 'pmCreateNotification') continue; // PM views use their own canCreate model, fed by the same helper
      if (action === 'leCreateBillingDocument') continue; // Compatibility alias; the SD action owns the single UI control.
      expect({ action, bound: xml.includes(`\${auth>/perm/${action}} === true`) }).toEqual({ action, bound: true });
      expect({ action, message: new RegExp(`^noPerm_${action}=.+`, 'm').test(i18n) }).toEqual({ action, message: true });
    }
  });
});
