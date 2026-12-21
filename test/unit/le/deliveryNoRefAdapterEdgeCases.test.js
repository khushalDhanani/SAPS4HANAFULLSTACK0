'use strict';

const { DeliveryNoRefAdapter } = require('../../../srv/integration/s4hana/le/delivery-no-ref/DeliveryNoRefAdapter');

describe('srv/integration/s4hana/le/delivery-no-ref/DeliveryNoRefAdapter (edge & error paths)', () => {
  function makeAdapter(clientOverrides = {}, resolver = { resolve: jest.fn().mockResolvedValue({ salesOrganization: '1000', distributionChannel: '10', division: '00' }) }) {
    const adapter = new DeliveryNoRefAdapter({
      client: { get: jest.fn(), post: jest.fn(), ...clientOverrides },
      rfc: {}
    });
    adapter.resolver = resolver;
    return adapter;
  }

  const basePayload = {
    shippingPoint: '1104',
    shipToParty: '10135',
    plant: '1110',
    storageLocation: 'FG01',
    items: [{ material: 'M1', quantity: 2, uom: 'KG' }]
  };

  test('createDeliveryWithoutRef validates required fields and resolver errors', async () => {
    const adapter = makeAdapter();
    for (const bad of [
      {},
      { shippingPoint: '1104' },
      { shippingPoint: '1104', shipToParty: '10135' },
      { shippingPoint: '1104', shipToParty: '10135', plant: '1110' },
      { shippingPoint: '1104', shipToParty: '10135', plant: '1110', storageLocation: 'FG01', items: [] },
      { shippingPoint: '1104', shipToParty: '10135', plant: '1110', storageLocation: 'FG01', items: [{ quantity: 1 }] },
      ...[{ uom: 'KG' }, { quantity: '0', uom: 'KG' }, { quantity: 'x', uom: 'KG' }, { quantity: 1 }].map((it) => ({ ...basePayload, items: [{ material: 'M1', ...it }] }))
    ]) {
      await expect(adapter.createDeliveryWithoutRef(bad)).rejects.toMatchObject({ status: 400 });
    }

    const failingResolver = makeAdapter({}, {
      resolve: jest.fn().mockRejectedValue(new Error('could not resolve org; SAP reads failed: T001W denied'))
    });
    await expect(failingResolver.createDeliveryWithoutRef(basePayload)).rejects.toMatchObject({
      status: 400,
      message: expect.stringContaining('Enter Sales Organization')
    });
  });

  test('createDeliveryWithoutRef throws when HTTP 201 omits OutboundDelivery and maps S4 errors', async () => {
    const noNum = makeAdapter({ post: jest.fn().mockResolvedValue({ data: { d: {} } }) });
    await expect(noNum.createDeliveryWithoutRef(basePayload, { isTrusted: true })).rejects.toThrow('no OutboundDelivery number');

    const postErr = makeAdapter({ post: jest.fn().mockRejectedValue(Object.assign(new Error('S4 400'), { status: 400 })) });
    await expect(postErr.createDeliveryWithoutRef(basePayload)).rejects.toMatchObject({ status: 400 });
  });

  test('getDeliveryWithoutRef, getDeliveryTypes, getShippingPoints, getShipToParties, and getMaterials handle success and errors', async () => {
    const adapter = makeAdapter({
      get: jest.fn()
        .mockResolvedValueOnce({ data: { d: { OutboundDelivery: '8001', ShippingPoint: '1104' } } })
        .mockResolvedValueOnce({ data: { d: { results: [{ OutboundDelivery: '8001', DeliveryDocumentItem: '000010', Material: 'M1' }] } } })
        .mockResolvedValueOnce({ data: { d: { results: [{ DeliveryDocumentType: 'LO2', DeliveryDocumentTypeName: 'Outb' }] } } })
        .mockResolvedValueOnce({ data: { d: { results: [{ ShippingPoint: '1104', ShippingPoint_Text: 'Main' }] } } })
        .mockResolvedValueOnce({ data: { d: { results: [{ Customer: '10135', BusinessPartnerName1: 'Cust' }] } } })
        .mockResolvedValueOnce({ data: { d: { results: [{ Material: 'M1', Material_Text: 'Mat1' }] } } })
    });

    await expect(adapter.getDeliveryWithoutRef('')).rejects.toMatchObject({ status: 400 });
    expect((await adapter.getDeliveryWithoutRef('8001')).Items).toHaveLength(1);
    expect(await adapter.getDeliveryTypes()).toHaveLength(1);
    expect(await adapter.getShippingPoints()).toEqual([{ ShippingPoint: '1104', ShippingPointName: 'Main', ActiveDepartureCountry: undefined }]);
    expect(await adapter.getShipToParties()).toEqual([{ Customer: '10135', CustomerName: 'Cust', CityName: undefined, Country: undefined }]);
    expect(await adapter.getMaterials()).toEqual([{ Material: 'M1', MaterialName: 'Mat1', MaterialType: undefined, MaterialBaseUnit: undefined }]);

    const errAdapter = makeAdapter({ get: jest.fn().mockRejectedValue(Object.assign(new Error('S4 500'), { status: 500 })) });
    await expect(errAdapter.getDeliveryWithoutRef('8001')).rejects.toBeInstanceOf(Error);
    await expect(errAdapter.getDeliveryTypes()).rejects.toBeInstanceOf(Error);
    await expect(errAdapter.getShippingPoints()).rejects.toBeInstanceOf(Error);
    await expect(errAdapter.getShipToParties()).rejects.toBeInstanceOf(Error);
    await expect(errAdapter.getMaterials()).rejects.toBeInstanceOf(Error);
  });
});
