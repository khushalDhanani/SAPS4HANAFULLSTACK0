'use strict';

jest.mock('../../../srv/auth/authorization/capEnforcer', () => {
  const actual = jest.requireActual('../../../srv/auth/authorization/capEnforcer');
  return {
    ...actual,
    rowInWriteScope: jest.fn(() => true)
  };
});

const { rowInWriteScope } = require('../../../srv/auth/authorization/capEnforcer');
const registerCustomerInvoiceHandlers = require('../../../srv/sd/customer-invoice/handlers/customerInvoice.handler');
const customerInvoiceAdapter = require('../../../srv/integration/s4hana/sd/customer-invoice/CustomerInvoiceAdapter');
const registerSalesInquiryHandlers = require('../../../srv/sd/sales-inquiry/handlers/salesInquiry.handler');
const salesInquiryAdapter = require('../../../srv/integration/s4hana/sd/sales-inquiry/SalesInquiryAdapter');

function makeReq(data = {}, extra = {}) {
  return {
    data,
    headers: {},
    query: { SELECT: {} },
    user: { id: 'U1' },
    error: jest.fn((...args) => ({ __error: args })),
    ...extra
  };
}

describe('srv/sd/customer-invoice/handlers/customerInvoice.handler (edge & filter paths)', () => {
  let handlers;

  beforeEach(() => {
    handlers = {};
    const srv = { on: (ev, entityOrFn, maybeFn) => { handlers[typeof entityOrFn === 'string' ? `${ev}:${entityOrFn}` : ev] = maybeFn || entityOrFn; } };
    registerCustomerInvoiceHandlers(srv);
    rowInWriteScope.mockReturnValue(true);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('READ CustomerInvoices applies filter, search, and error paths', async () => {
    const sample = [
      { BillingDocument: '9001', SoldToParty: '101', SoldToPartyFullName: 'Alpha', BillingDocumentType: 'F2', AccountingTransferStatus: 'A', BillingDocumentIsCancelled: false, SDDocumentCategory: 'M' },
      { BillingDocument: '9002', SoldToParty: '102', SoldToPartyFullName: 'Beta', BillingDocumentType: 'F2', AccountingTransferStatus: 'C', BillingDocumentIsCancelled: false, SDDocumentCategory: 'M' },
      { BillingDocument: '9003', SoldToParty: '103', SoldToPartyFullName: 'Gamma', BillingDocumentType: 'S1', AccountingTransferStatus: 'E', BillingDocumentIsCancelled: true, SDDocumentCategory: 'N' }
    ];
    const get = jest.spyOn(customerInvoiceAdapter, 'getBillingDocuments').mockResolvedValue({ results: sample, count: 3 });
    const criteriaOf = async (extra) => {
      get.mockClear();
      expect(await handlers['READ:CustomerInvoices'](makeReq({}, extra))).toBe(sample);
      return get.mock.calls[0][0].criteria;
    };

    expect(await criteriaOf({ req: { url: `/X?$filter=${encodeURIComponent("AccountingTransferStatus ne 'C' and contains(SoldToPartyFullName,'alpha')")}` } }))
      .toMatchObject({ status: 'open', anyText: ['alpha'] });
    expect(await criteriaOf({ req: { url: `/X?$filter=${encodeURIComponent("BillingDocumentIsCancelled eq true")}` } })).toMatchObject({ cancelled: true });
    expect(await criteriaOf({ req: { url: `/X?$filter=${encodeURIComponent("BillingDocumentIsCancelled eq false")}` }, query: { SELECT: { search: [{ val: 'Beta' }] } } }))
      .toMatchObject({ cancelled: false, allText: ['Beta'] });

    jest.spyOn(customerInvoiceAdapter, 'getBillingDocuments').mockRejectedValueOnce(new Error('S4 down'));
    const reqErr = makeReq();
    await handlers['READ:CustomerInvoices'](reqErr);
    expect(reqErr.error).toHaveBeenCalled();
  });

  test('getInvoiceMetrics error and releaseInvoiceToAccounting guards (400/403/already-released)', async () => {
    jest.spyOn(customerInvoiceAdapter, 'getBillingDocuments').mockRejectedValueOnce(new Error('metrics down'));
    const reqM = makeReq();
    await handlers.getInvoiceMetrics(reqM);
    expect(reqM.error).toHaveBeenCalled();

    const reqNoDoc = makeReq({});
    await handlers.releaseInvoiceToAccounting(reqNoDoc);
    expect(reqNoDoc.error).toHaveBeenCalledWith(400, expect.stringContaining('BillingDocument is required'));

    jest.spyOn(customerInvoiceAdapter, 'getBillingDocument').mockResolvedValueOnce({ BillingDocument: '9001', SalesOrganization: '1000' });
    rowInWriteScope.mockReturnValueOnce(false);
    const req403 = makeReq({ BillingDocument: '9001' });
    await handlers.releaseInvoiceToAccounting(req403);
    expect(req403.error).toHaveBeenCalledWith(403, expect.any(String));

    for (const [doc, msg] of [
      [{ BillingDocument: '9001', BillingDocumentIsCancelled: true }, 'cancelled'],
      [{ BillingDocument: '9001', AccountingTransferStatus: 'D' }, 'Pro Forma'],
      [{ BillingDocument: '9001', AccountingTransferStatus: 'A' }, 'Posting Block']
    ]) {
      jest.spyOn(customerInvoiceAdapter, 'getBillingDocument').mockResolvedValueOnce(doc);
      const r = makeReq({ BillingDocument: '9001' });
      await handlers.releaseInvoiceToAccounting(r);
      expect(r.error).toHaveBeenCalledWith(400, expect.stringContaining(msg));
    }

    jest.spyOn(customerInvoiceAdapter, 'getBillingDocument').mockResolvedValueOnce({
      BillingDocument: '9001', AccountingTransferStatus: 'C', AccountingDocument: '1900001', FiscalYear: '2026'
    });
    expect(await handlers.releaseInvoiceToAccounting(makeReq({ BillingDocument: '9001' }))).toMatchObject({
      Success: true,
      AccountingDocument: '1900001'
    });
  });
});

describe('srv/sd/sales-inquiry/handlers/salesInquiry.handler (edge & error paths)', () => {
  let handlers;

  beforeEach(() => {
    handlers = {};
    const srv = { on: (ev, entityOrFn, maybeFn) => { handlers[typeof entityOrFn === 'string' ? `${ev}:${entityOrFn}` : ev] = maybeFn || entityOrFn; } };
    registerSalesInquiryHandlers(srv);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  test('READ SalesInquiries & SalesInquiryItems handle found, 404, and SAP errors', async () => {
    jest.spyOn(salesInquiryAdapter, 'getInquiry').mockResolvedValueOnce({ header: { SalesInquiry: '1001' }, items: [{ Material: 'M1' }], itemsUnavailable: true });
    const found = await handlers['READ:SalesInquiries'](makeReq({ SalesInquiry: '1001' }));
    expect(found).toMatchObject({ SalesInquiry: '1001', itemsUnavailable: true, to_Items: [{ Material: 'M1' }] });

    jest.spyOn(salesInquiryAdapter, 'getInquiry').mockResolvedValueOnce(null);
    const req404 = makeReq({ SalesInquiry: '1002' });
    await handlers['READ:SalesInquiries'](req404);
    expect(req404.error).toHaveBeenCalledWith(404, 'Sales Inquiry 1002 not found');

    jest.spyOn(salesInquiryAdapter, 'getInquiries').mockRejectedValueOnce(new Error('list down'));
    const reqListErr = makeReq();
    await handlers['READ:SalesInquiries'](reqListErr);
    expect(reqListErr.error).toHaveBeenCalled();

    jest.spyOn(salesInquiryAdapter, 'readFsData').mockRejectedValueOnce(new Error('fs down'));
    const reqFsErr = makeReq();
    await handlers['READ:SalesInquiryItems'](reqFsErr);
    expect(reqFsErr.error).toHaveBeenCalled();
  });

  test('createSalesInquiry & defaults/capabilities/metrics handle errors cleanly', async () => {
    const reqBad = makeReq({});
    await handlers.createSalesInquiry(reqBad);
    expect(reqBad.error).toHaveBeenCalledWith(400, expect.any(String));

    const validInq = {
      header: { SalesInquiryType: 'IN', SalesOrganization: '1000', DistributionChannel: '10', OrganizationDivision: '00', SoldToParty: '100001', TransactionCurrency: 'USD' },
      items: [{ Material: 'M1', OrderQuantity: 1, OrderQuantityUnit: 'EA', Plant: '1120' }]
    };

    jest.spyOn(salesInquiryAdapter, 'createSalesInquiryViaRfc').mockResolvedValueOnce({});
    const reqNoDoc = makeReq(validInq);
    await expect(handlers.createSalesInquiry(reqNoDoc)).rejects.toMatchObject({ status: 502, message: expect.stringContaining('no Sales Inquiry document number') });

    jest.spyOn(salesInquiryAdapter, 'createSalesInquiryViaRfc').mockRejectedValueOnce(
      Object.assign(new Error('partial'), { name: 'PartialSalesInquiryError', SalesInquiry: '100001' })
    );
    const reqPartial = makeReq(validInq);
    await handlers.createSalesInquiry(reqPartial);
    expect(reqPartial.error).toHaveBeenCalled();

    jest.spyOn(salesInquiryAdapter, 'getCustomerDefaults').mockRejectedValueOnce(new Error('cust err'));
    const rCust = makeReq({ Customer: '1' });
    await handlers.getCustomerDefaults(rCust);
    expect(rCust.error).toHaveBeenCalled();

    jest.spyOn(salesInquiryAdapter, 'getInquiryCreationCapabilities').mockRejectedValueOnce(new Error('cap err'));
    const rCap = makeReq();
    await handlers.getInquiryCreationCapabilities(rCap);
    expect(rCap.error).toHaveBeenCalled();

    jest.spyOn(salesInquiryAdapter, 'getSalesInquiryDefaults').mockResolvedValueOnce({ SalesInquiryType: 'IN' });
    expect(await handlers.getSalesInquiryDefaults(makeReq())).toEqual({ SalesInquiryType: 'IN' });

    jest.spyOn(salesInquiryAdapter, 'getInquiryMetrics').mockRejectedValueOnce(new Error('m err'));
    const rMet = makeReq();
    await handlers.getSalesInquiryMetrics(rMet);
    expect(rMet.error).toHaveBeenCalled();
    jest.spyOn(salesInquiryAdapter, 'getInquiryMetrics').mockRejectedValueOnce(new Error('raw m err'));
    await expect(handlers.getSalesInquiryMetrics(null)).rejects.toThrow('raw m err');
  });
});
