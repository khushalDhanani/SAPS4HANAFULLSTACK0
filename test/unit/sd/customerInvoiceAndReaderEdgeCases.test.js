'use strict';

const cds = require('@sap/cds');
const { CustomerInvoiceAdapter } = require('../../../srv/integration/s4hana/sd/customer-invoice/CustomerInvoiceAdapter');
const {
  getSalesOrders,
  getSalesOrder,
  getSalesOrderDefaults,
  checkATP
} = require('../../../srv/integration/s4hana/sd/sales-inquiry/salesOrderReader');

jest.mock('../../../srv/integration/s4hana/SapRequestContext', () => ({
  runRemoteService: jest.fn()
}));

const { runRemoteService } = require('../../../srv/integration/s4hana/SapRequestContext');

describe('CustomerInvoiceAdapter edge cases', () => {
  afterEach(() => jest.restoreAllMocks());

  test('getBillingDocuments handles non-CAP options, array d, NaN __count, and client errors', async () => {
    const client = {
      get: jest.fn()
        .mockResolvedValueOnce({ data: { d: [{ BillingDocument: '9001', TotalNetAmount: '10', TaxAmount: '2', TotalGrossAmount: '12' }] } })
        .mockResolvedValueOnce({ data: { d: { results: [{ BillingDocument: '9002' }], __count: 'abc' } } })
        .mockRejectedValueOnce(Object.assign(new Error('timeout'), { status: 504 }))
    };
    const adapter = new CustomerInvoiceAdapter({ client });

    const r1 = await adapter.getBillingDocuments({}, { etag: '"W/1"', headers: { authorization: 'Bearer x', 'if-match': '"W/1"' } });
    expect(r1.count).toBe(1);
    expect(client.get.mock.calls[0][1].headers['If-Match']).toBe('"W/1"');
    expect(client.get.mock.calls[0][1].headers.authorization).toBeUndefined();

    const r2 = await adapter.getBillingDocuments({});
    expect(r2.count).toBe(1);

    await expect(adapter.getBillingDocuments({})).rejects.toMatchObject({ status: expect.any(Number) });
  });

  test('getBillingDocument maps client errors and handles null d', async () => {
    const client = {
      get: jest.fn()
        .mockResolvedValueOnce({ data: {} })
        .mockRejectedValueOnce(Object.assign(new Error('not found'), { status: 404 }))
    };
    const adapter = new CustomerInvoiceAdapter({ client });

    const res = await adapter.getBillingDocument('9001');
    expect(res.BillingDocument).toBe('');
    await expect(adapter.getBillingDocument('9001')).rejects.toMatchObject({ status: expect.any(Number) });
  });

  test('postBillingDocumentToAccounting covers non-ASSERTION error, Status C without doc, B, A, and unknown status', async () => {
    const client = {
      post: jest.fn()
        .mockRejectedValueOnce(Object.assign(new Error('SAP 500'), { status: 500 }))
        .mockResolvedValueOnce({ data: { d: { results: [] } } })
        .mockResolvedValueOnce({ data: { d: { results: [] } } })
        .mockResolvedValueOnce({ data: { d: { results: [] } } })
        .mockResolvedValueOnce({ data: { d: { results: [] } } }),
      get: jest.fn()
        .mockResolvedValueOnce({ data: { d: { BillingDocument: '9001', AccountingTransferStatus: 'C' } } })
        .mockResolvedValueOnce({ data: { d: { BillingDocument: '9001', AccountingTransferStatus: 'B' } } })
        .mockResolvedValueOnce({ data: { d: { BillingDocument: '9001', AccountingTransferStatus: 'A' } } })
        .mockResolvedValueOnce({ data: { d: { BillingDocument: '9001', AccountingTransferStatus: 'X' } } })
        .mockRejectedValueOnce(new Error('readback failed 1'))
        .mockRejectedValueOnce(new Error('readback failed 2'))
        .mockRejectedValueOnce(new Error('readback failed 3'))
    };
    const adapter = new CustomerInvoiceAdapter({ client });

    await expect(adapter.postBillingDocumentToAccounting({ billingDocument: '9001' })).rejects.toMatchObject({ status: expect.any(Number) });

    const okC = await adapter.postBillingDocumentToAccounting({ billingDocument: '9001' }, { data: { ETag: '"e1"' }, reject: jest.fn() });
    expect(okC.Success).toBe(true);
    expect(okC.Message).toBe('Transferred to Accounting in SAP S/4HANA.');

    await expect(adapter.postBillingDocumentToAccounting({ billingDocument: '9001' })).rejects.toThrow(/Status B/);
    await expect(adapter.postBillingDocumentToAccounting({ billingDocument: '9001' })).rejects.toThrow(/Status A/);

    jest.spyOn(global, 'setTimeout').mockImplementation((fn) => { fn(); return 0; });
    await expect(adapter.postBillingDocumentToAccounting({ billingDocument: '9001' })).rejects.toThrow(/No accounting document/);
  });

  test('cancelBillingDocument covers POST error, MessageType E, and cancellation without cancelDoc', async () => {
    const client = {
      post: jest.fn()
        .mockRejectedValueOnce(Object.assign(new Error('cancel failed'), { status: 500 }))
        .mockResolvedValueOnce({ data: { d: { results: [{ MessageType: 'E', Message: 'Already cancelled' }] } } })
        .mockResolvedValueOnce({ data: { d: { results: [{}] } } }),
      get: jest.fn()
        .mockResolvedValueOnce({ data: { d: { BillingDocument: '9001', BillingDocumentIsCancelled: true } } })
    };
    const adapter = new CustomerInvoiceAdapter({ client });

    await expect(adapter.cancelBillingDocument({ billingDocument: '9001' })).rejects.toMatchObject({ status: expect.any(Number) });
    await expect(adapter.cancelBillingDocument({ billingDocument: '9001' })).rejects.toThrow('Already cancelled');

    const ok = await adapter.cancelBillingDocument({ billingDocument: '9001' });
    expect(ok.Success).toBe(true);
    expect(ok.Message).toBe('Billing document 9001 successfully cancelled in SAP S/4HANA.');
  });
});

