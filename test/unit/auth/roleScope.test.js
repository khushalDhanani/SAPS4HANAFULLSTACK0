'use strict';

/**
 * Plant / warehouse scope of SAP sign-in users from config/role-scope.json (audit item M7, 2026-12-04):
 * the file is valid, covers every SAP role of config/role-map.json, and a user's scope is the union of the scopes of
 * the SAP roles valid today ("*" = all), carried by the session into the user attributes the WM/LE scopes read.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadRoleScope, scopeOfRoles, isUnrestricted } = require('../../../srv/auth/roleScope');
const { fetchAndMapRolesDetailed } = require('../../../srv/auth/sapRoleMapper');
const sapSessionStore = require('../../../srv/auth/sapSessionStore');
const { sessionAttr } = require('../../../srv/auth/sessionCookie');
const { plantScope, warehouseScope } = require('../../../srv/auth/scope');

const ROOT = path.resolve(__dirname, '../../..');
const nonAdmin = (attr) => ({ is: () => false, attr });

describe('config/role-scope.json (M7)', () => {
  const shipped = loadRoleScope();

  test('is valid and names a scope for every SAP role of role-map.json, and nothing else', () => {
    const roleMap = JSON.parse(fs.readFileSync(path.join(ROOT, 'config/role-map.json'), 'utf8'));
    expect(Object.keys(shipped).sort()).toEqual(Object.keys(roleMap).sort());
  });

  test('holds the values decided on 2026-12-04', () => {
    expect(shipped.ZWM_WM_ALL).toEqual({ plants: ['*'], warehouses: ['*'] });
    expect(shipped.Z_SD_DISPATCH).toEqual({ plants: ['1120', '1130', '1600', '1610'], warehouses: ['W01', 'W02', 'W12', 'W13'] });
    // Pinned to W01 (user, 2026-12-04, audit L4): its SAP $LGNUM is empty, and deriving from its 7 plants through the
    // corrected T320 map would widen it to 6 warehouses.
    expect(shipped.Z_SD_DISPATCH_ASCL.warehouses).toEqual(['W01']);
    expect(shipped.Z_SALES_GROUP_L1.plants).toEqual(['*']);
    expect(shipped.Z_PM_L2_MECH).toEqual({ plants: [], warehouses: [] });
    // 2026-12-04, roles added after the AGR_1251 check: plants from their AGR_1252 org levels.
    expect(shipped.Z_PM_GROUP_L1_8202).toEqual({ plants: ['1130'], warehouses: [] });
    expect(shipped.ZSD_CREAMS).toEqual({ plants: ['1110', '1160'], warehouses: [] });
    expect(shipped.ZPP_PMREQ).toEqual({ plants: [], warehouses: [] });
  });

  test('keeps Z_SD_DISPATCH_ASCL pinned to W01 through the authenticated session scope', () => {
    const roleScope = scopeOfRoles(['Z_SD_DISPATCH_ASCL'], shipped);
    expect(roleScope).toEqual({
      plants: ['1110', '1120', '1130', '1600', '1610', '1640', '2100'],
      warehouses: ['W01']
    });

    const attr = sessionAttr({ username: 'ASCL', scope: roleScope });
    expect(warehouseScope(nonAdmin(attr))).toEqual(['W01']);
  });
});

describe('roleScope', () => {
  const scope = {
    A: { plants: ['1120'], warehouses: ['W01'] },
    B: { plants: ['1130', '1120'], warehouses: [] },
    ALL: { plants: ['*'], warehouses: ['*'] }
  };

  test('the union of the listed roles, sorted; an unlisted role adds nothing', () => {
    expect(scopeOfRoles(['A', 'B', 'SAP_ALL'], scope)).toEqual({ plants: ['1120', '1130'], warehouses: ['W01'] });
    expect(scopeOfRoles(['SAP_ALL'], scope)).toEqual({ plants: [], warehouses: [] });
    expect(scopeOfRoles([], scope)).toEqual({ plants: [], warehouses: [] });
  });

  test('"*" wins over explicit codes', () => {
    expect(scopeOfRoles(['A', 'ALL'], scope)).toEqual({ plants: ['*'], warehouses: ['*'] });
    expect(isUnrestricted(['1120', '*'])).toBe(true);
    expect(isUnrestricted(['1120'])).toBe(false);
  });

  test('refuses invalid JSON, a non-object entry and an invalid code; an absent file is empty', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'role-scope-'));
    const write = (text) => { const f = path.join(dir, `${Math.random()}.json`); fs.writeFileSync(f, text); return f; };
    try {
      expect(() => loadRoleScope(write('{'))).toThrow(/invalid JSON/);
      expect(() => loadRoleScope(write('{"A": ["1120"]}'))).toThrow(/must be an object/);
      expect(() => loadRoleScope(write('{"A": {"plants": ["11 20"]}}'))).toThrow(/invalid code/);
      expect(() => loadRoleScope(write('{"A": {"warehouses": ["W0001"]}}'))).toThrow(/invalid code/);
      expect(loadRoleScope(path.join(dir, 'absent.json'))).toEqual({});
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('sign-in to request: the scope reaches plantScope and warehouseScope', () => {
  const ENV = { APP_DEFAULT_ROLES: 'Viewer' };
  const roleMapFs = {
    readFileSync: () => JSON.stringify({ Z_SD_DISPATCH: ['Viewer', 'WarehouseClerk'], Z_SD_DISPATCH_ASCL: ['Viewer', 'WarehouseClerk'], ZWM_WM_ALL: ['Viewer', 'WarehouseClerk'] })
  };

  afterEach(async () => { await sapSessionStore.clearAll(); });

  test('fetchAndMapRolesDetailed returns the scope of the valid mapped SAP roles', async () => {
    const fetch = jest.fn().mockResolvedValue({ roles: [{ name: 'Z_SD_DISPATCH' }, { name: 'ZSU53' }] });
    const result = await fetchAndMapRolesDetailed('dispatcher', fetch, ENV, '/fake/role-map.json', roleMapFs);
    expect(result.scope).toEqual({ plants: ['1120', '1130', '1600', '1610'], warehouses: ['W01', 'W02', 'W12', 'W13'] });
  });

  test('a user with no mapped SAP role gets the default roles and no scope', async () => {
    const fetch = jest.fn().mockResolvedValue({ roles: [{ name: 'ZSU53' }] });
    const result = await fetchAndMapRolesDetailed('nobody', fetch, ENV, '/fake/role-map.json', roleMapFs);
    expect(result.scope).toEqual({ plants: [], warehouses: [] });
  });

  test('a missing scope file gives no scope (fail closed), roles unaffected', async () => {
    const fetch = jest.fn().mockResolvedValue({ roles: [{ name: 'ZWM_WM_ALL' }] });
    const result = await fetchAndMapRolesDetailed('clerk', fetch, { ...ENV, APP_ROLE_SCOPE_FILE: path.join(os.tmpdir(), 'no-such-role-scope.json') }, '/fake/role-map.json', roleMapFs);
    expect(result.roles).toContain('WarehouseClerk');
    expect(result.scope).toEqual({ plants: [], warehouses: [] });
  });

  test('the session keeps the scope and the request user carries it as Plant / WarehouseNumber', () => {
    const s = sapSessionStore.createSession({
      username: 'DISPATCHER', password: 'made-up-pw', roles: ['Viewer', 'WarehouseClerk'], roleSource: 'sap',
      scope: { plants: ['1120', '1130'], warehouses: ['W01'] }
    });
    const attr = sessionAttr(sapSessionStore.getSession(s.sessionId));
    expect(attr).toEqual({ logon_name: 'DISPATCHER', local_principal_id: 'DISPATCHER', Plant: ['1120', '1130'], WarehouseNumber: ['W01'] });
    expect(plantScope(nonAdmin(attr))).toEqual(['1120', '1130']);
    expect(warehouseScope(nonAdmin(attr))).toEqual(['W01']);
  });

  test('"*" in the session scope is unrestricted for plants and warehouses', () => {
    const attr = sessionAttr({ username: 'CLERK', scope: { plants: ['*'], warehouses: ['*'] } });
    expect(plantScope(nonAdmin(attr))).toBeNull();
    expect(warehouseScope(nonAdmin(attr))).toBeNull();
  });

  test('plants without an explicit warehouse derive the warehouses from the T320 map', () => {
    const attr = sessionAttr({ username: 'ASCL', scope: { plants: ['1120', '2100'], warehouses: [] } });
    expect(attr.WarehouseNumber).toBeUndefined();
    expect(warehouseScope(nonAdmin(attr))).toEqual(['W01', 'W26']);
  });

  test('a session without a recorded scope has no Plant attribute (no plant-scoped data)', () => {
    const attr = sessionAttr({ username: 'LISTED', scope: null });
    expect(attr).toEqual({ logon_name: 'LISTED', local_principal_id: 'LISTED' });
    expect(plantScope(nonAdmin(attr))).toEqual([]);
    expect(warehouseScope(nonAdmin(attr))).toEqual([]);
  });
});
