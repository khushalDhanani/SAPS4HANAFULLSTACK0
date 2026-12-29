'use strict';

let ControllerClass;
let SalesInquiryModel;

class MockJSONModel {
    constructor(data) {
        this.data = JSON.parse(JSON.stringify(data || {}));
    }
    setProperty(path, value) {
        const parts = path.replace(/^\//, "").split("/");
        let curr = this.data;
        for (let i = 0; i < parts.length - 1; i++) {
            if (!curr[parts[i]]) curr[parts[i]] = {};
            curr = curr[parts[i]];
        }
        curr[parts[parts.length - 1]] = value;
    }
    getProperty(path) {
        const parts = path.replace(/^\//, "").split("/");
        let curr = this.data;
        for (let i = 0; i < parts.length; i++) {
            if (curr === undefined || curr === null) return undefined;
            curr = curr[parts[i]];
        }
        return curr;
    }
    getData() { return this.data; }
}

const mockMessageBox = {
    success: jest.fn(),
    error: jest.fn(),
    warning: jest.fn(),
    confirm: jest.fn(),
    information: jest.fn(),
    Action: { OK: "OK" }
};

const mockMessageToast = { show: jest.fn() };

class MockMessagePopover {
    constructor(config) {
        this.config = config || {};
        this._model = null;
        this._open = false;
    }
    setModel(model) { this._model = model; }
    getModel() { return this._model; }
    openBy(btn) { this._open = true; this._anchor = btn; }
    close() { this._open = false; }
    isOpen() { return this._open; }
    destroy() { this._open = false; }
}

class MockMessageItem {
    constructor(config) { this.config = config; }
}

const mockBusyIndicator = {
    show: jest.fn(),
    hide: jest.fn()
};

class MockFilter {
    constructor(path, op, val) {
        this.path = path;
        this.op = op;
        this.val = val;
    }
}

const MockFilterOperator = { EQ: "EQ", Contains: "Contains" };

const mockValueHelpService = {
    applySuggestionFilter: jest.fn(),
    openValueHelp: jest.fn()
};

const mockSalesInquiryService = {
    loadConfiguration: jest.fn().mockResolvedValue({}),
    getCustomerDefaults: jest.fn().mockResolvedValue(null),
    getSalesInquiryDefaults: jest.fn().mockResolvedValue(null),
    getInquiryCreationCapabilities: jest.fn().mockResolvedValue({
        CustomerGroup2: false, PortOfLoading: false, PortOfDischarge: false, ContactPerson: false, Plant: true
    }),
    getMaterialDetails: jest.fn().mockResolvedValue(null),
    getMaterialUnit: jest.fn().mockResolvedValue(null),
    createSalesInquiry: jest.fn().mockResolvedValue(null)
};

const MockBaseController = {
    prototype: { onNavBack: jest.fn() },
    extend: (name, proto) => {
        function Controller() {
            this.onNavBack = jest.fn();
            this.initCodeNames = jest.fn();
            this.trackInput = jest.fn();
            this.getText = (_key, _args, fallback) => fallback;
            this.blockSubmitIfNotConfirmed = require('../helpers/realBlockSubmit').realBlockSubmit();
            this.newIdempotencyKey = require('../helpers/realBlockSubmit').realNewIdempotencyKey();
            if (proto) Object.assign(this, proto);
        }
        return Controller;
    }
};

const mockRouter = {
    getRoute: jest.fn().mockReturnValue({ attachPatternMatched: jest.fn() }),
    navTo: jest.fn()
};

function initModules() {
    if (ControllerClass && SalesInquiryModel) {
        return { ControllerClass, SalesInquiryModel };
    }
    global.sap = {
        ui: {
            define: jest.fn((deps, factory) => {
                if (deps[0] === "sap/ui/model/json/JSONModel" && deps.indexOf("saps4hana/fiori/controller/BaseController") === -1) {
                    SalesInquiryModel = factory(MockJSONModel);
                } else {
                    ControllerClass = factory(
                        MockBaseController,
                        MockJSONModel,
                        mockMessageBox,
                        mockMessageToast,
                        MockMessagePopover,
                        MockMessageItem,
                        mockBusyIndicator,
                        MockFilter,
                        MockFilterOperator,
                        SalesInquiryModel,
                        mockValueHelpService,
                        mockSalesInquiryService
                    );
                }
            })
        }
    };
    require("../../../app/fiori-app/webapp/modules/sd/sales-inquiry/model/SalesInquiryModel.js");
    require("../../../app/fiori-app/webapp/modules/sd/sales-inquiry/controller/CreateSalesInquiry.controller.js");
    return { ControllerClass, SalesInquiryModel };
}

function resetMocks() {
    jest.clearAllMocks();
    mockSalesInquiryService.loadConfiguration.mockReset().mockResolvedValue({});
    mockSalesInquiryService.getCustomerDefaults.mockReset().mockResolvedValue(null);
    mockSalesInquiryService.getSalesInquiryDefaults.mockReset().mockResolvedValue(null);
    mockSalesInquiryService.getInquiryCreationCapabilities.mockReset().mockResolvedValue({
        CustomerGroup2: false, PortOfLoading: false, PortOfDischarge: false, ContactPerson: false, Plant: true
    });
    mockSalesInquiryService.getMaterialDetails.mockReset().mockResolvedValue(null);
    mockSalesInquiryService.getMaterialUnit.mockReset().mockResolvedValue(null);
    mockSalesInquiryService.createSalesInquiry.mockReset().mockResolvedValue(null);

    mockMessageBox.success.mockReset();
    mockMessageBox.error.mockReset();
    mockMessageBox.warning.mockReset();
    mockMessageBox.confirm.mockReset();
    mockMessageBox.information.mockReset();

    mockMessageToast.show.mockReset();
    mockBusyIndicator.show.mockReset();
    mockBusyIndicator.hide.mockReset();

    mockRouter.navTo.mockReset();
    mockRouter.getRoute.mockReset().mockReturnValue({ attachPatternMatched: jest.fn() });
}

function createTestContext() {
    initModules();
    resetMocks();

    let mockModel = SalesInquiryModel.createInitialModel("testuser");

    const mockControls = {
        btnInquiryMessages: { getDomRef: jest.fn().mockReturnValue(true) },
        btnSaveInquiry: { getDomRef: jest.fn().mockReturnValue(true) },
        btnCheckIncompletion: { getDomRef: jest.fn().mockReturnValue(true) },
        inDistChannel: { getBinding: jest.fn().mockReturnValue({ filter: jest.fn() }) },
        inDivision: { getBinding: jest.fn().mockReturnValue({ filter: jest.fn() }) }
    };

    const mockView = {
        setModel: jest.fn((m, name) => {
            if (name === "newInquiry") mockModel = m;
        }),
        getModel: jest.fn((name) => {
            if (name === "newInquiry") return mockModel;
            return null;
        }),
        byId: jest.fn((id) => mockControls[id] || null),
        addDependent: jest.fn()
    };

    const controller = new ControllerClass();
    controller.getView = () => mockView;
    controller.byId = (id) => mockControls[id] || null;
    controller.getOwnerComponent = () => ({
        setUnsavedInput: jest.fn(),
        getRouter: () => mockRouter,
        getModel: () => null
    });

    return {
        controller,
        get mockModel() { return mockModel; },
        set mockModel(m) { mockModel = m; },
        mockView,
        mockControls,
        SalesInquiryModel,
        mockRouter,
        mockMessageBox,
        mockMessageToast,
        mockBusyIndicator,
        mockSalesInquiryService,
        mockValueHelpService
    };
}

module.exports = {
    MockJSONModel,
    MockMessagePopover,
    MockMessageItem,
    MockFilter,
    MockFilterOperator,
    mockMessageBox,
    mockMessageToast,
    mockBusyIndicator,
    mockValueHelpService,
    mockSalesInquiryService,
    mockRouter,
    initModules,
    resetMocks,
    createTestContext
};
