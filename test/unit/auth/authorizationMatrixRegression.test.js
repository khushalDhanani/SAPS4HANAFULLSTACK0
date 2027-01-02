'use strict';

/**
 * System-wide Fiori authorization & module-access regression suite (D1-D12, 2027-01-02).
 *
 * Covers:
 *   - All 15 app roles + NONE + multi-role combinations for section/route visibility.
 *   - Live DB-aware effectiveActionRoles() / effectiveRouteAccess() including runtime grant/revoke
 *     (and Admin revocation via exact=true) plus fail-closed behavior on DB errors.
 *   - Transient RFC sign-in failure recovery in capEnforcer once a newer verified rfc_full sync runs,
 *     while staying fail-closed on HTTP fallback, older syncs, or missing SapSyncState.
 *   - Implied-role consistency in getRoleMatrix() and getPrincipalAssignments().
 *   - externalRoleName 2000-character limit alignment and Dashboard.view.xml visibility bindings.
 */

const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const cds = require('@sap/cds');
const {
  effectiveActionRoles,
  effectiveRouteAccess,
  loadPermissions,
  DEFAULT_PATH
} = require('../../../srv/auth/permissions');
const { validateHybridMetadata, EXTERNAL_ROLE_NAME_MAX } = require('../../../srv/auth/authorization/policyValidator');
const { getRoleMatrix } = require('../../../srv/authorization/role-rights/roleManagement');
const { getPrincipalAssignments } = require('../../../srv/authorization/role-rights/assignmentManagement');
const { getRoleEntitlements } = require('../../../srv/integration/s4hana/sapServiceRegistry');
const { connectEmptyDatabase } = require('../../support/database');
const sapSessionStore = require('../../../srv/auth/sapSessionStore');
const {
  applyDatabaseUserRolesMiddleware,
  prepareAuthorizationDatabase,
  readableResources,
  authorizeCapRequest
} = require('../../../srv/auth/authorization/capEnforcer');
const { AuthorizationCache, resetSharedAuthorizationCache } = require('../../../srv/auth/authorization/authorizationCache');

const ROOT = path.resolve(__dirname, '../../..');
const WEBAPP = path.join(ROOT, 'app/fiori-app/webapp');
const PERMISSIONS = loadPermissions(DEFAULT_PATH);

function loadUiHelper() {
  let exported;
  const file = path.join(WEBAPP, 'service/AuthUserHelper.js');
  vm.runInNewContext(fs.readFileSync(file, 'utf8'), { sap: { ui: { define: (_n, factory) => { exported = factory(); } } } });
  return exported;
}

async function createAuthDb() {
  const model = cds.linked(
    await cds.load([
      path.join(ROOT, 'db/auth/authorization-schema.cds'),
      path.join(ROOT, 'srv/authorization-service.cds')
    ])
  );
  const db = await connectEmptyDatabase(model);
  await prepareAuthorizationDatabase(db);
  return db;
}

