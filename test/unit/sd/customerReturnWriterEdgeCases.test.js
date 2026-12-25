'use strict';

const CustomerReturnWriter = require('../../../srv/integration/s4hana/sd/customer-return/CustomerReturnWriter');

describe('CustomerReturnWriter edge cases', () => {
  test.each(['createCustomerReturn', 'createCustomerReturnViaRfc'])('%s refuses an item without material instead of leaving it out', async (method) => {
    const client = { post: jest.fn() };
    const rfc = { readTable: jest.fn(), call: jest.fn() };
    const item = { Material: 'MAT1', OrderQuantity: 1, OrderQuantityUnit: 'EA', ProductionPlant: '1120' };
    await expect(new CustomerReturnWriter({ client, rfc })[method]({
      SoldToParty: '100001', ReturnsOrderReason: '001', PurchaseOrderByCustomer: 'PO-1', Items: [item, { ...item, Material: ' ' }]
    })).rejects.toMatchObject({ status: 400, message: expect.stringContaining('Material for every item') });
    expect(client.post).not.toHaveBeenCalled();
    expect(rfc.call).not.toHaveBeenCalled();
  });

  test.each([
    ['createCustomerReturn', undefined], ['createCustomerReturn', '  '], ['createCustomerReturnViaRfc', undefined], ['createCustomerReturnViaRfc', '  ']
  ])('%s refuses customer reference %j instead of inventing one', async (method, PurchaseOrderByCustomer) => {
    const client = { post: jest.fn() };
    const rfc = { readTable: jest.fn(), call: jest.fn() };
    await expect(new CustomerReturnWriter({ client, rfc })[method]({
      SoldToParty: '100001', ReturnsOrderReason: '001', PurchaseOrderByCustomer, Items: [{ Material: 'MAT1', OrderQuantity: 1, OrderQuantityUnit: 'EA', ProductionPlant: '1120' }]
    })).rejects.toMatchObject({ code: 400, message: expect.stringContaining('PurchaseOrderByCustomer is mandatory') });
    expect(client.post).not.toHaveBeenCalled();
    expect(rfc.call).not.toHaveBeenCalled();
  });

  test('createCustomerReturn maps unexpected OData error via mapS4Error', async () => {
    const http = {
      post: jest.fn().mockRejectedValue(Object.assign(new Error('SAP gateway error'), { status: 502 }))
    };
    const rfc = {
      readTable: jest.fn()
        .mockResolvedValueOnce([{ WERKS: '1120' }])
        .mockResolvedValueOnce([{ VKORG: '1000', VTWEG: '10', SPART: '00' }])
    };
    const writer = new CustomerReturnWriter({
      client: http,
      rfc,
      getCustomerReturn: jest.fn()
    });

    await expect(writer.createCustomerReturn({
      SoldToParty: '100001',
      ReturnsOrderReason: '001', PurchaseOrderByCustomer: 'PO-1',
      CustomerReturnDate: '2026-12-18',
      Items: [{ Material: 'MAT1', OrderQuantity: 1, OrderQuantityUnit: 'EA', ProductionPlant: '1120' }]
    })).rejects.toMatchObject({ status: expect.any(Number) });
    expect(http.post).toHaveBeenCalled();
  });

  test('createCustomerReturnViaRfc validates inputs, checks T001W/persistence, and tolerates OData totals read failure', async () => {
    const rfc = {
      readTable: jest.fn()
        .mockResolvedValueOnce([]) // T001W empty
        .mockResolvedValueOnce([{ WERKS: '1120' }]) // T001W ok
        .mockResolvedValueOnce([{ VKORG: '1000', VTWEG: '10', SPART: '00' }]) // KNVV
        .mockResolvedValueOnce([{ WERKS: '1120' }]) // T001W ok
        .mockResolvedValueOnce([{ VKORG: '1000', VTWEG: '10', SPART: '00' }]) // KNVV
    };
    const getCustomerReturn = jest.fn().mockRejectedValue(new Error('OData totals unavailable'));
    const writer = new CustomerReturnWriter({ http: {}, rfc, getCustomerReturn });

    await expect(writer.createCustomerReturnViaRfc({})).rejects.toThrow(/SoldToParty is mandatory/);
    await expect(writer.createCustomerReturnViaRfc({ SoldToParty: 'C1' })).rejects.toThrow(/ReturnsOrderReason is mandatory/);
    await expect(writer.createCustomerReturnViaRfc({ SoldToParty: 'C1', ReturnsOrderReason: '001', PurchaseOrderByCustomer: 'PO-1', Items: [] })).rejects.toThrow(/At least one line item/);

    await expect(writer.createCustomerReturnViaRfc({
      SoldToParty: '100001',
      ReturnsOrderReason: '001', PurchaseOrderByCustomer: 'PO-1',
      Items: [{ Material: 'MAT1', ProductionPlant: '9999' }]
    })).rejects.toThrow(/Plant 9999 does not exist/);

    // Persistence mismatch
    const badCreator = {
      create: jest.fn().mockResolvedValue({ CustomerReturn: '0004500185' }),
      readBack: jest.fn().mockResolvedValue({ header: { AUGRU: '999' }, items: [{}] })
    };
    await expect(writer.createCustomerReturnViaRfc({
      SoldToParty: '100001',
      ReturnsOrderReason: '001', PurchaseOrderByCustomer: 'PO-1',
      Items: [{ Material: 'MAT1', ProductionPlant: '1120', StorageLocation: 'ST01' }]
    }, { creator: badCreator })).rejects.toThrow(/did not store/);

    // Success even when getCustomerReturn totals lookup fails
    const okCreator = {
      create: jest.fn().mockResolvedValue({ CustomerReturn: '0004500185' }),
      readBack: jest.fn().mockResolvedValue({ header: { AUGRU: '001', VGBEL: '123' }, items: [{ VGBEL: '123', LGORT: 'ST01' }] })
    };
    const res = await writer.createCustomerReturnViaRfc({
      SoldToParty: '100001',
      ReturnsOrderReason: '001', PurchaseOrderByCustomer: 'PO-1',
      Items: [{ Material: 'MAT1', ProductionPlant: '1120', StorageLocation: 'ST01', ReferenceSDDocument: '123' }]
    }, { creator: okCreator });
    expect(res).toMatchObject({ CustomerReturn: '4500185', Success: true, TotalNetAmount: null });

    await expect(new CustomerReturnWriter({}).getCustomerReturn('123'))
      .rejects.toThrow('getCustomerReturn is not available on adapter');
  });
});
