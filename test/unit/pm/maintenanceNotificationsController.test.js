'use strict';

describe('MaintenanceNotifications controller unit tests', () => {
    let ControllerClass;
    let PmListState;
    let mockODataClient;
    let mockAuthService;
    let mockMessageToast;
    let mockMessageBox;
    let mockFragment;
    let mockDateFormat;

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

        mockODataClient = { get: jest.fn(), post: jest.fn() };
        mockAuthService = { canCreateMaintenanceNotification: jest.fn(() => true), getModel: jest.fn(() => null) };
        mockMessageToast = { show: jest.fn() };
        mockMessageBox = { confirm: jest.fn(), error: jest.fn(), Action: { OK: 'OK' } };
        mockFragment = { load: jest.fn(() => Promise.resolve({ open: jest.fn(), close: jest.fn(), destroy: jest.fn() })) };
        mockDateFormat = { getDateInstance: jest.fn(() => ({ format: () => '25-12-2026' })) };

        const MockBaseController = {
            extend: (_name, proto) => {
                function Controller() { Object.assign(this, proto); }
                return Controller;
            }
        };
        global.sap = {
            ui: {
                define: (_deps, factory) => {
                    ControllerClass = factory(
                        MockBaseController,
                        MockJSONModel,
                        mockODataClient,
                        mockAuthService,
                        mockMessageToast,
                        mockMessageBox,
                        mockDateFormat,
                        mockFragment,
                        PmListState
                    );
                }
            }
        };
        require('../../../app/fiori-app/webapp/modules/pm/maintenance-notification/controller/MaintenanceNotifications.controller.js');
    });

    function createController(searchValue = '') {
        let currentSearch = searchValue;
        const models = {};
        const attached = {};
        const router = {
            getRoute: (name) => ({ attachPatternMatched: (fn, ctx) => { attached[name] = fn.bind(ctx); } }),
            navTo: jest.fn()
        };
        const comp = { getRouter: () => router, setModel: jest.fn() };
        const controller = new ControllerClass();
        controller.getOwnerComponent = () => comp;
        controller.getView = () => ({
            getId: () => 'maintNotifsView',
            setModel: (m, name) => { models[name] = m; },
            getModel: (name) => models[name],
            addDependent: jest.fn()
        });
        controller.byId = (id) => (id === 'pmMaintNotifsSearch'
            ? { getValue: () => currentSearch, setValue: (v) => { currentSearch = v; } }
            : null);
        controller.getText = (_k, _a, fallback) => fallback || _k;
        controller.onInit();
        return { controller, model: models.pmMaintNotifsView, attached, router, comp, getSearch: () => currentSearch };
    }

    beforeEach(() => {
        jest.clearAllMocks();
        PmListState.clearState('maintenanceNotifications');
    });

    test('onInit sets default model state and route listener', () => {
        const { model, attached } = createController();
        expect(model.getProperty('/items')).toEqual([]);
        expect(model.getProperty('/canCreate')).toBe(true);
        expect(model.getProperty('/activeDialogFilterCount')).toBe(0);
        expect(typeof attached.maintenanceNotifications).toBe('function');
    });

    test('loads notifications and persists/restores search and filters', async () => {
        const first = createController('valve');
        mockODataClient.get.mockResolvedValue({ totalCount: 1, items: [{ notificationNumber: '10052350' }] });
        first.model.setProperty('/filters/status', '3');
        first.model.setProperty('/filters/priority', '2');

        await first.controller._loadData({ skip: 0 });

        expect(mockODataClient.get).toHaveBeenCalledWith(
            "/odata/v4/notification/list(top=25,skip=0,searchQuery='valve',status='3',priority='2')"
        );

        const second = createController('');
        second.controller._restoreState();
        expect(second.getSearch()).toBe('valve');
        expect(second.model.getProperty('/filters/status')).toBe('3');
        expect(second.model.getProperty('/filters/priority')).toBe('2');
        expect(second.model.getProperty('/activeDialogFilterCount')).toBe(1);
    });

    test('onQuickStatusPress and onClearFilters update model and trigger reload', async () => {
        const { controller, model } = createController('leak');
        mockODataClient.get.mockResolvedValue({ totalCount: 0, items: [] });

        controller.onQuickStatusPress({ getSource: () => ({ data: () => '1' }) });
        expect(model.getProperty('/filters/status')).toBe('1');

        controller.onClearFilters();
        expect(model.getProperty('/filters/status')).toBe('');
        expect(model.getProperty('/searchQuery')).toBe('');
        expect(model.getProperty('/hasActiveFilters')).toBe(false);
    });

    test('sets errorMessage and clears items on failed load, retry reloads', async () => {
        const { controller, model } = createController();
        mockODataClient.get.mockRejectedValueOnce(new Error('SAP unreachable'));

        await controller._loadData({ skip: 0 });

        expect(model.getProperty('/items')).toEqual([]);
        expect(model.getProperty('/errorMessage')).toBe('SAP unreachable');
        expect(model.getProperty('/busy')).toBe(false);

        mockODataClient.get.mockResolvedValueOnce({ totalCount: 1, items: [{ notificationNumber: '10052350' }] });
        controller.onRetry();
        await Promise.resolve();
        expect(mockODataClient.get).toHaveBeenCalledTimes(2);
    });

    test('onNotificationPress opens detail dialog with selected row', async () => {
        const { controller, model } = createController();
        const row = { notificationNumber: '10052350', description: 'Calibration' };
        controller.onNotificationPress({
            getSource: () => ({ getBindingContext: () => ({ getObject: () => row }) })
        });
        await Promise.resolve();

        expect(model.getProperty('/selectedNotification')).toEqual(row);
        expect(mockFragment.load).toHaveBeenCalled();
    });

    test.each([
        ['NOT confirmed', { status: 504, code: 'SAP_WRITE_NOT_CONFIRMED' }, true],
        ['connection lost', {}, true],
        ['refused by SAP', { status: 400 }, false]
    ])('set in process and complete, %s: message box and fresh list only when unclear', async (_name, more, unclear) => {
        const { controller, model } = createController();
        controller._loadData = jest.fn();
        mockMessageBox.confirm.mockImplementation((_text, options) => options.onClose('OK'));
        mockODataClient.post.mockRejectedValue(Object.assign(new Error('E2E reason'), more));
        model.setProperty('/selectedNotification', { notificationNumber: '10000001' });
        for (const press of ['onSetInProcessFromDetail', 'onCompleteFromDetail']) {
            controller._loadData.mockClear();
            mockMessageBox.error.mockClear();
            controller[press]();
            await new Promise((resolve) => setImmediate(resolve));
            expect(mockMessageBox.error.mock.calls).toEqual(unclear ? [['E2E reason']] : []);
            expect(controller._loadData).toHaveBeenCalledTimes(unclear ? 1 : 0);
        }
        expect(model.getProperty('/errorMessage')).toBe(unclear ? '' : 'E2E reason');
    });

    test('formats priority, status, and date consistently with orders', () => {
        const { controller } = createController();
        expect(controller.formatPriorityText('2')).toBe('2 - High');
        expect(controller.formatPriorityText('')).toBe('—');
        expect(controller.formatPriorityState('1')).toBe('Error');
        expect(controller.formatStatusState('1')).toBe('Warning');
        expect(controller.formatStatusState('3')).toBe('Information');
        expect(controller.formatStatusState('4')).toBe('Success');
        expect(controller.formatDisplayDate('2026-12-25')).toBe('25-12-2026');
    });
});
