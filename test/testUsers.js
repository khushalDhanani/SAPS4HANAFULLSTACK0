'use strict';

/**
 * Test-only identities for permission tests (a Viewer may not write, a clerk may not act on another plant).
 * They are not in package.json: Jest and the isolated E2E server load them through CDS_CONFIG. A development server
 * for test/e2e/negative/verifyPlantIsolation.e2e.js and test/e2e/le/verifyLeScreens.e2e.js needs that variable too:
 *   CDS_CONFIG="$(node -p "require('./test/testUsers').cdsConfig")" npx cds-serve
 */
const USERS = {
  // The browser E2E harness's default user (test/e2e/support/screenCheck.js, runAllE2E.js preflight). It left the
  // development profile in 06ae3416 (least privilege), so a development server has it only through this opt-in file.
  // Same roles as the [test] profile in package.json.
  khushal: { roles: ['Admin', 'Viewer', 'PurchasingManager', 'SalesRepresentative', 'SalesManager', 'WarehouseClerk', 'WarehouseManager', 'SapLogsReader'] },
  'test-viewer-1120': { roles: ['Viewer'], attr: { Plant: ['1120'] } },
  'test-clerk-1130': { roles: ['Viewer', 'WarehouseClerk'], attr: { Plant: ['1130'] } },
  'test-viewer-noplant': { roles: ['Viewer'] },
  'test-clerk-1120': { roles: ['Viewer', 'WarehouseClerk'], attr: { Plant: ['1120'] } },
  'test-clerk-uuid-scope': { roles: ['WarehouseClerk'], attr: { user_uuid: 'uuid-live-user-scope' } },
  'test-clerk-noplant': { roles: ['Viewer', 'WarehouseClerk'] },
  'test-clerk-w01': { roles: ['Viewer', 'WarehouseClerk'], attr: { WarehouseNumber: ['W01'] } },
  'test-clerk-w02': { roles: ['Viewer', 'WarehouseClerk'], attr: { WarehouseNumber: ['W02'] } },
  'test-sales-1120': { roles: ['Viewer', 'SalesRepresentative'], attr: { Plant: ['1120'] } },
  'test-sales-nobilling': { roles: ['Viewer', 'SalesRepresentativeNoBilling'], attr: { Plant: ['1110', '1160'] } },
  'test-logs-reader': { roles: ['SapLogsReader'] },
  'test-logs-viewer': { roles: ['Viewer'] },
  'test-admin': { roles: ['Admin', 'SapLogsReader'] },
  'test-security-admin': { roles: ['SecurityAdmin'] },
  'test-security-auditor': { roles: ['SecurityAuditor'] },
  'test-business-admin': { roles: ['BusinessAdmin'] },
  // One user per module role, for the role matrix (test/e2e/negative/verifyRoleMatrix.e2e.js)
  'test-purchasing': { roles: ['Viewer', 'PurchasingManager'], attr: { Plant: ['1120'] } },
  'test-sales-rep': { roles: ['Viewer', 'SalesRepresentative'], attr: { Plant: ['1120'] } },
  'test-sales-mgr': { roles: ['Viewer', 'SalesManager'], attr: { Plant: ['1120'] } },
  'test-wh-mgr': { roles: ['Viewer', 'WarehouseManager'], attr: { Plant: ['1120'], WarehouseNumber: ['W01'] } },
  'test-maint': { roles: ['Viewer', 'MaintenanceUser'], attr: { Plant: ['1120'] } },
  'test-maint-viewer': { roles: ['MaintenanceViewer'], attr: { Plant: ['1120'] } },
  'test-maint-approver': { roles: ['MaintenanceViewer', 'MaintenanceApprover'], attr: { Plant: ['1120'] } }
};

module.exports = { USERS, cdsConfig: JSON.stringify({ requires: { auth: { users: USERS } } }) };
