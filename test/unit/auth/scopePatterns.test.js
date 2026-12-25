'use strict';

/**
 * Scan finding S4 (2026-12-25): a plant or warehouse limit may be a pattern ('11*') or a range ('1100..1199'), saved by
 * an administrator or read from SAP. Every plant and warehouse check must understand it, and combining two limits must
 * never allow more than either of them.
 */

const { intersectCodes } = require('../../../srv/auth/roleScope');
const { setDbScope } = require('../../../srv/auth/dbScopeContext');
const { plantScope, isPlantAllowed, warehouseScope, isWarehouseAllowed } = require('../../../srv/auth/scope');
const { resolveDbScope } = require('../../../srv/auth/authorization/scopeResolver');
const { findPlantOutside } = require('../../../srv/pm/maintenance-order/orderPlantScope');
const { inPlantScope } = require('../../../srv/integration/s4hana/wm/handlingUnitUtils');
const QuarantineLabelAdapter = require('../../../srv/integration/s4hana/wm/QuarantineLabelAdapter');
const { listDocuments } = require('../../../srv/integration/s4hana/wm/QuarantineLabelDataReader');
const { readMibStickerData } = require('../../../srv/integration/s4hana/wm/MibLabelDataReader');
const OutboundDeliveryOrdersDue = require('../../../srv/integration/s4hana/le/outbound-delivery/OutboundDeliveryOrdersDue');
const OutboundDeliveryShippingPoints = require('../../../srv/integration/s4hana/le/outbound-delivery/OutboundDeliveryShippingPoints');

const user = (attr = {}, db) => {
  const u = { is: () => false, attr };
  if (db) setDbScope(u, db);
  return u;
};

describe('plant and warehouse limits given as patterns', () => {
  test.each([['11*'], ['1100..1199']])('%s allows plant 1120 and refuses 1200, for a saved limit and for a SAP value', (pattern) => {
    for (const u of [user({ Plant: '*' }, { plants: [pattern] }), user({ Plant: [pattern] })]) {
      expect(isPlantAllowed(' 1120 ', plantScope(u))).toBe(true);
      expect(isPlantAllowed('1200', plantScope(u))).toBe(false);
      expect(findPlantOutside(u, '1120', '1200')).toBe('1200');
      expect(inPlantScope(plantScope(u), '1120')).toBe(true);
    }
  });

  test('a pattern typed into a request is not a plant', () => {
    expect(isPlantAllowed('11*', ['11*'])).toBe(false);
    expect(isPlantAllowed('1100..1199', ['11*'])).toBe(false);
    expect(isWarehouseAllowed('W0*', ['W0*'])).toBe(false);
  });

  test('a saved pattern keeps the matching plants of the user', () => {
    expect(plantScope(user({ Plant: ['1130', '1120', '2100'] }, { plants: ['11*'] }))).toEqual(['1130', '1120']);
    expect(plantScope(user({ Plant: ['1100..1199'] }, { plants: ['1120', '2100'] }))).toEqual(['1120']);
  });

  test('warehouses: pattern limits work, also when they come from plant patterns', () => {
    const w = warehouseScope(user({ WarehouseNumber: '*' }, { warehouses: ['W0*'] }));
    expect([isWarehouseAllowed('W01', w), isWarehouseAllowed('W12', w)]).toEqual([true, false]);
    expect(isWarehouseAllowed('W05', warehouseScope(user({ WarehouseNumber: ['W01..W09'] })))).toBe(true);
    expect(warehouseScope(user({ Plant: ['11*'] })).sort()).toEqual(['W01', 'W10', 'W12']);
    expect(warehouseScope(user({ Plant: ['*'] }))).toEqual([]);
  });
});

describe('two limits together never allow more than either', () => {
  test.each([
    [['11*'], ['1100..2000'], []], // overlaps, but neither lies inside the other: refused rather than widened
    [['1100..2000'], ['11*'], []],
    [['1100..1199'], ['11*'], ['1100..1199']],
    [['1*'], ['11*'], ['11*']],
    [['1000..2000'], ['1100..1199'], ['1100..1199']],
    [['1000..1150'], ['1100..1199'], []],
    [['*'], ['11*'], ['11*']],
    [['11*'], ['1120', '1200'], ['1120']]
  ])('%j with %j gives %j', (a, b, expected) => {
    expect(intersectCodes(a, b)).toEqual(expected);
    expect(intersectCodes(b, a)).toEqual(expected);
  });

  test('a manual range wider than the SAP pattern does not widen the stored scope', async () => {
    const scope = await resolveDbScope({
      roles: ['WarehouseClerk'], principalId: 'U1',
      readRoleScopes: async () => [],
      readUserScopes: async () => [
        { dimension: 'PLANT', code: '11*', source: 'SAP_SYNC', status: 'ACTIVE' },
        { dimension: 'PLANT', code: '1100..2000', source: 'MANUAL', status: 'ACTIVE' }
      ]
    });
    expect(scope.plants).toEqual([]);
    expect(scope.plantsUnrestricted).toBe(false);
  });

  test('a revoked plant is not allowed again through a pattern that covers it', async () => {
    const plantsWith = async (sapCode) => (await resolveDbScope({
      roles: ['WarehouseClerk'], principalId: 'U1',
      readRoleScopes: async () => [],
      readUserScopes: async () => [
        { dimension: 'PLANT', code: sapCode, source: 'SAP_SYNC', status: 'ACTIVE' },
        { dimension: 'PLANT', code: '2100', source: 'SAP_SYNC', status: 'ACTIVE' },
        { dimension: 'PLANT', code: '1120', source: 'MANUAL', status: 'REVOKED' }
      ]
    })).plants;
    expect(await plantsWith('11*')).toEqual(['2100']);
    expect(await plantsWith('1100..1199')).toEqual(['2100']);
    expect(await plantsWith('12*')).toEqual(['12*', '2100']);
  });
});

