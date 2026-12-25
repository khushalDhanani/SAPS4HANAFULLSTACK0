/**
 * Unit Tests for Sales Orders Controller — Create Delivery Dialog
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

const MockBaseController = {
    prototype: {
        onNavBack: jest.fn(),
        calculateKpiMetrics: () => ({ totalCount: "-" }),
        getText: (_key, _args, sFallback) => sFallback,
        blockSubmitIfNotConfirmed: require("../helpers/realBlockSubmit").realBlockSubmit()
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
    get: jest.fn().mockResolvedValue({})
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
                    { Contains: "Contains", EQ: "EQ" },
                    { Application: "Application" },
                    {},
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

describe("SalesOrders Controller — Create Delivery Dialog", () => {
    let controller;
    let mockView;
    let mockBinding;

    beforeEach(() => {
        jest.clearAllMocks();
        controller = new ControllerClass();
        mockBinding = { refresh: jest.fn(), filter: jest.fn() };
        const mockRoute = { attachPatternMatched: jest.fn() };
        const mockRouter = { getRoute: jest.fn().mockReturnValue(mockRoute), navTo: jest.fn() };
        const mockTable = { getBinding: jest.fn().mockReturnValue(mockBinding) };
        const models = {};
        mockView = {
            setModel: jest.fn((m, name) => { models[name] = m; }),
            getModel: jest.fn((name) => models[name])
        };
        controller.getView = jest.fn().mockReturnValue(mockView);
        controller.getOwnerComponent = jest.fn().mockReturnValue({ getRouter: () => mockRouter });
        controller.byId = jest.fn((id) => (id === "salesOrdersTable" ? mockTable : null));
    });

    function makeOrderEvent(props) {
        return {
            getSource: () => ({
                getBindingContext: (modelName) => (modelName === "salesOrder" ? {
                    getProperty: (prop) => (Object.prototype.hasOwnProperty.call(props, prop) ? props[prop] : null)
                } : null)
            })
        };
    }

    test("onCreateDeliveryPress populates deliveryDialog model with selected order", () => {
        controller.onInit();
        controller._openCreateDeliveryDialog = jest.fn();

        controller.onCreateDeliveryPress(makeOrderEvent({ SalesOrder: "5000104" }));

        const dialogModel = mockView.getModel("deliveryDialog");
        expect(dialogModel.getProperty("/salesOrder")).toBe("5000104");
        expect(dialogModel.getProperty("/shippingPoint")).toBe("");
        expect(dialogModel.getProperty("/deliveryDate")).toBeDefined();
        expect(controller._openCreateDeliveryDialog).toHaveBeenCalled();
    });

    test("onCreateDeliveryPress gives every dialog opening a new valid Idempotency-Key", () => {
        controller.onInit();
        controller._openCreateDeliveryDialog = jest.fn();
        const dialogModel = mockView.getModel("deliveryDialog");

        controller.onCreateDeliveryPress(makeOrderEvent({ SalesOrder: "5000104" }));
        const sFirst = dialogModel.getProperty("/idempotencyKey");
        controller.onCreateDeliveryPress(makeOrderEvent({ SalesOrder: "5000104" }));
        const sSecond = dialogModel.getProperty("/idempotencyKey");

        // Same pattern the server accepts (KEY_PATTERN in srv/common/transactionAttempt.js)
        expect(sFirst).toMatch(/^sd-dlv-[A-Za-z0-9_-]{1,93}$/);
        expect(sSecond).toMatch(/^sd-dlv-[A-Za-z0-9_-]{1,93}$/);
        expect(sSecond).not.toBe(sFirst);
    });

    test.each([
        ["unknown", { SalesOrder: "5000104", SalesDocApprovalStatus: "unknown" }, "could not be verified"],
        ["in approval (A)", { SalesOrder: "5000461", SalesDocApprovalStatus: "A" }, "in approval"],
        ["rejected (C)", { SalesOrder: "5000013", SalesDocApprovalStatus: "C" }, "rejected"],
        ["being reworked (D)", { SalesOrder: "5000400", SalesDocApprovalStatus: "D" }, "reworked"],
        ["delivery block", { SalesOrder: "5000104", DeliveryBlockReason: "01" }, "delivery block"]
    ])("onCreateDeliveryPress warns and blocks when order has %s", (_label, props, expectedText) => {
        controller.onInit();
        controller._openCreateDeliveryDialog = jest.fn();

        controller.onCreateDeliveryPress(makeOrderEvent(props));
        expect(MockMessageBox.warning).toHaveBeenCalledWith(expect.stringContaining(expectedText));
        expect(controller._openCreateDeliveryDialog).not.toHaveBeenCalled();
    });

    test("onCancelCreateDelivery closes the dialog if loaded", () => {
        const mockDialog = { close: jest.fn() };
        controller._pCreateDeliveryDialog = Promise.resolve(mockDialog);
        controller.onCancelCreateDelivery();
        return controller._pCreateDeliveryDialog.then(() => {
            expect(mockDialog.close).toHaveBeenCalled();
        });
    });

    test("onConfirmCreateDelivery validates and creates outbound delivery", async () => {
        controller.onInit();
        const dialogModel = mockView.getModel("deliveryDialog");
        dialogModel.setProperty("/salesOrder", "5000104");
        dialogModel.setProperty("/shippingPoint", "1120");
        dialogModel.setProperty("/deliveryDate", "2026-09-20");
        dialogModel.setProperty("/idempotencyKey", "sd-dlv-test0001");

        controller.onCancelCreateDelivery = jest.fn();
        controller.onRefresh = jest.fn();
        controller._setDialogBusy = jest.fn();

        await controller.onConfirmCreateDelivery();

        expect(MockOutboundDeliveryService.createOutboundDelivery).toHaveBeenCalledWith({
            salesOrder: "5000104",
            shippingPoint: "1120",
            deliveryDate: "2026-09-20",
            idempotencyKey: "sd-dlv-test0001"
        });
        expect(controller.onCancelCreateDelivery).toHaveBeenCalled();
        expect(MockMessageBox.success).toHaveBeenCalledWith(
            expect.stringContaining("13000526"),
            expect.any(Object)
        );
    });

    test("onConfirmCreateDelivery shows warning to check VL03N when no delivery number returned", async () => {
        controller.onInit();
        const dialogModel = mockView.getModel("deliveryDialog");
        dialogModel.setProperty("/salesOrder", "5000104");
        dialogModel.setProperty("/shippingPoint", "1120");
        dialogModel.setProperty("/deliveryDate", "2026-09-20");

        MockOutboundDeliveryService.createOutboundDelivery.mockResolvedValueOnce("");
        controller.onCancelCreateDelivery = jest.fn();
        controller.onRefresh = jest.fn();
        controller._setDialogBusy = jest.fn();

        await controller.onConfirmCreateDelivery();

        expect(controller.onCancelCreateDelivery).toHaveBeenCalled();
        expect(MockMessageBox.warning).toHaveBeenCalledWith(
            expect.stringContaining("VL03N"),
            expect.any(Object)
        );
    });

    test("onConfirmCreateDelivery blocks resubmission after an unconfirmed outcome", async () => {
        controller.onInit();
        const dialogModel = mockView.getModel("deliveryDialog");
        dialogModel.setProperty("/salesOrder", "5000104");
        dialogModel.setProperty("/shippingPoint", "1120");
        dialogModel.setProperty("/deliveryDate", "2026-09-20");

        MockOutboundDeliveryService.createOutboundDelivery.mockRejectedValueOnce(
            new Error("Delivery save NOT confirmed after timeout. Check it in SAP before retrying.")
        );

        await controller.onConfirmCreateDelivery();
        await Promise.resolve();
        await Promise.resolve();

        expect(dialogModel.getProperty("/submitBlocked")).toBe(true);
        expect(MockMessageBox.error).toHaveBeenCalledWith(expect.stringContaining("NOT confirmed"));
        expect(MockOutboundDeliveryService.createOutboundDelivery).toHaveBeenCalledTimes(1);

        await controller.onConfirmCreateDelivery();

        expect(MockMessageBox.warning).toHaveBeenCalledWith(expect.stringContaining("NOT confirmed"));
        expect(MockOutboundDeliveryService.createOutboundDelivery).toHaveBeenCalledTimes(1);
    });

    test("onConfirmCreateDelivery ignores double clicks while busy", async () => {
        controller.onInit();
        const dialogModel = mockView.getModel("deliveryDialog");
        dialogModel.setProperty("/salesOrder", "5000104");
        dialogModel.setProperty("/shippingPoint", "1120");
        controller._bDialogBusy = true;

        await controller.onConfirmCreateDelivery();

        expect(MockOutboundDeliveryService.createOutboundDelivery).not.toHaveBeenCalled();
    });

    test("onConfirmCreateDelivery shows ordinary errors without blocking submit", async () => {
        controller.onInit();
        const dialogModel = mockView.getModel("deliveryDialog");
        dialogModel.setProperty("/salesOrder", "5000104");
        dialogModel.setProperty("/shippingPoint", "1120");

        MockOutboundDeliveryService.createOutboundDelivery.mockRejectedValueOnce(new Error("Shipping point invalid"));

        await controller.onConfirmCreateDelivery();
        await Promise.resolve();
        await Promise.resolve();

        expect(dialogModel.getProperty("/submitBlocked")).toBeUndefined();
        expect(MockMessageBox.error).toHaveBeenCalledWith("Shipping point invalid");
    });
});
