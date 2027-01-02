'use strict';

const mockODataClient = { get: jest.fn(), post: jest.fn() };
const mockMessageToast = { show: jest.fn() };
const mockMessageBox = { error: jest.fn(), confirm: jest.fn() };
mockMessageBox.Action = { OK: 'OK', CANCEL: 'CANCEL' };
const mockInvisibleMessage = { announce: jest.fn() };

class MockFilter {
    constructor(...args) {
        this.args = args;
    }
}

class MockSorter {
    constructor(path, descending) {
        this.path = path;
        this.descending = descending;
    }
}
const mockAuthService = { hasAnyRole: jest.fn() };

class MockJSONModel {
    constructor(data) {
        this.data = data;
    }

    getProperty(sPath) {
        return sPath.replace(/^\//, '').split('/').reduce((value, key) => value && value[key], this.data);
    }

    setProperty(sPath, value) {
        const aParts = sPath.replace(/^\//, '').split('/');
        const sProperty = aParts.pop();
        const oParent = aParts.reduce((current, key) => current && current[key], this.data);
        oParent[sProperty] = value;
    }
}

const MockBaseController = {
    extend: (sName, oPrototype) => function () {
        Object.assign(this, oPrototype);
    }
};

let DashboardController;
let Logic;
const mockFile = { save: jest.fn() };

if (typeof global.sessionStorage === 'undefined') {
    const store = new Map();
    global.sessionStorage = {
        getItem: (k) => store.get(k) || null,
        setItem: (k, v) => store.set(k, String(v)),
        removeItem: (k) => store.delete(k),
        clear: () => store.clear(),
    };
}

function initDashboardEnv() {
    if (DashboardController && Logic) return { DashboardController, Logic };
    const encodeXML = (value) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
    global.sap = { ui: { define: jest.fn((dependencies, factory) => { Logic = factory(encodeXML); }) } };
    require('../../../app/fiori-app/webapp/modules/admin/user-management/util/UserListLogic.js');
    global.sap.ui.define = jest.fn((dependencies, factory) => {
        if (dependencies.length === 1 && /ODataText$/.test(dependencies[0])) return factory(require('../helpers/realBlockSubmit').realODataText());
        if (dependencies.length === 4 && /Fragment$/.test(dependencies[0]) && /InvisibleMessage$/.test(dependencies[1]) && /ODataText$/.test(dependencies[3])) {
            return factory(
                { load: jest.fn() },
                { getInstance: () => mockInvisibleMessage },
                { InvisibleMessageMode: { Polite: 'Polite', Assertive: 'Assertive' } },
                require('../helpers/realBlockSubmit').realODataText()
            );
        }
        DashboardController = factory(
            MockBaseController,
            MockJSONModel,
            mockODataClient,
            mockMessageToast,
            mockAuthService,
            mockMessageBox,
            MockFilter,
            MockSorter,
            { SortOrder: { Ascending: 'Ascending', Descending: 'Descending', None: 'None' } },
            Logic,
            mockFile,
            () => 'run-1'
        );
    });
    require('../../../app/fiori-app/webapp/controller/Dashboard.controller.js');
    return { DashboardController, Logic };
}

initDashboardEnv();

function makeController(aUsers, oExtra = {}) {
    const oModel = new MockJSONModel({
        users: aUsers,
        userCount: aUsers.length,
        selectedUser: null,
        filters: Logic.emptyFilters(),
        selection: {},
        bulk: { results: [] },
        undo: { text: '' },
        ...oExtra
    });
    oModel.refresh = jest.fn();
    const controller = new DashboardController();
    const oBinding = { filter: jest.fn(), sort: jest.fn() };
    const mControls = {};
    const fnControl = (sId) => {
        mControls[sId] = mControls[sId] || {
            open: jest.fn(),
            close: jest.fn(),
            setEscapeHandler: jest.fn(),
            setDateValue: jest.fn(),
            setSecondDateValue: jest.fn(),
            getColumns: () => [],
            getItems: () => [],
            getBinding: () => oBinding,
            getDomRef: () => null
        };
        return mControls[sId];
    };
    controller.getView = () => ({ getModel: () => oModel });
    controller.getOwnerComponent = () => null;
    controller.byId = fnControl;
    return { controller, model: oModel, binding: oBinding, control: fnControl };
}

module.exports = {
    mockODataClient,
    mockMessageToast,
    mockMessageBox,
    mockInvisibleMessage,
    mockAuthService,
    mockFile,
    MockFilter,
    MockSorter,
    MockJSONModel,
    Logic,
    DashboardController,
    makeController,
};
