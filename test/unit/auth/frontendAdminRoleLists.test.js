'use strict';

/**
 * Role audit step 5 / finding N8 (2026-12-09): the frontend decides who sees the Administration navigation, the SAP
 * logs panel and the user master panel from role lists written in its controllers. The backend enforces from
 * srv/auth/permissions.json. This test keeps the two in step: each frontend list must be exactly the roles that may
 * read the matching service, plus the roles that imply one of them (registry "implies", e.g. Admin -> SapLogsReader).
 */

const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../../..');
const PERMISSIONS = JSON.parse(fs.readFileSync(path.join(ROOT, 'srv/auth/permissions.json'), 'utf8'));
const read = (file) => fs.readFileSync(path.join(ROOT, 'app/fiori-app/webapp/controller', file), 'utf8');

/** The roles that may read a service, plus every role that implies one of them. */
function readersOf(service) {
  const roles = new Set(PERMISSIONS.services[service].read);
  for (const [code, def] of Object.entries(PERMISSIONS.roles)) {
    if ((def.implies || []).some((implied) => roles.has(implied))) roles.add(code);
  }
  return [...roles].sort();
}

/** The role list passed to AuthService.hasAnyRole inside the named function of a controller. */
function listIn(source, fnName) {
  const match = new RegExp(`${fnName}: function \\(\\) \\{\\s*return AuthService\\.hasAnyRole\\((\\[[^\\]]*\\])\\)`).exec(source);
  if (!match) throw new Error(`${fnName} not found or no longer a plain hasAnyRole list`);
  return JSON.parse(match[1]).sort();
}

/** The role list the dashboard checks for one section. */
function sectionListIn(source, section) {
  const match = new RegExp(`sSection === "${section}" \\? AuthService\\.hasAnyRole\\((\\[[^\\]]*\\])\\)`).exec(source);
  if (!match) throw new Error(`dashboard check of section ${section} not found`);
  return JSON.parse(match[1]).sort();
}

describe('frontend admin role lists match srv/auth/permissions.json', () => {
  const shell = read('AppShellNavigationManager.js');
  const dashboard = read('Dashboard.controller.js');

  test('SAP logs: the readers of SapLogsService', () => {
    expect(listIn(shell, 'canReadLogs')).toEqual(readersOf('SapLogsService'));
    expect(sectionListIn(dashboard, 'sap-logs')).toEqual(readersOf('SapLogsService'));
  });

  test('user master: the readers of UserManagementService', () => {
    expect(listIn(shell, 'isAdmin')).toEqual(readersOf('UserManagementService'));
    expect(sectionListIn(dashboard, 'user-master')).toEqual(readersOf('UserManagementService'));
  });

  test('Administration navigation: the readers of any administration service', () => {
    const union = [...new Set([
      ...readersOf('SapLogsService'),
      ...readersOf('UserManagementService'),
      ...readersOf('AuthorizationService')
    ])].sort();
    expect(listIn(shell, 'canOpenAdminNav')).toEqual(union);
  });
});
