'use strict';

const OutboundDeliveryBilling = require('../../../srv/integration/s4hana/le/outbound-delivery/OutboundDeliveryBilling');
const OutboundDeliveryShippingPoints = require('../../../srv/integration/s4hana/le/outbound-delivery/OutboundDeliveryShippingPoints');

describe('srv/integration/s4hana/le/outbound-delivery/OutboundDeliveryBilling', () => {
  test('getDeliveryStatus validates input, handles empty/found rows, and maps S4 errors', async () => {
    const client = { get: jest.fn(), post: jest.fn() };
    const billing = new OutboundDeliveryBilling({ client });

    await expect(billing.getDeliveryStatus('')).rejects.toMatchObject({ status: 400 });

    client.get.mockResolvedValueOnce({ data: { d: { results: [] } } });
    expect(await billing.getDeliveryStatus('800001')).toBeNull();

    client.get.mockResolvedValueOnce({
      data: {
        d: {
          results: [{
            DeliveryDocument: '800001',
            DeliveryDocumentType: 'LF',
            ShippingPoint: '1104',
            SoldToParty: '10001',
            SalesOrganization: '1000',
            OverallPickingStatus: 'C',
            OverallGoodsMovementStatus: 'C',
            OverallDelivReltdBillgStatus: 'A',
            OverallSDProcessStatus: 'B',
            ActualGoodsMovementDate: '/Date(1700000000000)/'
          }]
        }
      }
    });
    const status = await billing.getDeliveryStatus('800001');
    expect(status).toMatchObject({ DeliveryDocument: '800001', ShippingPoint: '1104', OverallGoodsMovementStatus: 'C' });

    client.get.mockRejectedValueOnce(Object.assign(new Error('S4 500'), { status: 500 }));
    await expect(billing.getDeliveryStatus('800001')).rejects.toMatchObject({ status: 500 });
  });

  test('getBillingDocumentTypes validates input, filters blank types, and maps S4 errors', async () => {
    const client = { get: jest.fn(), post: jest.fn() };
    const billing = new OutboundDeliveryBilling({ client });

    await expect(billing.getBillingDocumentTypes('')).rejects.toMatchObject({ status: 400 });

    client.post.mockResolvedValueOnce({
      data: { d: { results: [{ BillingDocumentType: 'F2', BillingDocumentTypeName: 'Invoice' }, { BillingDocumentType: '' }] } }
    });
    expect(await billing.getBillingDocumentTypes('800001')).toEqual([{ BillingDocumentType: 'F2', BillingDocumentTypeName: 'Invoice' }]);

    client.post.mockRejectedValueOnce(Object.assign(new Error('S4 403'), { status: 403 }));
    await expect(billing.getBillingDocumentTypes('800001')).rejects.toMatchObject({ status: 403 });
  });

  test('createBillingDocument validates deliveryDocument and maps S4 errors', async () => {
    const client = { get: jest.fn(), post: jest.fn() };
    const billing = new OutboundDeliveryBilling({ client });

    await expect(billing.createBillingDocument({})).rejects.toMatchObject({ status: 400 });

    client.post.mockRejectedValueOnce(Object.assign(new Error('S4 400'), { status: 400 }));
    await expect(billing.createBillingDocument({ deliveryDocument: '800001', billingDocumentType: 'F2' }))
      .rejects.toMatchObject({ status: 400 });
  });
});

describe('srv/integration/s4hana/le/outbound-delivery/OutboundDeliveryShippingPoints', () => {
  test('getShippingPointsForPlant handles blank plants, options overrides, cache hits, RFC failure, and resolver fallback', async () => {
    const cache = new Map();
    const adapter = {
      rfc: { readTable: jest.fn().mockRejectedValue(new Error('RFC denied')) },
      client: { get: jest.fn() },
      servicePath: '/sap/opu/odata/sap/LE_SHP_QC_DLVNOREF_SRV',
      cacheTtlMs: 60000,
      businessConfigResolver: { resolve: jest.fn().mockResolvedValue({ shippingPoints: ['1104'] }) },
      _tvstzCache: cache
    };
    const sp = new OutboundDeliveryShippingPoints(adapter);

    expect(await sp.getShippingPointsForPlant('')).toEqual([]);
    expect(await sp.getShippingPointsForPlant('   ')).toEqual([]);
    expect(await sp.getShippingPointsForPlant('1120', { shippingPoints: ['SP01'] })).toEqual(['SP01']);
    expect(await sp.getShippingPointsForPlant('1120', { tvstzResolver: async (p) => [`${p}-SP`] })).toEqual(['1120-SP']);

    // RFC fails -> falls back to businessConfigResolver -> caches ['1104']
    expect(await sp.getShippingPointsForPlant('1120')).toEqual(['1104']);
    // Second call hits cache without calling RFC or resolver again
    adapter.rfc.readTable.mockClear();
    adapter.businessConfigResolver.resolve.mockClear();
    expect(await sp.getShippingPointsForPlant('1120')).toEqual(['1104']);
    expect(adapter.rfc.readTable).not.toHaveBeenCalled();

    // Resolver throws too -> returns [] without caching
    adapter.businessConfigResolver.resolve.mockRejectedValueOnce(new Error('no cfg'));
    expect(await sp.getShippingPointsForPlant('1130', { forceRefresh: true })).toEqual([]);
  });

  test('_shippingPointsInScope rejects when no shipping points can be resolved', async () => {
    const sp = new OutboundDeliveryShippingPoints({
      getShippingPointsForPlant: async () => []
    });
    await expect(sp._shippingPointsInScope(['1120'])).rejects.toThrow('could not be read from SAP');
  });
});
