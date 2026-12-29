let ControllerClass;

class MockJSONModel {
    constructor(data) {
        this._data = JSON.parse(JSON.stringify(data || {}));
    }
    getData() {
        return this._data;
    }
    setData(data) {
        this._data = JSON.parse(JSON.stringify(data || {}));
    }
    getProperty(path) {
        if (!path || path === "/") return this._data;
        const parts = path.replace(/^\//, "").split("/");
        let curr = this._data;
        for (const p of parts) {
            if (curr == null) return undefined;
            curr = curr[p];
        }
        return curr;
    }
    setProperty(path, val) {
        const parts = path.replace(/^\//, "").split("/");
        let curr = this._data;
        for (let i = 0; i < parts.length - 1; i++) {
            const p = parts[i];
            if (curr[p] == null) curr[p] = {};
            curr = curr[p];
        }
        curr[parts[parts.length - 1]] = val;
    }
    refresh() {}
}

const MockMessageBox = {
    success: jest.fn((msg, opts) => {
        if (opts && opts.onClose) opts.onClose();
    }),
    error: jest.fn()
};

const MockMessageToast = {
    show: jest.fn()
};

const MockBusyIndicator = {
    show: jest.fn(),
    hide: jest.fn()
};

const MockTableSelectDialog = function (opts) {
    this.opts = opts;
    this.open = jest.fn();
    this.close = jest.fn();
    this.setBusy = jest.fn();
    this.setModel = jest.fn((m, name) => {
        this._models = this._models || {};
        this._models[name] = m;
    });
    this.getModel = jest.fn((name) => (this._models && this._models[name]));
    this.bindAggregation = jest.fn();
};

const MockColumn = function (opts) {
    this.opts = opts;
};

const MockColumnListItem = function (id, opts) {
    this.id = id;
    this.opts = opts;
    this.addCustomData = jest.fn();
};

const MockObjectIdentifier = function (opts) {
    this.opts = opts;
    this.getTitle = () => (opts && opts.title);
};

const MockText = function (opts) {
    this.opts = opts;
    this.getText = () => (opts && opts.text);
};

const MockCustomData = function (opts) {
    this.opts = opts;
    this.getValue = () => (opts && opts.value);
};

const MockAuthService = {
    syncModelHeaders: jest.fn()
};

const MockCustomerReturnService = {
    getReturnReasons: jest.fn().mockResolvedValue([
        { ReasonCode: "101", ReasonText: "Poor quality" },
        { ReasonCode: "102", ReasonText: "Damaged in transit" }
    ]),
    getDocumentTypes: jest.fn().mockResolvedValue([
        { CustomerReturnType: "ZRET", CustomerReturnType_Text: "Sales Return Order" }
    ]),
    getPlants: jest.fn().mockResolvedValue([
        { Plant: "1110", PlantName: "Ascend Plant" }
    ]),
    getCustomers: jest.fn().mockResolvedValue([
        { Customer: "10082", OrganizationBPName1: "Sample Healthcare Limited", CityName: "Mumbai" }
    ]),
    getMaterials: jest.fn().mockResolvedValue([
        { Material: "4000000001", Material_Text: "X-265 Active Substance" }
    ]),
    getReferenceDocuments: jest.fn().mockResolvedValue([
        {
            ReferenceSDDocument: "31000007",
            SDDocumentCategory: "M",
            SDDocumentCategoryName: "Invoice",
            SoldToParty: "10082",
            SalesOrganization: "1000",
            DistributionChannel: "10",
            Division: "52"
        }
    ]),
    getReferenceItems: jest.fn().mockResolvedValue([]),
    createCustomerReturn: jest.fn().mockResolvedValue({
        CustomerReturn: "4500099",
        CustomerReturnType: "ZRET",
        SoldToParty: "10082",
        TotalNetAmount: 15000,
        TransactionCurrency: "INR",
        Success: true,
        Message: "Customer Return 4500099 successfully created and verified"
    })
};

const MockFilter = function (path, operator, value) {
    Object.assign(this, { path, operator, value });
};

const MockValueHelpService = {
    applySuggestionFilter: jest.fn(),
    openValueHelp: jest.fn()
};

const MockBaseController = {
    extend: function (name, proto) {
        function Controller() {
            this.blockSubmitIfNotConfirmed = require('../helpers/realBlockSubmit').realBlockSubmit();
            this.newIdempotencyKey = require('../helpers/realBlockSubmit').realNewIdempotencyKey();
            this.initCodeNames = jest.fn();
            this.trackInput = jest.fn();
            Object.assign(this, proto);
        }
        Controller.prototype = proto;
        return Controller;
    }
};

beforeAll(() => {
    global.sap = {
        ui: {
            define: function (deps, factory) {
                ControllerClass = factory(
                    MockBaseController,
                    MockJSONModel,
                    MockMessageBox,
                    MockMessageToast,
                    MockTableSelectDialog,
                    MockColumn,
                    MockColumnListItem,
                    MockObjectIdentifier,
                    MockText,
                    MockCustomData,
                    MockBusyIndicator,
                    MockCustomerReturnService,
                    MockAuthService,
                    undefined, undefined, undefined, undefined, // the four parts of the controller, loaded for real
                    MockFilter,
                    { EQ: "EQ" },
                    MockValueHelpService
                );
            }
        }
    };

    require("../../../app/fiori-app/webapp/modules/sd/customer-return/controller/CreateCustomerReturn.controller");
});


function createControllerContext() {
    let controller, mockView, mockRouter, mockRoute, models;
    jest.clearAllMocks();
    models = {};

    mockRoute = {
        attachPatternMatched: jest.fn()
    };

    mockRouter = {
        getRoute: jest.fn().mockReturnValue(mockRoute),
        navTo: jest.fn()
    };

    mockView = {
        setModel: jest.fn((model, name) => {
            models[name || ""] = model;
        }),
        getModel: jest.fn((name) => models[name || ""]),
        byId: jest.fn(),
        getId: jest.fn(() => "mockCreateCustomerReturnView"),
        addDependent: jest.fn()
    };

    const mockResourceBundle = {
        getText: jest.fn((key, args) => {
            if (args && args.length) return key + " " + args.join(" ");
            return key;
        })
    };
    models["i18n"] = {
        getResourceBundle: () => mockResourceBundle
    };

    controller = new ControllerClass();
    controller.getView = () => mockView;
    controller.byId = (id) => mockView.byId(id);
    controller.getText = (key, args) => mockResourceBundle.getText(key, args);
    controller.getRouter = () => mockRouter;
    controller.getOwnerComponent = () => ({
        setUnsavedInput: jest.fn(),
        getRouter: () => mockRouter
    });
    return { controller, mockView, mockRouter, mockRoute, models };
}

module.exports = {
    ControllerClass,
    MockJSONModel,
    MockMessageBox,
    MockMessageToast,
    MockBusyIndicator,
    MockCustomData,
    MockCustomerReturnService,
    MockValueHelpService,
    createControllerContext
};
