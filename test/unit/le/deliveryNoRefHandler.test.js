jest.mock('../../../srv/integration/s4hana/le/delivery-no-ref/DeliveryNoRefAdapter', () => ({
  getDeliveryTypes: jest.fn(),
  getShipToParties: jest.fn(),
  createDeliveryWithoutRef: jest.fn(),
  getDeliveryWithoutRef: jest.fn()
}));

// Plant and shipping point scope reads (audit F11/F18); a clerk of plant 1110 owns shipping point 1104 in these tests.
jest.mock('../../../srv/integration/s4hana/le/outbound-delivery/OutboundDeliveryAdapter', () => ({
  assertShippingPointInPlants: jest.fn(),
  readDeliveryPlants: jest.fn()
}));

const deliveryNoRefAdapter = require('../../../srv/integration/s4hana/le/delivery-no-ref/DeliveryNoRefAdapter');
const outboundDeliveryAdapter = require('../../../srv/integration/s4hana/le/outbound-delivery/OutboundDeliveryAdapter');
const registerOutboundDeliveryHandlers = require('../../../srv/le/outbound-delivery/handlers/outboundDelivery.handler');

const ADMIN = { is: (r) => r === 'Admin', attr: {} };
const clerkOf = (plant) => ({ is: () => false, attr: { Plant: [plant] } });

function createMockService() {
  const handlers = {};
  const mockSrv = {
    on: (event, entity, handlerFn) => {
      if (!handlerFn) {
        handlers[event] = entity;
      } else {
        handlers[`${event}_${entity}`] = handlerFn;
      }
    }
  };
  registerOutboundDeliveryHandlers(mockSrv);
  return handlers;
}

