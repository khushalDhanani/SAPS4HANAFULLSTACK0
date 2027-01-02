'use strict';

/**
 * Shared Test Helper for Dashboard Controller Unit Tests
 */

let DashboardControllerClass;
const mockODataClient = { get: jest.fn() };
const mockMessageToast = { show: jest.fn() };
const mockAuthService = { hasAnyRole: jest.fn(() => false) };

class MockJSONModel {
    constructor(data) {
        this.data = Object.assign({}, data);
    }
    setProperty(p, value) {
        this.data[p.replace(/^\//, '')] = value;
    }
    getProperty(p) {
        return this.data[p.replace(/^\//, '')];
    }
    getData() {
        return this.data;
    }
}

const MockBaseController = {
    extend: (name, proto) => {
        function Controller() {
            Object.assign(this, proto);
        }
        return Controller;
    }
};

const mockRouter = {
    getRoute: jest.fn().mockReturnValue({ attachPatternMatched: jest.fn() }),
    attachRouteMatched: jest.fn(),
    navTo: jest.fn()
};

const initDashboardController = () => {
    if (DashboardControllerClass) return DashboardControllerClass;
    global.sap = {
        ui: {
            define: jest.fn((deps, factory) => {
                DashboardControllerClass = factory(
                    MockBaseController,
                    MockJSONModel,
                    mockODataClient,
                    mockMessageToast,
                    mockAuthService,
                    undefined,
                    undefined,
                    undefined,
                    { SortOrder: {} },
                    { emptyFilters: () => ({ search: '' }) }
                );
            })
        }
    };
    require('../../../app/fiori-app/webapp/controller/Dashboard.controller.js');
    return DashboardControllerClass;
};

const makeController = (oViewModel, aOpenRoutes = ['salesOrders']) => {
    const Controller = initDashboardController();
    const controller = new Controller();
    controller.getView = () => ({
        getModel: (name) => (name === 'dashboardView' ? oViewModel : null),
        setModel: jest.fn()
    });
    controller.getOwnerComponent = () => ({
        getRouter: () => mockRouter,
        getModel: (name) => name === 'auth' && Array.isArray(aOpenRoutes)
            ? { getProperty: (path) => aOpenRoutes.some((r) => path === '/route/' + r) }
            : null
    });
    return controller;
};

const fullPayload = (overrides = {}) => {
    const Controller = initDashboardController();
    const payload = {};
    new Controller().METRIC_KEYS.forEach((key, i) => { payload[key] = 100 + i; });
    return Object.assign(payload, overrides);
};

const makeAuthModel = (bAuth, mSections = null) => {
    const listeners = [];
    return {
        value: bAuth,
        sections: mSections,
        getProperty: function (p) {
            if (p && p.indexOf('/section/') === 0 && this.sections) {
                return this.sections[p.slice('/section/'.length)] === true;
            }
            return this.value;
        },
        bindProperty: jest.fn(() => ({
            attachChange: (fn, ctx) => listeners.push(fn.bind(ctx)),
            detachChange: jest.fn()
        })),
        set: function (b) { this.value = b; listeners.forEach((fn) => fn()); }
    };
};

const setupController = (oAuthModel) => {
    const controller = makeController(new MockJSONModel({}));
    controller.getOwnerComponent = () => ({
        getRouter: () => mockRouter,
        getModel: (n) => (n === 'auth' ? oAuthModel : null)
    });
    controller._loadMetrics = jest.fn();
    controller.byId = () => ({ getDomRef: () => null });
    return controller;
};

module.exports = {
    initDashboardController,
    makeController,
    fullPayload,
    makeAuthModel,
    setupController,
    MockJSONModel,
    MockBaseController,
    mockRouter,
    mockMessageToast,
    mockAuthService,
    mockODataClient
};
