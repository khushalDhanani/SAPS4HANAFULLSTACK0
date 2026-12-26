describe('Frontend OutboundDeliveryService Unit Tests', () => {
  let FrontendOutboundDeliveryService;
  let mockODataClient;

  beforeAll(() => {
    mockODataClient = {
      get: jest.fn(),
      post: jest.fn()
    };
    const origSap = global.sap;
    global.sap = {
      ui: {
        define: (deps, factory) => {
          FrontendOutboundDeliveryService = factory(mockODataClient);
        }
      }
    };
    delete require.cache[require.resolve('../../../app/fiori-app/webapp/modules/le/outbound-delivery/service/OutboundDeliveryService')];
    require('../../../app/fiori-app/webapp/modules/le/outbound-delivery/service/OutboundDeliveryService');
    global.sap = origSap;
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  it('rejects createOutboundDelivery when salesOrder is missing', async () => {
    await expect(FrontendOutboundDeliveryService.createOutboundDelivery({}))
      .rejects.toThrow('Sales Order is required');
  });

  it('creates outbound delivery successfully and returns document number', async () => {
    mockODataClient.post.mockResolvedValueOnce({ value: '13000526' });
    const res = await FrontendOutboundDeliveryService.createOutboundDelivery({
      salesOrder: '5000104',
      shippingPoint: '1120',
      deliveryDate: '2026-09-19'
    });
    expect(mockODataClient.post).toHaveBeenCalledWith(
      '/odata/v4/outbound-delivery/createOutboundDelivery',
      {
        SalesOrder: '5000104',
        ShippingPoint: '1120',
        DeliveryDate: '2026-09-19'
      }
    );
    expect(res).toBe('13000526');
  });

  it('unwraps raw string response from createOutboundDelivery if not wrapped in value', async () => {
    mockODataClient.post.mockResolvedValueOnce('13000527');
    const res = await FrontendOutboundDeliveryService.createOutboundDelivery({
      salesOrder: '5000104',
      shippingPoint: '1120'
    });
    expect(res).toBe('13000527');
  });

  it('getOrdersDueMetrics sends the plant as the function parameter', async () => {
    mockODataClient.get.mockResolvedValueOnce({ scheduleLineCount: 3, shippingPointCount: 1 });
    await FrontendOutboundDeliveryService.getOrdersDueMetrics('1120');
    expect(mockODataClient.get).toHaveBeenCalledWith("/odata/v4/outbound-delivery/getOrdersDueMetrics(Plant='1120')");
  });

  it('getOrdersDueMetrics escapes quotes in the plant', async () => {
    mockODataClient.get.mockResolvedValueOnce({ scheduleLineCount: 0, shippingPointCount: 0 });
    await FrontendOutboundDeliveryService.getOrdersDueMetrics("1'2");
    expect(mockODataClient.get).toHaveBeenCalledWith("/odata/v4/outbound-delivery/getOrdersDueMetrics(Plant='1''2')");
  });

  it('getPlantContext returns plants and unrestricted, defaulting safely', async () => {
    mockODataClient.get.mockResolvedValueOnce({ plants: ['1120'], unrestricted: false });
    await expect(FrontendOutboundDeliveryService.getPlantContext()).resolves.toEqual({ plants: ['1120'], unrestricted: false, patterns: false });
    mockODataClient.get.mockResolvedValueOnce({});
    await expect(FrontendOutboundDeliveryService.getPlantContext()).resolves.toEqual({ plants: [], unrestricted: false, patterns: false });
  });

  it('createBillingDocument passes If-Match header when mOptions.etag is supplied', async () => {
    mockODataClient.post.mockResolvedValueOnce({ value: { BillingDocument: '90000001' } });
    await FrontendOutboundDeliveryService.createBillingDocument(
      { delivery: '80000001', billingType: 'F2' },
      { etag: 'W/"67890"' }
    );
    expect(mockODataClient.post).toHaveBeenCalledWith(
      '/odata/v4/outbound-delivery/createBillingDocument',
      { DeliveryDocument: '80000001', BillingDocumentType: 'F2', BillingDocumentDate: null },
      { 'If-Match': 'W/"67890"' }
    );
  });
});