describe('SAP adapters with a pattern limit', () => {
  test('labels: a matching plant or warehouse passes, another is refused before SAP is asked for it', async () => {
    const readTable = jest.fn().mockResolvedValue([]);
    const q = { Plant: '1120', DateFrom: '2026-12-01', DateTo: '2026-12-02', allowedPlants: ['11*'] };
    await expect(listDocuments({ readTable }, q)).resolves.toBeDefined();
    await expect(listDocuments({ readTable }, { ...q, Plant: '1200' })).rejects.toMatchObject({ status: 403 });

    const labels = Object.create(QuarantineLabelAdapter.prototype);
    labels.documentPlants = async () => ['1120', '1200'];
    await expect(labels.authorizedPlants('1', '2026', ['1*'])).resolves.toEqual(['1120', '1200']);
    await expect(labels.authorizedPlants('1', '2026', ['11*'])).rejects.toMatchObject({ status: 403, message: expect.stringContaining('1200') });

    const mib = (WarehouseNumber) => readMibStickerData({ readTable }, { WarehouseNumber, TransferOrderNumber: '1' }, { allowedWarehouses: ['W0*'] });
    await expect(mib('W12')).rejects.toMatchObject({ status: 403 });
    await expect(mib('W01')).resolves.toEqual([]); // passes the limit; the stub holds no order
  });

  test('a shipping point is checked against the plants it belongs to in SAP', async () => {
    const readTable = jest.fn().mockResolvedValue([{ WERKS: '1120' }]);
    const points = new OutboundDeliveryShippingPoints({ rfc: { readTable } });
    points.adapter._shippingPointsInScope = jest.fn();
    await expect(points.assertShippingPointInPlants('wavg', ['11*'])).resolves.toBeUndefined();
    expect(readTable).toHaveBeenCalledWith('TVSTZ', ['WERKS', 'VSTEL'], ["VSTEL = 'WAVG'"]);
    await expect(points.assertShippingPointInPlants('WAVG', ['12*'])).rejects.toMatchObject({ status: 403 });
    await expect(points.assertShippingPointInPlants("W'G", ['12*'])).rejects.toMatchObject({ status: 400 });
    readTable.mockRejectedValue(new Error('down'));
    await expect(points.assertShippingPointInPlants('WAVG', ['11*'])).rejects.toMatchObject({ status: 503 });
  });

  test('orders due: a named plant under the pattern is read; without a named plant nothing is guessed', async () => {
    const get = jest.fn().mockResolvedValue({ data: { d: { results: [] } } });
    const adapter = { client: { get }, servicePath: '/svc', _approvalCache: {}, _shippingPointsInScope: jest.fn().mockResolvedValue(['WAVG']), _formatOrderResults: (r) => r };
    const due = new OutboundDeliveryOrdersDue(adapter);
    const u = user({ Plant: ['11*'] });
    await due.getOrdersDueForDelivery({ plant: '1120' }, { user: u });
    expect(adapter._shippingPointsInScope).toHaveBeenCalledWith(['1120'], expect.anything());
    get.mockClear();
    await expect(due.getOrdersDueForDelivery({ plant: '1200' }, { user: u })).rejects.toMatchObject({ status: 403 });
    await expect(due.getOrdersDueForDelivery({}, { user: u })).rejects.toMatchObject({ status: 400 });
    expect(get).not.toHaveBeenCalled(); // both refused before SAP is asked
  });

  test('sticker screen: the warehouse to pre-fill is a real one', async () => {
    const MibLabelService = require('../../../srv/wm/mib-label/service');
    const handlers = {};
    const cds = require('@sap/cds');
    jest.spyOn(cds.ApplicationService.prototype, 'init').mockResolvedValue();
    await MibLabelService.prototype.init.call({ adapter: {}, on: (name, fn) => { handlers[name] = fn; } });
    expect(handlers.getWarehouseContext({ user: user({ WarehouseNumber: ['W0*', 'W12'] }) })).toEqual({ warehouses: ['W12'], unrestricted: false });
    jest.restoreAllMocks();
  });
});