describe('System-wide role x section x route matrix (D1-D6)', () => {
  const helper = loadUiHelper();

  beforeAll(async () => {
    const actions = await effectiveActionRoles({ useDatabase: false });
    const routes = await effectiveRouteAccess({ useDatabase: false });
    helper.setActionRoles(actions);
    helper.setRouteAccess(routes);
  });

  const expectedSectionsByRole = {
    Admin: { mm: true, sd: true, le: true, ewm: true, pm: true, admin: false, 'user-master': true, 'sap-logs': true },
    SecurityAdmin: { mm: false, sd: false, le: false, ewm: false, pm: false, admin: true, 'user-master': false, 'sap-logs': false },
    SecurityAuditor: { mm: false, sd: false, le: false, ewm: false, pm: false, admin: true, 'user-master': false, 'sap-logs': false },
    BusinessAdmin: { mm: false, sd: false, le: false, ewm: false, pm: false, admin: true, 'user-master': false, 'sap-logs': false },
    SapLogsReader: { mm: false, sd: false, le: false, ewm: false, pm: false, admin: false, 'user-master': false, 'sap-logs': true },
    Viewer: { mm: true, sd: true, le: true, ewm: true, pm: true, admin: false, 'user-master': false, 'sap-logs': false },
    PurchasingManager: { mm: true, sd: false, le: false, ewm: false, pm: false, admin: false, 'user-master': false, 'sap-logs': false },
    SalesManager: { mm: false, sd: true, le: true, ewm: false, pm: false, admin: false, 'user-master': false, 'sap-logs': false },
    SalesRepresentative: { mm: false, sd: true, le: true, ewm: false, pm: false, admin: false, 'user-master': false, 'sap-logs': false },
    SalesRepresentativeNoBilling: { mm: false, sd: true, le: true, ewm: false, pm: false, admin: false, 'user-master': false, 'sap-logs': false },
    WarehouseClerk: { mm: false, sd: false, le: true, ewm: true, pm: false, admin: false, 'user-master': false, 'sap-logs': false },
    WarehouseManager: { mm: false, sd: false, le: true, ewm: true, pm: false, admin: false, 'user-master': false, 'sap-logs': false },
    MaintenanceViewer: { mm: false, sd: false, le: false, ewm: false, pm: true, admin: false, 'user-master': false, 'sap-logs': false },
    MaintenanceUser: { mm: false, sd: false, le: false, ewm: false, pm: true, admin: false, 'user-master': false, 'sap-logs': false },
    MaintenanceApprover: { mm: false, sd: false, le: false, ewm: false, pm: false, admin: false, 'user-master': false, 'sap-logs': false }
  };

  test('covers every registered role in permissions.json', () => {
    expect(Object.keys(expectedSectionsByRole).sort()).toEqual(Object.keys(PERMISSIONS.roles).sort());
  });

  test.each(Object.entries(expectedSectionsByRole))('role %s sees exactly its authorized sections', (role, expected) => {
    expect(helper.sections({ scopes: [`$XSAPPNAME.${role}`] })).toEqual(expected);
  });

  test('NONE (no assigned roles) sees zero business or admin sections', () => {
    expect(helper.sections({ scopes: [] })).toEqual({
      mm: false, sd: false, le: false, ewm: false, pm: false, admin: false, 'user-master': false, 'sap-logs': false
    });
  });

  test('multi-role combinations merge sections without privilege escalation', () => {
    expect(helper.sections({ scopes: ['$XSAPPNAME.WarehouseClerk', '$XSAPPNAME.PurchasingManager'] })).toEqual({
      mm: true, sd: false, le: true, ewm: true, pm: false, admin: false, 'user-master': false, 'sap-logs': false
    });
    expect(helper.sections({ scopes: ['$XSAPPNAME.MaintenanceViewer', '$XSAPPNAME.MaintenanceApprover'] })).toEqual({
      mm: false, sd: false, le: false, ewm: false, pm: true, admin: false, 'user-master': false, 'sap-logs': false
    });
    expect(helper.sections({ scopes: ['$XSAPPNAME.Admin', '$XSAPPNAME.SecurityAdmin'] })).toEqual({
      mm: true, sd: true, le: true, ewm: true, pm: true, admin: true, 'user-master': true, 'sap-logs': true
    });
  });

  test('Dashboard.view.xml gates Overview panels, create tiles, LE section, and empty-state strip', () => {
    const view = fs.readFileSync(path.join(WEBAPP, 'view/Dashboard.view.xml'), 'utf8');
    expect(view).toMatch(/id="panelCategorySupplyChain"[\s\S]*?visible="\{= \$\{auth>\/section\/mm\} === true \|\| \$\{auth>\/section\/sd\} === true \|\| \$\{auth>\/section\/le\} === true \|\| \$\{auth>\/section\/ewm\} === true \}"/);
    expect(view).toMatch(/id="tileOverviewCreateSalesOrder"[\s\S]*?visible="\{auth>\/route\/createSalesOrder\}"/);
    expect(view).toMatch(/id="tileSDCreateOrder"[\s\S]*?visible="\{auth>\/route\/createSalesOrder\}"/);
    expect(view).toMatch(/id="btnMMCreatePO"[\s\S]*?visible="\{auth>\/route\/createPurchaseOrder\}"/);
    expect(view).toContain('id="panelCategoryPM"');
    expect(view).toContain('id="tileOverviewMaintOrders"');
    expect(view).toContain('id="tileOverviewMaintNotifs"');
    expect(view).toContain('id="panelCategoryAdmin"');
    expect(view).toContain('id="sectionLE"');
    expect(view).toContain('id="tileLEOrdersDueForDelivery"');
    expect(view).toContain('id="dashboardNoModulesStrip"');
    expect(view).not.toContain('id="tileSDOrdersDueForDelivery"');
  });
});

