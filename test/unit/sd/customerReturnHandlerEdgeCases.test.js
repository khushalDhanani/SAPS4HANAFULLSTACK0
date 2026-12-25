'use strict';

const registerCustomerReturnHandlers = require('../../../srv/sd/customer-return/handlers/customerReturn.handler');
const customerReturnAdapter = require('../../../srv/integration/s4hana/sd/customer-return/CustomerReturnAdapter');

function makeReq(data = {}, extra = {}) {
  return {
    data,
    headers: {},
    query: { SELECT: {} },
    user: { id: 'U1', is: (r) => r === 'Admin' },
    error: jest.fn((...args) => ({ __error: args })),
    reject: jest.fn((...args) => ({ __reject: args })),
    ...extra
  };
}

describe('srv/sd/customer-return/handlers/customerReturn.handler (edge & error paths)', () => {
  let handlers;

  beforeEach(() => {
    handlers = {};
    const srv = { on: (ev, entityOrFn, maybeFn) => { handlers[typeof entityOrFn === 'string' ? `${ev}:${entityOrFn}` : ev] = maybeFn || entityOrFn; } };
    registerCustomerReturnHandlers(srv);
  });

  afterEach(() => {
    jest.restoreAllMocks();
    delete process.env.CUSTOMER_RETURN_ROUTE;
  });

  test('READ CustomerReturns filters by fields, contains, $search, and handles errors', async () => {
    const sample = [
      { CustomerReturn: '6001', CustomerReturnType: 'ZRET', SoldToParty: '101', SoldToPartyName: 'Alpha', ReturnsOrderReason: '101', ReferenceSDDocument: '9001', TotalNetAmount: 10 },
      { CustomerReturn: '6002', CustomerReturnType: 'RE', SoldToParty: '102', SoldToPartyName: 'Beta', ReturnsOrderReason: '102', ReferenceSDDocument: '9002', TotalNetAmount: 20 }
    ];
    const get = jest.spyOn(customerReturnAdapter, 'getCustomerReturns').mockResolvedValue({ results: sample, count: 2 });

    // Text search: the exact filters go to SAP, the search runs here over the rows SAP returned.
    const req = makeReq(
      { CustomerReturn: '6001', CustomerReturnType: 'zret', SoldToParty: '101', ReturnsOrderReason: '101', ReferenceSDDocument: '9001' },
      { req: { url: `/X?$filter=${encodeURIComponent("contains(SoldToPartyName,'alpha')")}` }, query: { SELECT: { search: [{ val: 'Alpha' }] } } }
    );
    expect(await handlers['READ:CustomerReturns'](req)).toHaveLength(1);
    expect(get.mock.calls[0][0]).toEqual({
      criteria: { customerReturn: '6001', customerReturnType: 'zret', soldToParty: '101', returnsOrderReason: '101', referenceSDDocument: '9001', excludedReasons: [] }
    });

    // No search: SAP returns the page as is.
    get.mockClear();
    expect(await handlers['READ:CustomerReturns'](makeReq({ SoldToParty: '0000000101' }))).toBe(sample);
    expect(get.mock.calls[0][0]).toMatchObject({ criteria: { soldToParty: '0000000101' }, top: null, skip: 0 });

    jest.spyOn(customerReturnAdapter, 'getCustomerReturns').mockRejectedValueOnce(new Error('S4 down'));
    const reqErr = makeReq();
    await handlers['READ:CustomerReturns'](reqErr);
    expect(reqErr.error).toHaveBeenCalled();
  });

  test('READ CustomerReturnItems and value-help / metrics error paths', async () => {
    expect(await handlers['READ:CustomerReturnItems'](makeReq())).toEqual([]);
    jest.spyOn(customerReturnAdapter, 'getCustomerReturnItems').mockRejectedValueOnce(new Error('items err'));
    const rItems = makeReq({ CustomerReturn: '6001' });
    await handlers['READ:CustomerReturnItems'](rItems);
    expect(rItems.error).toHaveBeenCalled();

    jest.spyOn(customerReturnAdapter, 'getCustomerReturns').mockRejectedValueOnce(new Error('metrics err'));
    const rMet = makeReq();
    await handlers.getReturnMetrics(rMet);
    expect(rMet.error).toHaveBeenCalled();

    for (const [fnName, spyMethod] of [
      ['getReturnReasons', 'getReturnReasons'],
      ['getCustomers', 'getCustomers'],
      ['getMaterials', 'getMaterials'],
      ['getPlants', 'getPlants'],
      ['getReferenceDocuments', 'getReferenceDocuments']
    ]) {
      jest.spyOn(customerReturnAdapter, spyMethod).mockRejectedValueOnce(new Error('err'));
      const r = makeReq({ search: 'a', top: 5 });
      await handlers[fnName](r);
      expect(r.error).toHaveBeenCalled();
    }
  });

  test('getDocumentTypes handles empty, 403 auth failure, and non-auth fallback', async () => {
    jest.spyOn(customerReturnAdapter, 'getDocumentTypes').mockResolvedValueOnce([]);
    expect(await handlers.getDocumentTypes(makeReq())).toEqual([{ CustomerReturnType: 'ZRET', CustomerReturnType_Text: 'Sales Return Order' }]);

    jest.spyOn(customerReturnAdapter, 'getDocumentTypes').mockRejectedValueOnce(Object.assign(new Error('denied'), { status: 403 }));
    const r403 = makeReq();
    await handlers.getDocumentTypes(r403);
    expect(r403.error).toHaveBeenCalled();

    jest.spyOn(customerReturnAdapter, 'getDocumentTypes').mockRejectedValueOnce(new Error('timeout'));
    expect(await handlers.getDocumentTypes(makeReq())).toEqual([{ CustomerReturnType: 'ZRET', CustomerReturnType_Text: 'Sales Return Order' }]);
  });

  test('createCustomerReturn validates mandatory fields, roles, rfc route, and error mapping', async () => {
    const r1 = makeReq({});
    await handlers.createCustomerReturn(r1);
    expect(r1.error).toHaveBeenCalledWith(400, expect.stringContaining('SoldToParty'));

    const r2 = makeReq({ SoldToParty: '101' });
    await handlers.createCustomerReturn(r2);
    expect(r2.error).toHaveBeenCalledWith(400, expect.stringContaining('ReturnsOrderReason'));

    const r403 = makeReq({ SoldToParty: '101', ReturnsOrderReason: '101', PurchaseOrderByCustomer: 'PO-1' }, { user: { id: 'U1', is: () => false } });
    await handlers.createCustomerReturn(r403);
    expect(r403.error).toHaveBeenCalledWith(403, expect.any(String));

    process.env.CUSTOMER_RETURN_ROUTE = 'rfc';
    jest.spyOn(customerReturnAdapter, 'createCustomerReturnViaRfc').mockRejectedValueOnce(Object.assign(new Error('fail'), { code: '422' }));
    const rErr = makeReq({ SoldToParty: '101', ReturnsOrderReason: '101', PurchaseOrderByCustomer: 'PO-1' });
    await handlers.createCustomerReturn(rErr);
    expect(rErr.reject).toHaveBeenCalledWith(422, 'fail');
  });
});
