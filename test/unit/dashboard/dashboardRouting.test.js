'use strict';

/**
 * Unit Tests for Dashboard Controller Routing, Load Timing, and Sidebar Sections
 * (Dashboard.controller.js)
 */

const {
    initDashboardController,
    makeController,
    makeAuthModel,
    setupController,
    MockJSONModel,
    mockRouter,
    mockAuthService,
    mockODataClient
} = require('./dashboardControllerHelper');

describe('Unit: Dashboard Controller load vs. sign-in timing & sections', () => {
    let DashboardControllerClass;

    beforeAll(() => {
        DashboardControllerClass = initDashboardController();
    });

    beforeEach(() => {
        jest.clearAllMocks();
    });

    test('onInit attaches _onDashboardMatched to both routes that show the dashboard ("dashboard" and the empty-hash "default")', () => {
        const attached = {};
        const router = {
            getRoute: (name) => ({ attachPatternMatched: (handler) => { attached[name] = handler; } }),
            attachRouteMatched: jest.fn()
        };
        const controller = new DashboardControllerClass();
        controller.getView = () => ({ setModel: jest.fn() });
        controller.getOwnerComponent = () => ({ getRouter: () => router, getModel: () => null });

        controller.onInit();

        expect(attached).toEqual({ dashboard: controller._onDashboardMatched, default: controller._onDashboardMatched });
    });

    test('already signed in: loads immediately', () => {
        const controller = setupController(makeAuthModel(true));
        controller._onDashboardMatched();
        expect(controller._loadMetrics).toHaveBeenCalledTimes(1);
    });

    test('route matched before the session check finished: loads once it authenticates, exactly once', () => {
        const oAuth = makeAuthModel(false);
        const controller = setupController(oAuth);
        controller._onDashboardMatched();
        controller._onDashboardMatched();
        expect(controller._loadMetrics).not.toHaveBeenCalled();
        expect(oAuth.bindProperty).toHaveBeenCalledTimes(1);

        oAuth.set(true);
        oAuth.set(true);
        expect(controller._loadMetrics).toHaveBeenCalledTimes(1);
    });

    describe('sidebar sections', () => {
        const matched = (section) => ({ getParameter: () => ({ section }) });
        const routeMatched = (name) => ({ getParameter: () => name });

        test('the route selects the section, and an unknown section shows the overview', () => {
            const controller = setupController(makeAuthModel(true));
            const oViewModel = controller.getView().getModel('dashboardView');

            controller._onDashboardMatched(matched('sd'));
            expect(oViewModel.getProperty('/selectedTab')).toBe('sd');
            controller._onDashboardMatched(matched('pm'));
            expect(oViewModel.getProperty('/selectedTab')).toBe('pm');
            controller._onDashboardMatched(matched('bogus'));
            expect(oViewModel.getProperty('/selectedTab')).toBe('overview');
            controller._onDashboardMatched(matched(undefined));
            expect(oViewModel.getProperty('/selectedTab')).toBe('overview');
        });

        test('a section change keeps the focus in the page; the same section or a focus in the menu is left alone', () => {
            const controller = setupController(makeAuthModel(true));
            const oDom = { contains: jest.fn(() => true), setAttribute: jest.fn(), focus: jest.fn() };
            controller.byId = (id) => (id === 'dashboardSections' ? { getDomRef: () => oDom } : null);
            global.document = { activeElement: {} };
            try {
                controller._onDashboardMatched(matched('sd'));
                expect(oDom.setAttribute).toHaveBeenCalledWith('tabindex', '-1');
                expect(oDom.focus).toHaveBeenCalledTimes(1);
                controller._onDashboardMatched(matched('sd'));
                oDom.contains.mockReturnValue(false);
                controller._onDashboardMatched(matched('pm'));
                expect(oDom.focus).toHaveBeenCalledTimes(1);
            } finally {
                delete global.document;
            }
        });

        test('the Administrator section opens only for the Admin role', () => {
            const controller = setupController(makeAuthModel(true));
            const oViewModel = controller.getView().getModel('dashboardView');

            mockAuthService.hasAnyRole.mockReturnValueOnce(false);
            controller._watchLockMonitor = jest.fn(); // polls the server; has its own tests
            controller._onDashboardMatched(matched('user-master'));
            expect(oViewModel.getProperty('/selectedTab')).toBe('overview');
            expect(mockAuthService.hasAnyRole).toHaveBeenLastCalledWith(['Admin']);

            mockAuthService.hasAnyRole.mockReturnValueOnce(true);
            controller._onDashboardMatched(matched('user-master'));
            expect(oViewModel.getProperty('/selectedTab')).toBe('user-master');
        });

        test('navigating directly to the Administrator section does not load overview metrics (performance optimization)', () => {
            const controller = setupController(makeAuthModel(true));
            mockAuthService.hasAnyRole.mockReturnValueOnce(true);
            controller._watchLockMonitor = jest.fn();
            controller._loadAdminUsers = jest.fn();

            controller._onDashboardMatched(matched('user-master'));

            expect(controller._loadMetrics).not.toHaveBeenCalled();
            expect(controller._loadAdminUsers).toHaveBeenCalledTimes(1);
        });

        test('switching section does not reload the figures; returning from another screen does', () => {
            const controller = setupController(makeAuthModel(true));

            controller._onDashboardMatched(matched(undefined));
            controller._onAnyRouteMatched(routeMatched('dashboard'));
            controller._onDashboardMatched(matched('mm'));
            controller._onDashboardMatched(matched('ewm'));
            expect(controller._loadMetrics).toHaveBeenCalledTimes(1);

            controller._onAnyRouteMatched(routeMatched('purchaseOrders'));
            controller._onDashboardMatched(matched('ewm'));
            expect(controller._loadMetrics).toHaveBeenCalledTimes(2);
        });

        test('a section switch before the session check finished still loads once it authenticates', () => {
            const oAuth = makeAuthModel(false);
            const controller = setupController(oAuth);

            controller._onDashboardMatched(matched('mm'));
            controller._onDashboardMatched(matched('sd'));
            expect(controller._loadMetrics).not.toHaveBeenCalled();

            oAuth.set(true);
            expect(controller._loadMetrics).toHaveBeenCalledTimes(1);
        });

        test('Overview tiles open their section through the route', () => {
            const controller = setupController(makeAuthModel(true));
            controller.onSelectTabSD();
            expect(mockRouter.navTo).toHaveBeenLastCalledWith('dashboard', { section: 'sd' });
            controller.onSelectTabEWM();
            expect(mockRouter.navTo).toHaveBeenLastCalledWith('dashboard', { section: 'ewm' });
        });
    });

    test('never authenticated (redirect to login): nothing is requested', () => {
        const oAuth = makeAuthModel(false);
        const controller = setupController(oAuth);
        controller._onDashboardMatched();
        oAuth.set(false);
        expect(controller._loadMetrics).not.toHaveBeenCalled();
    });

    test('a failed metrics call ends in the error state, not in "Loading"', async () => {
        const oViewModel = new MockJSONModel({});
        const controller = makeController(oViewModel);
        mockODataClient.get.mockRejectedValueOnce(new Error('HTTP 502'));
        await controller._loadMetrics();
        controller.METRIC_KEYS.forEach((key) => expect(controller.formatTileState(oViewModel.getProperty('/' + key))).toBe('Failed'));
        expect(oViewModel.getProperty('/metricsError')).toContain('HTTP 502');
    });
});