describe('salesOrderReader', () => {
  beforeEach(() => {
    jest.clearAllMocks();
  });

  test('getSalesOrders uses s4hanaSO when available and propagates $count', async () => {
    const rows = [{ SalesOrder: '5001' }];
    rows.$count = 42;
    runRemoteService.mockResolvedValueOnce(rows);
    const adapter = { init: jest.fn().mockResolvedValue(), s4hanaSO: {} };

    const res = await getSalesOrders(adapter, {
      SELECT: {
        columns: ['SalesOrder'],
        where: [{ ref: ['SalesOrder'] }, '=', { val: '5001' }],
        orderBy: [{ ref: ['SalesOrder'], sort: 'asc' }],
        limit: { rows: { val: 10 }, offset: { val: 5 } },
        count: true
      }
    });

    expect(res).toEqual(rows);
    expect(res.$count).toBe(42);
  });

  test('getSalesOrders falls back to HTTP client, normalizes dates, and rejects untranslatable filters', async () => {
    runRemoteService.mockRejectedValueOnce(new Error('CDS fail'));
    const executeFn = jest.fn().mockResolvedValueOnce({
      data: {
        d: {
          results: [{
            SalesOrder: '5001',
            CreationDate: '/Date(1700000000000)/',
            LastChangeDateTime: '/Date(1700000000000+0000)/'
          }],
          __count: '1'
        }
      }
    }).mockRejectedValueOnce(Object.assign(new Error('HTTP 502'), { status: 502 }));

    const adapter = {
      init: jest.fn().mockResolvedValue(),
      s4hanaSO: {},
      _getDestination: jest.fn().mockResolvedValue({ url: 'http://sap' }),
      client: { _execute: executeFn }
    };

    const res = await getSalesOrders(adapter, {
      SELECT: {
        limit: { rows: 20, offset: 5 },
        where: [{ ref: ['SalesOrder'] }, '=', { val: '5001' }],
        count: true
      }
    });
    expect(res[0].CreationDate).toBe('2023-11-14');
    expect(res[0].LastChangeDateTime).toContain('2023-11-14T');
    expect(res.$count).toBe(1);

    // Untranslatable filter throws 500
    const adapterNoCds = { init: jest.fn().mockResolvedValue(), _getDestination: jest.fn().mockResolvedValue({}), client: { _execute: executeFn } };
    await expect(getSalesOrders(adapterNoCds, { SELECT: { where: [{ xpr: [] }] } })).rejects.toMatchObject({ status: 500 });

    // HTTP failure maps via preserveSapError
    await expect(getSalesOrders(adapterNoCds, { _queryOptions: { $top: '5', $skip: '0', $filter: "SalesOrder eq '5001'" } })).rejects.toThrow(/Sales orders cannot be read/);
  });

  test('getSalesOrder handles CDS expand, flat fallback, HTTP fallback, 404, and 502', async () => {
    const adapter = {
      init: jest.fn().mockResolvedValue(),
      s4hanaSO: {},
      _getDestination: jest.fn().mockResolvedValue({}),
      client: {
        _execute: jest.fn()
          .mockResolvedValueOnce({ data: { d: { SalesOrder: '5001' } } })
          .mockRejectedValueOnce(Object.assign(new Error('Not found'), { status: 404 }))
          .mockRejectedValueOnce(Object.assign(new Error('Down'), { status: 502 }))
      }
    };

    runRemoteService.mockResolvedValueOnce({ SalesOrder: '5001' });
    expect(await getSalesOrder(adapter, '5001')).toEqual({ SalesOrder: '5001' });

    runRemoteService.mockRejectedValueOnce(new Error('expand fail')).mockResolvedValueOnce({ SalesOrder: '5002' });
    expect(await getSalesOrder(adapter, '5002')).toEqual({ SalesOrder: '5002' });

    runRemoteService.mockRejectedValueOnce(new Error('e1')).mockRejectedValueOnce(new Error('e2'));
    expect(await getSalesOrder(adapter, '5001')).toEqual({ SalesOrder: '5001' });

    runRemoteService.mockRejectedValueOnce(new Error('e1')).mockRejectedValueOnce(new Error('e2'));
    expect(await getSalesOrder(adapter, '5999')).toBeNull();

    runRemoteService.mockRejectedValueOnce(new Error('e1')).mockRejectedValueOnce(new Error('e2'));
    await expect(getSalesOrder(adapter, '5001')).rejects.toThrow(/Sales order 5001 cannot be read/);
  });

  test('getSalesOrderDefaults resolves config and falls back on error', async () => {
    const okAdapter = {
      resolver: { resolve: jest.fn().mockResolvedValue({ orderType: 'OR', salesOrganization: '2000', distributionChannel: '20', division: '00', currency: 'USD' }) }
    };
    const d1 = await getSalesOrderDefaults(okAdapter, { plant: '2000' });
    expect(d1.SalesOrderType).toBe('OR');
    expect(d1.Plant).toBe('2000');

    const errAdapter = { resolver: { resolve: jest.fn().mockRejectedValue(new Error('no db')) } };
    const d2 = await getSalesOrderDefaults(errAdapter);
    expect(d2.SalesOrderType).toBe('ZDOM');
    expect(d2.TransactionCurrency).toBe('INR');
  });

  test('checkATP covers destination failure, success parsing, and SAP error', async () => {
    const noDestAdapter = { _getDestination: jest.fn().mockRejectedValue(new Error('no dest')) };
    await expect(checkATP(noDestAdapter, '5001', '10')).rejects.toMatchObject({ status: 503 });

    const executeFn = jest.fn()
      .mockResolvedValueOnce({ data: { d: { CheckATP: { RequestedQty: '10', ConfirmedQty: '8', ReqDlvDate: '2026-12-20', CnfDlvDate: '2026-12-21', SalesUnit: 'EA' } } } })
      .mockRejectedValueOnce({ message: 'err', response: { data: { error: { message: { value: 'ATP locked' } } } } });
    const adapter = { _getDestination: jest.fn().mockResolvedValue({}), client: { _execute: executeFn } };

    const res = await checkATP(adapter, '5001', '10');
    expect(res).toEqual({ RequestedQty: 10, ConfirmedQty: 8, ReqDlvDate: '2026-12-20', CnfDlvDate: '2026-12-21', SalesUnit: 'EA' });

    await expect(checkATP(adapter, '5001', '10')).rejects.toThrow(/ATP locked/);
  });
});
