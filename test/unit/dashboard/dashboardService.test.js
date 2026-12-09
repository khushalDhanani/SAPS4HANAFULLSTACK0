'use strict';

const {
  METRIC_RESOURCES,
  permittedMetricKeys,
  getDashboardMetrics
} = require('../../../srv/dashboard/service');

const ALL_KEYS = Object.keys(METRIC_RESOURCES);
const readable = (...names) => jest.fn().mockResolvedValue(new Set(names));

describe('srv/dashboard/service (DashboardService.getDashboardMetrics)', () => {
  test('every metric is unlocked only by module read rights that exist in the seeded catalogue', () => {
    const fs = require('node:fs');
    const path = require('node:path');
    const csv = fs.readFileSync(path.resolve(__dirname, '../../../srv/authorization/seed/saps4hana.authorization-Resource.csv'), 'utf8');
    const seeded = new Set(csv.split('\n').slice(1).map((l) => l.split(',')[0]).filter(Boolean));
    for (const [key, resources] of Object.entries(METRIC_RESOURCES)) {
      expect(resources.length).toBeGreaterThan(0);
      resources.forEach((r) => expect({ key, r, seeded: seeded.has(r) }).toEqual({ key, r, seeded: true }));
    }
  });

  test('the UI asks for metrics exactly when the user may open a list page of a metric service (no drift)', () => {
    const savedSap = global.sap;
    let METRIC_ROUTES;
    global.sap = { ui: { define: (_deps, factory) => { METRIC_ROUTES = factory().METRIC_ROUTES; } } };
    try {
      jest.isolateModules(() => require('../../../app/fiori-app/webapp/modules/admin/dashboard/DashboardMetricsSection'));
    } finally {
      global.sap = savedSap;
    }
    const { routes } = require('../../../srv/auth/permissions.json');
    const metricServices = new Set(Object.values(METRIC_RESOURCES).flat());
    for (const service of metricServices) {
      const listRoutes = METRIC_ROUTES.filter((r) => routes[r] && routes[r].service === service);
      expect({ service, listRoutes: listRoutes.length > 0 }).toEqual({ service, listRoutes: true });
    }
    METRIC_ROUTES.forEach((r) => expect(metricServices.has(routes[r] && routes[r].service)).toBe(true));
  });

  test.each([
    ['MaintenanceUser-like (PM services only)', ['MaintenanceOrderService', 'MaintenanceNotificationService'], ['maintenanceOrderCount', 'maintenanceNotificationCount']],
    ['purchasing only', ['PurchaseOrderService'], ['totalCount', 'supplierCount']],
    ['sales order only', ['SalesOrderService'], ['customerCount', 'openSalesOrderCount', 'totalSalesOrderCount']],
    ['no module right', [], []]
  ])('%s: only the matching metrics are permitted', async (_label, resources, expected) => {
    const keys = await permittedMetricKeys({ user: { id: 'U1' } }, { readableResources: readable(...resources) });
    expect(keys.sort()).toEqual([...expected].sort());
  });

  test('passes only the permitted keys to the adapter and returns its JSON', async () => {
    const adapter = { getDashboardMetrics: jest.fn().mockResolvedValue({ totalCount: 3, notPermitted: ['salesInquiryCount'] }) };
    const req = { user: { id: 'U1' }, error: jest.fn() };
    const out = await getDashboardMetrics(req, { adapter, readableResources: readable('PurchaseOrderService') });
    expect(adapter.getDashboardMetrics).toHaveBeenCalledWith({ metricKeys: ['totalCount', 'supplierCount'] });
    expect(JSON.parse(out)).toEqual({ totalCount: 3, notPermitted: ['salesInquiryCount'] });
    expect(req.error).not.toHaveBeenCalled();
  });

  test('a caller with no module right still gets an answer, with every metric not permitted (adapter decides, no SAP call)', async () => {
    const adapter = { getDashboardMetrics: jest.fn().mockResolvedValue({ notPermitted: ALL_KEYS }) };
    await getDashboardMetrics({ user: { id: 'U1' }, error: jest.fn() }, { adapter, readableResources: readable() });
    expect(adapter.getDashboardMetrics).toHaveBeenCalledWith({ metricKeys: [] });
  });

  test.each([
    [401, 401, 'SAP_UNAUTHORIZED'],
    [403, 403, 'SAP_FORBIDDEN'],
    [500, 503, 'SAP_UNAVAILABLE'],
    [502, 503, 'SAP_UNAVAILABLE']
  ])('an SAP %s is reported as HTTP %s (%s), never as fabricated figures', async (sapStatus, expected, code) => {
    const err = Object.assign(new Error(`SAP ${sapStatus}`), { response: { status: sapStatus, data: {} } });
    const adapter = { getDashboardMetrics: jest.fn().mockRejectedValue(err) };
    const req = { user: { id: 'U1' }, error: jest.fn().mockReturnValue('ERR') };
    const out = await getDashboardMetrics(req, { adapter, readableResources: readable('PurchaseOrderService') });
    expect(out).toBe('ERR');
    expect(req.error).toHaveBeenCalledWith({
      status: expected,
      code,
      message: expect.stringMatching(/^Dashboard metrics are not available/)
    });
  });

  test('a failure of the application itself (no SAP response) keeps a plain status, without an SAP code', async () => {
    const readableResources = jest.fn().mockRejectedValue(Object.assign(new Error('DB down'), { status: 500 }));
    const adapter = { getDashboardMetrics: jest.fn() };
    const req = { user: { id: 'U1' }, error: jest.fn().mockReturnValue('ERR') };
    await getDashboardMetrics(req, { adapter, readableResources });
    expect(adapter.getDashboardMetrics).not.toHaveBeenCalled();
    expect(req.error).toHaveBeenCalledWith(503, expect.stringMatching(/^Dashboard metrics are not available/));
  });
});
