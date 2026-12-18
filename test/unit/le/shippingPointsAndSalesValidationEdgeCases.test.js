'use strict';

const OutboundDeliveryShippingPoints = require('../../../srv/integration/s4hana/le/outbound-delivery/OutboundDeliveryShippingPoints');
const OutboundDeliveryOrdersDue = require('../../../srv/integration/s4hana/le/outbound-delivery/OutboundDeliveryOrdersDue');
const { validateCreateSalesInquiryPayload } = require('../../../srv/sd/sales-inquiry/validation/salesInquiry.validation');

describe('OutboundDeliveryShippingPoints extra coverage', () => {
  test('readDeliveryPlants, clearTvstzCache, getTvstzCacheEntry, and getShippingPoints error/user-plant filtering', async () => {
    const cache = new Map();
    const adapter = {
      rfc: {
        readTable: jest.fn()
          .mockResolvedValueOnce([{ WERKS: '1120' }, { WERKS: '1130' }]) // readDeliveryPlants
          .mockResolvedValueOnce([{ WERKS: '1120', VSTEL: 'SP01' }]) // TVSTZ for 1120
      },
      client: {
        get: jest.fn()
          .mockResolvedValueOnce({ data: { d: { results: [{ ShippingPoint: 'SP01', ShippingPointName: 'Plant 1120' }, { ShippingPoint: 'SP99' }] } } })
          .mockRejectedValueOnce(Object.assign(new Error('VH failed'), { status: 502 }))
      },
      servicePath: '/sap/opu/odata/sap/API_OUTBOUND_DELIVERY_SRV',
      cacheTtlMs: 60000,
      _tvstzCache: cache
    };

    const sp = new OutboundDeliveryShippingPoints(adapter);
    adapter.getShippingPointsForPlant = (p, opts) => sp.getShippingPointsForPlant(p, opts);

    // readDeliveryPlants
    expect(await sp.readDeliveryPlants('80000123')).toEqual(['1120', '1130']);

    // cache miss & hit
    expect(sp.getTvstzCacheEntry('')).toBeNull();
    expect(sp.getTvstzCacheEntry('1120')).toBeNull();

    // getShippingPoints with plant option
    const list = await sp.getShippingPoints({ plant: '1120' });
    expect(list.map((x) => x.ShippingPoint)).toEqual(['SP01']);
    expect(sp.getTvstzCacheEntry('1120')).toMatchObject({ points: ['SP01'] });

    sp.clearTvstzCache();
    expect(sp.getTvstzCacheEntry('1120')).toBeNull();

    // getShippingPoints error
    await expect(sp.getShippingPoints()).rejects.toMatchObject({ status: 500 });
  });
});

describe('OutboundDeliveryOrdersDue extra coverage', () => {
  test('handles string query, top/skip paging, and throwOnAuthError on approval map failure', async () => {
    const adapter = {
      servicePath: '/sap/opu/odata/sap/API_OUTBOUND_DELIVERY_SRV',
      client: {
        get: jest.fn()
          .mockResolvedValueOnce({ data: { d: { results: [{ SalesOrder: '5001' }] } } })
          .mockResolvedValueOnce({ data: { d: { results: [{ SalesOrder: '5002' }] } } })
          .mockResolvedValueOnce({ data: { d: { results: [] } } })
          .mockRejectedValueOnce(Object.assign(new Error('403 Forbidden'), { response: { status: 403 } }))
      },
      cacheTtlMs: 60000,
      _approvalCache: { timestamp: 0, map: new Map() },
      getShippingPointsForPlant: jest.fn().mockResolvedValue(['SP01'])
    };
    const ordersDue = new OutboundDeliveryOrdersDue(adapter);

    const adminUser = { is: (r) => r === 'Admin' };
    const rStr = await ordersDue.getOrdersDueForDelivery('$top=5', { user: adminUser, plant: '1120' });
    expect(rStr[0].SalesOrder).toBe('5001');

    const rPaged = await ordersDue.getOrdersDueForDelivery({ plant: '1120', top: 10, skip: 5 }, { user: adminUser });
    expect(rPaged[0].SalesOrder).toBe('5002');
    expect(adapter.client.get.mock.calls[1][0]).toContain('$top=10&$skip=5');

    await expect(ordersDue._fetchApprovalStatusMap('5001', { throwOnAuthError: true })).rejects.toThrow('403 Forbidden');
  });
});

describe('salesInquiry.validation.js edge cases', () => {
  test('validates null payload, missing header, all header length/format bounds, and item bounds', () => {
    expect(validateCreateSalesInquiryPayload(null).isValid).toBe(false);
    expect(validateCreateSalesInquiryPayload({}).isValid).toBe(false);

    const res = validateCreateSalesInquiryPayload({
      header: {
        SalesInquiryType: 'INQ99',
        SalesOrganization: '10001',
        DistributionChannel: '100',
        OrganizationDivision: '000',
        SoldToParty: '12345678901',
        TransactionCurrency: '12',
        PurchaseOrderNumber: 'P'.repeat(36),
        RequestedDeliveryDate: 'not-a-date',
        CustomerGroup2: 'CG22',
        PortOfLoading: 'L'.repeat(51),
        PortOfDischarge: 'D'.repeat(51),
        ContactPerson: 'ABC',
        Incoterms: 'EXWW',
        IncotermsLocation1: 'X'.repeat(71),
        BindingPeriodValidityStartDate: '2026-12-20',
        BindingPeriodValidityEndDate: '2026-12-10'
      },
      items: [{
        Material: '',
        OrderQuantity: -1,
        OrderQuantityUnit: '',
        Plant: '11205',
        RequestedDeliveryDate: 'bad-date',
        NetPriceAmount: -5
      }]
    });

    expect(res.isValid).toBe(false);
    const fields = res.errors.map((e) => e.field);
    expect(fields).toEqual(expect.arrayContaining([
      'SalesInquiryType', 'SalesOrganization', 'DistributionChannel', 'OrganizationDivision',
      'SoldToParty', 'TransactionCurrency', 'PurchaseOrderNumber', 'RequestedDeliveryDate',
      'CustomerGroup2', 'PortOfLoading', 'PortOfDischarge', 'ContactPerson',
      'Incoterms', 'IncotermsLocation1', 'BindingPeriodValidityEndDate',
      'Material', 'OrderQuantity', 'OrderQuantityUnit', 'Plant', 'NetPriceAmount'
    ]));
  });
});
