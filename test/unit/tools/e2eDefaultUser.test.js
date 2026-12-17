'use strict';

// The browser E2E harness signs in as `khushal` (test/e2e/runAllE2E.js preflight, support/screenCheck.js). A
// development server only has that user through test/testUsers.js (CDS_CONFIG), so it must exist there, with the
// same roles as the [test] profile and the harness's UI role mirror.
const fs = require('fs');
const path = require('path');
const { USERS, cdsConfig } = require('../../testUsers');
const pkg = require('../../../package.json');

describe('E2E default user', () => {
  test('khushal is in the opt-in test users with the [test] profile roles', () => {
    const testProfile = pkg.cds.requires.auth['[test]'].users.khushal;
    expect(USERS.khushal.roles).toEqual(testProfile.roles);
    expect(JSON.parse(cdsConfig).requires.auth.users.khushal.roles).toEqual(testProfile.roles);
  });

  test('the harness UI role mirror lists the same roles', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../e2e/support/screenCheck.js'), 'utf8');
    const mirrored = /khushal:\s*(\[[^\]]*\])/.exec(src);
    expect(mirrored).not.toBeNull();
    expect(JSON.parse(mirrored[1].replace(/'/g, '"'))).toEqual(USERS.khushal.roles);
  });

  test('the development profile still has no all-roles user (06ae3416 least privilege)', () => {
    expect(pkg.cds.requires.auth['[development]'].users.khushal).toBeUndefined();
  });
});
