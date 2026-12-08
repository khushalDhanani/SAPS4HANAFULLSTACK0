'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { ROLE_SOURCE, userRoleAssignmentsEnforced } = require('../../../../srv/auth/authorization/capEnforcer');
const { USER_ROLE_NOT_ENFORCED_NOTICE } = require('../../../../srv/authorization/role-rights/assignmentManagement');

const ROOT = path.resolve(__dirname, '../../../..');

describe('UserRole enforcement notice (scan finding #2)', () => {
  test('access comes from verified sign-in roles only, so UserRole assignments are reported as not enforced', () => {
    expect(ROLE_SOURCE).toBe('mapped');
    expect(userRoleAssignmentsEnforced()).toBe(false);
    expect(USER_ROLE_NOT_ENFORCED_NOTICE).toMatch(/do not change access yet/);
  });

  test('the Users tab shows the not-enforced banner until the backend reports enforcement', () => {
    const fragment = fs.readFileSync(
      path.join(ROOT, 'app/fiori-app/webapp/modules/admin/role-rights/users/UsersTab.fragment.xml'), 'utf8');
    expect(fragment).toContain('id="roleRightsUserRolesNotEnforcedStrip"');
    expect(fragment).toContain('visible="{= ${roleRightsView>/userRolesEnforced} !== true }"');
    for (const file of ['i18n.properties', 'i18n_en.properties']) {
      const bundle = fs.readFileSync(path.join(ROOT, 'app/fiori-app/webapp/i18n', file), 'utf8');
      expect(bundle).toMatch(/^roleRightsUserRolesNotEnforced=.*do not change access yet/m);
    }
  });
});
