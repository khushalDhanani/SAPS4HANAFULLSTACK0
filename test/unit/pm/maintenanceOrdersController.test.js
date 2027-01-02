'use strict';

describe('MaintenanceOrders controller unit tests', () => {
    let ControllerClass;
    let PmListState;
    let mockODataClient;
    let mockMessageToast;
    let mockRouter;
    let mockDateFormat;
    let mockFragment;
    let mockAnnounce;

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
        mockAnnounce = jest.fn();
        const mockInvisibleMessage = { getInstance: () => ({ announce: mockAnnounce }) };
        const mockCoreLibrary = { InvisibleMessageMode: { Polite: 'Polite', Assertive: 'Assertive' } };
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
                        PmListState,
                        {},
                        mockInvisibleMessage,
                        mockCoreLibrary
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
        model.setProperty('/draftFilters', {
            plant: '1120',
            orderType: 'zbdn',
            mainWorkCenter: 'mech',
            createdBy: 'jdoe',
            createdByName: 'Jane Doe',
            dateFrom: '2026-12-01',
            dateTo: '2026-12-31',
            priority: '1'
        });

        controller.onApplyFilterDialog();

        expect(model.getProperty('/filters/plant')).toBe('1120');
        expect(model.getProperty('/filters/orderType')).toBe('ZBDN');
        expect(model.getProperty('/filters/mainWorkCenter')).toBe('MECH');
        expect(model.getProperty('/filters/createdBy')).toBe('JDOE');
        expect(model.getProperty('/filters/createdByName')).toBe('Jane Doe');
        expect(model.getProperty('/filters/dateFrom')).toBe('2026-12-01');
        expect(model.getProperty('/filters/dateTo')).toBe('2026-12-31');
        expect(model.getProperty('/filters/priority')).toBe('1');
        expect(model.getProperty('/activeDialogFilterCount')).toBe(7);
        expect(mockODataClient.get).toHaveBeenCalledWith(
            "/odata/v4/maintenance-order/list(top=25,skip=0,plant='1120',mainWorkCenter='MECH',orderType='ZBDN',createdBy='JDOE',dateFrom='2026-12-01',dateTo='2026-12-31',priority='1')"
        );
    });

    test('onApplyFilterDialog blocks inverted dateFrom > dateTo with a toast', () => {
        const { controller, model } = createController();
        model.setProperty('/draftFilters', { dateFrom: '2026-12-31', dateTo: '2026-12-01' });

        controller.onApplyFilterDialog();

        expect(mockMessageToast.show).toHaveBeenCalledWith('Date From cannot be after Date To.');
        expect(mockODataClient.get).not.toHaveBeenCalled();
        expect(model.getProperty('/filters/dateFrom')).toBe('');
    });

    test('onChangeFilterCreatedBy, onSelectFilterCreatedBy and _creatorOptions manage display name and plan sentinel', async () => {
        const { controller, model } = createController();
        const opts = controller._creatorOptions('', [{ code: 'JDOE', name: 'Jane Doe' }]);
        expect(opts).toEqual([
            { code: '__PLAN__', name: 'Automatic (maintenance plan)' },
            { code: 'JDOE', name: 'Jane Doe' }
        ]);
        expect(controller._creatorOptions('jdoe', [{ code: 'JDOE', name: 'Jane Doe' }])).toEqual([
            { code: 'JDOE', name: 'Jane Doe' }
        ]);

        controller.onSelectFilterCreatedBy({ getParameter: () => ({ getKey: () => 'JDOE', getAdditionalText: () => 'Jane Doe' }) });
        expect(model.getProperty('/draftFilters/createdBy')).toBe('JDOE');
        expect(model.getProperty('/draftFilters/createdByName')).toBe('Jane Doe');

        controller.onChangeFilterCreatedBy({ getParameter: () => 'OTHER' });
        expect(model.getProperty('/draftFilters/createdByName')).toBe('');

        controller.onChangeFilterCreatedBy({ getParameter: () => '__plan__' });
        expect(model.getProperty('/draftFilters/createdByName')).toBe('Automatic (maintenance plan)');

        controller.onChangeFilterCreatedBy({ getParameter: () => '' });
        expect(model.getProperty('/draftFilters/createdByName')).toBe('');
    });

    test('onValueHelpFilterCreatedBy opens TableSelectDialog and falls back to plan option on error', async () => {
        const { controller, model } = createController();
        const openSpy = jest.spyOn(controller, '_openSelectDialog').mockImplementation(() => {});
        mockODataClient.get.mockRejectedValueOnce(new Error('No auth for user list'));

        controller.onValueHelpFilterCreatedBy();
        await new Promise((r) => setImmediate(r));

        expect(mockMessageToast.show).toHaveBeenCalledWith('No auth for user list');
        expect(openSpy).toHaveBeenCalledWith(
            'Filter by Created By',
            [{ code: '__PLAN__', name: 'Automatic (maintenance plan)' }],
            expect.any(Function),
            expect.any(Function)
        );
        // Selecting a row sets both createdBy and createdByName
        openSpy.mock.calls[0][2]({ code: 'JDOE', name: 'Jane Doe' });
        expect(model.getProperty('/draftFilters/createdBy')).toBe('JDOE');
        expect(model.getProperty('/draftFilters/createdByName')).toBe('Jane Doe');

        // Reset via onResetFilterDialog
        controller.onResetFilterDialog();
        expect(model.getProperty('/draftFilters/createdBy')).toBe('');
        expect(model.getProperty('/draftFilters/createdByName')).toBe('');
        openSpy.mockRestore();
    });

    test('persists and restores createdBy and createdByName across navigation', async () => {
        const first = createController();
        mockODataClient.get.mockResolvedValue({ totalCount: 0, items: [] });
        first.model.setProperty('/filters/createdBy', 'JDOE');
        first.model.setProperty('/filters/createdByName', 'Jane Doe');
        await first.controller._loadData({ skip: 0 });

        const second = createController();
        second.controller._restoreState();
        expect(second.model.getProperty('/filters/createdBy')).toBe('JDOE');
        expect(second.model.getProperty('/filters/createdByName')).toBe('Jane Doe');
        expect(second.model.getProperty('/activeDialogFilterCount')).toBe(1);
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
        expect(mockAnnounce).toHaveBeenCalledWith('Gateway unavailable', 'Assertive');
    });

    test('onClearFilters resets filters and returns focus to Filters button', async () => {
        const { controller, model } = createController('pump');
        const focus = jest.fn();
        const origById = controller.byId;
        controller.byId = (id) => (id === 'pmMaintOrdersFilterBtn' ? { focus } : origById(id));
        mockODataClient.get.mockResolvedValue({ totalCount: 5, items: [] });
        model.setProperty('/filters/createdBy', 'JDOE');
        model.setProperty('/filters/dateFrom', '2026-12-01');

        controller.onClearFilters();
        await new Promise((r) => setImmediate(r));

        expect(model.getProperty('/filters/createdBy')).toBe('');
        expect(model.getProperty('/filters/dateFrom')).toBe('');
        expect(focus).toHaveBeenCalledTimes(1);
        expect(mockAnnounce).toHaveBeenCalledWith('Maintenance Orders: 5', 'Polite');
    });

    test('formatCount handles valid and empty inputs', () => {
        const { controller } = createController();
        expect(controller.formatCount(null)).toBe('');
        expect(controller.formatCount(undefined)).toBe('');
        expect(controller.formatCount(54391)).toBe(Number(54391).toLocaleString());
    });

    test.each([['REL LKD', 'Error'], ['TECO DLFL', 'Error'], ['TECO', 'Success'], ['REL', 'Information'], ['CRTD', 'Warning'], ['CRTD MANC PREL', 'Warning'], ['', 'None']])(
        'status %s is shown as %s', (status, state) => {
            expect(createController().controller.formatOrderStatusState(status)).toBe(state);
        });
});