describe('DB-aware effective permissions, implied roles, and metadata alignment (D5, D8, D9, D12)', () => {
  let db;

  beforeEach(async () => {
    resetSharedAuthorizationCache();
    db = await createAuthDb();
  });

  afterEach(async () => {
    await sapSessionStore.clearAll();
    if (db && typeof db.disconnect === 'function') await db.disconnect();
  });

  test('effectiveActionRoles and effectiveRouteAccess reflect live DB revoke/grant including Admin', async () => {
    const cache = new AuthorizationCache();
    const helper = loadUiHelper();

    await db.run("DELETE FROM saps4hana_authorization_RoleRight WHERE role_code = 'Admin' AND right_code = 'mmCreatePurchaseOrder'");
    cache.bumpVersion('test-revoke-admin');
    const actions = await effectiveActionRoles({ db, cache, useDatabase: true });
    const routes = await effectiveRouteAccess({ db, cache, useDatabase: true });
    helper.setActionRoles(actions);
    helper.setRouteAccess(routes);

    const mmAction = actions.find((a) => a.action === 'mmCreatePurchaseOrder');
    expect(mmAction.exact).toBe(true);
    expect(mmAction.roles).toEqual(['PurchasingManager']);
    expect(helper.can({ scopes: ['$XSAPPNAME.Admin'] }, 'mmCreatePurchaseOrder')).toBe(false);
    expect(helper.can({ scopes: ['$XSAPPNAME.PurchasingManager'] }, 'mmCreatePurchaseOrder')).toBe(true);
    expect(helper.canOpenRoute({ scopes: ['$XSAPPNAME.Admin'] }, 'createPurchaseOrder')).toBe(false);
    expect(helper.canOpenRoute({ scopes: ['$XSAPPNAME.Admin'] }, 'purchaseOrders')).toBe(true);

    // Grant SapLogsService directly to a custom business test: Viewer gets sap-logs section live.
    await db.run("INSERT INTO saps4hana_authorization_RoleRight (role_code, right_code) VALUES ('Viewer', 'SapLogsService')");
    cache.bumpVersion('test-grant-logs');
    helper.setRouteAccess(await effectiveRouteAccess({ db, cache, useDatabase: true }));
    expect(helper.sections({ scopes: ['$XSAPPNAME.Viewer'] })['sap-logs']).toBe(true);
  });

  test('DB-aware effective permission resolution fails closed in BOTH backend and UI helper (design-1-1, design-1-2)', async () => {
    const helper = loadUiHelper();
    const admin = { scopes: ['$XSAPPNAME.Admin'] };
    const none = { scopes: [] };

    const actionsNoDb = await effectiveActionRoles({ db: null, useDatabase: true });
    const routesNoDb = await effectiveRouteAccess({ db: null, useDatabase: true });
    expect(actionsNoDb.every((a) => a.roles.length === 0 && a.exact === true)).toBe(true);
    expect(routesNoDb.filter((r) => r.open === true).map((r) => r.route).sort()).toEqual(['dashboard', 'default', 'login']);
    expect(routesNoDb.filter((r) => !r.open).every((r) => r.roles.length === 0 && r.open === false)).toBe(true);
    helper.setActionRoles(actionsNoDb);
    helper.setRouteAccess(routesNoDb);
    expect(helper.can(admin, 'mmCreatePurchaseOrder')).toBe(false);
    expect(helper.can(none, 'sdReleaseInvoice')).toBe(false);
    expect(helper.canOpenRoute(admin, 'purchaseOrders')).toBe(false);
    expect(helper.canOpenRoute(admin, 'roleRights')).toBe(false);
    expect(helper.canOpenRoute(none, 'sectionUserMaster')).toBe(false);
    expect(helper.canOpenRoute(none, 'dashboard')).toBe(true);

    const brokenDb = { run: jest.fn().mockRejectedValue(new Error('DB down')) };
    const actionsErr = await effectiveActionRoles({ db: brokenDb, useDatabase: true });
    const routesErr = await effectiveRouteAccess({ db: brokenDb, useDatabase: true });
    helper.setActionRoles(actionsErr);
    helper.setRouteAccess(routesErr);
    expect(helper.can(admin, 'pmCreateOrder')).toBe(false);
    expect(helper.canOpenRoute(admin, 'maintenanceOrders')).toBe(false);

    // Full DB revocation of a single protected action/route also fails closed in UI.
    await db.run("DELETE FROM saps4hana_authorization_RoleRight WHERE right_code = 'sdReleaseInvoice'");
    await db.run("DELETE FROM saps4hana_authorization_RoleRight WHERE right_code = 'SapLogsService'");
    const cache = new AuthorizationCache();
    helper.setActionRoles(await effectiveActionRoles({ db, cache, useDatabase: true }));
    helper.setRouteAccess(await effectiveRouteAccess({ db, cache, useDatabase: true }));
    expect(helper.can(admin, 'sdReleaseInvoice')).toBe(false);
    expect(helper.canOpenRoute(admin, 'sectionSapLogs')).toBe(false);
  });

  test('effectiveActionRoles throttles AuthorizationPolicy version checks within 250ms (design-1-5)', async () => {
    const cache = new AuthorizationCache();
    const versionQueries = [];
    const spyingDb = {
      model: db.model,
      run: jest.fn((q) => {
        if (JSON.stringify(q).includes('AuthorizationPolicy')) versionQueries.push(1);
        return db.run(q);
      })
    };
    await effectiveActionRoles({ db: spyingDb, cache, useDatabase: true });
    await effectiveActionRoles({ db: spyingDb, cache, useDatabase: true });
    await effectiveRouteAccess({ db: spyingDb, cache, useDatabase: true });
    expect(versionQueries).toHaveLength(1);

    cache.bumpVersion('force-recheck');
    await effectiveActionRoles({ db: spyingDb, cache, useDatabase: true });
    expect(versionQueries).toHaveLength(2);
  });

  test('getRoleMatrix and getPrincipalAssignments include implied SapLogsReader/SapLogsService for Admin', async () => {
    const matrix = await getRoleMatrix({ db });
    const adminRow = matrix.find((r) => r.roleCode === 'Admin');
    expect(adminRow.rights).toContain('SapLogsService');

    await db.run(
      "INSERT INTO saps4hana_authorization_UserRole (id, principalId, role_code, externalRoleName, source, sapSystemId, sapClient, status, grantedAt, grantedBy) " +
      "VALUES ('admin-1', 'ADMINUSER', 'Admin', '', 'MANUAL', '', '', 'ACTIVE', '2026-12-01T00:00:00Z', 'SYSTEM')"
    );
    const assignments = await getPrincipalAssignments({}, { principalId: 'ADMINUSER' }, { db });
    expect(assignments.roles).toContain('Admin');
    expect(assignments.roles).toContain('SapLogsReader');
  });

  test('policyValidator accepts externalRoleName up to 2000 characters and MaintenanceApprover registry entry exists', () => {
    const longName = 'Z_LONG_ROLE_NAME_'.repeat(10);
    expect(longName.length).toBeGreaterThan(80);
    expect(EXTERNAL_ROLE_NAME_MAX).toBe(2000);
    const checked = validateHybridMetadata({
      source: 'SAP_SYNC',
      sapSystemId: 'DS4',
      sapClient: '220',
      externalRoleName: longName
    });
    expect(checked.valid).toBe(true);
    expect(checked.value.externalRoleName).toBe(longName);

    const approver = getRoleEntitlements('MaintenanceApprover');
    expect(approver.requiredOData).toEqual([]);
    expect(approver.requiredRfc).toEqual(['BAPI_REQUISITION_GETRELINFO', 'BAPI_REQUISITION_RELEASE_GEN']);
  });
});

