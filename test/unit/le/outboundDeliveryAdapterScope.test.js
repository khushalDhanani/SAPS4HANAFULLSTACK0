'use strict';

const {
  OutboundDeliveryAdapter,
  makeMockClient,
  tvstz,
  tvstzOf1120,
  scopedAdapter
} = require('./outboundDeliveryAdapterHelper');

describe('Unit: OutboundDeliveryAdapter - Plant Scope & Shipping Point Filters', () => {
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

  test('fails closed (HTTP 400) when no plant resolves from query, options, or user context', async () => {
    mockClient.get.mockResolvedValue({ status: 200, data: { d: { results: [] } } });

    await expect(adapter.getOrdersDueForDelivery({})).rejects.toMatchObject({
      status: 400,
      message: 'No plant resolved for orders due for delivery. Query failed closed.'
    });
    expect(mockClient.get).not.toHaveBeenCalled();
  });

  test('fails closed (HTTP 400) for an Admin without a Plant attribute and without a Plant filter', async () => {
    const user = { attr: {}, is: (r) => r === 'Admin' };
    await expect(adapter.getOrdersDueForDelivery({ query: { SELECT: {} } }, { user })).rejects.toMatchObject({ status: 400 });
    expect(mockClient.get).not.toHaveBeenCalled();
  });

  test('an Admin without a Plant attribute selects the shipping points of the $filter Plant', async () => {
    const scoped = new OutboundDeliveryAdapter({ client: mockClient, rfc: tvstzOf1120 });
    const user = { attr: {}, is: (r) => r === 'Admin' };
    const req = { query: { SELECT: { where: [{ ref: ['Plant'] }, '=', { val: '1120' }] } } };

    await scoped.getOrdersDueForDelivery(req, { user });

    expect(mockClient.get.mock.calls[0][0]).toContain("$filter=ShippingPoint eq 'WAVG'");
  });

  test('the metrics function parameter Plant in req.data selects the shipping points of that plant', async () => {
    const scoped = new OutboundDeliveryAdapter({ client: mockClient, rfc: tvstzOf1120 });
    const user = { attr: {}, is: (r) => r === 'Admin' };

    await scoped.getOrdersDueForDelivery({ data: { Plant: '1120' } }, { user });

    expect(mockClient.get.mock.calls[0][0]).toContain("$filter=ShippingPoint eq 'WAVG'");
  });

  test('fails closed (HTTP 403) when authenticated non-admin user has no authorized plants', async () => {
    const user = { attr: { Plant: [] }, is: () => false };
    await expect(adapter.getOrdersDueForDelivery({}, { user })).rejects.toMatchObject({ status: 403, message: 'User has no authorized plants. Access denied.' });
    expect(mockClient.get).not.toHaveBeenCalled();
  });

  test('tamper test: rejects query.plant outside authenticated non-admin user authorized plants with HTTP 403', async () => {
    const user = { attr: { Plant: ['1120'] }, is: () => false };
    await expect(adapter.getOrdersDueForDelivery({ plant: '1130' }, { user })).rejects.toMatchObject({
      status: 403,
      message: "Plant '1130' is outside user's authorized plants: [1120]. Access denied."
    });
    expect(mockClient.get).not.toHaveBeenCalled();
  });

  test('tamper test: rejects CAP request $filter Plant outside authenticated user authorized plants with HTTP 403', async () => {
    const capReq = {
      user: { attr: { Plant: ['1120'] }, is: () => false },
      query: {
        SELECT: {
          where: [{ ref: ['Plant'] }, '=', { val: '1130' }]
        }
      }
    };
    await expect(adapter.getOrdersDueForDelivery(capReq)).rejects.toMatchObject({
      status: 403,
      message: "Plant '1130' is outside user's authorized plants: [1120]. Access denied."
    });
    expect(mockClient.get).not.toHaveBeenCalled();
  });

  describe('plant scope on the shipping point filter', () => {
    const clerk1120 = { attr: { Plant: ['1120'] }, is: () => false };
    const dueReads = () => mockClient.get.mock.calls.map(([url]) => url).filter((url) => url.includes('C_SalesOrderDueForDeliveryVH'));
    const capFilter = (user, point) => ({ user, query: { SELECT: { where: [{ ref: ['ShippingPoint'] }, '=', { val: point }] } } });

    test('refuses with 503 and reads no orders when the shipping points of the plant cannot be read', async () => {
      const scoped = scopedAdapter(mockClient, { readTable: async () => { throw new Error('RFC down'); } });
      await expect(scoped.getOrdersDueForDelivery({}, { user: clerk1120 })).rejects.toMatchObject({
        status: 503,
        message: 'The shipping points of plant 1120 could not be read from SAP, so nothing was read or posted. Try again.'
      });
      expect(dueReads()).toEqual([]);
    });

    test('reads again once SAP recovers: the failed lookup is not cached', async () => {
      let up = false;
      const scoped = scopedAdapter(mockClient, { readTable: async () => { if (!up) throw new Error('RFC down'); return [{ VSTEL: 'WAVG' }]; } });
      await expect(scoped.getOrdersDueForDelivery({}, { user: clerk1120, skipApprovalCheck: true })).rejects.toMatchObject({ status: 503 });
      up = true;
      mockClient.get.mockResolvedValue({ status: 200, data: { d: { results: [] } } });
      await expect(scoped.getOrdersDueForDelivery({}, { user: clerk1120, skipApprovalCheck: true })).resolves.toEqual(expect.any(Array));
      expect(dueReads()[0]).toContain("$filter=ShippingPoint eq 'WAVG'");
    });

    test('refuses with 403 and reads no orders for a shipping point of another plant', async () => {
      const scoped = scopedAdapter(mockClient, tvstz({ 1120: ['WAVG'] }));
      await expect(scoped.getOrdersDueForDelivery(capFilter(clerk1120, '9999'))).rejects.toMatchObject({
        status: 403,
        message: "Shipping point '9999' is outside user's authorized plants: [1120]. Access denied."
      });
      expect(dueReads()).toEqual([]);
    });

    test('refuses with 503 and reads no orders when a named shipping point cannot be checked', async () => {
      const scoped = scopedAdapter(mockClient, { readTable: async () => { throw new Error('RFC down'); } });
      await expect(scoped.getOrdersDueForDelivery(capFilter(clerk1120, 'WAVG'))).rejects.toMatchObject({ status: 503 });
      expect(dueReads()).toEqual([]);
    });

    test("allows a shipping point of the user's plant, in any case", async () => {
      mockClient.get.mockResolvedValue({ status: 200, data: { d: { results: [] } } });
      const scoped = scopedAdapter(mockClient, tvstz({ 1120: ['WAVG'] }));
      await scoped.getOrdersDueForDelivery(capFilter(clerk1120, 'wavg'), { skipApprovalCheck: true });
      expect(dueReads()[0]).toContain("ShippingPoint eq 'wavg'");
    });

    test('a user with two plants reaches a shipping point of the second plant', async () => {
      mockClient.get.mockResolvedValue({ status: 200, data: { d: { results: [] } } });
      const scoped = scopedAdapter(mockClient, tvstz({ 1120: ['WAVG'], 1130: ['WBBB'] }));
      const twoPlants = { attr: { Plant: ['1120', '1130'] }, is: () => false };
      await scoped.getOrdersDueForDelivery(capFilter(twoPlants, 'WBBB'), { skipApprovalCheck: true });
      expect(dueReads()[0]).toContain("ShippingPoint eq 'WBBB'");
    });

    test("with a Plant filter, a shipping point of the user's other plant is refused", async () => {
      const scoped = scopedAdapter(mockClient, tvstz({ 1120: ['WAVG'], 1130: ['WBBB'] }));
      const twoPlants = { attr: { Plant: ['1120', '1130'] }, is: () => false };
      const req = { user: twoPlants, query: { SELECT: { where: [{ ref: ['Plant'] }, '=', { val: '1120' }, 'and', { ref: ['ShippingPoint'] }, '=', { val: 'WBBB' }] } } };
      await expect(scoped.getOrdersDueForDelivery(req)).rejects.toMatchObject({ status: 403 });
      expect(dueReads()).toEqual([]);
    });

    test("an Admin is not limited: another plant's shipping point is read, and no lookup is needed", async () => {
      mockClient.get.mockResolvedValue({ status: 200, data: { d: { results: [] } } });
      const lookup = jest.fn(async () => { throw new Error('must not be read'); });
      const scoped = scopedAdapter(mockClient, { readTable: lookup });
      const admin = { attr: { Plant: ['1120'] }, is: (r) => r === 'Admin' };
      await scoped.getOrdersDueForDelivery(capFilter(admin, '9999'), { skipApprovalCheck: true });
      expect(dueReads()[0]).toContain("ShippingPoint eq '9999'");
      expect(lookup).not.toHaveBeenCalled();
    });

    test('an Admin still reads when the lookup is empty', async () => {
      mockClient.get.mockResolvedValue({ status: 200, data: { d: { results: [] } } });
      const scoped = scopedAdapter(mockClient, tvstz({}));
      const admin = { attr: { Plant: ['1120'] }, is: (r) => r === 'Admin' };
      await scoped.getOrdersDueForDelivery({}, { user: admin, skipApprovalCheck: true });
      expect(dueReads()).toHaveLength(1);
    });
  });

  test('takes plant strictly from authenticated user attribute when query specifies no plant', async () => {
    mockClient.get.mockResolvedValue({ status: 200, data: { d: { results: [] } } });
    const spyTvstz = jest.spyOn(adapter, 'getShippingPointsForPlant').mockResolvedValue(['1112', 'WAVG']);

    const user = { attr: { Plant: ['1120'] }, is: () => false };
    await adapter.getOrdersDueForDelivery({}, { user });

    expect(spyTvstz).toHaveBeenCalledWith('1120', expect.any(Object));
    const url = mockClient.get.mock.calls[0][0];
    expect(url).toContain("(ShippingPoint eq '1112' or ShippingPoint eq 'WAVG')");

    spyTvstz.mockRestore();
  });

  test('restores shipping point filter in getOrdersDueForDelivery using user plant and TVSTZ points with no config default', async () => {
    mockClient.get.mockResolvedValue({ status: 200, data: { d: { results: [] } } });
    const spyTvstz = jest.spyOn(adapter, 'getShippingPointsForPlant').mockResolvedValue(['1112', 'WAVG']);

    await adapter.getOrdersDueForDelivery({ plant: '1120' });

    expect(spyTvstz).toHaveBeenCalledWith('1120', expect.any(Object));
    const url = mockClient.get.mock.calls[0][0];
    expect(url).toContain("(ShippingPoint eq '1112' or ShippingPoint eq 'WAVG')");

    spyTvstz.mockRestore();
  });

  test('filters by single TVSTZ point when plant has exactly one valid shipping point', async () => {
    mockClient.get.mockResolvedValue({ status: 200, data: { d: { results: [] } } });
    const spyTvstz = jest.spyOn(adapter, 'getShippingPointsForPlant').mockResolvedValue(['WAVG']);

    await adapter.getOrdersDueForDelivery({ plant: '1120' });

    const url = mockClient.get.mock.calls[0][0];
    expect(url).toContain("ShippingPoint eq 'WAVG'");
    expect(url).not.toContain(' or ');

    spyTvstz.mockRestore();
  });

  test('derives plant from CAP request user attributes and applies TVSTZ points', async () => {
    mockClient.get.mockResolvedValue({ status: 200, data: { d: { results: [] } } });
    const spyTvstz = jest.spyOn(adapter, 'getShippingPointsForPlant').mockResolvedValue(['1112', 'WAVG']);

    const capReq = {
      user: { attr: { Plant: ['1120'] } },
      query: { SELECT: { from: { ref: ['OrdersDueForDelivery'] } } }
    };

    await adapter.getOrdersDueForDelivery(capReq);

    expect(spyTvstz).toHaveBeenCalledWith('1120', expect.any(Object));
    const url = mockClient.get.mock.calls[0][0];
    expect(url).toContain("(ShippingPoint eq '1112' or ShippingPoint eq 'WAVG')");

    spyTvstz.mockRestore();
  });

  test('does not append $top or $skip for CAP requests so applyPaging manages pagination', async () => {
    mockClient.get.mockResolvedValue({ status: 200, data: { d: { results: [] } } });

    const capReq = {
      user: { attr: { Plant: ['1120'] } },
      query: {
        SELECT: {
          limit: { rows: { val: 50 }, offset: { val: 50 } },
          where: [{ ref: ['ShippingPoint'] }, '=', { val: '1120' }]
        }
      }
    };

    await adapter.getOrdersDueForDelivery(capReq, { shippingPoints: ['1120'] });
    const url = mockClient.get.mock.calls[0][0];
    expect(url).not.toContain('$top=');
    expect(url).not.toContain('$skip=');
    expect(url).toContain("ShippingPoint eq '1120'");
  });
});
