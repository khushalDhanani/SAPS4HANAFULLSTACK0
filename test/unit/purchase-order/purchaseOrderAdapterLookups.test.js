'use strict';

/**
 * PurchaseOrderAdapter lookups: payment terms cached per scope (empty answers not cached), remote services connected
 * once, and read errors passed on. Fake HTTP execution and fake CAP remote services; nothing reaches SAP.
 */

const cds = require('@sap/cds');
const { PurchaseOrderAdapter } = require('../../../srv/integration/s4hana/mm/purchase-order/PurchaseOrderAdapter');

const DEST = { url: 'https://sap.example.invalid/sap/opu/odata/sap/C_PURCHASEORDER_FS_SRV', headers: { 'sap-client': '100' } };
const adapter = () => new PurchaseOrderAdapter({ client: { destinationName: 'S4', _execute: jest.fn() } });

describe('getValidPaymentTerms', () => {
  test('normalizes terms, queries the value help at the service root, and serves the next call from cache', async () => {
    const a = adapter();
    const exec = jest.fn(async () => ({ data: { d: { results: [{ PaymentTerms: ' 0001 ' }, { PaymentTerms: 'nt30' }, {}] } } }));
    const terms = await a.getValidPaymentTerms({ destination: DEST, executeHttpRequest: exec, headers: { 'X-Test': '1' } });
    expect([...terms]).toEqual(['0001', 'NT30']);
    expect(exec.mock.calls[0][1]).toMatchObject({
      url: 'https://sap.example.invalid/sap/opu/odata/sap/MM_PUR_PO_MAINT_V2_SRV/C_MM_PaymentTermValueHelp?$select=PaymentTerms&$format=json',
      headers: { Accept: 'application/json', 'sap-client': '100', 'X-Test': '1' }
    });
    await expect(a.getValidPaymentTerms({ destination: DEST, executeHttpRequest: exec })).resolves.toBe(terms);
    expect(exec).toHaveBeenCalledTimes(1);
    await a.getValidPaymentTerms({ destination: DEST, executeHttpRequest: exec, forceRefresh: true });
    expect(exec).toHaveBeenCalledTimes(2);
  });

  test('an empty answer is null and not cached; an error is null', async () => {
    const a = adapter();
    const exec = jest.fn(async () => ({ data: {} }));
    await expect(a.getValidPaymentTerms({ destination: {}, executeHttpRequest: exec })).resolves.toBeNull();
    await a.getValidPaymentTerms({ destination: {}, executeHttpRequest: exec });
    expect(exec).toHaveBeenCalledTimes(2);
    await expect(a.getValidPaymentTerms({ destination: DEST, executeHttpRequest: jest.fn(async () => { throw new Error('503'); }) })).resolves.toBeNull();
  });

  test('clearMetricsCache empties the payment terms cache', async () => {
    const a = adapter();
    const exec = jest.fn(async () => ({ data: { d: { results: [{ PaymentTerms: '0001' }] } } }));
    await a.getValidPaymentTerms({ destination: DEST, executeHttpRequest: exec });
    a.clearMetricsCache();
    await a.getValidPaymentTerms({ destination: DEST, executeHttpRequest: exec });
    expect(exec).toHaveBeenCalledTimes(2);
  });
});

describe('remote read services', () => {
  let connect;
  afterEach(() => connect && connect.mockRestore());

  test('the FS and maintenance services are connected once and their errors are passed on', async () => {
    const fs = { run: jest.fn(async () => [{ PurchaseOrder: '4500000001' }]) };
    const maint = { run: jest.fn(async () => { throw new Error('maint down'); }) };
    connect = jest.spyOn(cds.connect, 'to').mockImplementation(async (name) => (name === 'C_PURCHASEORDER_FS_SRV' ? fs : maint));
    const a = adapter();
    const q = cds.ql.SELECT.from('C_PURCHASEORDER_FS_SRV.C_PurchaseOrderFs');
    await expect(a.readFsData(q)).resolves.toEqual([{ PurchaseOrder: '4500000001' }]);
    await a.readFsData(q);
    await expect(a.readMaintData(q)).rejects.toThrow('maint down');
    await expect(a.readMaintData(q)).rejects.toThrow('maint down');
    expect(connect.mock.calls.map((c) => c[0])).toEqual(['C_PURCHASEORDER_FS_SRV', 'MM_PUR_PO_MAINT_V2_SRV']);

    fs.run.mockRejectedValueOnce(new Error('fs down'));
    await expect(a.readFsData(q)).rejects.toThrow('fs down');
  });
});
