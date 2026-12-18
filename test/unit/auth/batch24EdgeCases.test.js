'use strict';

const { loadUsersFile, resolveAppUser } = require('../../../srv/auth/appUsers');
const { SapAuthorizationReader } = require('../../../srv/integration/s4hana/admin/SapAuthorizationReader');

describe('Batch 24: appUsers & SapAuthorizationReader edge cases', () => {
  test('appUsers covers invalid JSON username, invalid CSV error, and object/string roles in cds.requires.auth', () => {
    expect(() => loadUsersFile(
      { APP_USERS_FILE: '/tmp/u.json' },
      { readFileSync: () => '{"BAD USER!":["Viewer"]}' }
    )).toThrow(/invalid user name/);

    expect(() => loadUsersFile(
      { APP_USERS_FILE: '/tmp/u.csv' },
      { readFileSync: () => 'badheader,x\nALICE,Viewer' }
    )).toThrow(/APP_USERS_FILE/);

    expect(resolveAppUser('alice', { users: { alice: { roles: { Viewer: true, Admin: false } } } }, {})).toEqual(['Viewer']);
    expect(resolveAppUser('bob', { users: { bob: { roles: 'Viewer' } } }, {})).toEqual(['Viewer']);
  });

  test('SapAuthorizationReader.readAllUsersAndRolesViaHttp paginates UserCollection and fetches user roles', async () => {
    const http = {
      get: jest.fn(async (url) => {
        if (url.includes('$skip=0')) {
          return {
            data: {
              d: {
                results: [
                  { username: 'ALICE', fullname: 'Alice A' },
                  { username: 'BOB', firstname: 'Bob', lastname: 'B' }
                ]
              }
            }
          };
        }
        if (url.includes('$skip=2')) {
          return { data: { d: { results: [] } } };
        }
        if (url.includes("UserCollection('ALICE')/roles")) {
          return {
            data: {
              d: {
                results: [{ agr_name: 'Z_VIEWER', agr_text: 'Viewer', from_dat: '/Date(1700000000000)/', to_dat: null }]
              }
            }
          };
        }
        return { data: { d: { results: [] } } };
      })
    };

    const reader = new SapAuthorizationReader({ httpClient: http, retryDelays: [0] });
    const res = await reader.readAllUsersAndRolesViaHttp({ pageSize: 2 });

    expect(res.users.map((u) => u.username)).toEqual(['ALICE', 'BOB']);
    expect(res.users[1].fullName).toBe('Bob B');
    expect(res.rolesByUser.get('ALICE')).toHaveLength(1);
    expect(res.rolesByUser.get('BOB')).toEqual([]);
  });
});
