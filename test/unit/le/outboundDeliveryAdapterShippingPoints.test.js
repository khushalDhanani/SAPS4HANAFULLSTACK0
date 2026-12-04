'use strict';

const {
  OutboundDeliveryAdapter,
  makeMockClient
} = require('./outboundDeliveryAdapterHelper');

describe('Unit: OutboundDeliveryAdapter - Shipping Points & TVSTZ TTL Cache', () => {
  let adapter;
  let mockClient;

  beforeEach(() => {
    mockClient = makeMockClient();
    adapter = new OutboundDeliveryAdapter({ client: mockClient });
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('getShippingPoints', () => {
    test('queries C_ShippingPointVH and returns mapped list', async () => {
      mockClient.get.mockResolvedValue({
        status: 200,
        data: {
          d: {
            results: [
              {
                ShippingPoint: '1120',
                ShippingPointName: '1130-FG Loading Area',
                ShippingPoint_Text: '1130-FG Loading Area',
                ActiveDepartureCountry: 'IN'
              },
              {
                ShippingPoint: '1112',
                ShippingPointName: '1112-Dispatch',
                ShippingPoint_Text: '1112-Dispatch',
                ActiveDepartureCountry: 'IN'
              }
            ]
          }
        }
      });

      const sps = await adapter.getShippingPoints();

      expect(mockClient.get).toHaveBeenCalledTimes(1);
      expect(mockClient.get.mock.calls[0][0]).toContain('/C_ShippingPointVH');
      expect(sps).toHaveLength(2);
      expect(sps[0].ShippingPoint).toBe('1120');
      expect(sps[0].ShippingPointName).toBe('1130-FG Loading Area');
    });

    test('filters shipping points list to TVSTZ valid points when user plant is present', async () => {
      mockClient.get.mockResolvedValue({
        status: 200,
        data: {
          d: {
            results: [
              { ShippingPoint: '1104', ShippingPointName: 'Shipping Point 1104' },
              { ShippingPoint: '1112', ShippingPointName: 'Shipping Point 1112' },
              { ShippingPoint: 'WAVG', ShippingPointName: 'Shipping Point WAVG' },
              { ShippingPoint: '1000', ShippingPointName: 'Shipping Point 1000' }
            ]
          }
        }
      });
      const spyTvstz = jest.spyOn(adapter, 'getShippingPointsForPlant').mockResolvedValue(['1112', 'WAVG']);

      const points = await adapter.getShippingPoints({ plant: '1120' });

      expect(spyTvstz).toHaveBeenCalledWith('1120', expect.any(Object));
      expect(points).toHaveLength(2);
      expect(points.map(p => p.ShippingPoint)).toEqual(['1112', 'WAVG']);

      spyTvstz.mockRestore();
    });
  });

  describe('getShippingPointsForPlant (TVSTZ TTL Cache)', () => {
    let mockRfc;

    beforeEach(() => {
      mockRfc = {
        readTable: jest.fn().mockResolvedValue([
          { WERKS: '1120', VSTEL: '1112' },
          { WERKS: '1120', VSTEL: 'WAVG' }
        ])
      };
      adapter.clearTvstzCache();
    });

    test('reads TVSTZ via RFC on first call and caches entries in-memory', async () => {
      const points = await adapter.getShippingPointsForPlant('1120', { rfc: mockRfc });
      expect(points).toEqual(['1112', 'WAVG']);
      expect(mockRfc.readTable).toHaveBeenCalledTimes(1);
      expect(mockRfc.readTable).toHaveBeenCalledWith('TVSTZ', ['WERKS', 'VSTEL'], ["WERKS = '1120'"]);

      const entry = adapter.getTvstzCacheEntry('1120');
      expect(entry).toBeDefined();
      expect(entry.points).toEqual(['1112', 'WAVG']);
      expect(entry.expiresAt).toBeGreaterThan(Date.now());
    });

    test('confirms second read uses TTL cache without re-querying RFC', async () => {
      await adapter.getShippingPointsForPlant('1120', { rfc: mockRfc });
      expect(mockRfc.readTable).toHaveBeenCalledTimes(1);

      const cachedPoints = await adapter.getShippingPointsForPlant('1120', { rfc: mockRfc });
      expect(cachedPoints).toEqual(['1112', 'WAVG']);
      expect(mockRfc.readTable).toHaveBeenCalledTimes(1);
    });

    test('re-queries TVSTZ when cached entry has expired', async () => {
      adapter._tvstzCache.set('sys::1120', {
        points: ['1112'],
        expiresAt: Date.now() - 500
      });

      const points = await adapter.getShippingPointsForPlant('1120', { rfc: mockRfc });
      expect(points).toEqual(['1112', 'WAVG']);
      expect(mockRfc.readTable).toHaveBeenCalledTimes(1);
    });

    test('bypasses cache when forceRefresh: true is passed', async () => {
      adapter._tvstzCache.set('sys::1120', {
        points: ['1112'],
        expiresAt: Date.now() + 60000
      });

      const points = await adapter.getShippingPointsForPlant('1120', { rfc: mockRfc, forceRefresh: true });
      expect(points).toEqual(['1112', 'WAVG']);
      expect(mockRfc.readTable).toHaveBeenCalledTimes(1);
    });

    test('re-queries TVSTZ after clearTvstzCache()', async () => {
      await adapter.getShippingPointsForPlant('1120', { rfc: mockRfc });
      expect(mockRfc.readTable).toHaveBeenCalledTimes(1);

      adapter.clearTvstzCache();
      expect(adapter.getTvstzCacheEntry('1120')).toBeNull();

      await adapter.getShippingPointsForPlant('1120', { rfc: mockRfc });
      expect(mockRfc.readTable).toHaveBeenCalledTimes(2);
    });

    test('confirms getOrdersDueForDelivery uses the TVSTZ TTL cache for repeated plant queries', async () => {
      mockClient.get.mockResolvedValue({ status: 200, data: { d: { results: [] } } });

      await adapter.getOrdersDueForDelivery({ plant: '1120' }, { rfc: mockRfc });
      expect(mockRfc.readTable).toHaveBeenCalledTimes(1);

      await adapter.getOrdersDueForDelivery({ plant: '1120' }, { rfc: mockRfc });
      expect(mockRfc.readTable).toHaveBeenCalledTimes(1);
    });
  });
});