describe('capEnforcer RFC failure recovery without weakening fail-closed (D7)', () => {
  let db;
  let savedRoleSource;

  beforeEach(async () => {
    savedRoleSource = process.env.APP_USER_ROLE_SOURCE;
    process.env.APP_USER_ROLE_SOURCE = 'database';
    resetSharedAuthorizationCache();
    db = await createAuthDb();
    await db.run(
      "INSERT INTO saps4hana_authorization_UserRole (id, principalId, role_code, externalRoleName, source, sapSystemId, sapClient, status, grantedAt, grantedBy) " +
      "VALUES ('sap-1', 'RECOVERUSER', 'MaintenanceUser', 'Z_PM', 'SAP_SYNC', 'DS4', '220', 'ACTIVE', '2026-12-01T00:00:00Z', 'SAP_SYNC')"
    );
  });

  afterEach(async () => {
    await sapSessionStore.clearAll();
    if (savedRoleSource === undefined) delete process.env.APP_USER_ROLE_SOURCE;
    else process.env.APP_USER_ROLE_SOURCE = savedRoleSource;
    if (db && typeof db.disconnect === 'function') await db.disconnect();
  });

  function makeReq(sessionId) {
    return {
      user: new cds.User({
        id: 'RECOVERUSER',
        roles: {},
        attr: { local_principal_id: 'RECOVERUSER' },
        sapSessionId: sessionId
      })
    };
  }

  test('stays suppressed with no sync or HTTP fallback, recovers after verified full sync, does not oscillate on HTTP degraded, and re-suppresses on failed full sync (D7, design-1-4)', async () => {
    const session = sapSessionStore.createSession({
      username: 'RECOVERUSER', password: 'test-only', sapRoleLookupUnavailable: true
    });
    const sessionIsoBefore = new Date(session.expiresAt - 9 * 60 * 60 * 1000).toISOString();
    const sessionIsoAfter = new Date(Date.now() + 60 * 1000).toISOString();

    // 1. No SapSyncState -> stay suppressed
    const req1 = makeReq(session.sessionId);
    await applyDatabaseUserRolesMiddleware({ db, cache: new AuthorizationCache() })(req1, {}, () => {});
    expect(req1.user.is('MaintenanceUser')).toBe(false);

    // 2. Older verified full sync -> stay suppressed
    await db.run(
      `INSERT INTO saps4hana_authorization_SapSyncState (id, lastStatus, lastTransport, lastFullSyncAt, lastFullSyncStatus, lastVerifiedFullSyncOkAt) VALUES ('sap-user-sync', 'ok', 'rfc_full', '${sessionIsoBefore}', 'ok', '${sessionIsoBefore}')`
    );
    const req2 = makeReq(session.sessionId);
    await applyDatabaseUserRolesMiddleware({ db, cache: new AuthorizationCache() })(req2, {}, () => {});
    expect(req2.user.is('MaintenanceUser')).toBe(false);

    // 3. Newer HTTP fallback without verified full sync -> stay suppressed
    await db.run(
      `UPDATE saps4hana_authorization_SapSyncState SET lastStatus = 'degraded', lastTransport = 'http_userservice', lastFullSyncAt = '${sessionIsoAfter}' WHERE id = 'sap-user-sync'`
    );
    const req3 = makeReq(session.sessionId);
    await applyDatabaseUserRolesMiddleware({ db, cache: new AuthorizationCache() })(req3, {}, () => {});
    expect(req3.user.is('MaintenanceUser')).toBe(false);

    // 4. Newer verified full RFC sync -> recover SAP_SYNC role
    await db.run(
      `UPDATE saps4hana_authorization_SapSyncState SET lastStatus = 'ok', lastTransport = 'rfc_full', lastFullSyncStatus = 'ok', lastVerifiedFullSyncOkAt = '${sessionIsoAfter}' WHERE id = 'sap-user-sync'`
    );
    const req4 = makeReq(session.sessionId);
    await applyDatabaseUserRolesMiddleware({ db, cache: new AuthorizationCache() })(req4, {}, () => {});
    expect(req4.user.is('MaintenanceUser')).toBe(true);

    // 5. Subsequent degraded HTTP fallback preserves recovery (no oscillation)
    await db.run(
      "UPDATE saps4hana_authorization_SapSyncState SET lastStatus = 'degraded', lastTransport = 'http_userservice' WHERE id = 'sap-user-sync'"
    );
    const req5 = makeReq(session.sessionId);
    await applyDatabaseUserRolesMiddleware({ db, cache: new AuthorizationCache() })(req5, {}, () => {});
    expect(req5.user.is('MaintenanceUser')).toBe(true);

    // 6. Subsequent failed full sync re-suppresses stale SAP_SYNC roles
    await db.run(
      "UPDATE saps4hana_authorization_SapSyncState SET lastStatus = 'failed', lastFullSyncStatus = 'error' WHERE id = 'sap-user-sync'"
    );
    const req6 = makeReq(session.sessionId);
    await applyDatabaseUserRolesMiddleware({ db, cache: new AuthorizationCache() })(req6, {}, () => {});
    expect(req6.user.is('MaintenanceUser')).toBe(false);
  });

  test('_resolveCallerRoles suppresses stale SAP_SYNC on readableResources and authorizeCapRequest (design-1-3)', async () => {
    const session = sapSessionStore.createSession({
      username: 'RECOVERUSER', password: 'test-only', sapRoleLookupUnavailable: true
    });
    const srv = { name: 'saps4hana.pm.MaintenanceOrderService' };
    const req = {
      ...makeReq(session.sessionId),
      event: 'READ',
      target: { name: 'saps4hana.pm.MaintenanceOrderService.MaintenanceOrders' },
      reject: jest.fn((code, msg) => {
        const err = new Error(msg);
        err.code = code;
        throw err;
      })
    };

    const allowedBefore = await readableResources({
      req, resources: ['MaintenanceOrderService'], db, cache: new AuthorizationCache()
    });
    expect(allowedBefore.size).toBe(0);
    await expect(authorizeCapRequest({
      srv,
      req,
      db,
      cache: new AuthorizationCache()
    })).rejects.toMatchObject({ code: 403 });

    // Once a newer verified rfc_full sync runs, both readableResources and authorizeCapRequest recover.
    // Give RECOVERUSER a PLANT scope so database-mode scope enforcement on MaintenanceOrderService passes too.
    const sessionIsoAfter = new Date(Date.now() + 60 * 1000).toISOString();
    await db.run(
      `INSERT INTO saps4hana_authorization_SapSyncState (id, lastStatus, lastTransport, lastFullSyncAt, lastFullSyncStatus, lastVerifiedFullSyncOkAt) VALUES ('sap-user-sync', 'ok', 'rfc_full', '${sessionIsoAfter}', 'ok', '${sessionIsoAfter}')`
    );
    await db.run(
      "INSERT INTO saps4hana_authorization_UserScope (id, principalId, role_code, dimension, code, source, status, grantedAt, grantedBy) " +
      "VALUES ('scope-1', 'RECOVERUSER', 'MaintenanceUser', 'PLANT', '1120', 'MANUAL', 'ACTIVE', '2026-12-01T00:00:00Z', 'SYSTEM')"
    );
    const allowedAfter = await readableResources({
      req, resources: ['MaintenanceOrderService'], db, cache: new AuthorizationCache()
    });
    expect(allowedAfter.has('MaintenanceOrderService')).toBe(true);
    await expect(authorizeCapRequest({
      srv,
      req,
      db,
      cache: new AuthorizationCache()
    })).resolves.toMatchObject({ allowed: true });
  });
});
