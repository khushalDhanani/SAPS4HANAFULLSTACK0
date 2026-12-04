'use strict';

/**
 * Audit step 6 (2026-12-04): srv/auth/scope.js is the one plant and warehouse scope helper. No other backend file
 * reads a user's Plant or Warehouse attributes, so a scope rule cannot drift between WM and LE again.
 */

const fs = require('fs');
const path = require('path');
const cds = require('@sap/cds');
const { ownPlants, plantContext } = require('../../../srv/auth/scope');

const SRV = path.resolve(__dirname, '../../../srv');
const user = ({ admin = false, attr } = {}) => ({ is: (r) => admin && r === 'Admin', attr });

function jsFiles(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return jsFiles(p);
    return e.name.endsWith('.js') ? [p] : [];
  });
}

describe('srv/auth/scope.js is the one scope helper', () => {
  test('no other backend file reads the Plant or Warehouse attributes of a user', () => {
    const offenders = jsFiles(SRV)
      .filter((f) => f !== path.join(SRV, 'auth/scope.js'))
      .filter((f) => /attr\??\.(Plant|WarehouseNumber|Warehouse|LGNUM)\b/.test(fs.readFileSync(f, 'utf8')))
      .map((f) => path.relative(SRV, f));
    // sessionCookie.js writes the attributes at sign-in; it reads none.
    expect(offenders).toEqual(['auth/sessionCookie.js']);
    const uses = fs.readFileSync(path.join(SRV, 'auth/sessionCookie.js'), 'utf8').split('\n').filter((l) => /attr\??\.(Plant|WarehouseNumber)\b/.test(l));
    expect(uses.length).toBeGreaterThan(0);
    expect(uses.filter((l) => !/attr\.(Plant|WarehouseNumber) = /.test(l))).toEqual([]);
  });

  test('the old WM scope files are gone', () => {
    for (const f of ['wm/handling-unit/plantScope.js', 'wm/readScope.js', 'wm/mib-label/warehouseScope.js']) {
      expect(fs.existsSync(path.join(SRV, f))).toBe(false);
    }
  });

  test('ownPlants: trimmed, upper-cased, blanks dropped; nothing for no user', () => {
    expect(ownPlants(user({ attr: { Plant: [' 1120 ', '', 'a1'] } }))).toEqual(['1120', 'A1']);
    expect(ownPlants(user({ attr: { Plant: '1130' } }))).toEqual(['1130']);
    expect(ownPlants(undefined)).toEqual([]);
  });

  test('plantContext: a scoped user gets their plants, an Admin is unrestricted with their own plants pre-selected', () => {
    expect(plantContext(user({ attr: { Plant: ['1120'] } }))).toEqual({ plants: ['1120'], unrestricted: false });
    expect(plantContext(user({ admin: true, attr: { Plant: ['1130'] } }))).toEqual({ plants: ['1130'], unrestricted: true });
    expect(plantContext(user({ attr: {} }))).toEqual({ plants: [], unrestricted: false });
  });
});

describe('LE shipping points use the normalized plant of the user', () => {
  afterEach(() => { cds.context = undefined; });

  test('a padded lower-case Plant attribute filters shipping points by the clean plant code', async () => {
    const { OutboundDeliveryAdapter } = require('../../../srv/integration/s4hana/le/outbound-delivery/OutboundDeliveryAdapter');
    const rfc = { readTable: jest.fn().mockResolvedValue([{ WERKS: '1120', VSTEL: 'WAVG' }]) };
    const client = {
      get: jest.fn().mockResolvedValue({ status: 200, data: { d: { results: [{ ShippingPoint: 'WAVG' }, { ShippingPoint: 'OTHR' }] } } }),
      post: jest.fn()
    };
    const adapter = new OutboundDeliveryAdapter({ client, rfc });
    adapter.businessConfigResolver = null;
    const spy = jest.spyOn(adapter, 'getShippingPointsForPlant');
    cds.context = { user: { id: 'U', sapSessionId: 'sid-U' } };
    await adapter.getShippingPoints({ user: user({ attr: { Plant: [' 1120 '] } }) });
    expect(spy.mock.calls[0][0]).toBe('1120');
  });
});
