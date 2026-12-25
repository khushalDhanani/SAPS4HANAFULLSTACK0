/**
 * Shared Test Helper for OrdersDueForDelivery Controller Test Suites
 * Provides UI5 MockJSONModel, MockFilter, MockServices and environment loader.
 */

const flush = () => new Promise((resolve) => setImmediate(resolve));

class MockJSONModel {
    constructor(data) {
        this.data = JSON.parse(JSON.stringify(data || {}));
    }
    setData(data) { this.data = data; }
    setProperty(path, value) {
        const parts = path.replace(/^\//, '').split('/');
        let curr = this.data;
        for (let i = 0; i < parts.length - 1; i++) {
            if (!curr[parts[i]]) {
                curr[parts[i]] = {};
            }
            curr = curr[parts[i]];
        }
        curr[parts[parts.length - 1]] = value;
    }
    getProperty(path) {
        const parts = path.replace(/^\//, '').split('/');
        let curr = this.data;
        for (let i = 0; i < parts.length; i++) {
            if (curr === undefined || curr === null) return undefined;
            curr = curr[parts[i]];
        }
        return curr;
    }
    getData() {
        return this.data;
    }
}

class MockFilter {
    constructor(config, operator, value) {
        this.config = config;
        this.operator = operator;
        this.value = value;
    }
}

const MockFilterOperator = {
    Contains: 'Contains',
    EQ: 'EQ'
};

const MockFilterType = {
    Application: 'Application'
};

const MockBaseController = {
    prototype: {
        onNavBack: jest.fn(),
        getContentDensityClass: () => 'sapUiSizeCompact',
        byId: function (id) {
            return this.getView ? this.getView().byId(id) : null;
        }
    },
    extend: function (name, proto) {
        function Controller() {
            this.getText = (_key, _args, fallback) => fallback;
            this.blockSubmitIfNotConfirmed = require('../helpers/realBlockSubmit').realBlockSubmit();
            this.newIdempotencyKey = require('../helpers/realBlockSubmit').realNewIdempotencyKey();
            Object.assign(this, proto);
        }
        Controller.prototype = proto;
        return Controller;
    }
};

const MockMessageBox = {
    error: jest.fn(),
    success: jest.fn(),
    warning: jest.fn(),
    confirm: jest.fn((msg, opts) => {
        if (opts && opts.onClose) opts.onClose('OK');
    }),
    Action: { OK: 'OK', CANCEL: 'CANCEL' }
};

const MockAuthService = {
    syncModelHeaders: jest.fn()
};

const MockOutboundDeliveryService = {
    getShippingPoints: jest.fn().mockResolvedValue([
        { ShippingPoint: '1120', ShippingPointName: '1130-FG Loading Area' },
        { ShippingPoint: '1112', ShippingPointName: 'Packaging Area 1112' }
    ]),
    getDefaultShippingPoint: jest.fn().mockResolvedValue({
        ShippingPoint: '1120',
        ShippingPoints: ['1120', '1112', '1108', '1109']
    }),
    createOutboundDelivery: jest.fn().mockResolvedValue('13000526'),
    createDeliveryWithoutRef: jest.fn().mockResolvedValue({ OutboundDelivery: '80000059' }),
    createBillingDocument: jest.fn().mockResolvedValue({ BillingDocument: '90000001', Messages: [] }),
    getDeliveryStatus: jest.fn().mockResolvedValue({
        DeliveryDocument: '13000526', DeliveryDocumentType: 'ZLF', SoldToParty: '10082',
        OverallPickingStatus: 'A', OverallGoodsMovementStatus: 'A', OverallDelivReltdBillgStatus: 'A'
    }),
    getPlantContext: jest.fn().mockResolvedValue({ plants: ['1120'], unrestricted: false }),
    getOrdersDueMetrics: jest.fn().mockResolvedValue({
        scheduleLineCount: 0,
        readyToDeliverCount: 0,
        inApprovalCount: 0,
        shippingPointCount: 0,
        distinctOrdersCount: 0,
        readyOrdersCount: 0,
        inApprovalOrdersCount: 0
    })
};

function setupOrdersDueEnvironment() {
    let ControllerClass;
    const originalSap = global.sap;

    global.sap = {
        ui: {
            define: function (deps, factory) {
                ControllerClass = factory(
                    MockBaseController,
                    MockJSONModel,
                    MockFilter,
                    MockFilterOperator,
                    MockFilterType,
                    {}, // Fragment
                    MockMessageBox,
                    MockAuthService,
                    MockOutboundDeliveryService
                );
            }
        }
    };

    require('../../../app/fiori-app/webapp/modules/le/outbound-delivery/controller/OrdersDueForDelivery.controller');

    function createTestContext() {
        const controller = new ControllerClass();
        const mockRoute = { attachPatternMatched: jest.fn() };
        const mockRouter = {
            getRoute: jest.fn().mockReturnValue(mockRoute),
            navTo: jest.fn()
        };
        const mockBinding = {
            refresh: jest.fn(),
            filter: jest.fn(),
            isSuspended: jest.fn().mockReturnValue(true),
            resume: jest.fn(() => { mockBinding.isSuspended.mockReturnValue(false); })
        };
        const mockTable = {
            getBinding: jest.fn().mockReturnValue(mockBinding),
            setGrowingScrollToLoad: jest.fn()
        };
        const models = {};
        const mockView = {
            setModel: jest.fn((m, name) => { models[name] = m; }),
            getModel: jest.fn((name) => models[name]),
            getId: jest.fn().mockReturnValue('testOrdersDueView'),
            addDependent: jest.fn(),
            byId: jest.fn((id) => (id === 'ordersDueTable' ? mockTable : null))
        };

        controller.getView = jest.fn().mockReturnValue(mockView);
        controller.byId = jest.fn((id) => mockView.byId(id));
        controller.getOwnerComponent = jest.fn().mockReturnValue({
            getRouter: () => mockRouter,
            getModel: () => null
        });

        return {
            controller,
            mockView,
            mockRouter,
            mockRoute,
            mockTable,
            mockBinding
        };
    }

    function restore() {
        global.sap = originalSap;
    }

    return {
        createTestContext,
        restore,
        flush,
        MockJSONModel,
        MockFilter,
        MockFilterOperator,
        MockFilterType,
        MockMessageBox,
        MockOutboundDeliveryService
    };
}

module.exports = {
    setupOrdersDueEnvironment,
    flush
};
