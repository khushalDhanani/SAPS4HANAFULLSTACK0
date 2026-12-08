'use strict';

const mapper = require('../../../srv/auth/sapRoleMapper');
const {
  loadRoleMap,
  mapRoles,
  parseAdminUsers,
  fetchAndMapRoles,
  fetchAndMapRolesDetailed,
  isSapDatePast,
  isRoleAssignmentValidToday,
} = mapper;

describe('Unit: sapRoleMapper (exact SAP role names through config/role-map.json)', () => {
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

  const formatYmd = (d) => `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
  const daysFromToday = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return d; };

  describe('no prefix or pattern mapping', () => {
    it('exports no prefix helpers any more', () => {
      expect(mapper.getSapRolePrefix).toBeUndefined();
      expect(mapper.matchKnownRole).toBeUndefined();
      expect(mapper.DEFAULT_SAP_ROLE_PREFIX).toBeUndefined();
    });

    it('maps no ZAPP_<Role> SAP role without an exact role-map.json entry, whatever APP_SAP_ROLE_PREFIX says', () => {
      expect(mapRoles('u', ['ZAPP_SalesManager', 'ZAPP_WAREHOUSE_CLERK', 'zapp_viewer'], null)).toBeNull();
      expect(mapRoles('u', ['CUSTOM_SalesManager'], null)).toBeNull();
      expect(mapRoles('u', ['ZAPP_SALESMANAGER'], { ZAPP_SALESMANAGER: ['SalesManager'] })).toEqual(['SalesManager']);
    });
  });

  describe('loadRoleMap', () => {
    it('returns null when file does not exist (ENOENT)', () => {
      expect(loadRoleMap('/fake/absent.json', makeFs(null))).toBeNull();
    });

    it('returns null when file is empty or {}', () => {
      expect(loadRoleMap('/fake/empty.json', makeFs('   '))).toBeNull();
      expect(loadRoleMap('/fake/empty.json', makeFs('{}'))).toBeNull();
    });

    describe('the shipped config/role-map.json', () => {
      const shipped = JSON.parse(require('fs').readFileSync(require('path').resolve(__dirname, '../../../config/role-map.json'), 'utf8'));
      const KNOWN = ['Viewer', 'PurchasingManager', 'SalesRepresentative', 'SalesRepresentativeNoBilling', 'SalesManager', 'WarehouseClerk', 'WarehouseManager', 'SapLogsReader', 'MaintenanceUser'];

      it('loads, grants known roles only, never Admin, and Viewer only on its own (audit F8, 2026-12-08)', () => {
        expect(loadRoleMap()).toEqual(shipped);
        for (const [sapRole, appRoles] of Object.entries(shipped)) {
          expect(sapRole).toMatch(/^[A-Z0-9_:/-]+$/);
          expect(sapRole).not.toMatch(/[*?]/); // no wildcards
          expect(appRoles).not.toContain('Admin');
          // A business mapping reads its own module only; Viewer stays for the read-only SAP roles alone.
          if (appRoles.includes('Viewer')) expect(appRoles).toEqual(['Viewer']);
          for (const role of appRoles) expect(KNOWN).toContain(role);
        }
      });

      it('holds no sample names', () => {
        for (const name of ['Z_APP_SALES_MGR', 'Z_APP_WH_CLERK', 'Z_APP_PURCHASING']) {
          expect(shipped[name]).toBeUndefined();
          expect(mapRoles('JSMITH', [name], shipped)).toBeNull();
        }
      });

      it('maps every module role to its own module only (least privilege)', () => {
        expect(mapRoles('U', ['Z_SALES_GROUP_L1'], shipped)).toEqual(['SalesManager']);
        // AGR_1251 check 2026-12-04: these two hold no create/change authorization in SAP -> Viewer only.
        for (const readOnly of ['Z_SAP_BR_SALES_MANAGER', 'Z_WM_STOCK_ENGG']) {
          expect(mapRoles('U', [readOnly], shipped)).toEqual(['Viewer']);
        }
        for (const level of ['Z_SALES_GROUP_L2', 'Z_SALES_GROUP_L3']) {
          expect(mapRoles('U', [level], shipped)).toEqual(['SalesRepresentative']);
        }
        expect(mapRoles('U', ['ZSD_CREAMS'], shipped)).toEqual(['SalesRepresentativeNoBilling']);
        for (const level of ['Z_PURCHASE_GROUP_L1', 'Z_PURCHASE_GROUP_L1_101_HOD', 'Z_PURCHASE_GROUP_L2', 'Z_PURCHASE_GROUP_L3']) {
          expect(mapRoles('U', [level], shipped)).toEqual(['PurchasingManager']);
        }
        for (const wmRole of ['ZWM_WM_ALL', 'Z_SD_DISPATCH', 'Z_SD_DISPATCH_ASCL']) {
          expect(mapRoles('U', [wmRole], shipped)).toEqual(['WarehouseClerk']);
        }
        for (const pmRole of ['Z_F1511A', 'Z_PLANT_MAINTENANCE_GROUP_L2', 'Z_PM_L2_MECH', 'Z_PLANT_MAINTENANCE_GROUP_L3',
          'Z_PM_GROUP_L1_8202', 'Z_PM_GROUP_L1_8203', 'Z_PM_GROUP_L1_ASCL', 'Z_PM_GROUP_L1_HW', 'Z_PM_GROUP_L1_PANOLI', 'Z_PM_L1_MNG', 'ZPP_PMREQ']) {
          expect(mapRoles('U', [pmRole], shipped)).toEqual(['MaintenanceUser']);
        }
      });

      it('unions the roles of a user who holds several group roles, and leaves other SAP roles out', () => {
        const roles = mapRoles('U', ['Z_GENERAL_ALL_TCODE', 'Z_SALES_GROUP_L3', 'Z_PURCHASE_GROUP_L2', 'ZSU53'], shipped);
        expect(roles.sort()).toEqual(['PurchasingManager', 'SalesRepresentative']);
        expect(mapRoles('U', ['Z_GENERAL_ALL_TCODE', 'ZSU53'], shipped)).toBeNull();
      });

      it('cannot make anybody Admin, and ZAPP_ names next to it grant nothing', () => {
        expect(mapRoles('U', ['Z_SALES_GROUP_L1', 'ZAPP_ADMIN'], shipped)).toEqual(['SalesManager']);
        expect(mapRoles('U', ['ZAPP_WAREHOUSEMANAGER', 'Z_PURCHASE_GROUP_L1'], shipped)).toEqual(['PurchasingManager']);
      });
    });

    it('parses valid role-map JSON when file exists', () => {
      expect(loadRoleMap('/fake/role-map.json', makeFs(JSON.stringify(sampleMap)))).toEqual(sampleMap);
    });

    it('throws when role-map contains invalid JSON', () => {
      expect(() => loadRoleMap('/fake/role-map.json', makeFs('{bad-json'))).toThrow(/invalid JSON/);
    });

    it('throws when mapping contains unknown app roles', () => {
      expect(() => loadRoleMap('/fake/role-map.json', makeFs('{"Z_ROLE": ["SuperDuperUser"]}'))).toThrow(/unknown app role/);
    });
  });

  describe('parseAdminUsers', () => {
    it('returns empty set when APP_ADMIN_USERS is unset or empty', () => {
      expect(parseAdminUsers({})).toEqual(new Set());
      expect(parseAdminUsers({ APP_ADMIN_USERS: '  ' })).toEqual(new Set());
    });

    it('parses comma-separated list of usernames in lower-case', () => {
      const result = parseAdminUsers({ APP_ADMIN_USERS: 'MADMIN, Alice ' });
      expect(result.has('madmin')).toBe(true);
      expect(result.has('alice')).toBe(true);
      expect(result.has('bob')).toBe(false);
    });
  });

  describe('mapRoles', () => {
    it('matches the exact SAP role name, also when SAP returns it in lower case', () => {
      expect(mapRoles('u', ['Z_SPECIAL_MGR'], sampleMap)).toEqual(['SalesManager']);
      expect(mapRoles('u', ['z_special_mgr'], sampleMap)).toEqual(['SalesManager']);
      expect(mapRoles('u', ['Z_SPECIAL'], sampleMap)).toBeNull();
    });

    it('returns null when no role matches', () => {
      expect(mapRoles('u', ['SAP_ALL', 'S_A.DEVELOP'], sampleMap)).toBeNull();
      expect(mapRoles('u', [], null)).toBeNull();
    });

    it('never grants Admin through role-map.json', () => {
      const map = { Z_SUPER: ['Admin', 'Viewer'], Z_ONLY_ADMIN: ['Admin'] };
      expect(mapRoles('adminuser', ['Z_SUPER'], map)).toEqual(['Viewer']);
      expect(mapRoles('regularuser', ['Z_ONLY_ADMIN'], map)).toBeNull();
      expect(mapRoles('regularuser', ['Z_SPECIAL_ADMIN'], sampleMap)).toEqual(['Viewer']);
    });
  });

  describe('isSapDatePast', () => {
    it('is true only for a bound before today; no bound means no end', () => {
      expect(isSapDatePast(formatYmd(daysFromToday(-1)))).toBe(true);
      expect(isSapDatePast(formatYmd(new Date()))).toBe(false);
      expect(isSapDatePast(formatYmd(daysFromToday(1)))).toBe(false);
      expect(isSapDatePast(null)).toBe(false);
      expect(isSapDatePast('00000000')).toBe(false);
      expect(isSapDatePast('not-a-date')).toBe(true); // an unreadable bound ends the session
    });
  });

  describe('fetchAndMapRoles / fetchAndMapRolesDetailed', () => {
    const map = makeFs(JSON.stringify({
      Z_SALES: ['Viewer', 'SalesManager'],
      Z_PM: ['Viewer', 'MaintenanceUser'],
      Z_ONLY_ADMIN: ['Admin']
    }));

    it('resolves the mapped roles of the SAP roles valid today', async () => {
      const mockFetch = jest.fn().mockResolvedValue({ roles: [{ name: 'Z_SALES' }, { name: 'SAP_ALL' }] });
      expect(await fetchAndMapRoles('jsmith', mockFetch, {}, '/fake/role-map.json', map)).toEqual(['Viewer', 'SalesManager']);
      expect(mockFetch).toHaveBeenCalledWith('jsmith');
    });

    it('reports the earliest end date of the mapped SAP roles, ignoring unmapped and unbounded ones', async () => {
      const in5 = formatYmd(daysFromToday(5));
      const in30 = formatYmd(daysFromToday(30));
      const mockFetch = jest.fn().mockResolvedValue({
        roles: [
          { name: 'Z_SALES', validFrom: '20200101', validTo: in30 },
          { name: 'Z_PM', validFrom: '20200101', validTo: in5 },
          { name: 'SAP_ALL', validFrom: '20200101', validTo: formatYmd(daysFromToday(1)) } // not mapped: no effect
        ]
      });
      const result = await fetchAndMapRolesDetailed('jsmith', mockFetch, {}, '/fake/role-map.json', map);
      expect(result.roles.sort()).toEqual(['MaintenanceUser', 'SalesManager', 'Viewer']);
      expect(result.validUntil).toBe(in5);

      const unbounded = jest.fn().mockResolvedValue({ roles: [{ name: 'Z_SALES', validFrom: '20200101', validTo: '99991231' }, { name: 'Z_PM', validTo: '00000000' }] });
      expect((await fetchAndMapRolesDetailed('jsmith', unbounded, {}, '/fake/role-map.json', map)).validUntil).toBe('99991231');
    });

    it('has no end date and no plant / warehouse scope on a fallback to APP_DEFAULT_ROLES', async () => {
      const down = jest.fn().mockRejectedValue(new Error('RFC_TIMEOUT'));
      expect(await fetchAndMapRolesDetailed('jsmith', down, {}, '/fake/role-map.json', map)).toEqual({ roles: ['Viewer'], validUntil: null, scope: { plants: [], warehouses: [] } });
    });

    it('falls back to APP_DEFAULT_ROLES when no SAP role is in role-map.json (ZAPP_ names included)', async () => {
      const mockFetch = jest.fn().mockResolvedValue({ roles: [{ name: 'SAP_ALL' }, { name: 'ZAPP_SALESMANAGER' }] });
      expect(await fetchAndMapRoles('jsmith', mockFetch, { APP_DEFAULT_ROLES: 'Viewer' }, '/fake/absent.json', makeFs(null))).toEqual(['Viewer']);
    });

    it('falls back to APP_DEFAULT_ROLES when BAPI call throws (RFC failure, timeout)', async () => {
      const mockFetch = jest.fn().mockRejectedValue(new Error('RFC_TIMEOUT: connection timed out'));
      expect(await fetchAndMapRoles('jsmith', mockFetch, { APP_DEFAULT_ROLES: 'Viewer' }, '/fake/role-map.json', map)).toEqual(['Viewer']);
    });

    it('falls back to APP_DEFAULT_ROLES when fetchDetail is not a function', async () => {
      expect(await fetchAndMapRoles('jsmith', null, { APP_DEFAULT_ROLES: 'Viewer' }, '/fake/role-map.json', map)).toEqual(['Viewer']);
    });

    it('Admin comes from APP_ADMIN_USERS only, whatever SAP returns', async () => {
      const onlyAdmin = jest.fn().mockResolvedValue({ roles: [{ name: 'Z_ONLY_ADMIN' }] });
      expect(await fetchAndMapRoles('regularuser', onlyAdmin, { APP_DEFAULT_ROLES: 'Viewer' }, '/fake/role-map.json', map)).toEqual(['Viewer']);

      const sales = jest.fn().mockResolvedValue({ roles: [{ name: 'Z_SALES' }] });
      expect(await fetchAndMapRoles('AdminUser', sales, { APP_ADMIN_USERS: 'adminuser' }, '/fake/role-map.json', map)).toEqual(['Viewer', 'SalesManager', 'Admin']);
      expect(await fetchAndMapRoles('adminuser', onlyAdmin, { APP_ADMIN_USERS: 'adminuser' }, '/fake/role-map.json', map)).toEqual(['Viewer', 'Admin']);

      const down = jest.fn().mockRejectedValue(new Error('RFC_TIMEOUT'));
      expect(await fetchAndMapRoles('adminuser', down, { APP_ADMIN_USERS: 'adminuser' }, '/fake/role-map.json', map)).toEqual(['Viewer', 'Admin']);
      expect(await fetchAndMapRoles('regularuser', down, { APP_ADMIN_USERS: 'adminuser' }, '/fake/role-map.json', map)).toEqual(['Viewer']);
      expect(await fetchAndMapRoles('regularuser', null, { APP_ADMIN_USERS: 'adminuser', APP_DEFAULT_ROLES: 'SalesRepresentative' }, '/fake/role-map.json', map)).toEqual(['SalesRepresentative']);

      const secMap = makeFs(JSON.stringify({ Z_SEC_ADMIN: ['SecurityAdmin'], Z_SEC_AUD: ['SecurityAuditor'], Z_SALES: ['Viewer', 'SalesManager'] }));
      const secFetch = jest.fn().mockResolvedValue({ roles: [{ name: 'Z_SEC_ADMIN' }, { name: 'Z_SEC_AUD' }] });
      expect(await fetchAndMapRoles('regularuser', secFetch, {}, '/fake/sec-map.json', secMap)).toEqual(['Viewer']);
    });

    it('logs a warning that names the user when no role matches and when the BAPI fails, and never a password', async () => {
      const LOG = require('../../../srv/common/logger')('auth');
      const warn = jest.spyOn(LOG, 'warn').mockImplementation(() => {});
      try {
        await fetchAndMapRoles('JSmith', jest.fn().mockResolvedValue({ roles: [{ name: 'SAP_ALL' }] }), {}, '/fake/role-map.json', map);
        expect(warn).toHaveBeenLastCalledWith(expect.stringMatching(/No SAP role matched role-map\.json for 'jsmith'.*APP_DEFAULT_ROLES/));

        await fetchAndMapRoles('JSmith', jest.fn().mockRejectedValue(new Error('RFC_TIMEOUT')), { S4_PASSWORD: 'made-up-connection-password' }, '/fake/role-map.json', map);
        expect(warn).toHaveBeenLastCalledWith(expect.stringMatching(/BAPI_USER_GET_DETAIL for 'jsmith' failed: RFC_TIMEOUT.*APP_DEFAULT_ROLES/));

        await fetchAndMapRoles('JSmith', jest.fn().mockResolvedValue({ roles: [{ name: 'Z_ONLY_ADMIN' }] }), {}, '/fake/role-map.json', map);
        expect(warn.mock.calls.some(([text]) => /Z_ONLY_ADMIN.*'jsmith'.*do not grant Admin/.test(text))).toBe(true);

        expect(JSON.stringify(warn.mock.calls)).not.toContain('made-up-connection-password');
      } finally {
        warn.mockRestore();
      }
    });

    it('counts only SAP role assignments valid today (ignores expired and future-dated roles)', async () => {
      const today = new Date();
      const yesterday = daysFromToday(-1);
      const tomorrow = daysFromToday(1);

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
      expect(await fetchAndMapRoles('naresh', mockFetch, { APP_DEFAULT_ROLES: 'Viewer' }, '/fake/role-map.json', fsImpl)).toEqual(['Viewer']);
    });
  });
});
