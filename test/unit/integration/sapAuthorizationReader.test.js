'use strict';

const {
  SapAuthorizationReader,
  formatODataDateToYmd,
  buildOrWhere
} = require('../../../srv/integration/s4hana/admin/SapAuthorizationReader');

describe('srv/integration/s4hana/admin/SapAuthorizationReader', () => {
  test('formatODataDateToYmd converts OData V2 /Date(ms)/ literals cleanly', () => {
    expect(formatODataDateToYmd('/Date(253402214400000)/')).toBe('99991231');
    expect(formatODataDateToYmd('/Date(1749772800000)/')).toBe('20250613');
    expect(formatODataDateToYmd('')).toBe('');
  });

  test('buildOrWhere formats RFC_READ_TABLE IN batches safely within line limits', () => {
    const lines = buildOrWhere('AGR_NAME', ['z_role_1', 'Z_ROLE_2', 'z_role_1']);
    expect(lines).toEqual(["( AGR_NAME = 'Z_ROLE_1'", "OR AGR_NAME = 'Z_ROLE_2'", ')']);
    lines.forEach((line) => expect(line.length).toBeLessThanOrEqual(72));
  });

  test('full names survive SAP refusing sorted or skipped reads of the view USER_ADDR, also past one page', async () => {
    const users = ['U1', 'U2', 'U3'];
    const page = (rows, count, skips) => (count > 0 ? rows.slice(skips, skips + count) : rows);
    const rfcClient = {
      isAvailable: () => true,
      readTable: jest.fn(async (table, _fields, _where, rowCount = 0, rowSkips = 0, getSorted = false) => {
        if (table === 'USR02') return page(users.map((BNAME) => ({ BNAME, USTYP: 'A', UFLAG: '0' })), rowCount, rowSkips);
        if (table !== 'USER_ADDR') return [];
        if (getSorted) throw new Error('ORDER BY PRIMARY KEY');
        if (rowSkips > 0) throw new Error('ROWSKIPS requires GET_SORTED');
        return page(users.map((BNAME) => ({ BNAME, NAME_TEXTC: `Name ${BNAME}` })), rowCount, rowSkips);
      })
    };
    const reader = new SapAuthorizationReader({ rfcClient, pageSize: 2, retryDelays: [0] });
    const result = await reader.readAllUsersViaRfc();
    expect(result.map((u) => u.fullName)).toEqual(['Name U1', 'Name U2', 'Name U3']);
  });

  test('reads USR02 (non-hash columns), USER_ADDR, AGR_USERS (filtering EXCLUDE=X), AGR_AGRS composite roles, and AGR_1252 scopes via RFC', async () => {
    const readCalls = [];
    const rfcClient = {
      isAvailable: () => true,
      readTable: jest.fn(async (table, fields) => {
        readCalls.push({ table, fields });
        if (table === 'USR02') {
          expect(fields).not.toContain('BCODE');
          expect(fields).not.toContain('PASSCODE');
          expect(fields).not.toContain('PWDSALTEDHASH');
          return [
            { BNAME: 'JSMITH', USTYP: 'A', UFLAG: '0', GLTGV: '20260101', GLTGB: '99991231', TRDAT: '20261208', LTIME: '101500' },
            { BNAME: 'LOCKED1', USTYP: 'A', UFLAG: '64', GLTGV: '20260101', GLTGB: '99991231', TRDAT: '20261201', LTIME: '090000' }
          ];
        }
        if (table === 'USER_ADDR') {
          return [{ BNAME: 'JSMITH', NAME_TEXTC: 'John Smith' }];
        }
        if (table === 'AGR_USERS') {
          return [
            { UNAME: 'JSMITH', AGR_NAME: 'Z_COMP_WM', FROM_DAT: '20260101', TO_DAT: '20261231', EXCLUDE: '' },
            { UNAME: 'JSMITH', AGR_NAME: 'Z_EXCLUDED_ROLE', FROM_DAT: '20260101', TO_DAT: '20261231', EXCLUDE: 'X' }
          ];
        }
        if (table === 'AGR_AGRS') {
          return [{ AGR_NAME: 'Z_COMP_WM', CHILD_AGR: 'Z_SD_DISPATCH' }];
        }
        if (table === 'AGR_1252') {
          return [
            { AGR_NAME: 'Z_SD_DISPATCH', VARBL: '$WERKS', LOW: '1120', HIGH: '' },
            { AGR_NAME: 'Z_SD_DISPATCH', VARBL: '$WERKS', LOW: '1130', HIGH: '' },
            { AGR_NAME: 'Z_SD_DISPATCH', VARBL: '$LGNUM', LOW: 'W01', HIGH: '' }
          ];
        }
        return [];
      })
    };

    const reader = new SapAuthorizationReader({ rfcClient, pageSize: 500, retryDelays: [0] });
    expect(reader.isRfcAvailable()).toBe(true);

    const users = await reader.readAllUsersViaRfc();
    expect(users).toHaveLength(2);
    expect(users[0]).toMatchObject({ username: 'JSMITH', fullName: 'John Smith', userType: 'A', uflag: 0, isLocked: false, lifecycleVerified: true });
    expect(users[1]).toMatchObject({ username: 'LOCKED1', uflag: 64, isLocked: true });

    const roles = await reader.readUserRolesViaRfc();
    expect(roles.get('JSMITH').map((r) => r.name)).toEqual(['Z_COMP_WM', 'Z_SD_DISPATCH']);

    const scopes = await reader.readRoleOrgScopesViaRfc(['Z_SD_DISPATCH']);
    expect(scopes.get('Z_SD_DISPATCH')).toEqual({
      plants: ['1120', '1130'],
      warehouses: ['W01'],
      dimensions: { PLANT: ['1120', '1130'], WAREHOUSE: ['W01'] }
    });
    expect(readCalls.some((c) => c.table === 'USR02')).toBe(true);
  });

  test('falls back to /sap/opu/odata/iwfnd/USERSERVICE HTTP OData with transient retries when RFC is unavailable', async () => {
    let roleAttempt = 0;
    const httpClient = {
      get: jest.fn(async (reqPath) => {
        if (reqPath.includes('/UserCollection?')) {
          return {
            status: 200,
            data: {
              d: {
                results: [
                  { username: 'KISHANSHIYAL', fullname: 'Kishan Shiyal', firstname: 'Kishan', lastname: 'Shiyal' }
                ]
              }
            }
          };
        }
        if (reqPath.includes("/UserCollection('KISHANSHIYAL')/roles")) {
          roleAttempt += 1;
          if (roleAttempt === 1) {
            const err = new Error('HTTP 503');
            err.status = 503;
            throw err;
          }
          return {
            status: 200,
            data: {
              d: {
                results: [
                  { agr_name: 'ZPP_MANAGER_1130', agr_text: 'PP Manager', from_dat: '/Date(1749772800000)/', to_dat: '/Date(253402214400000)/' }
                ]
              }
            }
          };
        }
        throw new Error(`Unexpected path: ${reqPath}`);
      })
    };

    const reader = new SapAuthorizationReader({
      rfcClient: { isAvailable: () => false },
      httpClient,
      retryDelays: [1]
    });
    expect(reader.isRfcAvailable()).toBe(false);

    const { users, rolesByUser } = await reader.readAllUsersAndRolesViaHttp();
    expect(roleAttempt).toBe(2);
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({ username: 'KISHANSHIYAL', fullName: 'Kishan Shiyal', lifecycleVerified: false });
    expect(rolesByUser.get('KISHANSHIYAL')).toEqual([
      { name: 'ZPP_MANAGER_1130', description: 'PP Manager', validFrom: '20250613', validTo: '99991231' }
    ]);
  });
});
