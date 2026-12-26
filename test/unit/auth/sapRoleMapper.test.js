'use strict';

const mapper = require('../../../srv/auth/sapRoleMapper');
const {
  loadRoleMap,
  mapRoles,
  parseAdminUsers,
  fetchAndMapRolesDetailed,
  isSapDatePast,
  isRoleAssignmentValidToday,
} = mapper;
const fetchAndMapRoles = async (...args) => (await fetchAndMapRolesDetailed(...args)).roles;
const { deriveUserCapabilities } = require('../../../srv/authorization/sapCapabilityMatrix');

describe('Unit: sapRoleMapper (app roles derived from SAP authorization data; role-map.json = Viewer overrides)', () => {
  // mapRoles is a pure function of the map it is given; these maps are passed directly, never loaded.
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

      it('loads and holds only explicit Viewer overrides of exact upper-case SAP role names (role audit step 1)', () => {
        expect(loadRoleMap()).toEqual(shipped);
        expect(Object.keys(shipped).sort()).toEqual(['Z_SAP_BR_SALES_MANAGER', 'Z_WM_STOCK_ENGG']);
        for (const [sapRole, appRoles] of Object.entries(shipped)) {
          expect(sapRole).toMatch(/^[A-Z0-9_:/-]+$/);
          expect(appRoles).toEqual(['Viewer']);
        }
      });

      it('holds no sample names', () => {
        for (const name of ['Z_APP_SALES_MGR', 'Z_APP_WH_CLERK', 'Z_APP_PURCHASING']) {
          expect(shipped[name]).toBeUndefined();
          expect(mapRoles('JSMITH', [name], shipped)).toBeNull();
        }
      });

      it('grants no business role by SAP role name any more', () => {
        for (const name of ['Z_SALES_GROUP_L1', 'Z_SALES_GROUP_L2', 'Z_SALES_GROUP_L3', 'ZSD_CREAMS', 'Z_PURCHASE_GROUP_L1',
          'ZWM_WM_ALL', 'Z_SD_DISPATCH', 'Z_F1511A', 'ZPP_PMREQ', 'Z_PM_L1_MNG']) {
          expect(mapRoles('U', [name], shipped)).toBeNull();
        }
        expect(mapRoles('U', ['Z_SALES_GROUP_L1', 'Z_WM_STOCK_ENGG'], shipped)).toEqual(['Viewer']);
      });
    });

    it('parses a valid Viewer-override map when the file exists', () => {
      const viewerMap = { Z_READ_ONLY: ['Viewer'] };
      expect(loadRoleMap('/fake/role-map.json', makeFs(JSON.stringify(viewerMap)))).toEqual(viewerMap);
    });

    it('rejects any entry that is not exactly ["Viewer"]: business roles, Admin and mixed lists', () => {
      for (const roles of [['SalesManager'], ['Admin'], ['Viewer', 'SalesManager'], ['SecurityAdmin'], []]) {
        expect(() => loadRoleMap('/fake/role-map.json', makeFs(JSON.stringify({ Z_ROLE: roles }))))
          .toThrow(/may only map to \["Viewer"\]/);
      }
    });

    it('throws when role-map contains invalid JSON', () => {
      expect(() => loadRoleMap('/fake/role-map.json', makeFs('{bad-json'))).toThrow(/invalid JSON/);
    });

    it('throws when mapping contains unknown app roles', () => {
      expect(() => loadRoleMap('/fake/role-map.json', makeFs('{"Z_ROLE": ["SuperDuperUser"]}'))).toThrow(/unknown app role/);
      expect(() => loadRoleMap('/fake/role-map.json', makeFs('{"z_role": ["Viewer"]}'))).toThrow(/upper case/);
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

  describe('fetchAndMapRolesDetailed (sign-in derivation)', () => {
    // Test fixtures, not real SAP data: SAP authorization data per SAP role in the shape SapAuthorizationReader returns.
    const SALES_MANAGER_DATA = {
      entries: [
        { object: 'V_VBAK_VKO', auth: 'S1', field: 'ACTVT', low: '01', high: '' },
        { object: 'V_VBAK_VKO', auth: 'S1', field: 'VKORG', low: '1000', high: '' },
        { object: 'V_VBRK_VKO', auth: 'S2', field: 'ACTVT', low: '01', high: '' },
        { object: 'V_VBRK_VKO', auth: 'S2', field: 'VKORG', low: '1000', high: '' },
        { object: 'V_VBRK_VKO', auth: 'S3', field: 'ACTVT', low: '06', high: '' },
        { object: 'V_VBRK_VKO', auth: 'S3', field: 'VKORG', low: '1000', high: '' }
      ],
      tcodes: ['VA01']
    };
    const MAINTENANCE_USER_DATA = {
      entries: [
        { object: 'I_QMEL', auth: 'P1', field: 'TCD', low: 'IW21', high: '' },
        { object: 'I_SWERK', auth: 'P2', field: 'SWERK', low: '1130', high: '' }
      ],
      tcodes: ['IW21']
    };
    const WAREHOUSE_CLERK_DATA = {
      entries: [
        { object: 'L_LGNUM', auth: 'W1', field: 'LGNUM', low: 'W01', high: '' },
        { object: 'V_LIKP_VST', auth: 'W2', field: 'ACTVT', low: '01', high: '' }
      ],
      tcodes: ['HU02']
    };
    const NO_DATA = { entries: [], tcodes: [] };
    const ORG = {
      Z_FX_SALES: { plants: ['1110'], warehouses: [] },
      Z_FX_PM: { plants: ['1130'], warehouses: [] },
      Z_FX_WM: { plants: ['1120'], warehouses: ['W01'] }
    };

    const makeReader = (capabilities) => ({
      readRoleCapabilitiesViaRfc: jest.fn(async (names) => new Map(names.map((n) => [n, capabilities[n] || NO_DATA]))),
      readRoleOrgScopesViaRfc: jest.fn(async (names) => new Map(names.map((n) => [n, ORG[n] || { plants: [], warehouses: [] }])))
    });
    const reader = makeReader({ Z_FX_SALES: SALES_MANAGER_DATA, Z_FX_PM: MAINTENANCE_USER_DATA, Z_FX_WM: WAREHOUSE_CLERK_DATA });
    const noMap = makeFs(null);
    const viewerMap = makeFs(JSON.stringify({ Z_FX_READ: ['Viewer'] }));

    it('derives the roles from the SAP authorization data of the SAP roles valid today, through the READ-ONLY reader', async () => {
      const fetch = jest.fn().mockResolvedValue({ roles: [{ name: 'Z_FX_SALES' }, { name: 'z_fx_pm' }, { name: 'SAP_ALL' }] });
      const r = makeReader({ Z_FX_SALES: SALES_MANAGER_DATA, Z_FX_PM: MAINTENANCE_USER_DATA });
      const result = await fetchAndMapRolesDetailed('jsmith', fetch, {}, '/fake/absent.json', noMap, r);
      expect(result.roles.sort()).toEqual(['MaintenanceUser', 'SalesManager']);
      expect(fetch).toHaveBeenCalledWith('jsmith');
      expect(r.readRoleCapabilitiesViaRfc).toHaveBeenCalledWith(['Z_FX_SALES', 'Z_FX_PM', 'SAP_ALL']);
      expect(r.readRoleOrgScopesViaRfc).toHaveBeenCalledWith(['Z_FX_SALES', 'Z_FX_PM', 'SAP_ALL']);
    });

    it('starts capability and organizational scope reads concurrently', async () => {
      const fetch = jest.fn().mockResolvedValue({ roles: [{ name: 'Z_FX_SALES' }] });
      let releaseReads;
      const readsGate = new Promise((resolve) => { releaseReads = resolve; });
      const started = [];
      const waitForBothReads = async (name, value) => {
        started.push(name);
        if (started.length === 2) releaseReads();
        await readsGate;
        return value;
      };
      const r = {
        readRoleCapabilitiesViaRfc: jest.fn(() => waitForBothReads('capabilities', new Map([['Z_FX_SALES', SALES_MANAGER_DATA]]))),
        readRoleOrgScopesViaRfc: jest.fn(() => waitForBothReads('scopes', new Map([['Z_FX_SALES', ORG.Z_FX_SALES]])))
      };

      const result = await fetchAndMapRolesDetailed('jsmith', fetch, {}, '/fake/absent.json', noMap, r);

      expect(started).toEqual(['capabilities', 'scopes']);
      expect(result.roles).toEqual(['SalesManager']);
    });

    it('gives the same roles as the SAP sync derivation for the same SAP data (one translator, every mode)', async () => {
      const assignments = [
        { name: 'Z_FX_SALES', validFrom: '20200101', validTo: '99991231' },
        { name: 'Z_FX_PM', validFrom: '20200101', validTo: '99991231' },
        { name: 'Z_FX_WM', validFrom: '20200101', validTo: '99991231' },
        { name: 'Z_FX_READ', validFrom: '20200101', validTo: '99991231' }
      ];
      const signIn = await fetchAndMapRolesDetailed('jsmith', jest.fn().mockResolvedValue({ roles: assignments }), {}, '/fake/role-map.json', viewerMap, reader);
      const names = assignments.map((a) => a.name);
      const sync = deriveUserCapabilities({
        validEntries: assignments,
        capabilityMap: await reader.readRoleCapabilitiesViaRfc(names),
        agrScopeMap: await reader.readRoleOrgScopesViaRfc(names),
        roleMap: { Z_FX_READ: ['Viewer'] },
        hasCapabilityReader: true
      });
      expect(signIn.roles.sort()).toEqual(sync.roles.map((x) => x.roleCode).sort());
      expect(signIn.roles.sort()).toEqual(['MaintenanceUser', 'SalesManager', 'WarehouseClerk']);
    });

    it('ignores the SAP role name: a group-sounding name without authorization data grants nothing, the data grants under any name', async () => {
      const named = jest.fn().mockResolvedValue({ roles: [{ name: 'Z_SALES_GROUP_L2' }] });
      expect(await fetchAndMapRoles('u', named, { APP_DEFAULT_ROLES: '' }, '/fake/absent.json', noMap, makeReader({}))).toEqual([]);
      expect(await fetchAndMapRoles('u', named, {}, '/fake/absent.json', noMap, makeReader({ Z_SALES_GROUP_L2: SALES_MANAGER_DATA }))).toEqual(['SalesManager']);
      expect(await fetchAndMapRoles('u', jest.fn().mockResolvedValue({ roles: [{ name: 'Z_ANY_NAME' }] }), {}, '/fake/absent.json', noMap, makeReader({ Z_ANY_NAME: SALES_MANAGER_DATA }))).toEqual(['SalesManager']);
    });

    it('applies a role-map.json Viewer override only when that SAP role justifies no write role', async () => {
      const readOnly = jest.fn().mockResolvedValue({ roles: [{ name: 'Z_FX_READ' }] });
      const r = makeReader({});
      ORG.Z_FX_READ = { plants: ['1110'], warehouses: [] };
      try {
        expect(await fetchAndMapRoles('u', readOnly, {}, '/fake/role-map.json', viewerMap, r)).toEqual(['Viewer']);
        const withData = makeReader({ Z_FX_READ: SALES_MANAGER_DATA });
        expect(await fetchAndMapRoles('u', readOnly, {}, '/fake/role-map.json', viewerMap, withData)).toEqual(['SalesManager']);
      } finally {
        delete ORG.Z_FX_READ;
      }
    });

    it('returns the plant / warehouse scope of the derived roles', async () => {
      const fetch = jest.fn().mockResolvedValue({ roles: [{ name: 'Z_FX_WM' }] });
      const result = await fetchAndMapRolesDetailed('clerk', fetch, {}, '/fake/absent.json', noMap, reader);
      expect(result.roles).toEqual(['WarehouseClerk']);
      expect(result.scope).toEqual({ plants: ['1120'], warehouses: ['W01'], byRole: { WarehouseClerk: { plants: ['1120'], warehouses: ['W01'] } } });
    });

    it('keeps the scope of each derived role apart next to the union (role audit step 3)', async () => {
      const fetch = jest.fn().mockResolvedValue({ roles: [{ name: 'Z_FX_SALES' }, { name: 'Z_FX_WM' }] });
      const result = await fetchAndMapRolesDetailed('dual', fetch, {}, '/fake/absent.json', noMap, reader);
      expect(result.roles.sort()).toEqual(['SalesManager', 'WarehouseClerk']);
      expect(result.scope.plants).toEqual(['1110', '1120']);
      expect(result.scope.byRole.WarehouseClerk).toEqual({ plants: ['1120'], warehouses: ['W01'] });
      expect(result.scope.byRole.SalesManager.plants).toEqual(['1110']);
    });

    it('reports the earliest end date of the derived roles; unbounded roles add no end date', async () => {
      const in5 = formatYmd(daysFromToday(5));
      const in30 = formatYmd(daysFromToday(30));
      const fetch = jest.fn().mockResolvedValue({
        roles: [
          { name: 'Z_FX_SALES', validFrom: '20200101', validTo: in30 },
          { name: 'Z_FX_PM', validFrom: '20200101', validTo: in5 },
          { name: 'SAP_ALL', validFrom: '20200101', validTo: formatYmd(daysFromToday(1)) } // derives nothing: no effect
        ]
      });
      const result = await fetchAndMapRolesDetailed('jsmith', fetch, {}, '/fake/absent.json', noMap, reader);
      expect(result.roles.sort()).toEqual(['MaintenanceUser', 'SalesManager']);
      expect(result.validUntil).toBe(in5);

      const unbounded = jest.fn().mockResolvedValue({ roles: [{ name: 'Z_FX_SALES', validFrom: '20200101', validTo: '99991231' }, { name: 'Z_FX_PM', validTo: '00000000' }] });
      expect((await fetchAndMapRolesDetailed('jsmith', unbounded, {}, '/fake/absent.json', noMap, reader)).validUntil).toBeNull();
    });

    it('has no end date and no plant / warehouse scope on a fallback to APP_DEFAULT_ROLES', async () => {
      const down = jest.fn().mockRejectedValue(new Error('RFC_TIMEOUT'));
      expect(await fetchAndMapRolesDetailed('jsmith', down, {}, '/fake/absent.json', noMap, reader)).toEqual({ roles: [], validUntil: null, scope: { plants: [], warehouses: [] } });
    });

    it('falls back to APP_DEFAULT_ROLES when no app role is derived (ZAPP_ names included)', async () => {
      const mockFetch = jest.fn().mockResolvedValue({ roles: [{ name: 'SAP_ALL' }, { name: 'ZAPP_SALESMANAGER' }] });
      expect(await fetchAndMapRoles('jsmith', mockFetch, { APP_DEFAULT_ROLES: 'Viewer' }, '/fake/absent.json', noMap, reader)).toEqual(['Viewer']);
    });

    it('falls back to APP_DEFAULT_ROLES when the BAPI call throws, fetchDetail is missing, or there is no capability reader', async () => {
      const env = { APP_DEFAULT_ROLES: 'Viewer' };
      expect(await fetchAndMapRoles('jsmith', jest.fn().mockRejectedValue(new Error('RFC_TIMEOUT')), env, '/fake/absent.json', noMap, reader)).toEqual(['Viewer']);
      expect(await fetchAndMapRoles('jsmith', null, env, '/fake/absent.json', noMap, reader)).toEqual(['Viewer']);
      const sales = jest.fn().mockResolvedValue({ roles: [{ name: 'Z_FX_SALES' }] });
      expect(await fetchAndMapRoles('jsmith', sales, env, '/fake/absent.json', noMap, null)).toEqual(['Viewer']);
      expect(await fetchAndMapRoles('jsmith', sales, env, '/fake/absent.json', noMap, {})).toEqual(['Viewer']);
    });

    it('falls back to APP_DEFAULT_ROLES when reading the SAP authorization data fails (never fails open)', async () => {
      const sales = jest.fn().mockResolvedValue({ roles: [{ name: 'Z_FX_SALES' }] });
      const broken = { readRoleCapabilitiesViaRfc: jest.fn().mockRejectedValue(new Error('NOT_AUTHORIZED AGR_1251')), readRoleOrgScopesViaRfc: jest.fn() };
      expect(await fetchAndMapRoles('jsmith', sales, {}, '/fake/absent.json', noMap, broken)).toEqual([]);
      const brokenScope = { readRoleCapabilitiesViaRfc: jest.fn(async () => new Map([['Z_FX_SALES', SALES_MANAGER_DATA]])), readRoleOrgScopesViaRfc: jest.fn().mockRejectedValue(new Error('AGR_1252')) };
      expect(await fetchAndMapRoles('jsmith', sales, {}, '/fake/absent.json', noMap, brokenScope)).toEqual([]);
    });

    it('does not derive a role whose org scope SAP leaves undefined (fail closed)', async () => {
      const fetch = jest.fn().mockResolvedValue({ roles: [{ name: 'Z_FX_NOSCOPE' }] });
      const r = makeReader({ Z_FX_NOSCOPE: { entries: [{ object: 'L_LGNUM', auth: 'W1', field: 'LGNUM', low: '', high: '' }, { object: 'V_LIKP_VST', auth: 'W2', field: 'ACTVT', low: '01', high: '' }], tcodes: ['HU02'] } });
      expect(await fetchAndMapRoles('u', fetch, {}, '/fake/absent.json', noMap, r)).toEqual([]);
    });

    it('Admin comes from APP_ADMIN_USERS only, whatever SAP returns', async () => {
      const sales = jest.fn().mockResolvedValue({ roles: [{ name: 'Z_FX_SALES' }] });
      expect(await fetchAndMapRoles('AdminUser', sales, { APP_ADMIN_USERS: 'adminuser' }, '/fake/absent.json', noMap, reader)).toEqual(['SalesManager', 'Admin']);
      expect(await fetchAndMapRoles('regularuser', sales, { APP_ADMIN_USERS: 'adminuser' }, '/fake/absent.json', noMap, reader)).toEqual(['SalesManager']);

      const down = jest.fn().mockRejectedValue(new Error('RFC_TIMEOUT'));
      expect(await fetchAndMapRoles('adminuser', down, { APP_ADMIN_USERS: 'adminuser' }, '/fake/absent.json', noMap, reader)).toEqual(['Admin']);
      expect(await fetchAndMapRoles('regularuser', down, { APP_ADMIN_USERS: 'adminuser' }, '/fake/absent.json', noMap, reader)).toEqual([]);
      expect(await fetchAndMapRoles('regularuser', null, { APP_ADMIN_USERS: 'adminuser', APP_DEFAULT_ROLES: 'SalesRepresentative' }, '/fake/absent.json', noMap, reader)).toEqual(['SalesRepresentative']);

      // Wildcard authorization data never yields Admin or a governance role.
      const all = { entries: [{ object: 'S_TCODE', auth: 'X', field: 'TCD', low: '*', high: '' }, { object: 'S_USER_GRP', auth: 'X', field: 'ACTVT', low: '*', high: '' }], tcodes: [] };
      const roles = await fetchAndMapRoles('regularuser', jest.fn().mockResolvedValue({ roles: [{ name: 'Z_FX_ALL' }] }), {}, '/fake/absent.json', noMap, makeReader({ Z_FX_ALL: all }));
      for (const privileged of ['Admin', 'SecurityAdmin', 'SecurityAuditor', 'BusinessAdmin', 'SapLogsReader']) expect(roles).not.toContain(privileged);
    });

    it('logs a warning that names the user for every fallback, and never a password', async () => {
      const LOG = require('../../../srv/common/logger')('auth');
      const warn = jest.spyOn(LOG, 'warn').mockImplementation(() => {});
      try {
        await fetchAndMapRoles('JSmith', jest.fn().mockResolvedValue({ roles: [{ name: 'SAP_ALL' }] }), {}, '/fake/absent.json', noMap, reader);
        expect(warn).toHaveBeenLastCalledWith(expect.stringMatching(/No app role derived from the SAP authorization data of 'jsmith'.*APP_DEFAULT_ROLES/));

        await fetchAndMapRoles('JSmith', jest.fn().mockRejectedValue(new Error('RFC_TIMEOUT')), { S4_PASSWORD: 'made-up-connection-password' }, '/fake/absent.json', noMap, reader);
        expect(warn).toHaveBeenLastCalledWith(expect.stringMatching(/BAPI_USER_GET_DETAIL for 'jsmith' failed: RFC_TIMEOUT.*APP_DEFAULT_ROLES/));

        await fetchAndMapRoles('JSmith', jest.fn().mockResolvedValue({ roles: [{ name: 'Z_FX_SALES' }] }), {}, '/fake/absent.json', noMap, null);
        expect(warn).toHaveBeenLastCalledWith(expect.stringMatching(/SAP authorization data of 'jsmith' could not be read \(no capability reader\)/));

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

      const r = makeReader({ Z_FX_SALES: SALES_MANAGER_DATA, Z_FX_PM: MAINTENANCE_USER_DATA });
      const mockFetch = jest.fn().mockResolvedValue({
        roles: [
          { name: 'Z_FX_PM', validFrom: '20250522', validTo: formatYmd(yesterday) }, // expired
          { name: 'Z_FX_SALES', validFrom: formatYmd(tomorrow), validTo: '99991231' } // future
        ]
      });
      expect(await fetchAndMapRoles('naresh', mockFetch, { APP_DEFAULT_ROLES: 'Viewer' }, '/fake/absent.json', noMap, r)).toEqual(['Viewer']);
      expect(r.readRoleCapabilitiesViaRfc).not.toHaveBeenCalled();
    });
  });
});
