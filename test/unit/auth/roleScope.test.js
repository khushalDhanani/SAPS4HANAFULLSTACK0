'use strict';

/**
 * Plant / warehouse scope of SAP sign-in users. Since role audit step 1 (2026-12-09) sign-in derives it from the SAP
 * authorization data of the user's roles (sapRoleMapper -> sapCapabilityMatrix), not from config/role-scope.json; the
 * file only scopes the Viewer overrides of config/role-map.json for the SAP sync without AGR_1252 data. The scope is
 * carried by the session into the user attributes the WM/LE scopes read.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const { loadRoleScope, isUnrestricted } = require('../../../srv/auth/roleScope');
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

  test('holds the scope of the two Viewer overrides only', () => {
    expect(shipped).toEqual({
      Z_WM_STOCK_ENGG: { plants: [], warehouses: ['W01', 'W04', 'W12', 'W13', 'W15'] },
      Z_SAP_BR_SALES_MANAGER: { plants: [], warehouses: [] }
    });
  });
});

describe('roleScope', () => {
  test('"*" is unrestricted', () => {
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
  const noRoleMap = { readFileSync: () => { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e; } };
  // Test fixture, not real SAP data: WarehouseClerk authorization data with AGR_1252 plants 1120/1130 and LGNUM W01.
  const reader = {
    readRoleCapabilitiesViaRfc: async (names) => new Map(names.map((n) => [n, n === 'Z_FX_WM'
      ? { entries: [{ object: 'L_LGNUM', auth: 'W1', field: 'LGNUM', low: 'W01', high: '' }, { object: 'V_LIKP_VST', auth: 'W2', field: 'ACTVT', low: '01', high: '' }], tcodes: ['HU02'] }
      : { entries: [], tcodes: [] }])),
    readRoleOrgScopesViaRfc: async (names) => new Map(names.map((n) => [n, n === 'Z_FX_WM' ? { plants: ['1120', '1130'], warehouses: [] } : { plants: [], warehouses: [] }]))
  };

  afterEach(async () => { await sapSessionStore.clearAll(); });

  test('fetchAndMapRolesDetailed returns the scope of the derived roles', async () => {
    const fetch = jest.fn().mockResolvedValue({ roles: [{ name: 'Z_FX_WM' }, { name: 'ZSU53' }] });
    const result = await fetchAndMapRolesDetailed('dispatcher', fetch, ENV, '/fake/role-map.json', noRoleMap, reader);
    expect(result.roles).toEqual(['WarehouseClerk']);
    expect(result.scope).toEqual({ plants: ['1120', '1130'], warehouses: ['W01'], byRole: { WarehouseClerk: { plants: ['1120', '1130'], warehouses: ['W01'] } } });
  });

  test('a user with no derived role gets the default roles and no scope', async () => {
    const fetch = jest.fn().mockResolvedValue({ roles: [{ name: 'ZSU53' }] });
    const result = await fetchAndMapRolesDetailed('nobody', fetch, ENV, '/fake/role-map.json', noRoleMap, reader);
    expect(result).toEqual({ roles: ['Viewer'], validUntil: null, scope: { plants: [], warehouses: [] } });
  });

  test('sign-in ignores config/role-scope.json: a file granting "*" does not widen the derived scope', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'role-scope-'));
    const file = path.join(dir, 'role-scope.json');
    fs.writeFileSync(file, JSON.stringify({ Z_FX_WM: { plants: ['*'], warehouses: ['*'] } }));
    try {
      const fetch = jest.fn().mockResolvedValue({ roles: [{ name: 'Z_FX_WM' }] });
      const result = await fetchAndMapRolesDetailed('clerk', fetch, { ...ENV, APP_ROLE_SCOPE_FILE: file }, '/fake/role-map.json', noRoleMap, reader);
      expect(result.scope).toEqual({ plants: ['1120', '1130'], warehouses: ['W01'], byRole: { WarehouseClerk: { plants: ['1120', '1130'], warehouses: ['W01'] } } });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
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