describe('Unit: OutboundDeliveryService DeliveryWithoutRef Handlers', () => {
  let handlers;

  beforeEach(() => {
    jest.clearAllMocks();
    handlers = createMockService();
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  describe('READ DeliveryWithoutRefTypes', () => {
    test('delegates to adapter and applies paging', async () => {
      const mockTypes = [
        { DeliveryDocumentType: 'LO2', DeliveryDocumentTypeName: 'Delivery w/o ref.' },
        { DeliveryDocumentType: 'LO', DeliveryDocumentTypeName: 'Delivery w/o ref.' }
      ];
      deliveryNoRefAdapter.getDeliveryTypes.mockResolvedValue(mockTypes);

      const req = {
        query: { SELECT: { limit: { rows: { val: 1 } } } },
        error: jest.fn()
      };

      const result = await handlers['READ_DeliveryWithoutRefTypes'](req);
      expect(deliveryNoRefAdapter.getDeliveryTypes).toHaveBeenCalled();
      expect(result).toHaveLength(1);
      expect(result[0].DeliveryDocumentType).toBe('LO2');
      expect(req.error).not.toHaveBeenCalled();
    });

    test('handles adapter errors via req.error', async () => {
      const err = new Error('Gateway error');
      err.status = 502;
      deliveryNoRefAdapter.getDeliveryTypes.mockRejectedValue(err);

      const req = { query: {}, error: jest.fn() };
      await handlers['READ_DeliveryWithoutRefTypes'](req);
      expect(req.error).toHaveBeenCalledWith(502, 'Gateway error');
    });
  });

  describe('READ DeliveryWithoutRefShipToParties', () => {
    test('delegates to adapter and applies paging', async () => {
      const mockParties = [
        { Customer: '10135', CustomerName: 'Divis Lab' },
        { Customer: '100001', CustomerName: 'Aether Cust' }
      ];
      deliveryNoRefAdapter.getShipToParties.mockResolvedValue(mockParties);

      const req = {
        query: { SELECT: { limit: { rows: { val: 1 } } } },
        error: jest.fn()
      };

      const result = await handlers['READ_DeliveryWithoutRefShipToParties'](req);
      expect(deliveryNoRefAdapter.getShipToParties).toHaveBeenCalled();
      expect(result).toHaveLength(1);
      expect(result[0].Customer).toBe('10135');
      expect(req.error).not.toHaveBeenCalled();
    });

    test('handles adapter errors via req.error', async () => {
      const err = new Error('Ship-to read failed');
      err.status = 500;
      deliveryNoRefAdapter.getShipToParties.mockRejectedValue(err);

      const req = { query: {}, error: jest.fn() };
      await handlers['READ_DeliveryWithoutRefShipToParties'](req);
      expect(req.error).toHaveBeenCalledWith(500, 'Ship-to read failed');
    });
  });

  describe('createDeliveryWithoutRef action', () => {
    test('calls adapter with mapped parameters and returns created delivery', async () => {
      deliveryNoRefAdapter.createDeliveryWithoutRef.mockResolvedValue({
        OutboundDelivery: '80000059',
        ShippingPoint: '1104',
        DeliveryDocumentType: 'LO2',
        Plant: '1110',
        StorageLocation: 'FG01',
        ShipToParty: '10135',
        ItemCount: 1
      });

      const req = {
        data: {
          ShippingPoint: '1104',
          DeliveryDocumentType: 'LO2',
          SalesOrganization: '1000',
          DistributionChannel: '10',
          Division: '52',
          ShipToParty: '10135',
          Plant: '1110',
          StorageLocation: 'FG01',
          PlannedGoodsIssueDate: '2026-10-01',
          Items: [{ Material: '4000000186', ActualDeliveryQuantity: 1, DeliveryQuantityUnit: 'KG' }]
        },
        user: clerkOf('1110'),
        error: jest.fn()
      };

      const res = await handlers['createDeliveryWithoutRef'](req);
      expect(res.OutboundDelivery).toBe('80000059');
      expect(deliveryNoRefAdapter.createDeliveryWithoutRef).toHaveBeenCalledWith({
        shippingPoint: '1104',
        deliveryType: 'LO2',
        salesOrg: '1000',
        distChannel: '10',
        division: '52',
        shipToParty: '10135',
        plant: '1110',
        storageLocation: 'FG01',
        plannedGoodsIssueDate: '2026-10-01',
        items: [{ Material: '4000000186', ActualDeliveryQuantity: 1, DeliveryQuantityUnit: 'KG' }]
      }, { isTrusted: true });
      expect(req.error).not.toHaveBeenCalled();
    });

    test('refuses a partly typed sales area before calling SAP', async () => {
      const req = { data: { Plant: '1110', SalesOrganization: '1000', DistributionChannel: ' ' }, user: clerkOf('1110'), error: jest.fn() };
      await handlers['createDeliveryWithoutRef'](req);
      expect(req.error).toHaveBeenCalledWith(400, expect.stringContaining('together'));
      expect(deliveryNoRefAdapter.createDeliveryWithoutRef).not.toHaveBeenCalled();
    });

    test('an empty sales area goes on, so SAP customizing can supply it', async () => {
      deliveryNoRefAdapter.createDeliveryWithoutRef.mockClear();
      deliveryNoRefAdapter.createDeliveryWithoutRef.mockResolvedValue({ OutboundDelivery: '80000059' });
      const req = { data: { Plant: '1110', SalesOrganization: '', DistributionChannel: '', Division: '' }, user: clerkOf('1110'), error: jest.fn() };
      await handlers['createDeliveryWithoutRef'](req);
      expect(req.error).not.toHaveBeenCalled();
      expect(deliveryNoRefAdapter.createDeliveryWithoutRef).toHaveBeenCalledTimes(1);
    });

    test('handles adapter errors via req.error', async () => {
      const err = new Error('Document incomplete');
      err.status = 400;
      deliveryNoRefAdapter.createDeliveryWithoutRef.mockRejectedValue(err);

      const req = {
        data: { ShippingPoint: '1104' },
        user: ADMIN,
        error: jest.fn()
      };

      await handlers['createDeliveryWithoutRef'](req);
      expect(req.error).toHaveBeenCalledWith(400, 'Document incomplete');
    });

    test.each([
      ['a clerk of another plant', clerkOf('1130')],
      ['a user without plants', { is: () => false, attr: {} }],
      ['a request without user context', undefined]
    ])('refuses %s with 403 before calling SAP', async (_label, user) => {
      const req = { data: { ShippingPoint: '1104', Plant: '1120' }, user, error: jest.fn() };
      await handlers['createDeliveryWithoutRef'](req);
      expect(req.error).toHaveBeenCalledWith(403, "Plant 1120 is outside the authenticated user's plant scope");
      expect(deliveryNoRefAdapter.createDeliveryWithoutRef).not.toHaveBeenCalled();
    });

    test('lets a clerk create for their own plant, ignoring case and surrounding spaces', async () => {
      deliveryNoRefAdapter.createDeliveryWithoutRef.mockResolvedValue({ OutboundDelivery: '80000060' });
      const req = { data: { ShippingPoint: '1104', Plant: 'ab12' }, user: clerkOf(' AB12 '), error: jest.fn() };
      await expect(handlers['createDeliveryWithoutRef'](req)).resolves.toMatchObject({ OutboundDelivery: '80000060' });
      expect(req.error).not.toHaveBeenCalled();
    });
  });

  describe('getDeliveryWithoutRef function', () => {
    test('returns 400 when OutboundDelivery parameter is missing', async () => {
      const req = {
        data: {},
        error: jest.fn()
      };

      await handlers['getDeliveryWithoutRef'](req);
      expect(req.error).toHaveBeenCalledWith(400, expect.stringContaining('OutboundDelivery parameter is required'));
    });

    test('delegates to adapter when OutboundDelivery is provided', async () => {
      deliveryNoRefAdapter.getDeliveryWithoutRef.mockResolvedValue({
        OutboundDelivery: '80000059',
        ShippingPoint: '1104',
        Items: []
      });

      const req = {
        data: { OutboundDelivery: '80000059' },
        user: ADMIN,
        error: jest.fn()
      };

      const res = await handlers['getDeliveryWithoutRef'](req);
      expect(res.OutboundDelivery).toBe('80000059');
      expect(deliveryNoRefAdapter.getDeliveryWithoutRef).toHaveBeenCalledWith('80000059');
      expect(req.error).not.toHaveBeenCalled();
    });

    test('handles adapter errors via req.error', async () => {
      const err = new Error('Delivery not found');
      err.status = 404;
      deliveryNoRefAdapter.getDeliveryWithoutRef.mockRejectedValue(err);

      const req = {
        data: { OutboundDelivery: '99999999' },
        user: ADMIN,
        error: jest.fn()
      };

      await handlers['getDeliveryWithoutRef'](req);
      expect(req.error).toHaveBeenCalledWith(404, 'Delivery not found');
    });

    // Audit F11 (2026-12-08): a restricted user reads only deliveries of their own plants.
    test('lets a clerk read a delivery of their own plant', async () => {
      outboundDeliveryAdapter.readDeliveryPlants.mockResolvedValue(['1110']);
      deliveryNoRefAdapter.getDeliveryWithoutRef.mockResolvedValue({ OutboundDelivery: '80000059' });
      const req = { data: { OutboundDelivery: '80000059' }, user: clerkOf('1110'), error: jest.fn() };
      await expect(handlers['getDeliveryWithoutRef'](req)).resolves.toMatchObject({ OutboundDelivery: '80000059' });
      expect(outboundDeliveryAdapter.readDeliveryPlants).toHaveBeenCalledWith('80000059');
    });

    test('refuses a clerk a delivery of another plant with 403, before reading it', async () => {
      outboundDeliveryAdapter.readDeliveryPlants.mockResolvedValue(['1130']);
      const req = { data: { OutboundDelivery: '80000059' }, user: clerkOf('1110'), error: jest.fn() };
      await handlers['getDeliveryWithoutRef'](req);
      expect(req.error).toHaveBeenCalledWith(403, expect.stringContaining('1130'));
      expect(deliveryNoRefAdapter.getDeliveryWithoutRef).not.toHaveBeenCalled();
    });

    test('answers 404 for a clerk when SAP has no items for the delivery', async () => {
      outboundDeliveryAdapter.readDeliveryPlants.mockResolvedValue([]);
      const req = { data: { OutboundDelivery: '99999999' }, user: clerkOf('1110'), error: jest.fn() };
      await handlers['getDeliveryWithoutRef'](req);
      expect(req.error).toHaveBeenCalledWith(404, 'Delivery 99999999 was not found in S/4HANA.');
      expect(deliveryNoRefAdapter.getDeliveryWithoutRef).not.toHaveBeenCalled();
    });

    test('Admin reads without the plant check', async () => {
      deliveryNoRefAdapter.getDeliveryWithoutRef.mockResolvedValue({ OutboundDelivery: '80000059' });
      await handlers['getDeliveryWithoutRef']({ data: { OutboundDelivery: '80000059' }, user: ADMIN, error: jest.fn() });
      expect(outboundDeliveryAdapter.readDeliveryPlants).not.toHaveBeenCalled();
    });
  });

  describe('createDeliveryWithoutRef shipping point scope (audit F18)', () => {
    test('refuses a shipping point outside the clerk\'s plants with 403, and nothing is sent to SAP', async () => {
      const refusal = Object.assign(new Error("Shipping point '2101' is outside user's authorized plants: [1110]. Access denied."), { status: 403 });
      outboundDeliveryAdapter.assertShippingPointInPlants.mockRejectedValue(refusal);
      const req = { data: { ShippingPoint: ' 2101 ', Plant: '1110' }, user: clerkOf('1110'), error: jest.fn() };
      await handlers['createDeliveryWithoutRef'](req);
      expect(outboundDeliveryAdapter.assertShippingPointInPlants).toHaveBeenCalledWith('2101', ['1110']);
      expect(req.error).toHaveBeenCalledWith(403, expect.stringContaining('2101'));
      expect(deliveryNoRefAdapter.createDeliveryWithoutRef).not.toHaveBeenCalled();
    });

    test('Admin creates without the shipping point check', async () => {
      deliveryNoRefAdapter.createDeliveryWithoutRef.mockResolvedValue({ OutboundDelivery: '80000061' });
      await handlers['createDeliveryWithoutRef']({ data: { ShippingPoint: '2101', Plant: '2100' }, user: ADMIN, error: jest.fn() });
      expect(outboundDeliveryAdapter.assertShippingPointInPlants).not.toHaveBeenCalled();
      expect(deliveryNoRefAdapter.createDeliveryWithoutRef).toHaveBeenCalled();
    });
  });
});
