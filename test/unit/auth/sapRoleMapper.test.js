'use strict';

const {
  DEFAULT_SAP_ROLE_PREFIX,
  getSapRolePrefix,
  matchKnownRole,
  loadRoleMap,
  mapRoles,
  parseAdminUsers,
  fetchAndMapRoles,
  isRoleAssignmentValidToday,
} = require('../../../srv/auth/sapRoleMapper');

describe('Unit: sapRoleMapper (Prefix-based SAP PFCG role mapping + optional role-map.json)', () => {
  const sampleMap = {
    Z_SPECIAL_MGR: ['SalesManager'],
    Z_SPECIAL_ADMIN: ['Admin', 'Viewer']
  };

  const makeFs = (content) => ({
    readFileSync: (_p) => {
      if (content === null) {
        const err = new Error('ENOENT');
        err.code = 'ENOENT';
        throw err;
      }
      return content;
    }
  });

  describe('getSapRolePrefix', () => {
    it('returns default prefix ZAPP_ when unset', () => {
      expect(getSapRolePrefix({})).toBe(DEFAULT_SAP_ROLE_PREFIX);
      expect(getSapRolePrefix({})).toBe('ZAPP_');
    });

    it('returns custom prefix when APP_SAP_ROLE_PREFIX is set', () => {
      expect(getSapRolePrefix({ APP_SAP_ROLE_PREFIX: 'SAP_APP_' })).toBe('SAP_APP_');
      expect(getSapRolePrefix({ APP_SAP_ROLE_PREFIX: '' })).toBe('');
    });
  });

  describe('matchKnownRole', () => {
    it('matches exact and case-insensitive role names', () => {
      expect(matchKnownRole('Viewer')).toBe('Viewer');
      expect(matchKnownRole('VIEWER')).toBe('Viewer');
      expect(matchKnownRole('viewer')).toBe('Viewer');
      expect(matchKnownRole('SalesManager')).toBe('SalesManager');
      expect(matchKnownRole('SALESMANAGER')).toBe('SalesManager');
      expect(matchKnownRole('salesmanager')).toBe('SalesManager');
    });

    it('matches underscore-separated role names case-insensitively', () => {
      expect(matchKnownRole('SALES_MANAGER')).toBe('SalesManager');
      expect(matchKnownRole('warehouse_clerk')).toBe('WarehouseClerk');
      expect(matchKnownRole('PURCHASING_MANAGER')).toBe('PurchasingManager');
      expect(matchKnownRole('sap_logs_reader')).toBe('SapLogsReader');
    });

    it('returns null for unknown role suffixes', () => {
      expect(matchKnownRole('SUPERUSER')).toBeNull();
      expect(matchKnownRole('UNKNOWN')).toBeNull();
      expect(matchKnownRole('')).toBeNull();
    });
  });

  describe('loadRoleMap', () => {
    it('returns null when file does not exist (ENOENT)', () => {
      const fsImpl = makeFs(null);
      expect(loadRoleMap('/fake/absent.json', fsImpl)).toBeNull();
    });

    it('returns null when file is empty or {}', () => {
      expect(loadRoleMap('/fake/empty.json', makeFs('   '))).toBeNull();
      expect(loadRoleMap('/fake/empty.json', makeFs('{}'))).toBeNull();
    });

    describe('the shipped config/role-map.json', () => {
      const shipped = JSON.parse(require('fs').readFileSync(require('path').resolve(__dirname, '../../../config/role-map.json'), 'utf8'));
      const KNOWN = ['Viewer', 'PurchasingManager', 'SalesRepresentative', 'SalesManager', 'WarehouseClerk', 'WarehouseManager', 'SapLogsReader', 'MaintenanceUser'];

      it('loads, grants known roles only, never Admin, and always Viewer next to the functional role', () => {
        expect(loadRoleMap()).toEqual(shipped);
        for (const [sapRole, appRoles] of Object.entries(shipped)) {
          expect(sapRole).toMatch(/^[A-Z0-9_:/-]+$/);
          expect(appRoles).not.toContain('Admin');
          expect(appRoles).toContain('Viewer');
          for (const role of appRoles) expect(KNOWN).toContain(role);
        }
      });

      it('holds no sample names', () => {
        for (const name of ['Z_APP_SALES_MGR', 'Z_APP_WH_CLERK', 'Z_APP_PURCHASING']) {
          expect(shipped[name]).toBeUndefined();
          expect(mapRoles('JSMITH', [name], shipped, {})).toBeNull();
        }
      });

      it('maps the sales and purchase group roles as decided on 2026-11-24 (L1 is the senior level)', () => {
        expect(mapRoles('U', ['Z_SALES_GROUP_L1'], shipped, {})).toEqual(['Viewer', 'SalesManager']);
        expect(mapRoles('U', ['Z_SAP_BR_SALES_MANAGER'], shipped, {})).toEqual(['Viewer', 'SalesManager']);
        for (const level of ['Z_SALES_GROUP_L2', 'Z_SALES_GROUP_L3']) {
          expect(mapRoles('U', [level], shipped, {})).toEqual(['Viewer', 'SalesRepresentative']);
        }
        for (const level of ['Z_PURCHASE_GROUP_L1', 'Z_PURCHASE_GROUP_L1_101_HOD', 'Z_PURCHASE_GROUP_L2', 'Z_PURCHASE_GROUP_L3']) {
          expect(mapRoles('U', [level], shipped, {})).toEqual(['Viewer', 'PurchasingManager']);
        }
        for (const wmRole of ['ZWM_WM_ALL', 'Z_WM_STOCK_ENGG']) {
          expect(mapRoles('U', [wmRole], shipped, {})).toEqual(['Viewer', 'WarehouseClerk']);
        }
        expect(mapRoles('U', ['Z_F1511A'], shipped, {})).toEqual(['Viewer', 'MaintenanceUser']);
      });

      it('unions the roles of a user who holds several group roles, and leaves other SAP roles out', () => {
        const roles = mapRoles('U', ['Z_GENERAL_ALL_TCODE', 'Z_SALES_GROUP_L3', 'Z_PURCHASE_GROUP_L2', 'ZSU53'], shipped, {});
        expect(roles.sort()).toEqual(['PurchasingManager', 'SalesRepresentative', 'Viewer']);
        expect(mapRoles('U', ['Z_GENERAL_ALL_TCODE', 'ZSU53'], shipped, {})).toBeNull();
      });

      it('still cannot make anybody Admin, and the ZAPP_ prefix keeps working next to it', () => {
        expect(mapRoles('U', ['Z_SALES_GROUP_L1', 'ZAPP_ADMIN'], shipped, { APP_ADMIN_USERS: 'u' })).toEqual(['Viewer', 'SalesManager']);
        expect(mapRoles('U', ['ZAPP_WAREHOUSEMANAGER', 'Z_PURCHASE_GROUP_L1'], shipped, {}).sort()).toEqual(['PurchasingManager', 'Viewer', 'WarehouseManager']);
      });
    });

    it('parses valid role-map JSON when file exists', () => {
      const fsImpl = makeFs(JSON.stringify(sampleMap));
      expect(loadRoleMap('/fake/role-map.json', fsImpl)).toEqual(sampleMap);
    });

    it('throws when role-map contains invalid JSON', () => {
      const fsImpl = makeFs('{bad-json');
      expect(() => loadRoleMap('/fake/role-map.json', fsImpl)).toThrow(/invalid JSON/);
    });

    it('throws when mapping contains unknown app roles', () => {
      const fsImpl = makeFs('{"Z_ROLE": ["SuperDuperUser"]}');
      expect(() => loadRoleMap('/fake/role-map.json', fsImpl)).toThrow(/unknown app role/);
    });
  });

  describe('parseAdminUsers', () => {
    it('returns empty set when APP_ADMIN_USERS is unset or empty', () => {
      expect(parseAdminUsers({})).toEqual(new Set());
      expect(parseAdminUsers({ APP_ADMIN_USERS: '  ' })).toEqual(new Set());
    });

    it('parses comma-separated list of usernames in lower-case', () => {
      const result = parseAdminUsers({ APP_ADMIN_USERS: 'MADMIN, Khushal, Alice ' });
      expect(result.has('madmin')).toBe(true);
      expect(result.has('khushal')).toBe(true);
      expect(result.has('alice')).toBe(true);
      expect(result.has('bob')).toBe(false);
    });
  });

  describe('mapRoles — prefix matching and role union', () => {
    it('grants app role for default prefix match ZAPP_<ROLE>', () => {
      const roles = mapRoles('jsmith', ['ZAPP_SalesManager'], null, {});
      expect(roles).toEqual(['SalesManager']);
    });

    it('grants union of multiple matched SAP roles', () => {
      const roles = mapRoles('jsmith', ['ZAPP_SalesManager', 'ZAPP_WarehouseClerk'], null, {});
      expect(roles).toEqual(expect.arrayContaining(['SalesManager', 'WarehouseClerk']));
      expect(roles).toHaveLength(2);
    });

    it('handles case-insensitivity and underscore variants in prefix and suffix', () => {
      expect(mapRoles('user1', ['zapp_viewer'], null, {})).toEqual(['Viewer']);
      expect(mapRoles('user1', ['ZAPP_SALESMANAGER'], null, {})).toEqual(['SalesManager']);
      expect(mapRoles('user1', ['ZAPP_SALES_MANAGER'], null, {})).toEqual(['SalesManager']);
      expect(mapRoles('user1', ['ZAPP_WAREHOUSE_CLERK'], null, {})).toEqual(['WarehouseClerk']);
    });

    it('supports custom prefix via APP_SAP_ROLE_PREFIX', () => {
      const env = { APP_SAP_ROLE_PREFIX: 'CUSTOM_' };
      const roles = mapRoles('user1', ['CUSTOM_SalesManager', 'ZAPP_Viewer'], null, env);
      expect(roles).toEqual(['SalesManager']);
    });

    it('ignores SAP roles with unknown suffix and returns null when no roles match', () => {
      expect(mapRoles('user1', ['ZAPP_UNKNOWN_ROLE'], null, {})).toBeNull();
      expect(mapRoles('user1', ['SAP_ALL', 'S_A.DEVELOP'], null, {})).toBeNull();
    });

    it('keeps valid matched roles when an unknown role suffix is also present', () => {
      const roles = mapRoles('user1', ['ZAPP_Viewer', 'ZAPP_UNKNOWN_ROLE', 'SAP_ALL'], null, {});
      expect(roles).toEqual(['Viewer']);
    });

    it('uses role-map.json as an optional override when provided', () => {
      const overrideMap = {
        Z_SPECIAL_MGR: ['SalesManager'],
        ZAPP_VIEWER: ['WarehouseClerk'] // overrides standard prefix mapping
      };
      const roles = mapRoles('user1', ['Z_SPECIAL_MGR', 'ZAPP_VIEWER'], overrideMap, {});
      expect(roles).toEqual(expect.arrayContaining(['SalesManager', 'WarehouseClerk']));
    });
  });

  describe('mapRoles — Admin guard', () => {
    it('never grants Admin through prefix match unless user is in APP_ADMIN_USERS', () => {
      const roles = mapRoles('regularuser', ['ZAPP_Admin', 'ZAPP_Viewer'], null, {});
      expect(roles).not.toContain('Admin');
      expect(roles).toEqual(['Viewer']);
    });

    it('returns null if the only matched role was Admin and user is not in APP_ADMIN_USERS', () => {
      const roles = mapRoles('regularuser', ['ZAPP_Admin'], null, {});
      expect(roles).toBeNull();
    });

    it('a ZAPP_Admin SAP role never grants Admin, not even for a user in APP_ADMIN_USERS: mapping knows no Admin', () => {
      const env = { APP_ADMIN_USERS: 'adminuser,other' };
      expect(mapRoles('adminuser', ['ZAPP_Admin', 'ZAPP_Viewer'], null, env)).toEqual(['Viewer']);
      expect(mapRoles('regularuser', ['ZAPP_ADMIN', 'zapp_admin'], null, {})).toBeNull();
      expect(matchKnownRole('Admin')).toBeNull();
      expect(matchKnownRole('ADMIN')).toBeNull();
    });

    it('unions every matching ZAPP_ role, whatever the case of the SAP role name', () => {
      const roles = mapRoles('jsmith', ['ZAPP_SALESMANAGER', 'zapp_WarehouseClerk', 'ZAPP_SAPLOGSREADER', 'SAP_ALL', 'ZAPP_SALESMANAGER'], null, {});
      expect(roles.sort()).toEqual(['SalesManager', 'SapLogsReader', 'WarehouseClerk']);
    });

    it('never grants Admin through role-map.json either', () => {
      const map = { Z_SUPER: ['Admin', 'Viewer'], Z_ONLY_ADMIN: ['Admin'] };
      expect(mapRoles('adminuser', ['Z_SUPER'], map, { APP_ADMIN_USERS: 'adminuser' })).toEqual(['Viewer']);
      expect(mapRoles('regularuser', ['Z_ONLY_ADMIN'], map, {})).toBeNull();
    });

    it('never grants Admin through role-map override unless user is in APP_ADMIN_USERS', () => {
      const roles = mapRoles('regularuser', ['Z_SPECIAL_ADMIN'], sampleMap, {});
      expect(roles).not.toContain('Admin');
      expect(roles).toEqual(['Viewer']);
    });
  });

  describe('fetchAndMapRoles', () => {
    it('resolves mapped roles via prefix matching when role-map file does not exist', async () => {
      const mockFetch = jest.fn().mockResolvedValue({
        roles: [{ name: 'ZAPP_SalesManager' }, { name: 'ZAPP_PurchasingManager' }]
      });
      const fsImpl = makeFs(null); // role-map does not exist

      const roles = await fetchAndMapRoles('jsmith', mockFetch, {}, '/fake/absent.json', fsImpl);
      expect(roles).toEqual(expect.arrayContaining(['SalesManager', 'PurchasingManager']));
      expect(mockFetch).toHaveBeenCalledWith('jsmith');
    });

    it('falls back to APP_DEFAULT_ROLES when no SAP roles match prefix or map', async () => {
      const mockFetch = jest.fn().mockResolvedValue({
        roles: [{ name: 'SAP_ALL' }, { name: 'ZAPP_NONEXISTENT' }]
      });
      const fsImpl = makeFs(null);
      const env = { APP_DEFAULT_ROLES: 'Viewer' };

      const roles = await fetchAndMapRoles('jsmith', mockFetch, env, '/fake/absent.json', fsImpl);
      expect(roles).toEqual(['Viewer']);
    });

    it('falls back to APP_DEFAULT_ROLES when BAPI call throws (RFC failure, timeout)', async () => {
      const mockFetch = jest.fn().mockRejectedValue(new Error('RFC_TIMEOUT: connection timed out'));
      const fsImpl = makeFs(null);
      const env = { APP_DEFAULT_ROLES: 'Viewer' };

      const roles = await fetchAndMapRoles('jsmith', mockFetch, env, '/fake/absent.json', fsImpl);
      expect(roles).toEqual(['Viewer']);
    });

    it('falls back to APP_DEFAULT_ROLES when fetchDetail is not a function', async () => {
      const fsImpl = makeFs(null);
      const env = { APP_DEFAULT_ROLES: 'Viewer' };

      const roles = await fetchAndMapRoles('jsmith', null, env, '/fake/absent.json', fsImpl);
      expect(roles).toEqual(['Viewer']);
    });

    it('Admin comes from APP_ADMIN_USERS only, whatever SAP returns', async () => {
      const zappAdmin = jest.fn().mockResolvedValue({ roles: [{ name: 'ZAPP_Admin' }] });
      const fsImpl = makeFs(null);

      // A ZAPP_Admin SAP role grants nothing: the user gets the defaults.
      expect(await fetchAndMapRoles('regularuser', zappAdmin, { APP_DEFAULT_ROLES: 'Viewer' }, '/fake/absent.json', fsImpl)).toEqual(['Viewer']);

      // A user named in APP_ADMIN_USERS gets Admin on top of the SAP roles, with or without an SAP role for it...
      const sales = jest.fn().mockResolvedValue({ roles: [{ name: 'ZAPP_SALESMANAGER' }] });
      expect(await fetchAndMapRoles('AdminUser', sales, { APP_ADMIN_USERS: 'adminuser' }, '/fake/absent.json', fsImpl)).toEqual(['SalesManager', 'Admin']);
      expect(await fetchAndMapRoles('adminuser', zappAdmin, { APP_ADMIN_USERS: 'adminuser' }, '/fake/absent.json', fsImpl)).toEqual(['Viewer', 'Admin']);

      // ...and keeps it when SAP cannot be asked, while everybody else gets the defaults only.
      const down = jest.fn().mockRejectedValue(new Error('RFC_TIMEOUT'));
      expect(await fetchAndMapRoles('adminuser', down, { APP_ADMIN_USERS: 'adminuser' }, '/fake/absent.json', fsImpl)).toEqual(['Viewer', 'Admin']);
      expect(await fetchAndMapRoles('regularuser', down, { APP_ADMIN_USERS: 'adminuser' }, '/fake/absent.json', fsImpl)).toEqual(['Viewer']);
      expect(await fetchAndMapRoles('regularuser', null, { APP_ADMIN_USERS: 'adminuser', APP_DEFAULT_ROLES: 'SalesRepresentative' }, '/fake/absent.json', fsImpl)).toEqual(['SalesRepresentative']);
    });

    it('logs a warning that names the user when no role matches and when the BAPI fails, and never a password', async () => {
      const LOG = require('../../../srv/common/logger')('auth');
      const warn = jest.spyOn(LOG, 'warn').mockImplementation(() => {});
      const fsImpl = makeFs(null);
      try {
        await fetchAndMapRoles('JSmith', jest.fn().mockResolvedValue({ roles: [{ name: 'SAP_ALL' }] }), {}, '/fake/absent.json', fsImpl);
        expect(warn).toHaveBeenLastCalledWith(expect.stringMatching(/No SAP role matched.*'jsmith'.*APP_DEFAULT_ROLES/));

        await fetchAndMapRoles('JSmith', jest.fn().mockRejectedValue(new Error('RFC_TIMEOUT')), { S4_PASSWORD: 'made-up-connection-password' }, '/fake/absent.json', fsImpl);
        expect(warn).toHaveBeenLastCalledWith(expect.stringMatching(/BAPI_USER_GET_DETAIL for 'jsmith' failed: RFC_TIMEOUT.*APP_DEFAULT_ROLES/));

        await fetchAndMapRoles('JSmith', jest.fn().mockResolvedValue({ roles: [{ name: 'ZAPP_ADMIN' }] }), {}, '/fake/absent.json', fsImpl);
        expect(warn.mock.calls.some(([text]) => /ZAPP_ADMIN.*'jsmith'.*do not grant Admin/.test(text))).toBe(true);

        expect(JSON.stringify(warn.mock.calls)).not.toContain('made-up-connection-password');
      } finally {
        warn.mockRestore();
      }
    });

    it('counts only SAP role assignments valid today (ignores expired and future-dated roles)', async () => {
      const today = new Date();
      const formatYmd = (d) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
      const yesterday = new Date(today); yesterday.setDate(today.getDate() - 1);
      const tomorrow = new Date(today); tomorrow.setDate(today.getDate() + 1);

      expect(isRoleAssignmentValidToday({ name: 'Z_F1511A', validFrom: '20250522', validTo: '99991231' }, today)).toBe(true);
      expect(isRoleAssignmentValidToday({ name: 'Z_F1511A', validFrom: '00000000', validTo: '00000000' }, today)).toBe(true);
      expect(isRoleAssignmentValidToday({ name: 'Z_F1511A', validFrom: '20200101', validTo: formatYmd(yesterday) }, today)).toBe(false);
      expect(isRoleAssignmentValidToday({ name: 'Z_F1511A', validFrom: formatYmd(tomorrow), validTo: '99991231' }, today)).toBe(false);
      expect(isRoleAssignmentValidToday({ name: 'Z_F1511A', validFrom: 'bad-date', validTo: '99991231' }, today)).toBe(false);

      const fsImpl = makeFs(JSON.stringify({
        Z_F1511A: ['Viewer', 'MaintenanceUser'],
        Z_PURCHASE_GROUP_L1: ['Viewer', 'PurchasingManager']
      }));
      const mockFetch = jest.fn().mockResolvedValue({
        roles: [
          { name: 'Z_F1511A', validFrom: '20250522', validTo: formatYmd(yesterday) }, // expired
          { name: 'Z_PURCHASE_GROUP_L1', validFrom: formatYmd(tomorrow), validTo: '99991231' } // future
        ]
      });
      const roles = await fetchAndMapRoles('naresh', mockFetch, { APP_DEFAULT_ROLES: 'Viewer' }, '/fake/role-map.json', fsImpl);
      expect(roles).toEqual(['Viewer']);
    });
  });
});
