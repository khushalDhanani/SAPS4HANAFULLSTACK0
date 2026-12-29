/**
 * Unit Tests for Sales Orders Controller
 * (SalesOrders.controller.js)
 */

let ControllerClass;

global.window = global.window || {
    open: jest.fn()
};

class MockJSONModel {
    constructor(data) {
        this.data = JSON.parse(JSON.stringify(data || {}));
    }
    setProperty(path, value) {
        const parts = path.replace(/^\//, "").split("/");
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
        const parts = path.replace(/^\//, "").split("/");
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
    Contains: "Contains",
    EQ: "EQ"
};

const MockFilterType = {
    Application: "Application"
};

const MockBaseController = {
    prototype: {
        onNavBack: jest.fn(),
        calculateKpiMetrics: function (oTable, oEvent) {
            var iTotal = null;
            if (oEvent && typeof oEvent.getParameter === "function") {
                var vTotal = oEvent.getParameter("total");
                if (typeof vTotal === "number" && !isNaN(vTotal)) {
                    iTotal = vTotal;
                }
            }
            return {
                totalCount: iTotal !== null ? iTotal : "-"
            };
        }
    },
    extend: function (name, proto) {
        function Controller() {
            Object.assign(this, MockBaseController.prototype, proto);
        }
        return Controller;
    }
};

const MockMessageBox = {
    error: jest.fn(),
    success: jest.fn(),
    warning: jest.fn()
};

const MockAuthService = {
    syncModelHeaders: jest.fn(),
    canCreateDelivery: jest.fn().mockReturnValue(true)
};

const MockODataClient = {
    get: jest.fn().mockImplementation((url) => {
        if (url.indexOf("getSalesOrderMetrics") !== -1) {
            return Promise.resolve({ openOrdersCount: 42, totalOrdersCount: 150 });
        }
        if (url.indexOf("getDashboardMetrics") !== -1) {
            return Promise.resolve({ customerCount: 88 });
        }
        return Promise.resolve({});
    })
};

const MockOutboundDeliveryService = {
    getShippingPoints: jest.fn().mockResolvedValue([
        { ShippingPoint: "1120", ShippingPointName: "1130-FG Loading Area" },
        { ShippingPoint: "1112", ShippingPointName: "Packaging Area 1112" }
    ]),
    getDefaultShippingPoint: jest.fn().mockResolvedValue({
        ShippingPoint: "1120",
        ShippingPoints: ["1120", "1112", "1108", "1109"]
    }),
    createOutboundDelivery: jest.fn().mockResolvedValue("13000526")
};

beforeAll(() => {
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
                    MockODataClient,
                    MockOutboundDeliveryService
                );
            }
        }
    };
    require("../../../app/fiori-app/webapp/modules/sd/sales-order/controller/SalesOrders.controller");
});

