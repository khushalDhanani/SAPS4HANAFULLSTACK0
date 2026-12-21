'use strict';

const {
  OutboundDeliveryAdapter,
  _formatODataV2Date,
  _parseODataV2Date,
  makeMockClient
} = require('./outboundDeliveryAdapterHelper');

describe('Unit: OutboundDeliveryAdapter - Orders Due & Date Helpers', () => {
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

  describe('Date Helpers', () => {
    test('_formatODataV2Date formats Date and ISO strings to /Date(ms)/', () => {
      expect(_formatODataV2Date(null)).toBeUndefined();
      expect(_formatODataV2Date('invalid')).toBeUndefined();
      expect(_formatODataV2Date('/Date(1755129600000)/')).toBe('/Date(1755129600000)/');

      const d = new Date('2026-09-25T00:00:00.000Z');
      const formatted = _formatODataV2Date(d);
      expect(formatted).toBe(`/Date(${d.getTime()})/`);
    });

    test('_parseODataV2Date extracts YYYY-MM-DD from /Date(ms)/', () => {
      expect(_parseODataV2Date(null)).toBeNull();
      const parsed = _parseODataV2Date('/Date(1755129600000)/');
      expect(parsed).toBe('2025-08-14');
    });
  });

  describe('getOrdersDueForDelivery', () => {
    test('queries C_SalesOrderDueForDeliveryVH with explicit ShippingPoint filter using odataString', async () => {
      mockClient.get.mockResolvedValue({
        status: 200,
        data: {
          d: {
            results: [
              {
                SalesOrder: '5000104',
                SalesOrderItem: '000010',
                ScheduleLine: '0001',
                ShippingPoint: '1120',
                DeliveryCreationDate: '/Date(1755129600000)/',
                DeliveryPriority: '00',
                Route: 'Z00001',
                ForwardingAgent: '',
                GoodsIssueDate: '/Date(1755129600000)/',
                ShipToParty: '10082',
                DelivBlockReasonForSchedLine: ''
              }
            ]
          }
        }
      });

      const orders = await adapter.getOrdersDueForDelivery({ shippingPoint: '1120', plant: '1120' });

      expect(mockClient.get).toHaveBeenCalledTimes(2);
      const url = mockClient.get.mock.calls[0][0];
      expect(url).toContain('/C_SalesOrderDueForDeliveryVH');
      expect(url).toContain("ShippingPoint eq '1120'");
      expect(url).not.toContain("DelivBlockReasonForSchedLine eq ''");

      expect(orders).toHaveLength(1);
      expect(orders[0].SalesOrder).toBe('5000104');
      expect(orders[0].DeliveryCreationDate).toBe('2025-08-14');
      expect(orders[0].ShipToParty).toBe('10082');
    });

    test('retains delivery blocked orders with their block reason', async () => {
      mockClient.get.mockResolvedValueOnce({
        status: 200,
        data: {
          d: {
            results: [
              {
                SalesOrder: '5000999',
                SalesOrderItem: '000010',
                ScheduleLine: '0001',
                ShippingPoint: '1120',
                DeliveryCreationDate: '/Date(1755129600000)/',
                DeliveryPriority: '00',
                Route: 'Z00001',
                ForwardingAgent: '',
                GoodsIssueDate: '/Date(1755129600000)/',
                ShipToParty: '10082',
                DelivBlockReasonForSchedLine: '01'
              }
            ]
          }
        }
      }).mockResolvedValueOnce({
        status: 200,
        data: { d: { results: [] } }
      });

      const orders = await adapter.getOrdersDueForDelivery({ shippingPoint: '1120', plant: '1120' });
      expect(orders).toHaveLength(1);
      expect(orders[0].SalesOrder).toBe('5000999');
      expect(orders[0].DelivBlockReasonForSchedLine).toBe('01');
    });

    test('enriches due orders with SalesDocApprovalStatus from SD_F1873_SO_WL_SRV', async () => {
      mockClient.get.mockResolvedValueOnce({
        status: 200,
        data: {
          d: {
            results: [
              {
                SalesOrder: '5000461',
                SalesOrderItem: '000010',
                ScheduleLine: '0001',
                ShippingPoint: '1120',
                DeliveryCreationDate: '/Date(1755129600000)/',
                DeliveryPriority: '00',
                Route: 'Z00001',
                ForwardingAgent: '',
                GoodsIssueDate: '/Date(1755129600000)/',
                ShipToParty: '10082',
                DelivBlockReasonForSchedLine: ''
              }
            ]
          }
        }
      }).mockResolvedValueOnce({
        status: 200,
        data: {
          d: {
            results: [
              { SalesOrder: '5000461', SalesDocApprovalStatus: 'A' }
            ]
          }
        }
      });

      const orders = await adapter.getOrdersDueForDelivery({ salesOrder: '5000461', plant: '1120' });
      expect(orders).toHaveLength(1);
      expect(orders[0].SalesOrder).toBe('5000461');
      expect(orders[0].SalesDocApprovalStatus).toBe('A');
      expect(orders[0].IsDeliverable).toBe(false);
    });

    describe('more than 1,000 orders with an approval status', () => {
      const statuses = Array.from({ length: 1001 }, (_, i) => ({ SalesOrder: String(5000000 + i), SalesDocApprovalStatus: i === 1000 ? 'A' : 'B' }));
      const answer = (page) => mockClient.get.mockImplementation(async (url) => ({
        status: 200,
        data: { d: { results: url.includes('C_SalesOrderWl_F1873') ? page(url) : [{ SalesOrder: '5001000', ShippingPoint: '1120' }] } }
      }));
      const read = async () => (await adapter.getOrdersDueForDelivery({ shippingPoint: '1120', plant: '1120' }))[0];

      test('an order in approval on the second page is not deliverable', async () => {
        answer((url) => { const skip = Number(/\$skip=(\d+)/.exec(url)?.[1] || 0); return statuses.slice(skip, skip + 1000); });
        expect(await read()).toMatchObject({ SalesDocApprovalStatus: 'A', IsDeliverable: false });
      });

      test.each([
        ['the second page cannot be read', (url) => { if (url.includes('$skip')) throw new Error('SAP down'); return statuses.slice(0, 1000); }],
        ['SAP repeats the first page', () => statuses.slice(0, 1000)]
      ])('the status is unknown and not deliverable when %s', async (_name, page) => {
        answer(page);
        expect(await read()).toMatchObject({ SalesDocApprovalStatus: 'unknown', IsDeliverable: false });
      });
    });

    test('enriches released orders with SalesDocApprovalStatus B and marks IsDeliverable true', async () => {
      mockClient.get.mockResolvedValueOnce({
        status: 200,
        data: {
          d: {
            results: [
              {
                SalesOrder: '5000104',
                SalesOrderItem: '000010',
                ScheduleLine: '0001',
                ShippingPoint: '1120',
                DelivBlockReasonForSchedLine: ''
              }
            ]
          }
        }
      }).mockResolvedValueOnce({
        status: 200,
        data: {
          d: {
            results: [
              { SalesOrder: '5000104', SalesDocApprovalStatus: 'B' }
            ]
          }
        }
      });

      const orders = await adapter.getOrdersDueForDelivery({ salesOrder: '5000104', plant: '1120' });
      expect(orders).toHaveLength(1);
      expect(orders[0].SalesOrder).toBe('5000104');
      expect(orders[0].SalesDocApprovalStatus).toBe('B');
      expect(orders[0].IsDeliverable).toBe(true);
    });

    test('caches approval status map in-memory for 60s to prevent extra SAP calls on successive reads', async () => {
      mockClient.get.mockResolvedValue({
        status: 200,
        data: {
          d: {
            results: [
              { SalesOrder: '5000104', ShippingPoint: '1120', DelivBlockReasonForSchedLine: '' }
            ]
          }
        }
      });

      await adapter.getOrdersDueForDelivery({ shippingPoint: '1120', plant: '1120' });
      expect(mockClient.get).toHaveBeenCalledTimes(2);

      await adapter.getOrdersDueForDelivery({ shippingPoint: '1120', plant: '1120' });
      expect(mockClient.get).toHaveBeenCalledTimes(3);

      await adapter.getOrdersDueForDelivery({ shippingPoint: '1120', plant: '1120' }, { forceRefresh: true });
      expect(mockClient.get).toHaveBeenCalledTimes(5);
    });

    test('escapes embedded quotes in filters using odataString', async () => {
      mockClient.get.mockResolvedValue({ status: 200, data: { d: { results: [] } } });

      await adapter.getOrdersDueForDelivery({ shippingPoint: "11'2", plant: '1120' });
      const url = mockClient.get.mock.calls[0][0];
      expect(url).toContain("ShippingPoint eq '11''2'");
    });

    test('propagates mapped S/4 error when Gateway request fails', async () => {
      mockClient.get.mockRejectedValue({
        status: 500,
        message: 'Internal Gateway Error',
        response: {
          data: {
            error: {
              code: 'SY/530',
              message: { value: 'System error in backend' },
              innererror: {
                errordetails: [
                  { message: 'Database query timeout' }
                ]
              }
            }
          }
        }
      });

      await expect(adapter.getOrdersDueForDelivery({ shippingPoint: '1120', plant: '1120' })).rejects.toThrow('Database query timeout');
    });

    test('marks SalesDocApprovalStatus as unknown and invalidates cache when approval lookup fails', async () => {
      mockClient.get.mockResolvedValueOnce({
        status: 200,
        data: {
          d: {
            results: [
              {
                SalesOrder: '5000104',
                SalesOrderItem: '000010',
                ScheduleLine: '0001',
                ShippingPoint: '1120',
                DeliveryCreationDate: '/Date(1755129600000)/',
                DeliveryPriority: '00',
                Route: 'Z00001',
                ForwardingAgent: '',
                GoodsIssueDate: '/Date(1755129600000)/',
                ShipToParty: '10082',
                DelivBlockReasonForSchedLine: ''
              }
            ]
          }
        }
      }).mockRejectedValueOnce(new Error('Gateway timeout on approval status'));

      const orders = await adapter.getOrdersDueForDelivery({ shippingPoint: '1120', plant: '1120' });
      expect(orders).toHaveLength(1);
      expect(orders[0].SalesOrder).toBe('5000104');
      expect(orders[0].SalesDocApprovalStatus).toBe('unknown');

      expect(adapter._approvalCache.timestamp).toBe(0);
      expect(adapter._approvalCache.map.size).toBe(0);
    });
  });
});
