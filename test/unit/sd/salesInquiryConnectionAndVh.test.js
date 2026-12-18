'use strict';

const cds = require('@sap/cds');
const { soValueHelpConfig } = require('../../../srv/sd/sales-order/handlers/valueHelp.config');
const salesInquiryAdapter = require('../../../srv/integration/s4hana/sd/sales-inquiry/SalesInquiryAdapter');
const purchaseOrderAdapter = require('../../../srv/integration/s4hana/mm/purchase-order/PurchaseOrderAdapter');
const connectionMixin = require('../../../srv/integration/s4hana/sd/sales-inquiry/salesInquiryConnection');

describe('srv/sd/sales-order/handlers/valueHelp.config', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('dispatches every configured value help entry to the expected adapter method', async () => {
    const spies = [
      jest.spyOn(salesInquiryAdapter, 'readSoData').mockResolvedValue([{ SalesOrderType: 'OR' }]),
      jest.spyOn(salesInquiryAdapter, 'readWlData').mockResolvedValue([{ SalesOrganization: '1000' }]),
      jest.spyOn(salesInquiryAdapter, 'getMaterials').mockResolvedValue([{ Material: 'M1' }]),
      jest.spyOn(salesInquiryAdapter, 'getUnitsOfMeasure').mockResolvedValue([{ UnitOfMeasure: 'EA' }]),
      jest.spyOn(purchaseOrderAdapter, 'readMaintData').mockResolvedValue([{ Plant: '1120' }]),
      jest.spyOn(salesInquiryAdapter, 'getPaymentTerms').mockResolvedValue([{ PaymentTerms: '0001' }]),
      jest.spyOn(salesInquiryAdapter, 'getContactPersons').mockResolvedValue([{ ContactPerson: '1' }])
    ];

    for (const entry of soValueHelpConfig) {
      const rows = await entry.read({ entity: entry.entities[0] });
      expect(Array.isArray(rows)).toBe(true);
    }
    for (const spy of spies) expect(spy).toHaveBeenCalledTimes(1);
    expect(spies[3]).toHaveBeenCalledWith(expect.any(Object), { preferSo: true });
  });
});

describe('srv/integration/s4hana/sd/sales-inquiry/salesInquiryConnection', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  function makeAdapter(overrides = {}) {
    return Object.assign(Object.create(connectionMixin), {
      client: { destinationName: 'S4HANA_DEV', resolveDestination: jest.fn().mockResolvedValue({ url: 'https://s4.invalid' }) },
      ...overrides
    });
  }

  test('init connects WL/FS/SO services and logs warnings when cds.connect.to rejects', async () => {
    const connectSpy = jest.spyOn(cds.connect, 'to')
      .mockResolvedValueOnce({ name: 'WL' })
      .mockRejectedValueOnce(new Error('FS offline'))
      .mockResolvedValueOnce({ name: 'SO' });

    const adapter = makeAdapter();
    await adapter.init();
    expect(adapter.s4hanaWL).toEqual({ name: 'WL' });
    expect(adapter.s4hanaFS).toBeUndefined();
    expect(adapter.s4hanaSO).toEqual({ name: 'SO' });
    expect(connectSpy).toHaveBeenCalledTimes(3);
  });

  test('_getDestination returns resolved destination or throws descriptive error', async () => {
    const adapter = makeAdapter();
    await expect(adapter._getDestination()).resolves.toEqual({ url: 'https://s4.invalid' });

    adapter.client.resolveDestination.mockResolvedValueOnce(null);
    await expect(adapter._getDestination()).rejects.toThrow("Destination 'S4HANA_DEV' not found");
  });

  test('readWlData, readFsData, and readSoData throw 503 when disconnected and 502 when remote call fails', async () => {
    jest.spyOn(cds.connect, 'to').mockRejectedValue(new Error('not bound'));
    const disconnected = makeAdapter();
    await expect(disconnected.readWlData({})).rejects.toMatchObject({ status: 503 });
    await expect(disconnected.readFsData({})).rejects.toMatchObject({ status: 503 });
    await expect(disconnected.readSoData({})).rejects.toMatchObject({ status: 503 });

    const failingSvc = { run: jest.fn().mockRejectedValue(new Error('SAP 500')) };
    const connected = makeAdapter({ s4hanaWL: failingSvc, s4hanaFS: failingSvc, s4hanaSO: failingSvc });
    await expect(connected.readWlData({})).rejects.toMatchObject({ status: 502 });
    await expect(connected.readFsData({})).rejects.toMatchObject({ status: 502 });
    await expect(connected.readSoData({})).rejects.toMatchObject({ status: 502 });
  });
});
