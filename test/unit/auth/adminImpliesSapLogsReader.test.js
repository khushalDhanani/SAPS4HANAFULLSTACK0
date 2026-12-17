'use strict';

/**
 * Policy (user decision 2026-12-08, scan finding #4): business Admin reads SM21/SM20 logs, so every Admin sign-in path
 * grants SapLogsReader; Admin never grants the security-governance roles. The local-token path is covered in
 * localTokenUtil.test.js; this suite pins the BTP role template and the SAP-session path so the three cannot drift.
 */

const path = require('node:path');

const ROOT = path.resolve(__dirname, '../../..');

describe('Admin implies SapLogsReader on every sign-in path', () => {
  afterEach(() => {
    jest.resetModules();
  });

  test('BTP XSUAA Admin role template includes SapLogsReader but no security-governance scope', () => {
    const xsSecurity = require(path.join(ROOT, 'xs-security.json'));
    const admin = xsSecurity['role-templates'].find((t) => t.name === 'Admin');
    expect(admin['scope-references']).toContain('$XSAPPNAME.SapLogsReader');
    for (const role of ['SecurityAdmin', 'SecurityAuditor', 'BusinessAdmin']) {
      expect(admin['scope-references']).not.toContain(`$XSAPPNAME.${role}`);
    }
  });

  test('SAP-session roles add SapLogsReader to Admin, and only to Admin', () => {
    jest.isolateModules(() => {
      jest.doMock(path.join(ROOT, 'srv/auth/mockUserPasswords'), () => ({ isIsolatedTestProfile: () => false }));
      jest.doMock(path.join(ROOT, 'srv/auth/localTokenUtil'), () => ({ currentRoles: (_payload, roles) => [...roles] }));
      const { sessionRoles } = require(path.join(ROOT, 'srv/auth/sessionCookie'));

      expect(sessionRoles({ username: 'BOSS', roles: ['Viewer', 'Admin'] })).toEqual(['Viewer', 'Admin', 'SapLogsReader']);
      expect(sessionRoles({ username: 'CLERK', roles: ['Viewer', 'WarehouseClerk'] })).toEqual(['Viewer', 'WarehouseClerk']);
    });
  });
});