describe("SalesOrders Controller", () => {
    let controller;
    let mockView;
    let mockRouter;
    let mockRoute;
    let mockTable;
    let mockBinding;

    beforeEach(() => {
        controller = new ControllerClass();

        mockRoute = {
            attachPatternMatched: jest.fn()
        };

        mockRouter = {
            getRoute: jest.fn().mockReturnValue(mockRoute),
            navTo: jest.fn()
        };

        mockBinding = {
            refresh: jest.fn(),
            filter: jest.fn()
        };

        mockTable = {
            getBinding: jest.fn().mockReturnValue(mockBinding)
        };

        const models = {};
        mockView = {
            setModel: jest.fn((m, name) => {
                models[name] = m;
            }),
            getModel: jest.fn((name) => models[name])
        };

        controller.getView = jest.fn().mockReturnValue(mockView);
        controller.getOwnerComponent = jest.fn().mockReturnValue({
            getRouter: () => mockRouter
        });
        controller.byId = jest.fn((id) => {
            if (id === "salesOrdersTable") return mockTable;
            return null;
        });
    });

    test("_onRouteMatched skips the reload on the first match and refreshes on a return visit", () => {
        controller.onInit();
        mockBinding.refresh.mockClear();
        controller._onRouteMatched();
        expect(mockBinding.refresh).not.toHaveBeenCalled();
        controller._onRouteMatched();
        expect(mockBinding.refresh).toHaveBeenCalledTimes(1);
    });

    test("onInit sets up salesOrdersView model with '-' initial KPIs and attaches pattern matched", async () => {
        controller.onInit();
        const viewModel = mockView.getModel("salesOrdersView");
        expect(viewModel.getProperty("/totalCount")).toBe("-");
        expect(viewModel.getProperty("/openCount")).toBe("-");
        expect(viewModel.getProperty("/customerCount")).toBe("-");
        expect(mockRouter.getRoute).toHaveBeenCalledWith("salesOrders");
        expect(mockRoute.attachPatternMatched).toHaveBeenCalledWith(controller._onRouteMatched, controller);

        // Wait for async metrics load
        await new Promise(process.nextTick);
        expect(viewModel.getProperty("/openCount")).toBe(42);
        expect(viewModel.getProperty("/totalCount")).toBe(150);
        expect(viewModel.getProperty("/customerCount")).toBe(88);
    });

    test("formatter translates OverallSDProcessStatus to human labels and semantic states", () => {
        expect(controller.formatter.statusText("A")).toBe("Open");
        expect(controller.formatter.statusText("B")).toBe("In Process");
        expect(controller.formatter.statusText("C")).toBe("Completed");

        expect(controller.formatter.statusState("A")).toBe("Information");
        expect(controller.formatter.statusState("B")).toBe("Warning");
        expect(controller.formatter.statusState("C")).toBe("Success");
    });

    test("formatter translates SalesDocApprovalStatus to labels, semantic states, and icons", () => {
        expect(controller.formatter.approvalStatusText("A")).toBe("In Approval");
        expect(controller.formatter.approvalStatusText("B")).toBe("Released");
        expect(controller.formatter.approvalStatusText("C")).toBe("Rejected");
        expect(controller.formatter.approvalStatusText("D")).toBe("To Be Reworked");
        expect(controller.formatter.approvalStatusText("")).toBe("Not Relevant");
        expect(controller.formatter.approvalStatusText("unknown")).toBe("Unknown");

        expect(controller.formatter.approvalStatusState("A")).toBe("Warning");
        expect(controller.formatter.approvalStatusState("B")).toBe("Success");
        expect(controller.formatter.approvalStatusState("C")).toBe("Error");
        expect(controller.formatter.approvalStatusState("D")).toBe("Warning");
        expect(controller.formatter.approvalStatusState("unknown")).toBe("Warning");
        expect(controller.formatter.approvalStatusState("")).toBe("None");

        expect(controller.formatter.approvalStatusIcon("A")).toBe("sap-icon://pending");
        expect(controller.formatter.approvalStatusIcon("B")).toBe("sap-icon://accept");
        expect(controller.formatter.approvalStatusIcon("C")).toBe("sap-icon://decline");
        expect(controller.formatter.approvalStatusIcon("D")).toBe("sap-icon://reopen-page");
        expect(controller.formatter.approvalStatusIcon("")).toBe("");
    });

    test("onUpdateFinished updates displayCount from binding $count parameter without scraping loaded rows", () => {
        controller.onInit();

        const mockEvent = {
            getSource: () => ({}),
            getParameter: (param) => {
                if (param === "total") return 3;
                return null;
            }
        };

        controller.onUpdateFinished(mockEvent);

        const viewModel = mockView.getModel("salesOrdersView");
        expect(viewModel.getProperty("/displayCount")).toBe(3);
        expect(viewModel.getProperty("/totalCount")).toBe("-");
    });

    test("onUpdateFinished replaces an earlier displayCount with '-' when $count parameter is absent", () => {
        controller.onInit();
        const viewModel = mockView.getModel("salesOrdersView");
        viewModel.setProperty("/displayCount", 42);

        const mockEvent = {
            getSource: () => ({}),
            getParameter: () => null
        };

        controller.onUpdateFinished(mockEvent);

        expect(viewModel.getProperty("/displayCount")).toBe("-");
    });

    test("_loadServerMetrics handles server errors by setting '-'", async () => {
        controller.onInit();
        MockODataClient.get.mockRejectedValueOnce(new Error("502 Gateway Error"));
        MockODataClient.get.mockRejectedValueOnce(new Error("502 Gateway Error"));

        await controller._loadServerMetrics();

        const viewModel = mockView.getModel("salesOrdersView");
        expect(viewModel.getProperty("/openCount")).toBe("-");
        expect(viewModel.getProperty("/totalCount")).toBe("-");
        expect(viewModel.getProperty("/customerCount")).toBe("-");
    });

    test("onNavigateToCreateSalesOrder navigates to createSalesOrder route", () => {
        controller.onNavigateToCreateSalesOrder();
        expect(mockRouter.navTo).toHaveBeenCalledWith("createSalesOrder");
    });

    test.each([
        "10135", "ZDOM"
    ])("onSearch '%s' searches the order, the customer number and name, the reference and the type", (query) => {
        const fields = ["SalesOrder", "SoldToParty", "SoldToPartyName", "PurchaseOrderByCustomer", "SalesOrderType"];
        controller.byId = jest.fn((id) => (id === "salesOrdersTable" ? mockTable : null));
        controller.onSearch({ getParameter: (p) => (p === "query" ? query : "") });
        const aFilters = mockBinding.filter.mock.calls.slice(-1)[0][0];
        const oOr = aFilters.find((f) => f.config && f.config.filters);
        expect(oOr.config.filters.map((f) => f.config)).toEqual(fields);
        expect(oOr.config.filters.every((f) => f.operator === "Contains" && f.value === query)).toBe(true);
    });

    test("onRefresh refreshes table items binding", () => {
        controller.onRefresh();
        expect(mockBinding.refresh).toHaveBeenCalled();
    });
});
