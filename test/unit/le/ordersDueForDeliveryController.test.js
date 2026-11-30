/**
 * Unit Tests for OrdersDueForDelivery Controller - Table Management, Tabs & Plant Scoping
 * (OrdersDueForDelivery.controller.js)
 */

const { setupOrdersDueEnvironment, flush } = require('./ordersDueTestHelper');

describe('OrdersDueForDelivery Controller - Table Management & Plant Scoping', () => {
    let env;
    let controller;
    let mockView;
    let mockRouter;
    let mockRoute;
    let mockTable;
    let mockBinding;
    let MockOutboundDeliveryService;
    let MockFilterType;

    const selectTab = (key) => controller.onTabSelect({ getParameter: (p) => (p === 'key' ? key : null) });
    const PLANT_1120 = { config: 'Plant', operator: 'EQ', value: '1120' };

    beforeAll(() => {
        env = setupOrdersDueEnvironment();
        MockOutboundDeliveryService = env.MockOutboundDeliveryService;
        MockFilterType = env.MockFilterType;
    });

    afterAll(() => {
        env.restore();
    });

    beforeEach(() => {
        jest.clearAllMocks();
        const ctx = env.createTestContext();
        controller = ctx.controller;
        mockView = ctx.mockView;
        mockRouter = ctx.mockRouter;
        mockRoute = ctx.mockRoute;
        mockTable = ctx.mockTable;
        mockBinding = ctx.mockBinding;
    });

    test('onInit attaches _onRouteMatched to the ordersDueForDelivery route', () => {
        controller.onInit();
        expect(mockRouter.getRoute).toHaveBeenCalledWith('ordersDueForDelivery');
        expect(mockRoute.attachPatternMatched).toHaveBeenCalledWith(controller._onRouteMatched, controller);
    });

    test('onInit starts on the ready tab with every KPI at \'-\' and no plant', () => {
        controller.onInit();
        expect(mockView.getModel('ordersDueView').getData()).toMatchObject({
            totalCount: '-', readyCount: '-', inApprovalCount: '-', shippingPointCount: '-',
            distinctOrdersCount: '-', readyOrdersCount: '-', inApprovalOrdersCount: '-',
            displayCount: '-', selectedTab: 'ready', plant: ''
        });
    });

    test('_loadServerMetrics takes KPI counts from getOrdersDueMetrics (full set, not the loaded page)', async () => {
        MockOutboundDeliveryService.getOrdersDueMetrics.mockResolvedValueOnce({
            scheduleLineCount: 57, readyToDeliverCount: 42, inApprovalCount: 12,
            shippingPointCount: 3, distinctOrdersCount: 38, readyOrdersCount: 29, inApprovalOrdersCount: 8
        });
        controller.onInit();
        await Promise.resolve();
        await Promise.resolve();

        const viewModel = mockView.getModel('ordersDueView');
        expect(MockOutboundDeliveryService.getOrdersDueMetrics).toHaveBeenCalled();
        expect(viewModel.getProperty('/totalCount')).toBe(57);
        expect(viewModel.getProperty('/readyCount')).toBe(42);
        expect(viewModel.getProperty('/inApprovalCount')).toBe(12);
        expect(viewModel.getProperty('/shippingPointCount')).toBe(3);
        expect(viewModel.getProperty('/distinctOrdersCount')).toBe(38);
        expect(viewModel.getProperty('/readyOrdersCount')).toBe(29);
        expect(viewModel.getProperty('/inApprovalOrdersCount')).toBe(8);
        expect(viewModel.getProperty('/displayCount')).toBe(42);
    });

    test('a failed metrics reload replaces the loaded figures with \'-\' (never stale, never 0)', async () => {
        MockOutboundDeliveryService.getOrdersDueMetrics.mockResolvedValueOnce({
            scheduleLineCount: 57, readyToDeliverCount: 42, inApprovalCount: 12, shippingPointCount: 3,
            distinctOrdersCount: 38, readyOrdersCount: 29, inApprovalOrdersCount: 8
        });
        controller.onInit();
        await flush();
        const viewModel = mockView.getModel('ordersDueView');
        expect(viewModel.getProperty('/totalCount')).toBe(57);

        MockOutboundDeliveryService.getOrdersDueMetrics.mockRejectedValueOnce(new Error('502'));
        controller.onRefresh();
        await flush();

        expect(viewModel.getProperty('/totalCount')).toBe('-');
        expect(viewModel.getProperty('/readyCount')).toBe('-');
        expect(viewModel.getProperty('/inApprovalCount')).toBe('-');
        expect(viewModel.getProperty('/shippingPointCount')).toBe('-');
        expect(viewModel.getProperty('/distinctOrdersCount')).toBe('-');
        expect(viewModel.getProperty('/readyOrdersCount')).toBe('-');
        expect(viewModel.getProperty('/inApprovalOrdersCount')).toBe('-');
        expect(viewModel.getProperty('/displayCount')).toBe('-');
    });

    test('onTabSelect filters the ready tab on the plant and IsDeliverable', async () => {
        controller.onInit();
        await flush();
        mockBinding.filter.mockClear();
        selectTab('ready');
        expect(mockBinding.filter).toHaveBeenCalledTimes(1);
        expect(mockBinding.filter).toHaveBeenCalledWith(
            [PLANT_1120, { config: 'IsDeliverable', operator: 'EQ', value: true }],
            MockFilterType.Application
        );
    });

    test('onTabSelect filters the inApproval tab on the plant and SalesDocApprovalStatus A', async () => {
        controller.onInit();
        await flush();
        mockBinding.filter.mockClear();
        selectTab('inApproval');
        expect(mockBinding.filter).toHaveBeenCalledWith(
            [PLANT_1120, { config: 'SalesDocApprovalStatus', operator: 'EQ', value: 'A' }],
            MockFilterType.Application
        );
    });

    test('onTabSelect keeps only the plant filter for the all tab', async () => {
        controller.onInit();
        await flush();
        mockBinding.filter.mockClear();
        selectTab('all');
        expect(mockBinding.filter).toHaveBeenCalledWith([PLANT_1120], MockFilterType.Application);
    });

    test.each([['ready', 42], ['inApproval', 12], ['all', 57]])('onTabSelect shows the %s figure (%s) as displayCount', async (key, expected) => {
        MockOutboundDeliveryService.getOrdersDueMetrics.mockResolvedValueOnce({
            scheduleLineCount: 57, readyToDeliverCount: 42, inApprovalCount: 12, shippingPointCount: 3
        });
        controller.onInit();
        await flush();
        const viewModel = mockView.getModel('ordersDueView');
        viewModel.setProperty('/displayCount', 'stale');
        selectTab(key);
        expect(viewModel.getProperty('/selectedTab')).toBe(key);
        expect(viewModel.getProperty('/displayCount')).toBe(expected);
    });

    test('onSearch adds an OR group over SalesOrder, ShipToParty and ShippingPoint to the tab filter', async () => {
        controller.onInit();
        await flush();
        mockBinding.filter.mockClear();
        const mockSearchField = { getValue: () => ' 5000 ' };
        controller.byId = jest.fn((id) => (id === 'ordersDueTable' ? mockTable : (id === 'searchOrdersDue' ? mockSearchField : null)));

        controller.onSearch();

        expect(mockBinding.filter).toHaveBeenCalledWith(
            [
                PLANT_1120,
                { config: 'IsDeliverable', operator: 'EQ', value: true },
                {
                    config: {
                        filters: [
                            { config: 'SalesOrder', operator: 'Contains', value: '5000' },
                            { config: 'ShipToParty', operator: 'Contains', value: '5000' },
                            { config: 'ShippingPoint', operator: 'Contains', value: '5000' }
                        ],
                        and: false
                    }
                }
            ],
            MockFilterType.Application
        );
    });

    test('onRefresh refreshes table items binding and reloads server metrics', async () => {
        controller.onInit();
        await flush();
        MockOutboundDeliveryService.getOrdersDueMetrics.mockClear();
        controller.byId = jest.fn((id) => (id === 'ordersDueTable' ? mockTable : null));
        controller.onRefresh();
        expect(mockBinding.refresh).toHaveBeenCalled();
        expect(MockOutboundDeliveryService.getOrdersDueMetrics).toHaveBeenCalled();
    });

    describe('plant selector (the server fails closed without a plant)', () => {
        const plantFilter = () => {
            const aFilters = mockBinding.filter.mock.calls.length ? mockBinding.filter.mock.calls.slice(-1)[0][0] : [];
            return aFilters.find((f) => f.config === 'Plant');
        };

        test('pre-selects the user\'s plant, filters by it, then resumes the table and loads metrics for it', async () => {
            MockOutboundDeliveryService.getPlantContext.mockResolvedValueOnce({ plants: ['1120'], unrestricted: false });
            controller.onInit();
            await flush();
            const vm = mockView.getModel('ordersDueView');
            expect(vm.getProperty('/plant')).toBe('1120');
            expect(plantFilter()).toMatchObject({ operator: 'EQ', value: '1120' });
            expect(mockTable.setGrowingScrollToLoad).toHaveBeenCalledWith(true);
            expect(mockBinding.resume.mock.invocationCallOrder[0]).toBeLessThan(mockTable.setGrowingScrollToLoad.mock.invocationCallOrder[0]);
            expect(mockBinding.resume).toHaveBeenCalledTimes(1);
            expect(mockBinding.filter.mock.invocationCallOrder[0]).toBeLessThan(mockBinding.resume.mock.invocationCallOrder[0]);
            expect(MockOutboundDeliveryService.getOrdersDueMetrics).toHaveBeenCalledWith('1120');
            expect(vm.getProperty('/plantValueState')).toBe('None');
        });

        test('without a Plant attribute the plant is required and nothing is requested', async () => {
            MockOutboundDeliveryService.getPlantContext.mockResolvedValueOnce({ plants: [], unrestricted: true });
            controller.onInit();
            await flush();
            const vm = mockView.getModel('ordersDueView');
            expect(vm.getProperty('/plantValueState')).toBe('Error');
            expect(vm.getProperty('/plantValueStateText')).toMatch(/plant/i);
            expect(mockBinding.resume).not.toHaveBeenCalled();
            expect(mockTable.setGrowingScrollToLoad).not.toHaveBeenCalled();
            expect(MockOutboundDeliveryService.getOrdersDueMetrics).not.toHaveBeenCalled();
        });

        test('an entered plant is normalized, filtered on, and loads the worklist', async () => {
            MockOutboundDeliveryService.getPlantContext.mockResolvedValueOnce({ plants: [], unrestricted: true });
            controller.onInit();
            await flush();
            const vm = mockView.getModel('ordersDueView');
            vm.setProperty('/plant', ' 1110 ');
            controller.onPlantChange();
            expect(vm.getProperty('/plant')).toBe('1110');
            expect(plantFilter()).toMatchObject({ value: '1110' });
            expect(mockBinding.resume).toHaveBeenCalledTimes(1);
            expect(MockOutboundDeliveryService.getOrdersDueMetrics).toHaveBeenCalledWith('1110');
            expect(vm.getProperty('/plantValueState')).toBe('None');
        });

        test('clearing the plant again shows the required state and requests nothing new', async () => {
            controller.onInit();
            await flush();
            MockOutboundDeliveryService.getOrdersDueMetrics.mockClear();
            const vm = mockView.getModel('ordersDueView');
            vm.setProperty('/plant', '');
            controller.onPlantChange();
            expect(vm.getProperty('/plantValueState')).toBe('Error');
            expect(MockOutboundDeliveryService.getOrdersDueMetrics).not.toHaveBeenCalled();
        });

        test('a failed plant lookup leaves the table suspended and shows why', async () => {
            MockOutboundDeliveryService.getPlantContext.mockRejectedValueOnce(new Error('HTTP 403'));
            controller.onInit();
            await flush();
            const vm = mockView.getModel('ordersDueView');
            expect(vm.getProperty('/plantValueState')).toBe('Error');
            expect(vm.getProperty('/plantValueStateText')).toContain('HTTP 403');
            expect(mockBinding.resume).not.toHaveBeenCalled();
        });

        test('a plant outside a restricted user\'s scope is refused without a request and the loaded plant is kept', async () => {
            MockOutboundDeliveryService.getPlantContext.mockResolvedValueOnce({ plants: ['1120'], unrestricted: false });
            controller.onInit();
            await flush();
            mockBinding.filter.mockClear();
            MockOutboundDeliveryService.getOrdersDueMetrics.mockClear();
            const vm = mockView.getModel('ordersDueView');
            vm.setProperty('/plant', '1110');
            controller.onPlantChange();
            expect(vm.getProperty('/plant')).toBe('1120');
            expect(vm.getProperty('/plantValueState')).toBe('Error');
            expect(vm.getProperty('/plantValueStateText')).toContain('1110');
            expect(mockBinding.filter).not.toHaveBeenCalled();
            expect(MockOutboundDeliveryService.getOrdersDueMetrics).not.toHaveBeenCalled();
        });

        test('an unrestricted user may choose any plant (the server decides)', async () => {
            MockOutboundDeliveryService.getPlantContext.mockResolvedValueOnce({ plants: [], unrestricted: true });
            controller.onInit();
            await flush();
            const vm = mockView.getModel('ordersDueView');
            vm.setProperty('/plant', '1110');
            controller.onPlantChange();
            expect(vm.getProperty('/plant')).toBe('1110');
            expect(MockOutboundDeliveryService.getOrdersDueMetrics).toHaveBeenCalledWith('1110');
        });

        test('onRefresh without a plant asks for one instead of refreshing', async () => {
            MockOutboundDeliveryService.getPlantContext.mockResolvedValueOnce({ plants: [], unrestricted: true });
            controller.onInit();
            await flush();
            controller.onRefresh();
            expect(mockBinding.refresh).not.toHaveBeenCalled();
            expect(MockOutboundDeliveryService.getOrdersDueMetrics).not.toHaveBeenCalled();
        });
    });
});
