'use strict';

/**
 * D6 (2027-01-02): Administration navigation and dashboard sections must derive from the centralized
 * auth>/section/* model populated by AuthService.getRouteAccess(), never from hardcoded role arrays
 * in frontend views or controllers.
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../../..');
const WEBAPP = path.join(ROOT, 'app/fiori-app/webapp');
const read = (rel) => fs.readFileSync(path.join(WEBAPP, rel), 'utf8');

describe('frontend admin navigation uses centralized auth>/section bindings', () => {
  const shell = read('controller/AppShellNavigationManager.js');
  const dashboard = read('controller/Dashboard.controller.js');
  const appView = read('view/App.view.xml');

  test('AppShellNavigationManager holds no hardcoded role lists for admin navigation', () => {
    expect(shell).not.toMatch(/hasAnyRole\s*\(/);
    expect(shell).toMatch(/isAdmin:\s*function\s*\(\)\s*\{\s*return\s+this\._hasSection\("user-master"\);/);
    expect(shell).toMatch(/canReadLogs:\s*function\s*\(\)\s*\{\s*return\s+this\._hasSection\("sap-logs"\);/);
    expect(shell).toMatch(/canOpenAdminNav:\s*function\s*\(\)\s*\{\s*return\s+this\._hasSection\("user-master"\)\s*\|\|\s*this\._hasSection\("sap-logs"\)\s*\|\|\s*this\._hasSection\("admin"\);/);
  });

  test('Dashboard.controller.js checks auth>/section/* uniformly for all sections including user-master and sap-logs', () => {
    expect(dashboard).not.toMatch(/sSection === "user-master"\s*\?\s*AuthService\.hasAnyRole/);
    expect(dashboard).not.toMatch(/sSection === "sap-logs"\s*\?\s*AuthService\.hasAnyRole/);
    expect(dashboard).toMatch(/var SECTIONS = \["mm", "sd", "le", "ewm", "pm", "user-master", "sap-logs"\];/);
    expect(dashboard).toContain('getProperty("/section/" + sSection) === true');
  });

  test('App.view.xml binds LE and every Administration nav item to auth>/section/*', () => {
    expect(appView).toContain('id="sideNavLE" key="le"');
    expect(appView).toContain('visible="{auth>/section/le}"');
    expect(appView).toContain('id="sideNavUserMaster" key="user-master"');
    expect(appView).toContain('visible="{auth>/section/user-master}"');
    expect(appView).toContain('id="sideNavSapLogs" key="sap-logs"');
    expect(appView).toContain('visible="{auth>/section/sap-logs}"');
    expect(appView).toContain('id="sideNavRoleRights" key="role-rights"');
    expect(appView).toContain('visible="{auth>/section/admin}"');
    expect(appView).not.toMatch(/formatter: '\.(isAdmin|canReadLogs|canOpenAdminNav)'/);
  });
});
