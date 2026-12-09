'use strict';

const fs = require('node:fs');
const path = require('node:path');
const {
  ROLE_SOURCE,
  effectiveRoleSource,
  userRoleAssignmentsEnforced
} = require('../../../../srv/auth/authorization/capEnforcer');
const { USER_ROLE_NOT_ENFORCED_NOTICE } = require('../../../../srv/authorization/role-rights/assignmentManagement');

const ROOT = path.resolve(__dirname, '../../../..');

describe('UserRole enforcement notice (scan finding #2 + local database cutover)', () => {
  test('enforces UserRole in local development while keeping production/default test profile mapped', () => {
    expect(ROLE_SOURCE).toBe('mapped');
    expect(effectiveRoleSource({ NODE_ENV: 'development' })).toBe('database');
    expect(userRoleAssignmentsEnforced({ NODE_ENV: 'development' })).toBe(true);

    expect(effectiveRoleSource({ NODE_ENV: 'production' })).toBe('mapped');
    expect(userRoleAssignmentsEnforced({ NODE_ENV: 'production' })).toBe(false);

    expect(effectiveRoleSource({ NODE_ENV: 'test' })).toBe('mapped');
    expect(userRoleAssignmentsEnforced({ NODE_ENV: 'test' })).toBe(false);
    expect(USER_ROLE_NOT_ENFORCED_NOTICE).toMatch(/role source is "mapped".*does not change what the user can access/);
    expect(USER_ROLE_NOT_ENFORCED_NOTICE).not.toMatch(/\byet\b|cutover/);
  });

  test('the Users tab shows the not-enforced banner until the backend reports enforcement', () => {
    const fragment = fs.readFileSync(
      path.join(ROOT, 'app/fiori-app/webapp/modules/admin/role-rights/users/UsersTab.fragment.xml'), 'utf8');
    expect(fragment).toContain('id="roleRightsUserRolesNotEnforcedStrip"');
    expect(fragment).toContain('visible="{= ${roleRightsView>/userRolesEnforced} !== true }"');
    for (const file of ['i18n.properties', 'i18n_en.properties']) {
      const bundle = fs.readFileSync(path.join(ROOT, 'app/fiori-app/webapp/i18n', file), 'utf8');
      expect(bundle).toMatch(/^roleRightsUserRolesNotEnforced=The role source is "mapped".*do not change what users can access/m);
      expect(bundle).not.toMatch(/^roleRightsUserRolesNotEnforced=.*(?:\byet\b|cutover)/m);
    }
  });
});
