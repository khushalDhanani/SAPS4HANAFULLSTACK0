'use strict';

const registerSalesOrderHandlers = require('../../../srv/sd/sales-order/handlers/salesOrder.handler');
const salesInquiryAdapter = require('../../../srv/integration/s4hana/sd/sales-inquiry/SalesInquiryAdapter');

describe('srv/sd/sales-order/handlers/salesOrder.handler (edge & error paths)', () => {
  let handlers;

  beforeEach(() => {
    handlers = {};
    const srv = { on: (ev, entityOrFn, maybeFn) => { handlers[typeof entityOrFn === 'string' ? `${ev}:${entityOrFn}` : ev] = maybeFn || entityOrFn; } };
    registerSalesOrderHandlers(srv);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  function makeReq(data = {}, headers = {}) {
    return {
      data,
      headers,
      query: { SELECT: {} },
      user: { id: 'U1' },
      error: jest.fn((...args) => ({ __error: args }))
    };
  }

  test('READ SalesOrders returns 404 when key missing in SAP and maps adapter errors', async () => {
    jest.spyOn(salesInquiryAdapter, 'getSalesOrder').mockResolvedValueOnce(null);
    const req404 = makeReq({ SalesOrder: '999' });
    await handlers['READ:SalesOrders'](req404);
    expect(req404.error).toHaveBeenCalledWith(404, 'Sales Order 999 not found');

    jest.spyOn(salesInquiryAdapter, 'getSalesOrders').mockRejectedValueOnce(Object.assign(new Error('S4 down'), { status: 503 }));
    const req503 = makeReq();
    await handlers['READ:SalesOrders'](req503);
    expect(req503.error).toHaveBeenCalled();

    jest.spyOn(salesInquiryAdapter, 'readSoData').mockRejectedValueOnce(Object.assign(new Error('SO down'), { status: 502 }));
    const reqItems = makeReq();
    await handlers['READ:SalesOrderItems'](reqItems);
    expect(reqItems.error).toHaveBeenCalled();
  });

  test('createSalesOrder handles validation 400, NO_DOCUMENT_NUMBER, and SALES_ORDER_CREATED_VERIFICATION_FAILED', async () => {
    const reqBad = makeReq({});
    await handlers.createSalesOrder(reqBad);
    expect(reqBad.error).toHaveBeenCalledWith(400, expect.any(String));

    const validData = {
      header: {
        SalesOrderType: 'OR',
        SalesOrganization: '1000',
        DistributionChannel: '10',
        OrganizationDivision: '00',
        SoldToParty: '100001',
        TransactionCurrency: 'USD'
      },
      items: [{ Material: 'M1', OrderQuantity: 1, OrderQuantityUnit: 'EA', Plant: '1120' }]
    };

    jest.spyOn(salesInquiryAdapter, 'createSalesOrder').mockResolvedValueOnce({});
    const reqNoDoc = makeReq(validData);
    await expect(handlers.createSalesOrder(reqNoDoc)).rejects.toMatchObject({ code: 'NO_DOCUMENT_NUMBER', status: 502 });

    jest.spyOn(salesInquiryAdapter, 'createSalesOrder').mockRejectedValueOnce(
      Object.assign(new Error('readback failed'), { status: 502, SalesOrder: '0000001234' })
    );
    const reqVerifFail = makeReq(validData);
    await handlers.createSalesOrder(reqVerifFail);
    expect(reqVerifFail.error).toHaveBeenCalledWith(expect.objectContaining({
      code: 'SALES_ORDER_CREATED_VERIFICATION_FAILED',
      $sanitize: false
    }));
  });

  test('getCustomerDefaults, getSalesOrderDefaults, getSalesOrderMetrics, and checkATP handle success and errors', async () => {
    jest.spyOn(salesInquiryAdapter, 'getCustomerDefaults').mockRejectedValueOnce(new Error('cust err'));
    const reqCust = makeReq({ Customer: '1' });
    await handlers.getCustomerDefaults(reqCust);
    expect(reqCust.error).toHaveBeenCalled();

    jest.spyOn(salesInquiryAdapter, 'getSalesOrderDefaults').mockResolvedValueOnce({ SalesOrderType: 'OR' });
    expect(await handlers.getSalesOrderDefaults(makeReq())).toEqual({ SalesOrderType: 'OR' });

    jest.spyOn(salesInquiryAdapter, 'getSalesMetrics').mockRejectedValueOnce(new Error('metrics err'));
    const reqMetrics = makeReq();
    await handlers.getSalesOrderMetrics(reqMetrics);
    expect(reqMetrics.error).toHaveBeenCalled();
    jest.spyOn(salesInquiryAdapter, 'getSalesMetrics').mockRejectedValueOnce(new Error('raw err'));
    await expect(handlers.getSalesOrderMetrics(null)).rejects.toThrow('raw err');

    const reqAtpBad = makeReq({});
    await handlers.checkATP(reqAtpBad);
    expect(reqAtpBad.error).toHaveBeenCalledWith(400, expect.stringContaining('SalesOrderID'));

    jest.spyOn(salesInquiryAdapter, 'checkATP').mockRejectedValueOnce(new Error('atp err'));
    const reqAtpErr = makeReq({ SalesOrderID: '123' });
    await handlers.checkATP(reqAtpErr);
    expect(reqAtpErr.error).toHaveBeenCalled();
  });
});
