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

  test('SapAuthorizationReader.readRoleCapabilitiesViaRfc resolves USOBHASH hashes, handles USOBHASH failure, and handles wildcard S_SERVICE', async () => {
    const { SapAuthorizationReader } = require('../../../srv/integration/s4hana/admin/SapAuthorizationReader');
    const makeRfc = (usobhashFail) => ({
      readTable: jest.fn(async (table) => {
        if (table === 'AGR_1251') {
          return [
            { AGR_NAME: 'Z_HASH', OBJECT: 'S_SERVICE', AUTH: 'A1', FIELD: 'SRV_NAME', LOW: 'HASH1234', HIGH: '' },
            { AGR_NAME: 'Z_HASH', OBJECT: 'S_SERVICE', AUTH: 'A2', FIELD: 'SRV_NAME', LOW: 'ZMY_SRV', HIGH: '' },
            { AGR_NAME: 'Z_STAR', OBJECT: 'S_SERVICE', AUTH: 'A3', FIELD: 'SRV_NAME', LOW: '*', HIGH: '' }
          ];
        }
        if (table === 'AGR_TCODES') return [];
        if (table === 'USOBHASH') {
          if (usobhashFail) throw new Error('USOBHASH not readable');
          return [{ NAME: 'HASH1234', OBJECT_TYPE: 'R3TR', SERVICE: 'Z_RESOLVED_0001' }];
        }
        return [];
      })
    });

    const readerOk = new SapAuthorizationReader({ rfcClient: makeRfc(false), retryDelays: [0] });
    const mapOk = await readerOk.readRoleCapabilitiesViaRfc(['Z_HASH', 'Z_STAR']);
    expect(mapOk.get('Z_STAR').gatewayServices).toContain('*');
    expect(mapOk.get('Z_HASH').gatewayServices).toContain('ZMY_SRV');

    const readerFail = new SapAuthorizationReader({ rfcClient: makeRfc(true), retryDelays: [0] });
    const mapFail = await readerFail.readRoleCapabilitiesViaRfc(['Z_HASH']);
    expect(mapFail.get('Z_HASH').serviceAuthScanned).toBe(false);
    expect(mapFail.get('Z_HASH').serviceAuthScanWarning).toBe('USOBHASH_READ_UNAVAILABLE');

    // Wildcard-only S_SERVICE without hashes (allSrvHashes.size === 0)
    const rfcStarOnly = {
      readTable: jest.fn(async (table) => {
        if (table === 'AGR_1251') {
          return [{ AGR_NAME: 'Z_STAR', OBJECT: 'S_SERVICE', AUTH: 'A3', FIELD: 'SRV_NAME', LOW: '*', HIGH: '' }];
        }
        return [];
      })
    };
    const mapStar = await new SapAuthorizationReader({ rfcClient: rfcStarOnly, retryDelays: [0] }).readRoleCapabilitiesViaRfc(['Z_STAR']);
    expect(mapStar.get('Z_STAR').gatewayServices).toEqual(['*']);

    // readUserMasterDeltaViaRfc delegates to readUSH02 with retry wrapper
    const rfcDelta = { readTable: jest.fn().mockResolvedValue([]) };
    const delta = await new SapAuthorizationReader({ rfcClient: rfcDelta, retryDelays: [0] }).readUserMasterDeltaViaRfc(null, { lookbackDays: 1 });
    expect(delta).toEqual([]);
  });
});
