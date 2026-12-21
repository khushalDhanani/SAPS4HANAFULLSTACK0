'use strict';

const {
  OutboundDeliveryAdapter,
  makeMockClient
} = require('./outboundDeliveryAdapterHelper');

describe('Unit: OutboundDeliveryAdapter - Delivery Creation & Statuses', () => {
  let adapter;
  let mockClient;

  beforeEach(() => {
    mockClient = makeMockClient();
    adapter = new OutboundDeliveryAdapter({ client: mockClient });
    jest.clearAllMocks();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('createDeliveryFromOrder', () => {
    test('throws 400 when SalesOrder reference is missing', async () => {
      const expected = { status: 400, message: 'SalesOrder reference is required to create an outbound delivery.' };
      await expect(adapter.createDeliveryFromOrder({ salesOrder: '' })).rejects.toMatchObject(expected);
      await expect(adapter.createDeliveryFromOrder({})).rejects.toMatchObject(expected);
      expect(mockClient.post).not.toHaveBeenCalled();
    });

    test('throws 400 when ShippingPoint is missing and never defaults to first list entry', async () => {
      const expected = { status: 400, message: 'ShippingPoint is required to create an outbound delivery and cannot be defaulted.' };
      await expect(adapter.createDeliveryFromOrder({ salesOrder: '5000104' })).rejects.toMatchObject(expected);
      await expect(adapter.createDeliveryFromOrder({ salesOrder: '5000104', shippingPoint: '' })).rejects.toMatchObject(expected);
      expect(mockClient.post).not.toHaveBeenCalled();
    });

    test('throws 502 SAP_WRITE_NOT_CONFIRMED when SAP answers success without a delivery number', async () => {
      mockClient.post.mockResolvedValue({ status: 201, data: { d: { ReferenceSDDocument: '5000104' } } });

      await expect(adapter.createDeliveryFromOrder({ salesOrder: '5000104', shippingPoint: '1120' }))
        .rejects.toMatchObject({ status: 502, code: 'SAP_WRITE_NOT_CONFIRMED' });
    });

    test('POSTs minimal payload with ReferenceSDDocument and ShippingPoint only', async () => {
      mockClient.post.mockResolvedValue({
        status: 201,
        data: {
          d: {
            OutboundDelivery: '13000526',
            ReferenceSDDocument: '5000104',
            ShippingPoint: '1120',
            DeliveryDocumentType: 'ZLF',
            DeliveryDate: null
          }
        }
      });

      const result = await adapter.createDeliveryFromOrder({
        salesOrder: '5000104',
        shippingPoint: '1120'
      });

      expect(mockClient.post).toHaveBeenCalledTimes(1);
      const [url, callOptions] = mockClient.post.mock.calls[0];
      expect(url).toContain('/C_DelivWthRefQuickCreate');
      expect(callOptions.data).toEqual({
        ReferenceSDDocument: '5000104',
        ShippingPoint: '1120'
      });

      expect(result.OutboundDelivery).toBe('13000526');
      expect(result.ReferenceSDDocument).toBe('5000104');
      expect(result.ShippingPoint).toBe('1120');
    });

    test('includes DeliveryDate in /Date(ms)/ format when specified', async () => {
      mockClient.post.mockResolvedValue({
        status: 201,
        data: {
          d: {
            OutboundDelivery: '13000527',
            ReferenceSDDocument: '5000104',
            ShippingPoint: '1120',
            DeliveryDate: '/Date(1755129600000)/'
          }
        }
      });

      const dateStr = '2025-08-14';
      await adapter.createDeliveryFromOrder({
        salesOrder: '5000104',
        shippingPoint: '1120',
        deliveryDate: dateStr
      });

      const callOptions = mockClient.post.mock.calls[0][1];
      expect(callOptions.data.DeliveryDate).toBe('/Date(1755129600000)/');
    });

    test('maps SAP approval block error V2/478 with clean status and message', async () => {
      mockClient.post.mockRejectedValue({
        status: 400,
        response: {
          status: 400,
          data: {
            error: {
              code: 'V2/478',
              message: {
                lang: 'en',
                value: 'Subsequent documents not possible due to approval status of the document.'
              },
              innererror: {
                errordetails: [
                  {
                    code: 'V2/478',
                    message: 'Subsequent documents not possible due to approval status of the document.'
                  }
                ]
              }
            }
          }
        }
      });

      await expect(
        adapter.createDeliveryFromOrder({
          salesOrder: '5000461',
          shippingPoint: 'WAVG'
        })
      ).rejects.toMatchObject({
        status: 400,
        message: expect.stringContaining('Subsequent documents not possible due to approval status of the document.')
      });
    });

    test('blocks with 502 and no POST when approval status check fails from Gateway', async () => {
      mockClient.get.mockRejectedValueOnce(new Error('SD_F1873_SO_WL_SRV timeout'));

      await expect(
        adapter.createDeliveryFromOrder({
          salesOrder: '5000104',
          shippingPoint: '1120'
        })
      ).rejects.toMatchObject({
        status: 502,
        message: 'Could not verify approval status for Sales Order 5000104. Outbound delivery creation blocked.'
      });
      expect(mockClient.post).not.toHaveBeenCalled();
    });

    test.each([
      ['A', 'Sales Order 5000461 is in approval and cannot be delivered.'],
      ['C', 'Sales Order 5000461 is rejected and cannot be delivered.'],
      ['D', 'Sales Order 5000461 is being reworked and cannot be delivered.'],
      ['Z', "Sales Order 5000461 is status 'Z' and cannot be delivered."]
    ])('blocks with 400 and no POST when approval status is %s', async (status, message) => {
      mockClient.get.mockResolvedValueOnce({
        status: 200,
        data: { d: { results: [{ SalesOrder: '5000461', SalesDocApprovalStatus: status }] } }
      });

      await expect(
        adapter.createDeliveryFromOrder({
          salesOrder: '5000461',
          shippingPoint: '1120'
        })
      ).rejects.toMatchObject({ status: 400, message });
      expect(mockClient.post).not.toHaveBeenCalled();
    });

    test('an order number sent with leading zeros does not pass the approval check', async () => {
      mockClient.get.mockResolvedValueOnce({
        status: 200,
        data: { d: { results: [{ SalesOrder: '5000461', SalesDocApprovalStatus: 'A' }] } }
      });
      await expect(adapter.createDeliveryFromOrder({ salesOrder: '0005000461', shippingPoint: '1120' }))
        .rejects.toMatchObject({ status: 400 });
      expect(mockClient.post).not.toHaveBeenCalled();
    });

    test('bypasses approval check when skipApprovalCheck is true', async () => {
      mockClient.post.mockResolvedValue({
        status: 201,
        data: {
          d: {
            OutboundDelivery: '13000528',
            ReferenceSDDocument: '5000461',
            ShippingPoint: '1120'
          }
        }
      });

      const result = await adapter.createDeliveryFromOrder(
        { salesOrder: '5000461', shippingPoint: '1120' },
        { skipApprovalCheck: true }
      );

      expect(mockClient.get).not.toHaveBeenCalled();
      expect(result.OutboundDelivery).toBe('13000528');
    });
  });

  describe('getBillingDocumentTypes / createBillingDocument (SD_CUSTOMER_INVOICES_CREATE)', () => {
    test('returns the types SAP lists for the delivery', async () => {
      mockClient.post.mockResolvedValue({ data: { d: { results: [{ BillingDocumentType: 'F2', BillingDocumentTypeName: 'Invoice' }, { BillingDocumentType: '', BillingDocumentTypeName: 'x' }] } } });
      const rows = await adapter.getBillingDocumentTypes('13000526');
      expect(mockClient.post.mock.calls[0][0]).toBe("/sap/opu/odata/sap/SD_CUSTOMER_INVOICES_CREATE/GetBillingDocumentTypes?ReferenceSDDocument='13000526'");
      expect(rows).toEqual([{ BillingDocumentType: 'F2', BillingDocumentTypeName: 'Invoice' }]);
    });

    test('passes category J, the optional type and the optional date; without a type SAP determines it', async () => {
      mockClient.post.mockResolvedValueOnce({ data: { d: { results: [{ BillingDocument: '90000122' }] } } });
      await adapter.createBillingDocument({ deliveryDocument: '13000522' });
      const call0Url = mockClient.post.mock.calls[0][0];
      expect(call0Url).toContain("/sap/opu/odata/sap/SD_CUSTOMER_INVOICES_CREATE/CreateBillingDocuments?");
      expect(call0Url).toContain("ReferenceSDDocument='13000522'");
      expect(call0Url).toContain("ReferenceSDDocumentCategory='J'");
      expect(call0Url).toContain("RefSDDocWithInvalidPartner=''");
      expect(call0Url).toContain("BillingDocumentType=''");

      mockClient.post.mockClear();
      mockClient.post.mockResolvedValue({ data: { d: { results: [{ BillingDocument: '90000123', MessageType: 'S', Message: 'Document 90000123 saved', BillToParty: '20021', BillToPartyName: 'ABC' }] } } });
      const res = await adapter.createBillingDocument({ deliveryDocument: '13000526', billingDocumentType: 'F2', billingDocumentDate: '2026-09-22' });
      const call1Url = mockClient.post.mock.calls[0][0];
      expect(call1Url).toContain("ReferenceSDDocument='13000526'");
      expect(call1Url).toContain("ReferenceSDDocumentCategory='J'");
      expect(call1Url).toContain("BillingDocumentType='F2'");
      expect(call1Url).toContain("BillingDocumentDate='20260922'");
      expect(call1Url).toContain("RequestedBillingDocumentDate='20260922'");
      expect(res.BillingDocument).toBe('90000123');
      expect(res.BillToParty).toBe('20021');
      expect(res.Messages).toEqual([{ MessageType: 'S', MessageId: '', Message: 'Document 90000123 saved' }]);
    });

    test('throws with SAP messages when no billing document number comes back', async () => {
      mockClient.post.mockResolvedValue({ data: { d: { results: [{ BillingDocument: '', MessageType: 'E', Message: 'Delivery has no goods issue' }] } } });
      await expect(adapter.createBillingDocument({ deliveryDocument: '13000526', billingDocumentType: 'F2' })).rejects.toThrow(/no billing document.*Delivery has no goods issue/);
    });
  });

  describe('getDeliveryStatus (SD_SOF/I_DeliveryDocument)', () => {
    test('reads the header statuses by $filter and returns null when SAP has no row', async () => {
      mockClient.get.mockResolvedValueOnce({ data: { d: { results: [{ DeliveryDocument: '13000515', DeliveryDocumentType: 'ZLF', OverallPickingStatus: 'C', OverallGoodsMovementStatus: 'A', OverallDelivReltdBillgStatus: 'A', ActualGoodsMovementDate: null }] } } });
      const s = await adapter.getDeliveryStatus('13000515');
      expect(mockClient.get.mock.calls[0][0]).toContain("/sap/opu/odata/sap/SD_SOF/I_DeliveryDocument?$filter=DeliveryDocument%20eq%20'13000515'");
      expect(s).toMatchObject({ DeliveryDocument: '13000515', OverallPickingStatus: 'C', OverallGoodsMovementStatus: 'A', ActualGoodsMovementDate: null });
      mockClient.get.mockResolvedValueOnce({ data: { d: { results: [] } } });
      expect(await adapter.getDeliveryStatus('99')).toBeNull();
    });
  });
});
