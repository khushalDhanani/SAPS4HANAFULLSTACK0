const {
  CustomerReturnAdapter,
  _formatReturnHeaderRow,
  _formatReturnItemRow,
  _parseODataV2Date,
  _cleanOptions
} = require('../../../srv/integration/s4hana/sd/customer-return/CustomerReturnAdapter');

describe('Unit: CustomerReturnAdapter', () => {
  let adapter;
  let mockHttpClient;
  let mockRfc;

  beforeEach(() => {
    mockHttpClient = {
      get: jest.fn(),
      post: jest.fn()
    };
    mockRfc = {
      readTable: jest.fn(async (table, fields, where) => {
        if (table === 'KNVV') return [{ VKORG: '1000', VTWEG: '14', SPART: '00', LOEVM: '' }, { VKORG: '1000', VTWEG: '10', SPART: '52', LOEVM: '' }];
        if (table === 'T001W') return String(where).includes("'1110'") ? [{ WERKS: '1110' }] : [];
        return [];
      })
    };
    adapter = new CustomerReturnAdapter({ client: mockHttpClient, rfcClient: mockRfc });
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('Helper: _parseODataV2Date', () => {
    test('parses /Date(ms)/ format correctly', () => {
      const ms = 1753833600000;
      const res = _parseODataV2Date(`/Date(${ms})/`);
      expect(res).toBe(new Date(ms).toISOString().slice(0, 10));
    });

    test('returns null for empty/null date', () => {
      expect(_parseODataV2Date(null)).toBeNull();
      expect(_parseODataV2Date('')).toBeNull();
    });

    test('formats Date instance', () => {
      const d = new Date('2026-09-23T12:00:00Z');
      expect(_parseODataV2Date(d)).toBe('2026-09-23');
    });
  });

  describe('Helper: _formatReturnHeaderRow', () => {
    test('normalizes raw SAP C_CustomerReturnOPg row', () => {
      const raw = {
        CustomerReturn: '4500009',
        CustomerReturnType: 'ZRET',
        CustomerReturnType_Text: 'Sales Return order',
        SoldToParty: '10082',
        SoldToPartyName: 'Sample Healthcare Limited',
        ReturnsOrderReason: '004',
        SDDocumentReasonText: 'Customer recommendation',
        ReferenceSDDocument: '31000007',
        ReferenceSDDocumentCategory: 'M',
        TotalNetAmount: '232100.00',
        TransactionCurrency: 'INR',
        CustomerReturnDate: '/Date(1753833600000)/'
      };

      const res = _formatReturnHeaderRow(raw);
      expect(res.CustomerReturn).toBe('4500009');
      expect(res.CustomerReturnType).toBe('ZRET');
      expect(res.SoldToParty).toBe('10082');
      expect(res.SoldToPartyName).toBe('Sample Healthcare Limited');
      expect(res.ReferenceSDDocument).toBe('31000007');
      expect(res.ReferenceSDDocumentCategory).toBe('M');
      expect(res.TotalNetAmount).toBe(232100.00);
      expect(res.TransactionCurrency).toBe('INR');
      expect(res.CustomerReturnDate).toBe(new Date(1753833600000).toISOString().slice(0, 10));
    });

    test('returns null for null row', () => {
      expect(_formatReturnHeaderRow(null)).toBeNull();
    });
  });

  describe('Helper: _formatReturnItemRow', () => {
    test('normalizes raw SAP C_CustomerReturnItemOPg row', () => {
      const raw = {
        CustomerReturn: '4500009',
        CustomerReturnItem: '10',
        Material: '4000000001',
        Material_Text: 'X-265',
        OrderQuantity: '100.000',
        OrderQuantityUnit: 'KG',
        NetAmount: '232100.00',
        Currency: 'INR',
        ProductionPlant: '1110',
        StorageLocation: 'FG01',
        GoodsMovementType: '655'
      };

      const res = _formatReturnItemRow(raw);
      expect(res.CustomerReturn).toBe('4500009');
      expect(res.CustomerReturnItem).toBe('10');
      expect(res.Material).toBe('4000000001');
      expect(res.OrderQuantity).toBe(100.000);
      expect(res.NetAmount).toBe(232100.00);
      expect(res.GoodsMovementType).toBe('655');
    });

    test('returns null for null row', () => {
      expect(_formatReturnItemRow(null)).toBeNull();
    });
  });

  describe('Helper: _cleanOptions', () => {
    test('strips authorization header to avoid S/4 basic auth override', () => {
      const opts = {
        headers: {
          authorization: 'Bearer client-token',
          Authorization: 'Bearer client-token',
          'x-custom': 'val'
        }
      };
      const cleaned = _cleanOptions(opts);
      expect(cleaned.headers.authorization).toBeUndefined();
      expect(cleaned.headers.Authorization).toBeUndefined();
      expect(cleaned.headers['x-custom']).toBe('val');
    });
  });

  // Query parameters of the URL the adapter requested, decoded
  const requestedParams = () => new URL(mockHttpClient.get.mock.calls[0][0], 'http://sap.mock').searchParams;

  // Entity and field names in the value-help and list tests below are hand-written: no metadata for
  // SD_F2651_CRT_CREATE_SRV is in the repo, so the SAP shape is not proven. Only OUR URL and mapping are checked.
  describe('getCustomerReturns', () => {
    test('requests the given paging and filter, newest first, with the inline count', async () => {
      mockHttpClient.get.mockResolvedValueOnce({ data: { d: { results: [] } } });

      await adapter.getCustomerReturns({ top: 10, skip: 0, filter: "SoldToParty eq '10082'" });

      const params = requestedParams();
      expect(params.get('$top')).toBe('10');
      expect(params.get('$skip')).toBe('0');
      expect(params.get('$filter')).toBe("SoldToParty eq '10082'");
      expect(params.get('$orderby')).toBe('CustomerReturn desc');
      expect(params.get('$inlinecount')).toBe('allpages');
    });

    test('criteria become exact $filter matches (return type in upper case); select becomes $select', async () => {
      const { returnFilter } = require('../../../srv/integration/s4hana/sd/customer-return/CustomerReturnReader');
      expect(returnFilter({})).toBe('');
      expect(returnFilter({ customerReturn: null, soldToParty: '' })).toBe('');
      mockHttpClient.get.mockResolvedValueOnce({ data: { d: { results: [] } } });

      await adapter.getCustomerReturns({
        criteria: { customerReturn: '60000012', customerReturnType: 'cbar', soldToParty: "O'Neil", returnsOrderReason: '101', referenceSDDocument: '9001' },
        select: 'TotalNetAmount,ReturnsOrderReason'
      });

      const params = requestedParams();
      expect(params.get('$filter')).toBe(
        "CustomerReturn eq '60000012' and CustomerReturnType eq 'CBAR' and SoldToParty eq 'O''Neil' and ReturnsOrderReason eq '101' and ReferenceSDDocument eq '9001'"
      );
      expect(params.get('$select')).toBe('TotalNetAmount,ReturnsOrderReason');
    });

    test('returnFilter leaves out excluded reasons ("Other reasons" tab)', () => {
      const { returnFilter } = require('../../../srv/integration/s4hana/sd/customer-return/CustomerReturnReader');
      expect(returnFilter({ excludedReasons: ['101', '102'] })).toBe("ReturnsOrderReason ne '101' and ReturnsOrderReason ne '102'");
      expect(returnFilter({ soldToParty: '17', excludedReasons: ["1'0"] })).toBe("SoldToParty eq '17' and ReturnsOrderReason ne '1''0'");
      expect(returnFilter({ excludedReasons: [] })).toBe('');
    });

    test('reads the worklist entity and returns mapped rows with the count', async () => {
      mockHttpClient.get.mockResolvedValueOnce({
        data: {
          d: {
            results: [
              {
                CustomerReturn: '4500009',
                CustomerReturnType: 'ZRET',
                SoldToParty: '10082',
                TotalNetAmount: '232100.00',
                TransactionCurrency: 'INR'
              }
            ],
            __count: '1'
          }
        }
      });

      const res = await adapter.getCustomerReturns({ top: 10, skip: 0, filter: "SoldToParty eq '10082'" });
      expect(mockHttpClient.get).toHaveBeenCalledWith(
        expect.stringContaining('/sap/opu/odata/sap/SD_F2651_CRT_CREATE_SRV/C_CustomerReturnOPg?'),
        expect.any(Object)
      );
      expect(res.results.length).toBe(1);
      expect(res.results[0].CustomerReturn).toBe('4500009');
      expect(res.count).toBe(1);
    });
  });

  describe('getCustomerReturn', () => {
    test('fetches single customer return header by key', async () => {
      mockHttpClient.get.mockResolvedValueOnce({
        data: {
          d: {
            CustomerReturn: '4500009',
            CustomerReturnType: 'ZRET',
            SoldToParty: '10082',
            TotalNetAmount: '232100.00',
            TransactionCurrency: 'INR'
          }
        }
      });

      const res = await adapter.getCustomerReturn('4500009');
      expect(mockHttpClient.get).toHaveBeenCalledWith(
        '/sap/opu/odata/sap/SD_F2651_CRT_CREATE_SRV/C_CustomerReturnOPg(\'4500009\')',
        expect.any(Object)
      );
      expect(res.CustomerReturn).toBe('4500009');
    });

    test('throws 400 when document number is empty', async () => {
      await expect(adapter.getCustomerReturn('')).rejects.toThrow('Customer Return document number is required');
    });

    test('returns null when SAP responds with 404', async () => {
      const notFoundErr = new Error('Not found');
      notFoundErr.response = { status: 404 };
      mockHttpClient.get.mockRejectedValueOnce(notFoundErr);

      const res = await adapter.getCustomerReturn('9999999');
      expect(res).toBeNull();
    });
  });

  describe('getCustomerReturnItems', () => {
    test('fetches items filtered by CustomerReturn', async () => {
      mockHttpClient.get.mockResolvedValueOnce({
        data: {
          d: {
            results: [
              {
                CustomerReturn: '4500009',
                CustomerReturnItem: '10',
                Material: '4000000001',
                OrderQuantity: '100.000',
                OrderQuantityUnit: 'KG'
              }
            ]
          }
        }
      });

      const res = await adapter.getCustomerReturnItems('4500009');
      expect(mockHttpClient.get).toHaveBeenCalledWith(
        expect.stringContaining('CustomerReturn eq \'4500009\''),
        expect.any(Object)
      );
      expect(res.length).toBe(1);
      expect(res[0].CustomerReturnItem).toBe('10');
    });

    test('returns empty array if return number is missing', async () => {
      const res = await adapter.getCustomerReturnItems('');
      expect(res).toEqual([]);
    });
  });

});
