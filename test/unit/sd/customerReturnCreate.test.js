'use strict';

const { createMockCustomerReturnAdapter } = require('./customerReturnAdapterHelper');

describe('Unit: CustomerReturnAdapter — create & read-back', () => {
  let adapter;
  let mockHttpClient;
  let mockRfc;

  beforeEach(() => {
    ({ adapter, mockHttpClient, mockRfc } = createMockCustomerReturnAdapter());
  });

  afterEach(() => {
    jest.clearAllMocks();
  });

  describe('createCustomerReturn', () => {
    test('rejects missing SoldToParty with 400', async () => {
      await expect(adapter.createCustomerReturn({ ReturnsOrderReason: '101', PurchaseOrderByCustomer: 'PO-1' })).rejects.toThrow(
        'SoldToParty is mandatory for Customer Return creation'
      );
    });

    test.each([
      ['Plant', { Items: [{ Material: 'M1', OrderQuantity: 1, OrderQuantityUnit: 'KG' }] }, 'Plant for item M1'],
      ['OrderQuantity', { Items: [{ Material: 'M1', OrderQuantityUnit: 'KG', ProductionPlant: '1110' }] }, 'Order quantity for item M1'],
      ['OrderQuantityUnit', { Items: [{ Material: 'M1', OrderQuantity: 1, ProductionPlant: '1110' }] }, 'Order quantity unit for item M1'],
      ['SalesOrganization (partial sales area)', { Items: [{ Material: 'M1', OrderQuantity: 1, OrderQuantityUnit: 'KG', ProductionPlant: '1110' }], DistributionChannel: '10', OrganizationDivision: '52' }, 'given together'],
      ['DistributionChannel (partial sales area)', { Items: [{ Material: 'M1', OrderQuantity: 1, OrderQuantityUnit: 'KG', ProductionPlant: '1110' }], SalesOrganization: '1000', OrganizationDivision: '52' }, 'given together'],
      ['Division (partial sales area)', { Items: [{ Material: 'M1', OrderQuantity: 1, OrderQuantityUnit: 'KG', ProductionPlant: '1110' }], SalesOrganization: '1000', DistributionChannel: '10' }, 'given together']
    ])('rejects a missing %s with 400 instead of assuming a default; nothing is posted', async (_what, extra, text) => {
      await expect(adapter.createCustomerReturn({ SoldToParty: '10082', ReturnsOrderReason: '101', PurchaseOrderByCustomer: 'PO-1', ...extra })).rejects.toMatchObject({ code: 400, message: expect.stringContaining(text) });
      expect(mockHttpClient.post).not.toHaveBeenCalled();
    });

    test('sales area comes from KNVV: a single maintained area is used without any request values', async () => {
      mockRfc.readTable.mockImplementation(async (table) => (table === 'KNVV' ? [{ VKORG: '1000', VTWEG: '14', SPART: '00', LOEVM: '' }] : table === 'T001W' ? [{ WERKS: '1110' }] : []));
      mockHttpClient.post.mockResolvedValueOnce({ data: { d: { SalesOrderID: '4500100', SalesOrderTypeCode: 'ZRET', DocumentCurrency: 'INR' } } });
      mockHttpClient.get.mockResolvedValueOnce({ data: { d: { CustomerReturn: '4500100', TransactionCurrency: 'INR' } } });
      await adapter.createCustomerReturn({ SoldToParty: '1120', ReturnsOrderReason: '101', PurchaseOrderByCustomer: 'PO-1', Items: [{ Material: 'M1', OrderQuantity: 1, OrderQuantityUnit: 'KG', ProductionPlant: '1110' }] });
      expect(mockHttpClient.post.mock.calls[0][1].data).toMatchObject({ SalesOrganization: '1000', DistributionChannel: '14', Division: '00' });
    });

    test('names the entries the Lean Order route cannot send, and only those that were given', async () => {
      const item = { Material: 'M1', OrderQuantity: 1, OrderQuantityUnit: 'KG', ProductionPlant: '1110' };
      mockRfc.readTable.mockImplementation(async (table) => (table === 'KNVV' ? [{ VKORG: '1000', VTWEG: '14', SPART: '00', LOEVM: '' }] : table === 'T001W' ? [{ WERKS: '1110' }] : []));
      mockHttpClient.post.mockResolvedValue({ data: { d: { SalesOrderID: '4500102' } } });
      mockHttpClient.get.mockResolvedValue({ data: { d: { CustomerReturn: '4500102' } } });
      const create = (extra) => adapter.createCustomerReturn({ SoldToParty: '1120', ReturnsOrderReason: '101', PurchaseOrderByCustomer: 'PO-1', Items: [item], ...extra });

      expect((await create({})).NotSentToSap).toEqual(['ReturnsOrderReason']);
      expect((await create({ ReferenceSDDocument: '31000007', Items: [{ ...item, StorageLocation: 'FG01' }] })).NotSentToSap)
        .toEqual(['ReturnsOrderReason', 'ReferenceSDDocument', 'StorageLocation']);
      expect((await create({ Items: [{ ...item, ReferenceSDDocument: '31000007' }] })).NotSentToSap).toContain('ReferenceSDDocument');
    });

    test('does not post PriceCondSet even when UnitPrice is provided', async () => {
      mockRfc.readTable.mockImplementation(async (table) => (table === 'KNVV' ? [{ VKORG: '1000', VTWEG: '14', SPART: '00', LOEVM: '' }] : table === 'T001W' ? [{ WERKS: '1110' }] : []));
      mockHttpClient.post.mockResolvedValueOnce({ data: { d: { SalesOrderID: '4500101', SalesOrderTypeCode: 'ZRET', DocumentCurrency: 'INR' } } });
      mockHttpClient.get.mockResolvedValueOnce({ data: { d: { CustomerReturn: '4500101', TransactionCurrency: 'INR' } } });
      await adapter.createCustomerReturn({ SoldToParty: '1120', ReturnsOrderReason: '101', PurchaseOrderByCustomer: 'PO-1', Items: [{ Material: 'M1', OrderQuantity: 1, OrderQuantityUnit: 'KG', ProductionPlant: '1110', UnitPrice: '250', Currency: 'INR' }] });
      expect(mockHttpClient.post.mock.calls[0][1].data.ItemSet[0]).not.toHaveProperty('PriceCondSet');
    });

    test('a requested sales area that KNVV does not hold for the customer is rejected with 400; nothing is posted', async () => {
      await expect(adapter.createCustomerReturn({ SoldToParty: '10082', ReturnsOrderReason: '101', PurchaseOrderByCustomer: 'PO-1', SalesOrganization: '2000', DistributionChannel: '10', OrganizationDivision: '52', Items: [{ Material: 'M1', OrderQuantity: 1, OrderQuantityUnit: 'KG', ProductionPlant: '1110' }] }))
        .rejects.toMatchObject({ code: 400, message: expect.stringContaining('not maintained for customer 10082') });
      expect(mockHttpClient.post).not.toHaveBeenCalled();
    });

    test('a plant unknown to SAP (T001W) is rejected with 400; nothing is posted', async () => {
      await expect(adapter.createCustomerReturn({ SoldToParty: '10082', ReturnsOrderReason: '101', PurchaseOrderByCustomer: 'PO-1', Items: [{ Material: 'M1', OrderQuantity: 1, OrderQuantityUnit: 'KG', ProductionPlant: '9999' }] }))
        .rejects.toMatchObject({ code: 400, message: expect.stringContaining('Plant 9999 does not exist in SAP (T001W)') });
      expect(mockHttpClient.post).not.toHaveBeenCalled();
    });

    test('rejects missing ReturnsOrderReason with 400', async () => {
      await expect(adapter.createCustomerReturn({ SoldToParty: '10082' })).rejects.toThrow(
        'ReturnsOrderReason is mandatory for Customer Return creation'
      );
    });

    test('creates customer return via LORD_ODATA_ORDER_SRV deep insert, confirms persistence via readback', async () => {
      // 1. Deep insert POST response
      mockHttpClient.post.mockResolvedValueOnce({
        data: {
          d: {
            SalesOrderID: '4500099',
            SalesOrderTypeCode: 'ZRET',
            SoldToPartyID: '10082',
            TotalAmount: '15000.00',
            DocumentCurrency: 'INR'
          }
        }
      });

      // 2. Readback GET response
      mockHttpClient.get.mockResolvedValueOnce({
        data: {
          d: {
            CustomerReturn: '4500099',
            CustomerReturnType: 'ZRET',
            SoldToParty: '10082',
            TotalNetAmount: '15000.00',
            TransactionCurrency: 'INR'
          }
        }
      });

      const payload = {
        SoldToParty: '10082',
        ReturnsOrderReason: '101', PurchaseOrderByCustomer: 'PO-1',
        ReferenceSDDocument: '31000007',
        ReferenceSDDocumentCategory: 'M',
        SalesOrganization: '1000',
        DistributionChannel: '10',
        OrganizationDivision: '52',
        Items: [
          {
            Material: '4000000001',
            OrderQuantity: 10,
            OrderQuantityUnit: 'KG',
            ProductionPlant: '1110'
          }
        ]
      };

      const res = await adapter.createCustomerReturn(payload);
      expect(mockHttpClient.post).toHaveBeenCalledTimes(1);
      expect(mockHttpClient.post).toHaveBeenCalledWith(
        '/sap/opu/odata/sap/LORD_ODATA_ORDER_SRV/HeaderSet',
        expect.objectContaining({
          data: expect.objectContaining({
            SalesOrderTypeCode: 'ZRET',
            SoldToPartyID: '10082',
            ItemSet: expect.arrayContaining([
              expect.objectContaining({ MaterialID: '4000000001', OrderQty: '10' })
            ])
          })
        }),
        expect.any(Object)
      );
      expect(mockHttpClient.get).toHaveBeenCalledTimes(1);
      expect(res.CustomerReturn).toBe('4500099');
      expect(res.Success).toBe(true);
      expect(res.TotalNetAmount).toBe(15000.00);
      expect(res.TransactionCurrency).toBe('INR');
      expect(res.Message).toContain('4500099 successfully created and verified');
    });

    describe('read-back of the created return', () => {
      const payload = {
        SoldToParty: '10082',
        ReturnsOrderReason: '101', PurchaseOrderByCustomer: 'PO-1',
        SalesOrganization: '1000',
        DistributionChannel: '10',
        OrganizationDivision: '52',
        Items: [{ Material: '4000000001', OrderQuantity: 1, OrderQuantityUnit: 'KG', ProductionPlant: '1110' }]
      };
      const notConfirmed = {
        status: 502,
        code: 502,
        CustomerReturn: '4500099',
        name: 'PartialCustomerReturnError',
        $sanitize: false,
        message: 'SAP created customer return 4500099, but it could not be read back from SAP, so it is NOT confirmed. Check it in SAP before creating it again.'
      };
      const readBack = (CustomerReturn) => ({ data: { d: { CustomerReturn, TransactionCurrency: 'INR' } } });

      beforeEach(() => {
        mockHttpClient.post.mockResolvedValueOnce({ data: { d: { SalesOrderID: '4500099', DocumentCurrency: 'INR' } } });
      });

      test('answers not confirmed, naming the number, when every read-back failed, and posts once', async () => {
        mockHttpClient.get.mockRejectedValue(new Error('read-back unavailable'));

        await expect(adapter.createCustomerReturn(payload)).rejects.toMatchObject(notConfirmed);
        expect(mockHttpClient.get).toHaveBeenCalledTimes(3);
        expect(mockHttpClient.post).toHaveBeenCalledTimes(1);
      });

      test('answers not confirmed when SAP does not find the return', async () => {
        mockHttpClient.get.mockRejectedValue(Object.assign(new Error('not found'), { response: { status: 404 } }));

        await expect(adapter.createCustomerReturn(payload)).rejects.toMatchObject(notConfirmed);
      });

      test('answers not confirmed when the read-back is a different return', async () => {
        mockHttpClient.get.mockResolvedValue(readBack('4500100'));

        await expect(adapter.createCustomerReturn(payload)).rejects.toMatchObject(notConfirmed);
      });

      test('accepts the same number with leading zeros', async () => {
        mockHttpClient.get.mockResolvedValue(readBack('0004500099'));

        const res = await adapter.createCustomerReturn(payload);

        expect(res).toMatchObject({ CustomerReturn: '4500099', Success: true });
        expect(mockHttpClient.get).toHaveBeenCalledTimes(1);
      });

      test('accepts a read-back on a later attempt', async () => {
        mockHttpClient.get.mockRejectedValueOnce(new Error('not yet')).mockResolvedValueOnce(readBack('4500099'));

        await expect(adapter.createCustomerReturn(payload)).resolves.toMatchObject({ Success: true });
      });
    });

    test('rejects when no items with material are provided', async () => {
      await expect(
        adapter.createCustomerReturn({ SoldToParty: '10082', ReturnsOrderReason: '101', PurchaseOrderByCustomer: 'PO-1', Items: [] })
      ).rejects.toThrow('At least one line item with a Material is required');
    });

    test('throws 502 when SAP returns empty SalesOrderID / CustomerReturn number', async () => {
      mockHttpClient.post.mockResolvedValueOnce({
        data: {
          d: {
            SalesOrderID: ''
          }
        }
      });
      await expect(
        adapter.createCustomerReturn({
          SoldToParty: '10082',
          ReturnsOrderReason: '101', PurchaseOrderByCustomer: 'PO-1',
          SalesOrganization: '1000',
          DistributionChannel: '10',
          OrganizationDivision: '52',
          Items: [{ Material: '4000000001', OrderQuantity: 1, OrderQuantityUnit: 'KG', ProductionPlant: '1110' }]
        })
      ).rejects.toMatchObject({
        status: 502,
        code: 'NO_DOCUMENT_NUMBER',
        message: expect.stringContaining('Sales Order / Customer Return number not returned')
      });
    });
  });
});
