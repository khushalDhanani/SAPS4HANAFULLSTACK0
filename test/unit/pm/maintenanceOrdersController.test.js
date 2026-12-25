'use strict';

describe('MaintenanceOrders controller unit tests', () => {
    let ControllerClass;
    let PmListState;
    let mockODataClient;
    let mockMessageToast;
    let mockRouter;
    let mockDateFormat;
    let mockFragment;

    class MockJSONModel {
        constructor(data) {
            this.data = Object.assign({}, data);
        }
        setProperty(p, v) {
            const parts = p.replace(/^\//, '').split('/');
            let cur = this.data;
            for (let i = 0; i < parts.length - 1; i += 1) {
                if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') {
                    cur[parts[i]] = {};
                }
                cur = cur[parts[i]];
            }
            cur[parts[parts.length - 1]] = v;
        }
        getProperty(p) {
            const parts = p.replace(/^\//, '').split('/');
            let cur = this.data;
            for (let i = 0; i < parts.length; i += 1) {
                if (cur === undefined || cur === null) { return undefined; }
                cur = cur[parts[i]];
            }
            return cur;
        }
    }

    beforeAll(() => {
        global.sap = {
            ui: {
                define: (_deps, factory) => {
                    PmListState = factory();
                }
            }
        };
        require('../../../app/fiori-app/webapp/modules/pm/PmListState.js');

        mockODataClient = { get: jest.fn() };
        mockMessageToast = { show: jest.fn() };
        mockFragment = { load: jest.fn() };
        mockDateFormat = {
            getDateInstance: jest.fn(() => ({
                format: (d) => {
                    const dd = String(d.getUTCDate()).padStart(2, '0');
                    const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
                    return `${dd}-${mm}-${d.getUTCFullYear()}`;
                }
            }))
        };
        const MockBaseController = {
            extend: (_name, proto) => {
                function Controller() { Object.assign(this, proto); }
                return Controller;
            }
        };
        const mockPmValueHelp = { openTableSelectDialog: jest.fn() };
        global.sap = {
            ui: {
                define: (_deps, factory) => {
                    ControllerClass = factory(
                        MockBaseController,
                        MockJSONModel,
                        mockODataClient,
                        mockMessageToast,
                        mockDateFormat,
                        mockFragment,
                        mockPmValueHelp,
                        PmListState
                    );
                }
            }
        };
        require('../../../app/fiori-app/webapp/modules/pm/maintenance-order/controller/MaintenanceOrders.controller.js');
    });

    function createController(searchValue = '') {
        let currentSearch = searchValue;
        const models = {};
        const attached = {};
        mockRouter = {
            getRoute: (name) => ({ attachPatternMatched: (fn, ctx) => { attached[name] = fn.bind(ctx); } }),
            navTo: jest.fn()
        };
        const controller = new ControllerClass();
        controller.getOwnerComponent = () => ({ getRouter: () => mockRouter });
        controller.getView = () => ({
            getId: () => 'maintOrdersView',
            setModel: (m, name) => { models[name] = m; },
            getModel: (name) => models[name],
            addDependent: jest.fn()
        });
        controller.byId = (id) => (id === 'pmMaintOrdersSearch'
            ? { getValue: () => currentSearch, setValue: (v) => { currentSearch = v; } }
            : null);
        controller.getText = (_k, _a, fallback) => fallback || _k;
        controller.onInit();
        return { controller, model: models.pmMaintOrdersView, attached, getSearch: () => currentSearch };
    }

    beforeEach(() => {
        jest.clearAllMocks();
        PmListState.clearState('maintenanceOrders');
    });

    test('onInit initializes view model and attaches maintenanceOrders route', () => {
        const { model, attached } = createController();
        expect(model.getProperty('/items')).toEqual([]);
        expect(model.getProperty('/totalCount')).toBeNull();
        expect(model.getProperty('/canLoadMore')).toBe(false);
        expect(model.getProperty('/activeDialogFilterCount')).toBe(0);
        expect(model.getProperty('/hasActiveFilters')).toBe(false);
        expect(typeof attached.maintenanceOrders).toBe('function');
    });

    test('_onRouteMatched loads initial page and KPI metrics cleanly without overwriting totalCount', async () => {
        const { controller, model } = createController('pump');
        mockODataClient.get
            .mockResolvedValueOnce({ totalCount: 12, items: [{ maintenanceOrder: '4000001' }] })
            .mockResolvedValueOnce({ totalCount: 54391 });

        await Promise.all([controller._loadData({ skip: 0 }), controller._loadMetrics()]);

        expect(mockODataClient.get).toHaveBeenNthCalledWith(1, "/odata/v4/maintenance-order/list(top=25,skip=0,searchQuery='pump')");
        expect(mockODataClient.get).toHaveBeenNthCalledWith(2, '/odata/v4/maintenance-order/getMetrics()');
        expect(model.getProperty('/items')).toEqual([{ maintenanceOrder: '4000001' }]);
        expect(model.getProperty('/filteredCount')).toBe(12);
        expect(model.getProperty('/totalCount')).toBe(54391);
        expect(model.getProperty('/canLoadMore')).toBe(true);
    });

    test('escapes single quotes in searchQuery before OData URL encoding', async () => {
        const { controller } = createController("O'Brien");
        mockODataClient.get.mockResolvedValue({ totalCount: 0, items: [] });

        await controller._loadData({});

        expect(mockODataClient.get).toHaveBeenCalledWith("/odata/v4/maintenance-order/list(top=25,skip=0,searchQuery='O''Brien')");
    });

    test('persists and restores search and filters when navigating back', async () => {
        const first = createController('motor');
        mockODataClient.get.mockResolvedValue({ totalCount: 1, items: [{ maintenanceOrder: '4000010' }] });
        first.model.setProperty('/filters/status', 'REL');
        first.model.setProperty('/filters/plant', '1120');
        await first.controller._loadData({ skip: 0 });

        const second = createController('');
        second.controller._restoreState();
        expect(second.getSearch()).toBe('motor');
        expect(second.model.getProperty('/filters/status')).toBe('REL');
        expect(second.model.getProperty('/filters/plant')).toBe('1120');
        expect(second.model.getProperty('/activeDialogFilterCount')).toBe(1);
        expect(second.model.getProperty('/hasActiveFilters')).toBe(true);
    });

    test('onQuickStatusPress applies status chip filter and reloads', async () => {
        const { controller, model } = createController();
        mockODataClient.get.mockResolvedValue({ totalCount: 2, items: [] });

        await controller.onQuickStatusPress({ getSource: () => ({ data: () => 'TECO' }) });

        expect(model.getProperty('/filters/status')).toBe('TECO');
        expect(mockODataClient.get).toHaveBeenCalledWith("/odata/v4/maintenance-order/list(top=25,skip=0,status='TECO')");
    });

    test('onApplyFilterDialog updates secondary filters and active count', async () => {
        const { controller, model } = createController();
        mockODataClient.get.mockResolvedValue({ totalCount: 0, items: [] });
        model.setProperty('/draftFilters', { plant: '1120', orderType: 'zbdn', mainWorkCenter: 'mech', priority: '1' });

        controller.onApplyFilterDialog();

        expect(model.getProperty('/filters/plant')).toBe('1120');
        expect(model.getProperty('/filters/orderType')).toBe('ZBDN');
        expect(model.getProperty('/filters/mainWorkCenter')).toBe('MECH');
        expect(model.getProperty('/filters/priority')).toBe('1');
        expect(model.getProperty('/activeDialogFilterCount')).toBe(4);
    });

    test('onLoadMore appends next page using current items.length as skip', async () => {
        const { controller, model } = createController();
        model.setProperty('/items', [{ maintenanceOrder: '1' }, { maintenanceOrder: '2' }]);
        mockODataClient.get.mockResolvedValue({ totalCount: 3, items: [{ maintenanceOrder: '3' }] });

        await controller._loadData({ skip: 2, append: true });

        expect(mockODataClient.get).toHaveBeenCalledWith('/odata/v4/maintenance-order/list(top=25,skip=2)');
        expect(model.getProperty('/items')).toHaveLength(3);
        expect(model.getProperty('/canLoadMore')).toBe(false);
    });

    test('discards stale responses when a newer request is dispatched', async () => {
        const { controller, model } = createController();
        let resolveFirst;
        mockODataClient.get
            .mockImplementationOnce(() => new Promise((r) => { resolveFirst = r; }))
            .mockResolvedValueOnce({ totalCount: 1, items: [{ maintenanceOrder: 'NEW' }] });

        const p1 = controller._loadData({});
        const p2 = controller._loadData({});
        await p2;
        resolveFirst({ totalCount: 99, items: [{ maintenanceOrder: 'STALE' }] });
        await p1;

        expect(model.getProperty('/items')).toEqual([{ maintenanceOrder: 'NEW' }]);
        expect(model.getProperty('/filteredCount')).toBe(1);
    });

    test('handles error cleanly by setting errorMessage and clearing items', async () => {
        const { controller, model } = createController();
        model.setProperty('/items', [{ maintenanceOrder: '1' }]);
        mockODataClient.get.mockRejectedValue(new Error('Gateway unavailable'));

        await controller._loadData({});

        expect(model.getProperty('/items')).toEqual([]);
        expect(model.getProperty('/errorMessage')).toBe('Gateway unavailable');
        expect(model.getProperty('/busy')).toBe(false);
        expect(mockMessageToast.show).toHaveBeenCalledWith('Gateway unavailable');
    });

    test('formatCount and formatTimestampDate handle valid and empty inputs', () => {
        const { controller } = createController();
        expect(controller.formatCount(null)).toBe('');
        expect(controller.formatCount(undefined)).toBe('');
        expect(controller.formatCount(54391)).toBe(Number(54391).toLocaleString());
        expect(controller.formatTimestampDate('')).toBe('');
        expect(controller.formatTimestampDate('2026-11-26T22:07:55.000Z')).toBe('26-11-2026');
    });

    test.each([['REL LKD', 'Error'], ['TECO DLFL', 'Error'], ['TECO', 'Success'], ['REL', 'Information'], ['CRTD', 'Warning'], ['', 'None']])(
        'status %s is shown as %s', (status, state) => {
            expect(createController().controller.formatOrderStatusState(status)).toBe(state);
        });
});
