'use strict';

describe('InstalledEquipment controller unit tests', () => {
    let ControllerClass;
    let PmListState;
    let mockODataClient;
    let mockMessageToast;
    let mockFragment;
    let mockPmValueHelp;

    class MockJSONModel {
        constructor(data) { this.data = Object.assign({}, data); }
        setProperty(p, v) {
            const parts = p.replace(/^\//, '').split('/');
            let cur = this.data;
            for (let i = 0; i < parts.length - 1; i += 1) {
                if (!cur[parts[i]] || typeof cur[parts[i]] !== 'object') { cur[parts[i]] = {}; }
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
        global.sap = { ui: { define: (_d, f) => { PmListState = f(); } } };
        require('../../../app/fiori-app/webapp/modules/pm/PmListState.js');

        mockODataClient = { get: jest.fn() };
        mockMessageToast = { show: jest.fn() };
        mockFragment = { load: jest.fn(() => Promise.resolve({ open: jest.fn(), close: jest.fn(), destroy: jest.fn() })) };
        mockPmValueHelp = { openTableSelectDialog: jest.fn() };
        const MockBase = { extend: (_n, proto) => function C() { Object.assign(this, proto); } };

        global.sap = {
            ui: {
                define: (_d, f) => {
                    ControllerClass = f(MockBase, MockJSONModel, mockMessageToast, mockFragment, mockPmValueHelp, PmListState, mockODataClient);
                }
            }
        };
        require('../../../app/fiori-app/webapp/modules/pm/maintenance-notification/controller/InstalledEquipment.controller.js');
    });

    function createController(searchValue = '') {
        let currentSearch = searchValue;
        const models = {};
        const attached = {};
        const router = {
            getRoute: (name) => ({ attachPatternMatched: (fn, ctx) => { attached[name] = fn.bind(ctx); } }),
            navTo: jest.fn()
        };
        const controller = new ControllerClass();
        controller.getOwnerComponent = () => ({ getRouter: () => router });
        controller.getView = () => ({
            getId: () => 'installedEquipView',
            setModel: (m, name) => { models[name] = m; },
            getModel: (name) => models[name],
            addDependent: jest.fn()
        });
        controller.byId = (id) => (id === 'pmInstalledEquipSearch'
            ? { getValue: () => currentSearch, setValue: (v) => { currentSearch = v; } }
            : null);
        controller.onInit();
        return { controller, model: models.pmInstalledEquipView, attached, router, getSearch: () => currentSearch };
    }

    beforeEach(() => {
        jest.clearAllMocks();
        PmListState.clearState('installedEquipment');
    });

    test('loads equipment, appends on Load More, and persists search/filter state', async () => {
        const first = createController('pump');
        first.model.setProperty('/filters/plant', '1110');
        mockODataClient.get.mockResolvedValueOnce({ totalCount: 2, items: [{ equipment: 'EQ1' }] });
        await first.controller._loadData({ skip: 0, append: false });

        expect(first.model.getProperty('/items')).toEqual([{ equipment: 'EQ1' }]);
        expect(first.model.getProperty('/canLoadMore')).toBe(true);
        expect(first.model.getProperty('/activeDialogFilterCount')).toBe(1);

        mockODataClient.get.mockResolvedValueOnce({ totalCount: 2, items: [{ equipment: 'EQ2' }] });
        await first.controller._loadData({ skip: 1, append: true });
        expect(first.model.getProperty('/items')).toHaveLength(2);
        expect(first.model.getProperty('/canLoadMore')).toBe(false);

        const second = createController('');
        second.controller._restoreState();
        expect(second.getSearch()).toBe('pump');
        expect(second.model.getProperty('/filters/plant')).toBe('1110');
    });

    test('sets errorMessage and clears items on failure', async () => {
        const { controller, model } = createController();
        mockODataClient.get.mockRejectedValueOnce(new Error('Backend down'));

        await controller._loadData({ skip: 0, append: false });

        expect(model.getProperty('/items')).toEqual([]);
        expect(model.getProperty('/errorMessage')).toBe('Backend down');
        expect(model.getProperty('/busy')).toBe(false);
        expect(mockMessageToast.show).toHaveBeenCalledWith('Backend down');
    });

    test('onApplyFilterDialog updates plant filter and reloads', () => {
        const { controller, model } = createController();
        mockODataClient.get.mockResolvedValue({ totalCount: 0, items: [] });
        model.setProperty('/draftFilters', { plant: '1120' });

        controller.onApplyFilterDialog();

        expect(model.getProperty('/filters/plant')).toBe('1120');
        expect(model.getProperty('/activeDialogFilterCount')).toBe(1);
    });
});
