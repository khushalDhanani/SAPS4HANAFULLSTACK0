const registerCustomerReturnHandlers = require('../../../srv/sd/customer-return/handlers/customerReturn.handler');
const customerReturnAdapter = require('../../../srv/integration/s4hana/sd/customer-return/CustomerReturnAdapter');

jest.mock('../../../srv/integration/s4hana/sd/customer-return/CustomerReturnAdapter');

describe('Unit: CustomerReturnService Handlers', () => {
  let srv;
  let handlers;

  beforeEach(() => {
    handlers = {};
    srv = {
      on: jest.fn((event, entity, handler) => {
        const key = typeof entity === 'function' ? event : `${event}:${entity}`;
        const fn = typeof entity === 'function' ? entity : handler;
        handlers[key] = fn;
      })
    };
    registerCustomerReturnHandlers(srv);
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('READ CustomerReturns', () => {
    test('asks SAP for one page and returns its rows with SAP\'s total', async () => {
      const mockReturns = [
        { CustomerReturn: '4500001', SoldToParty: '10001', TotalNetAmount: 1000 },
        { CustomerReturn: '4500002', SoldToParty: '10002', TotalNetAmount: 2000 }
      ];
      customerReturnAdapter.getCustomerReturns.mockResolvedValueOnce({ results: mockReturns, count: 2 });

      const req = {
        query: { SELECT: { limit: { rows: { val: 2 }, offset: { val: 10 } }, count: true } },
        error: jest.fn()
      };

      const res = await handlers['READ:CustomerReturns'](req);
      expect(customerReturnAdapter.getCustomerReturns).toHaveBeenCalledWith({
        criteria: { customerReturn: null, customerReturnType: null, soldToParty: null, returnsOrderReason: null, referenceSDDocument: null, excludedReasons: [] },
        top: 2,
        skip: 10
      });
      expect(res).toBe(mockReturns);
      expect(res.$count).toBe(2);
    });

    test.each([
      ['the URL (HTTP)', { req: { url: "/CustomerReturns?$filter=(ReturnsOrderReason%20ne%20'101'%20and%20ReturnsOrderReason%20ne%20'102')" } }],
      ['the parsed query', { query: { SELECT: { where: [{ xpr: [] }, 'and', { ref: ['ReturnsOrderReason'] }, '!=', { val: '101' }, 'and', 'ReturnsOrderReason', '<>', '102'] } } }]
    ])('sends the "Other reasons" exclusions from %s to SAP', async (_label, extra) => {
      customerReturnAdapter.getCustomerReturns.mockResolvedValueOnce({ results: [], count: 0 });
      await handlers['READ:CustomerReturns']({ error: jest.fn(), ...extra });
      expect(customerReturnAdapter.getCustomerReturns.mock.calls.at(-1)[0].criteria.excludedReasons).toEqual(['101', '102']);
    });

    test('sends ReturnsOrderReason eq to SAP', async () => {
      const mockReturns = [
        { CustomerReturn: '4500001', ReturnsOrderReason: '101' },
        { CustomerReturn: '4500002', ReturnsOrderReason: '102' }
      ];
      customerReturnAdapter.getCustomerReturns.mockResolvedValueOnce({ results: mockReturns, count: 2 });

      const req = {
        query: { SELECT: { where: ['ReturnsOrderReason', '=', { val: '101' }] } },
        error: jest.fn()
      };

      await handlers['READ:CustomerReturns'](req);
      expect(customerReturnAdapter.getCustomerReturns.mock.calls[0][0].criteria).toMatchObject({ returnsOrderReason: '101' });
    });

    test('a text search fetches the filtered rows without a page and searches them here (SoldToPartyName is not filterable in SAP)', async () => {
      const mockReturns = [
        { CustomerReturn: '4500001', SoldToParty: '10082', SoldToPartyName: 'Sample Healthcare' },
        { CustomerReturn: '4500002', SoldToParty: '10358', SoldToPartyName: 'Example Fine Chem' }
      ];
      customerReturnAdapter.getCustomerReturns.mockResolvedValueOnce({ results: mockReturns, count: 2 });

      const req = {
        query: { SELECT: { search: [{ val: 'Sample' }] } }, // $search, as CAP parses it
        error: jest.fn()
      };

      const res = await handlers['READ:CustomerReturns'](req);
      expect(customerReturnAdapter.getCustomerReturns.mock.calls[0][0]).not.toHaveProperty('top');
      expect(res.length).toBe(1);
      expect(res[0].SoldToPartyName).toContain('Sample');
    });
  });

  describe('READ CustomerReturnItems', () => {
    test('fetches items by CustomerReturn key', async () => {
      const mockItems = [
        { CustomerReturn: '4500001', CustomerReturnItem: '10', Material: 'MAT-1' }
      ];
      customerReturnAdapter.getCustomerReturnItems.mockResolvedValueOnce(mockItems);

      const req = {
        query: { SELECT: { where: ['CustomerReturn', '=', { val: '4500001' }] } },
        error: jest.fn()
      };

      const res = await handlers['READ:CustomerReturnItems'](req);
      expect(customerReturnAdapter.getCustomerReturnItems).toHaveBeenCalledWith('4500001');
      expect(res.length).toBe(1);
    });

    test('returns empty array when no CustomerReturn is passed', async () => {
      const req = {
        query: { SELECT: {} },
        error: jest.fn()
      };

      const res = await handlers['READ:CustomerReturnItems'](req);
      expect(res).toEqual([]);
    });
  });

  describe('getReturnMetrics', () => {
    test('calculates correct metrics counts', async () => {
      const mockReturns = [
        { CustomerReturn: '4500001', ReturnsOrderReason: '101', TotalNetAmount: 1000.105, TransactionCurrency: 'USD' },
        { CustomerReturn: '4500002', ReturnsOrderReason: '101', TotalNetAmount: 2000, TransactionCurrency: 'INR' },
        { CustomerReturn: '4500003', ReturnsOrderReason: '102', TotalNetAmount: 1500, TransactionCurrency: 'INR' },
        { CustomerReturn: '4500004', ReturnsOrderReason: '004', TotalNetAmount: null, TransactionCurrency: 'INR' },
        { CustomerReturn: '4500005', ReturnsOrderReason: '004', TotalNetAmount: 7, TransactionCurrency: '' }
      ];
      customerReturnAdapter.getCustomerReturns.mockResolvedValueOnce({ results: mockReturns, count: 5 });

      const req = { error: jest.fn() };
      const res = await handlers['getReturnMetrics'](req);

      expect(customerReturnAdapter.getCustomerReturns).toHaveBeenCalledWith({ select: 'TotalNetAmount,ReturnsOrderReason,TransactionCurrency' });
      expect(res.totalReturns).toBe(5);
      // One total per currency, never added across currencies; most returns first.
      expect(res.netValueByCurrency).toEqual([
        { currency: 'INR', amount: 3500, returns: 3 },
        { currency: '', amount: 7, returns: 1 },
        { currency: 'USD', amount: 1000.11, returns: 1 }
      ]);
      expect(res).not.toHaveProperty('totalNetValue');
      expect(res.poorQualityCount).toBe(2);
      expect(res.damagedTransitCount).toBe(1);
      expect(res.otherReasonsCount).toBe(2);
    });
  });

  describe('getReferenceDocuments', () => {
    test('delegates to adapter with search and top params', async () => {
      const refDocs = [{ ReferenceSDDocument: '31000007', SoldToParty: '10082' }];
      customerReturnAdapter.getReferenceDocuments.mockResolvedValueOnce(refDocs);

      const req = { data: { search: '31000007', top: 5, category: 'M' }, error: jest.fn() };
      const res = await handlers['getReferenceDocuments'](req);
      expect(customerReturnAdapter.getReferenceDocuments).toHaveBeenCalledWith({ search: '31000007', top: 5, category: 'M' });
      expect(res).toBe(refDocs);
    });
  });

  describe('getReferenceItems', () => {
    test('hands document and category to the adapter; a failed read is an error, not an empty list', async () => {
      const data = { document: '31000108', category: 'M' };
      customerReturnAdapter.getReferenceItems.mockResolvedValueOnce([{ Material: 'M1' }]).mockRejectedValueOnce(Object.assign(new Error('no right'), { status: 403 }));
      await expect(handlers['getReferenceItems']({ data })).resolves.toEqual([{ Material: 'M1' }]);
      expect(customerReturnAdapter.getReferenceItems).toHaveBeenCalledWith(data);

      const req = { data, reject: jest.fn(), error: jest.fn() };
      await handlers['getReferenceItems'](req);
      expect([...req.reject.mock.calls, ...req.error.mock.calls]).toHaveLength(1);
    });
  });

  describe('getCustomers', () => {
    test('delegates to adapter with search and top params', async () => {
      const custs = [{ Customer: '10082', OrganizationBPName1: 'Sample Healthcare Limited' }];
      customerReturnAdapter.getCustomers.mockResolvedValueOnce(custs);

      const req = { data: { search: 'Sample', top: 10 }, error: jest.fn() };
      const res = await handlers['getCustomers'](req);
      expect(customerReturnAdapter.getCustomers).toHaveBeenCalledWith({ search: 'Sample', top: 10 });
      expect(res).toBe(custs);
    });
  });

  describe('getMaterials', () => {
    test('delegates to adapter with search and top params', async () => {
      const mats = [{ Material: '4000000001', Material_Text: 'X-265 Active' }];
      customerReturnAdapter.getMaterials.mockResolvedValueOnce(mats);

      const req = { data: { search: '40000', top: 10 }, error: jest.fn() };
      const res = await handlers['getMaterials'](req);
      expect(customerReturnAdapter.getMaterials).toHaveBeenCalledWith({ search: '40000', top: 10 });
      expect(res).toBe(mats);
    });
  });

  describe('getDocumentTypes', () => {
    const hardCodedZret = [{ CustomerReturnType: 'ZRET', CustomerReturnType_Text: 'Sales Return Order' }];

    test('returns the types SAP delivered when there are any', async () => {
      const docTypes = [{ CustomerReturnType: 'ZRE2', CustomerReturnType_Text: 'Second return type' }];
      customerReturnAdapter.getDocumentTypes.mockResolvedValueOnce(docTypes);

      await expect(handlers['getDocumentTypes']({ error: jest.fn() })).resolves.toEqual(docTypes);
    });

    // Current behavior, not an endorsement: whether an outage should be hidden this way is an open question (see the audit ask file).
    test('returns the hard-coded ZRET entry when SAP delivers no types', async () => {
      customerReturnAdapter.getDocumentTypes.mockResolvedValueOnce([]);

      await expect(handlers['getDocumentTypes']({ error: jest.fn() })).resolves.toEqual(hardCodedZret);
    });

    test('returns the hard-coded ZRET entry when the SAP read fails', async () => {
      customerReturnAdapter.getDocumentTypes.mockRejectedValueOnce(new Error('SAP down'));

      await expect(handlers['getDocumentTypes']({ error: jest.fn() })).resolves.toEqual(hardCodedZret);
    });
  });

  describe('createCustomerReturn', () => {
    test('a user named alice has no special access: without a role the request is refused', async () => {
      const req = {
        data: { CustomerReturnType: 'CBAR', SoldToParty: '10001', ReturnsOrderReason: '101', PurchaseOrderByCustomer: 'PO-1' },
        user: { id: 'alice', is: jest.fn().mockReturnValue(false) },
        error: jest.fn()
      };

      await handlers['createCustomerReturn'](req);

      expect(req.error).toHaveBeenCalledWith(403, expect.stringContaining('not authorized'));
      expect(customerReturnAdapter.createCustomerReturn).not.toHaveBeenCalled();
    });

    test('SalesRepresentativeNoBilling may create Customer Returns', async () => {
      customerReturnAdapter.createCustomerReturn.mockResolvedValueOnce({ CustomerReturn: '4500099', Success: true });
      const req = {
        data: { SoldToParty: '10082', ReturnsOrderReason: '101', PurchaseOrderByCustomer: 'PO-1' },
        user: { is: jest.fn((role) => role === 'SalesRepresentativeNoBilling') },
        error: jest.fn()
      };

      await handlers['createCustomerReturn'](req);

      expect(req.error).not.toHaveBeenCalled();
      expect(customerReturnAdapter.createCustomerReturn).toHaveBeenCalledTimes(1);
    });

    test.each([['mock'], [undefined]])('no user name bypasses the role check: user id %s without a role is refused (audit M4)', async (id) => {
      const req = {
        data: { CustomerReturnType: 'CBAR', SoldToParty: '10001', ReturnsOrderReason: '101', PurchaseOrderByCustomer: 'PO-1' },
        user: { id, is: jest.fn().mockReturnValue(false) },
        error: jest.fn()
      };

      await handlers['createCustomerReturn'](req);

      expect(req.error).toHaveBeenCalledWith(403, expect.stringContaining('not authorized'));
      expect(customerReturnAdapter.createCustomerReturn).not.toHaveBeenCalled();
    });

    test('a request without a user is refused', async () => {
      const req = { data: { CustomerReturnType: 'CBAR', SoldToParty: '10001', ReturnsOrderReason: '101', PurchaseOrderByCustomer: 'PO-1' }, error: jest.fn() };
      await handlers['createCustomerReturn'](req);
      expect(req.error).toHaveBeenCalledWith(403, expect.stringContaining('not authorized'));
      expect(customerReturnAdapter.createCustomerReturn).not.toHaveBeenCalled();
    });

    test('rejects missing SoldToParty with 400', async () => {
      const req = {
        data: { ReturnsOrderReason: '101', PurchaseOrderByCustomer: 'PO-1' },
        error: jest.fn()
      };

      await handlers['createCustomerReturn'](req);
      expect(req.error).toHaveBeenCalledWith(400, expect.stringContaining('SoldToParty is mandatory'));
    });

    test('rejects missing ReturnsOrderReason with 400', async () => {
      const req = {
        data: { SoldToParty: '10082' },
        error: jest.fn()
      };

      await handlers['createCustomerReturn'](req);
      expect(req.error).toHaveBeenCalledWith(400, expect.stringContaining('ReturnsOrderReason is mandatory'));
    });

    test.each([[undefined], ['  ']])('rejects customer reference %j with 400', async (PurchaseOrderByCustomer) => {
      const req = { data: { SoldToParty: '10082', ReturnsOrderReason: '101', PurchaseOrderByCustomer }, user: { is: jest.fn().mockReturnValue(true) }, error: jest.fn() };

      await handlers['createCustomerReturn'](req);
      expect(req.error).toHaveBeenCalledWith(400, expect.stringContaining('PurchaseOrderByCustomer is mandatory'));
      expect(customerReturnAdapter.createCustomerReturn).not.toHaveBeenCalled();
    });

    test('passes only the declared action fields to the adapter', async () => {
      customerReturnAdapter.createCustomerReturn.mockResolvedValueOnce({ CustomerReturn: '4500099', Success: true });

      const req = {
        data: {
          SoldToParty: '10082',
          ReturnsOrderReason: '101', PurchaseOrderByCustomer: 'PO-1',
          ReferenceSDDocument: '31000007',
          NotAnActionField: 'dropped'
        },
        user: { is: jest.fn().mockReturnValue(true) },
        error: jest.fn()
      };

      await handlers['createCustomerReturn'](req);

      expect(customerReturnAdapter.createCustomerReturn).toHaveBeenCalledTimes(1);
      const [payload] = customerReturnAdapter.createCustomerReturn.mock.calls[0];
      expect(payload.NotAnActionField).toBeUndefined();
      expect(payload).toEqual({ SoldToParty: '10082', ReturnsOrderReason: '101', PurchaseOrderByCustomer: 'PO-1', ReferenceSDDocument: '31000007' });
    });

    describe('route selection (CUSTOMER_RETURN_ROUTE)', () => {
      const req = () => ({
        data: { SoldToParty: '10276', ReturnsOrderReason: '008', PurchaseOrderByCustomer: 'PO-1', ReferenceSDDocument: '5000446' },
        user: { is: jest.fn().mockReturnValue(true) },
        error: jest.fn()
      });
      afterEach(() => { delete process.env.CUSTOMER_RETURN_ROUTE; });

      test('uses the BAPI route only when CUSTOMER_RETURN_ROUTE=rfc', async () => {
        process.env.CUSTOMER_RETURN_ROUTE = 'rfc';
        customerReturnAdapter.createCustomerReturnViaRfc.mockResolvedValueOnce({ CustomerReturn: '4500200', Success: true });
        const res = await handlers['createCustomerReturn'](req());
        expect(customerReturnAdapter.createCustomerReturnViaRfc).toHaveBeenCalledWith(expect.objectContaining({ SoldToParty: '10276', ReturnsOrderReason: '008', PurchaseOrderByCustomer: 'PO-1', ReferenceSDDocument: '5000446' }));
        expect(customerReturnAdapter.createCustomerReturn).not.toHaveBeenCalled();
        expect(res.CustomerReturn).toBe('4500200');
      });

      test('keeps the Lean Order route by default', async () => {
        customerReturnAdapter.createCustomerReturn.mockResolvedValueOnce({ CustomerReturn: '4500201', Success: true });
        await handlers['createCustomerReturn'](req());
        expect(customerReturnAdapter.createCustomerReturn).toHaveBeenCalled();
        expect(customerReturnAdapter.createCustomerReturnViaRfc).not.toHaveBeenCalled();
      });
    });

    test('forwards 501 when adapter throws missing persistence capability error', async () => {
      const err = new Error('SD_F2651_CRT_CREATE_SRV lacks persistence');
      err.code = 501;
      customerReturnAdapter.createCustomerReturn.mockRejectedValueOnce(err);

      const req = {
        data: {
          SoldToParty: '10082',
          ReturnsOrderReason: '101', PurchaseOrderByCustomer: 'PO-1'
        },
        user: { is: jest.fn().mockReturnValue(true) },
        reject: jest.fn()
      };

      await handlers['createCustomerReturn'](req);
      expect(req.reject).toHaveBeenCalledWith(501, expect.stringContaining('SD_F2651_CRT_CREATE_SRV lacks persistence'));
    });
  });
});
