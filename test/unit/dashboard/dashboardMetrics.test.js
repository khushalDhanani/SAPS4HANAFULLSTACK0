'use strict';

/**
 * Unit Tests for Dashboard Controller Live Figures & Metrics Loading
 * (Dashboard.controller.js)
 */

const {
    initDashboardController,
    makeController,
    fullPayload,
    MockJSONModel,
    mockRouter,
    mockODataClient
} = require('./dashboardControllerHelper');

describe('Unit: Dashboard Controller live figures', () => {
    let DashboardControllerClass;

    beforeAll(() => {
        DashboardControllerClass = initDashboardController();
    });

    beforeEach(() => {
        jest.clearAllMocks();
    });

    test('onInit starts with no figures at all (no zeros) and a neutral "checking" status', () => {
        const controller = new DashboardControllerClass();
        let data = null;
        controller.getView = () => ({ setModel: (m) => { data = m.getData(); } });
        controller.getOwnerComponent = () => ({ getRouter: () => mockRouter, getModel: () => null });

        controller.onInit();

        expect(data.selectedTab).toBe('overview');
        controller.METRIC_KEYS.forEach((key) => expect(data).not.toHaveProperty(key));
        ['systemHealth', 'totalSpend', 'completeRate', 'carLoanActiveCount', 'hcmHeadcount', 'tmRouteCount', 'ppCapacityUtilization']
            .forEach((key) => expect(data).not.toHaveProperty(key));
    });

    test('populates every figure SAP returned', async () => {
        const oViewModel = new MockJSONModel({});
        const controller = makeController(oViewModel);
        const payload = fullPayload({ totalCount: 2729, openSalesOrderCount: 498, customerCount: 952 });
        mockODataClient.get.mockResolvedValue(JSON.stringify({ ...payload, unavailable: [] }));

        await controller._loadMetrics();

        expect(mockODataClient.get).toHaveBeenCalledTimes(1);
        expect(mockODataClient.get).toHaveBeenCalledWith('/odata/v4/dashboard/getDashboardMetrics()');
        controller.METRIC_KEYS.forEach((key) => expect(oViewModel.getProperty('/' + key)).toBe(payload[key]));
        expect(oViewModel.getProperty('/metricsError')).toBe('');
    });

    test('accepts the OData { value: "<json>" } envelope', async () => {
        const oViewModel = new MockJSONModel({});
        const controller = makeController(oViewModel);
        mockODataClient.get.mockResolvedValue({ value: JSON.stringify(fullPayload({ warehouseCount: 173386 })) });

        await controller._loadMetrics();

        expect(oViewModel.getProperty('/warehouseCount')).toBe(173386);
    });

    test('keeps a figure SAP did not return as null (never 0)', async () => {
        const oViewModel = new MockJSONModel({});
        const controller = makeController(oViewModel);
        const payload = fullPayload({ customerCount: null, warehouseCount: null });
        delete payload.ordersDueCount; // missing entirely
        mockODataClient.get.mockResolvedValue(JSON.stringify({ ...payload, unavailable: ['customerCount', 'warehouseCount'] }));

        await controller._loadMetrics();

        expect(oViewModel.getProperty('/customerCount')).toBeNull();
        expect(oViewModel.getProperty('/warehouseCount')).toBeNull();
        expect(oViewModel.getProperty('/ordersDueCount')).toBeNull();
        expect(oViewModel.getProperty('/totalCount')).toBe(payload.totalCount);
    });

    test('rejects non-count values from the payload instead of displaying them', async () => {
        const oViewModel = new MockJSONModel({});
        const controller = makeController(oViewModel);
        mockODataClient.get.mockResolvedValue(fullPayload({ totalCount: 'abc', supplierCount: -1, salesInquiryCount: 3.5, customerReturnCount: '42' }));

        await controller._loadMetrics();

        expect(oViewModel.getProperty('/totalCount')).toBeNull();
        expect(oViewModel.getProperty('/supplierCount')).toBeNull();
        expect(oViewModel.getProperty('/salesInquiryCount')).toBeNull();
        expect(oViewModel.getProperty('/customerReturnCount')).toBe(42);
    });

    test('when the metrics call fails, marks every figure unavailable, shows the error and makes no fallback calls', async () => {
        const oViewModel = new MockJSONModel({});
        const controller = makeController(oViewModel);
        mockODataClient.get.mockRejectedValue(new Error('Dashboard metrics are not available: destination not found'));

        await controller._loadMetrics();

        expect(mockODataClient.get).toHaveBeenCalledTimes(1);
        controller.METRIC_KEYS.forEach((key) => expect(oViewModel.getProperty('/' + key)).toBeNull());
        expect(oViewModel.getProperty('/metricsError')).toContain('destination not found');
        expect(oViewModel.getProperty('/metricsMessageType')).toBe('Error');
    });

    test('displays backend error message in metricsError when all figures are unavailable in resolved payload', async () => {
        const oViewModel = new MockJSONModel({});
        const controller = makeController(oViewModel);
        const payload = {
            totalCount: null,
            supplierCount: null,
            error: 'SAP S/4HANA backend logon rejected (HTTP 401 Unauthorized): Check credentials or SU01 lock status for configured user on system DS4 client 220.'
        };
        mockODataClient.get.mockResolvedValue(JSON.stringify(payload));

        await controller._loadMetrics();
        expect(oViewModel.getProperty('/metricsError')).toContain('HTTP 401 Unauthorized');
    });

    test.each([
        ['no module page may be opened', []],
        ['permissions not loaded yet', null]
    ])('does not request metrics when %s and shows a neutral notice', async (_label, aOpenRoutes) => {
        const oViewModel = new MockJSONModel({});
        const controller = makeController(oViewModel, aOpenRoutes);

        await controller._loadMetrics();

        expect(mockODataClient.get).not.toHaveBeenCalled();
        controller.METRIC_KEYS.forEach((key) => expect(oViewModel.getProperty('/' + key)).toBeNull());
        expect(oViewModel.getProperty('/metricsError')).toMatch(/role does not allow access/i);
        expect(oViewModel.getProperty('/metricsMessageType')).toBe('Information');
    });

    test('a user who may open only a maintenance page still gets the dashboard call (no purchase-order route needed)', async () => {
        const oViewModel = new MockJSONModel({});
        const controller = makeController(oViewModel, ['maintenanceOrders']);
        mockODataClient.get.mockResolvedValue(JSON.stringify(fullPayload()));

        await controller._loadMetrics();

        expect(mockODataClient.get).toHaveBeenCalledWith('/odata/v4/dashboard/getDashboardMetrics()');
    });

    test('a 403 from the dashboard service shows the neutral no-permission notice, not an error', async () => {
        const oViewModel = new MockJSONModel({});
        const controller = makeController(oViewModel);
        const err = Object.assign(new Error('Forbidden'), { status: 403 });
        mockODataClient.get.mockRejectedValue(err);

        await controller._loadMetrics();

        controller.METRIC_KEYS.forEach((key) => expect(oViewModel.getProperty('/' + key)).toBeNull());
        expect(oViewModel.getProperty('/metricsError')).toMatch(/role does not allow access/i);
        expect(oViewModel.getProperty('/metricsMessageType')).toBe('Information');
    });

    test('figures listed in notPermitted stay unavailable even if a value is present; the rest load', async () => {
        const oViewModel = new MockJSONModel({});
        const controller = makeController(oViewModel);
        mockODataClient.get.mockResolvedValue(JSON.stringify({ ...fullPayload({ salesInquiryCount: 7 }), notPermitted: ['salesInquiryCount'] }));

        await controller._loadMetrics();

        expect(oViewModel.getProperty('/salesInquiryCount')).toBeNull();
        expect(typeof oViewModel.getProperty('/totalCount')).toBe('number');
        expect(oViewModel.getProperty('/metricsError')).toBe('');
    });

    test('when every figure is notPermitted, shows the no-permission notice', async () => {
        const oViewModel = new MockJSONModel({});
        const controller = makeController(oViewModel);
        const notPermitted = [...controller.METRIC_KEYS];
        mockODataClient.get.mockResolvedValue(JSON.stringify({ notPermitted }));

        await controller._loadMetrics();

        expect(oViewModel.getProperty('/metricsError')).toMatch(/role does not allow access/i);
        expect(oViewModel.getProperty('/metricsMessageType')).toBe('Information');
    });

    test('a count SAP refused for the user is unavailable and flagged with a warning', async () => {
        const oViewModel = new MockJSONModel({});
        const controller = makeController(oViewModel);
        mockODataClient.get.mockResolvedValue(JSON.stringify({ ...fullPayload({ customerInvoiceCount: null }), status: { customerInvoiceCount: 'sap_forbidden' } }));

        await controller._loadMetrics();

        expect(oViewModel.getProperty('/customerInvoiceCount')).toBeNull();
        expect(oViewModel.getProperty('/metricsMessageType')).toBe('Warning');
        expect(oViewModel.getProperty('/metricsError')).toMatch(/refused some figures/i);
    });

    test('a refresh clears previous figures back to "loading" before the new call resolves', async () => {
        const oViewModel = new MockJSONModel({ totalCount: 5 });
        const controller = makeController(oViewModel);
        let seenDuringCall;
        mockODataClient.get.mockImplementation(() => {
            seenDuringCall = oViewModel.getProperty('/totalCount');
            return Promise.resolve(fullPayload());
        });

        await controller._loadMetrics();

        expect(seenDuringCall).toBeUndefined();
    });

    test('formatters: Loading while undefined, Failed when unavailable, the count otherwise', () => {
        const controller = new DashboardControllerClass();
        expect(controller.formatTileState(undefined)).toBe('Loading');
        expect(controller.formatTileState(null)).toBe('Failed');
        expect(controller.formatTileState(0)).toBe('Loaded');
        expect(controller.formatMetricValue(undefined)).toBe('');
        expect(controller.formatMetricValue(null)).toBe('');
        expect(controller.formatMetricValue(0)).toBe('0');
        expect(controller.formatMetricValue(2729)).toBe('2729');
    });
});
