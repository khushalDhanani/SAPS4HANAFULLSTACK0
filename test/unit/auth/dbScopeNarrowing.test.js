'use strict';

/**
 * Scan finding #5 (2026-12-08): database RoleScope / UserScope rows narrow the plant and warehouse scope that WM / LE
 * handlers filter rows by (srv/auth/scope.js), not only the plant or warehouse a request names. DB scopes only narrow.
 */

const { setDbScope, getDbScope, clearDbScope } = require('../../../srv/auth/dbScopeContext');
const { narrowByDbScope, plantScope, plantContext, warehouseScope } = require('../../../srv/auth/scope');

const user = ({ admin = false, attr = {} } = {}) => ({ is: (r) => admin && r === 'Admin', attr });

describe('dbScopeContext', () => {
  test('stores a cleaned scope per user object and clears it', () => {
    const u = user();
    setDbScope(u, { plants: [' 1130 ', '1130', 'a1'], warehouses: null });
    expect(getDbScope(u)).toEqual({ plants: ['1130', 'A1'], warehouses: null });
    expect(getDbScope(user())).toBeNull();
    clearDbScope(u);
    expect(getDbScope(u)).toBeNull();
  });

  test('a scope with no limited dimension, or no scope, records nothing', () => {
    const u = user();
    setDbScope(u, { plants: ['1120'] });
    setDbScope(u, { plants: null, warehouses: null });
    expect(getDbScope(u)).toBeNull();
    setDbScope(u, { plants: ['1120'] });
    setDbScope(u, null);
    expect(getDbScope(u)).toBeNull();
    expect(() => setDbScope(undefined, { plants: ['1120'] })).not.toThrow();
    expect(getDbScope(undefined)).toBeNull();
  });
});

describe('narrowByDbScope', () => {
  test('intersects, turns "all" into the DB list, and leaves the attribute scope alone without DB rows', () => {
    expect(narrowByDbScope(['1120', '1130'], ['1130'])).toEqual(['1130']);
    expect(narrowByDbScope(['1120'], ['1130'])).toEqual([]);
    expect(narrowByDbScope(null, ['1130'])).toEqual(['1130']);
    expect(narrowByDbScope(['1120'], null)).toEqual(['1120']);
    expect(narrowByDbScope(null, undefined)).toBeNull();
  });
});

describe('plantScope / warehouseScope with a DB scope', () => {
  test('without a DB scope the attribute scope is unchanged', () => {
    expect(plantScope(user({ attr: { Plant: ['1120', '1130'] } }))).toEqual(['1120', '1130']);
    expect(plantScope(user({ attr: { Plant: '*' } }))).toBeNull();
    expect(warehouseScope(user({ attr: { Plant: ['1120'] } }))).toEqual(['W01']);
  });

  test('a DB plant scope narrows attribute plants, and a "*" attribute becomes the DB list', () => {
    const scoped = user({ attr: { Plant: ['1120', '1130'] } });
    setDbScope(scoped, { plants: ['1130', '2100'] });
    expect(plantScope(scoped)).toEqual(['1130']);
    expect(plantContext(scoped)).toEqual({ plants: ['1130'], unrestricted: false });

    const star = user({ attr: { Plant: '*' } });
    setDbScope(star, { plants: ['1130'] });
    expect(plantScope(star)).toEqual(['1130']);
    expect(plantContext(star)).toEqual({ plants: ['1130'], unrestricted: false });

    const outside = user({ attr: { Plant: ['1120'] } });
    setDbScope(outside, { plants: ['1130'] });
    expect(plantScope(outside)).toEqual([]);
  });

  test('a DB warehouse scope narrows explicit and plant-derived warehouses', () => {
    const explicit = user({ attr: { WarehouseNumber: ['W01', 'W12'] } });
    setDbScope(explicit, { warehouses: ['W12'] });
    expect(warehouseScope(explicit)).toEqual(['W12']);

    const derived = user({ attr: { Plant: ['1120'] } });
    setDbScope(derived, { warehouses: ['W12'] });
    expect(warehouseScope(derived)).toEqual([]);

    const star = user({ attr: { WarehouseNumber: '*' } });
    setDbScope(star, { warehouses: ['W26'] });
    expect(warehouseScope(star)).toEqual(['W26']);
  });

  test('a DB scope of one dimension does not narrow the other', () => {
    const u = user({ attr: { Plant: ['1120'] } });
    setDbScope(u, { warehouses: ['W01'] });
    expect(plantScope(u)).toEqual(['1120']);
  });

  test('Admin stays unrestricted', () => {
    const admin = user({ admin: true, attr: { Plant: ['1120'] } });
    setDbScope(admin, { plants: ['1130'], warehouses: ['W12'] });
    expect(plantScope(admin)).toBeNull();
    expect(warehouseScope(admin)).toBeNull();
  });
});
