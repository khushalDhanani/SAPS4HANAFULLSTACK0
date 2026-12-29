/**
 * Unit Tests for Create Sales Order Controller
 * (CreateSalesOrder.controller.js)
 */

let ControllerClass;
let SalesOrderModel;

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

const mockMessageBox = {
    success: jest.fn(),
    error: jest.fn(),
    warning: jest.fn(),
    confirm: jest.fn(),
    information: jest.fn(),
    Action: { OK: "OK" }
};

const mockMessageToast = {
    show: jest.fn()
};

class MockMessagePopover {
    constructor(config) {
        this.config = config || {};
        this._model = null;
        this._open = false;
    }
    setModel(model) {
        this._model = model;
    }
    getModel() {
        return this._model;
    }
    openBy(btn) {
        this._open = true;
        this._anchor = btn;
    }
    close() {
        this._open = false;
    }
    isOpen() {
        return this._open;
    }
    destroy() {
        this._open = false;
    }
}

class MockMessageItem {
    constructor(config) {
        this.config = config;
    }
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

const MockFilterOperator = {
    EQ: "EQ",
    Contains: "Contains"
};

const mockValueHelpService = {
    applySuggestionFilter: jest.fn(),
    openValueHelp: jest.fn()
};

const mockSalesOrderService = {
    loadConfiguration: jest.fn().mockResolvedValue({}),
    getCustomerDefaults: jest.fn().mockResolvedValue(null),
    getSalesOrderDefaults: jest.fn().mockResolvedValue(null),
    getMaterialDetails: jest.fn().mockResolvedValue(null),
    getMaterialUnit: jest.fn().mockResolvedValue(null),
    createSalesOrder: jest.fn().mockResolvedValue("5000465")
};

const MockBaseController = {
    prototype: {
        onNavBack: jest.fn()
    },
    extend: (name, proto) => {
        function Controller() {
            this.getText = (_key, _args, fallback) => fallback;
            this.blockSubmitIfNotConfirmed = require('../helpers/realBlockSubmit').realBlockSubmit();
            this.onNavBack = this.initCodeNames = this.trackInput = jest.fn();
            if (proto) {
                Object.assign(this, proto);
            }
        }
        return Controller;
    }
};

const mockRouter = {
    getRoute: jest.fn().mockReturnValue({
        attachPatternMatched: jest.fn()
    }),
    navTo: jest.fn()
};

beforeAll(() => {
    global.sap = {
        ui: {
            define: jest.fn((deps, factory) => {
                if (deps[0] === "sap/ui/model/json/JSONModel" && deps.indexOf("saps4hana/fiori/controller/BaseController") === -1) {
                    SalesOrderModel = factory(MockJSONModel);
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
                        SalesOrderModel,
                        mockValueHelpService,
                        mockSalesOrderService
                    );
                }
            })
        }
    };

    require("../../../app/fiori-app/webapp/modules/sd/sales-order/model/SalesOrderModel");
    require("../../../app/fiori-app/webapp/modules/sd/sales-order/controller/CreateSalesOrder.controller");
});

describe("CreateSalesOrder Controller", () => {
    let controller;
    let mockView;

    beforeEach(() => {
        jest.clearAllMocks();
        controller = new ControllerClass();

        const models = {};
        mockView = {
            setModel: jest.fn((m, name) => {
                models[name] = m;
            }),
            getModel: jest.fn((name) => models[name]),
            addDependent: jest.fn()
        };

        controller.getView = jest.fn().mockReturnValue(mockView);
        controller.getOwnerComponent = jest.fn().mockReturnValue({
            getRouter: () => mockRouter, setUnsavedInput: jest.fn(),
            getModel: (name) => {
                if (name === "auth") {
                    return new MockJSONModel({ user: { username: "sales_rep" } });
                }
                return null;
            }
        });
        controller.byId = jest.fn().mockReturnValue(null);
    });

    test("onInit binds the newOrder model to the view", () => {
        controller.onInit();
        expect(mockView.setModel).toHaveBeenCalledWith(expect.any(MockJSONModel), "newOrder");
        expect(mockView.getModel("newOrder").getProperty("/items")).toHaveLength(1);
    });

    test("onInit attaches _onRouteMatched to the createSalesOrder route", () => {
        controller.onInit();
        expect(mockRouter.getRoute).toHaveBeenCalledWith("createSalesOrder");
        const oRoute = mockRouter.getRoute.mock.results[0].value;
        expect(oRoute.attachPatternMatched).toHaveBeenCalledWith(controller._onRouteMatched, controller);
    });

    test("onAddItem appends a new item to the order items array", () => {
        controller.onInit();
        const oModel = mockView.getModel("newOrder");
        const initialCount = oModel.getProperty("/items").length;

        controller.onAddItem();
        const newCount = oModel.getProperty("/items").length;
        expect(newCount).toBe(initialCount + 1);

        const items = oModel.getProperty("/items");
        expect(items[items.length - 1].SalesOrderItem).toBe("20");
    });

    test("onDeleteItem removes an item but preserves minimum one item", () => {
        controller.onInit();
        const oModel = mockView.getModel("newOrder");

        // Attempt deleting when only 1 item exists
        const mockDeleteEvent = {
            getParameter: () => ({
                getBindingContext: () => ({ getPath: () => "/items/0" })
            })
        };
        controller.onDeleteItem(mockDeleteEvent);
        expect(mockMessageToast.show).toHaveBeenCalledWith("An order requires at least one line item.");
        expect(oModel.getProperty("/items")).toHaveLength(1);

        // Add an item then delete
        controller.onAddItem();
        expect(oModel.getProperty("/items")).toHaveLength(2);

        controller.onDeleteItem(mockDeleteEvent);
        expect(oModel.getProperty("/items")).toHaveLength(1);
    });

    function fillValidOrder(oModel) {
        oModel.setProperty("/header/SalesOrderType", "ZDOM");
        oModel.setProperty("/header/SalesOrganization", "1000");
        oModel.setProperty("/header/DistributionChannel", "10");
        oModel.setProperty("/header/OrganizationDivision", "52");
        oModel.setProperty("/header/TransactionCurrency", "INR");
        oModel.setProperty("/header/SoldToParty", "10135");
        oModel.setProperty("/header/PurchaseOrderNumber", "PO-AUTO-01");
        oModel.setProperty("/header/PaymentTerms", "0001");
        oModel.setProperty("/header/ContactPerson", "25116");
        oModel.setProperty("/items/0/Material", "4000000001");
        oModel.setProperty("/items/0/Plant", "1120");
        oModel.setProperty("/items/0/OrderQuantity", "5.000");
        oModel.setProperty("/items/0/OrderQuantityUnit", "KG");
    }

    test("onSave sends the form values to the service once", async () => {
        controller.onInit();
        fillValidOrder(mockView.getModel("newOrder"));

        controller.onSave();
        await Promise.resolve();
        await Promise.resolve();

        expect(mockSalesOrderService.createSalesOrder).toHaveBeenCalledTimes(1);
        const oPayload = mockSalesOrderService.createSalesOrder.mock.calls[0][0];
        expect(oPayload.header).toMatchObject({
            SalesOrderType: "ZDOM",
            SalesOrganization: "1000",
            DistributionChannel: "10",
            OrganizationDivision: "52",
            TransactionCurrency: "INR",
            SoldToParty: "10135",
            PurchaseOrderNumber: "PO-AUTO-01",
            PaymentTerms: "0001",
            PaymentTermCode: "0001",
            ContactPerson: "25116"
        });
        expect(oPayload.items).toHaveLength(1);
        expect(oPayload.items[0]).toMatchObject({
            SalesOrderItem: "10",
            Material: "4000000001",
            Plant: "1120",
            OrderQuantity: 5,
            OrderQuantityUnit: "KG"
        });
    });

    test("onSave shows the SAP order number in a success dialog", async () => {
        controller.onInit();
        fillValidOrder(mockView.getModel("newOrder"));

        controller.onSave();
        await Promise.resolve();
        await Promise.resolve();

        expect(mockMessageBox.success).toHaveBeenCalledWith(
            expect.stringContaining("5000465"),
            expect.objectContaining({ title: "Sales Order Created" })
        );
    });

    test("onSave warns about entries SAP did not get, but only those the user changed", async () => {
        controller.onInit();
        const oModel = mockView.getModel("newOrder");
        fillValidOrder(oModel);
        const save = async () => {
            [mockMessageBox.success, mockMessageBox.warning].forEach((m) => m.mockClear());
            mockSalesOrderService.createSalesOrder.mockImplementationOnce((_payload, _key, fnNotSent) => {
                fnNotSent(["Incoterms", "IncotermsLocation1"]);
                return Promise.resolve("5000465");
            });
            controller.onSave();
            await new Promise(setImmediate);
        };
        await save(); // customer defaults only: SAP uses the same source, nothing is lost
        expect(mockMessageBox.success).toHaveBeenCalledTimes(1);
        expect(mockMessageBox.warning).not.toHaveBeenCalled();
        oModel.setProperty("/modifiedFields/Incoterms", true);
        await save();
        expect(mockMessageBox.success).not.toHaveBeenCalled();
        expect(mockMessageBox.warning.mock.calls[0][0]).toMatch(/5000465[^]*did not receive: Incoterms\./);
    });

    test("onSave does not call the service when a required header field is empty", () => {
        controller.onInit();
        const oModel = mockView.getModel("newOrder");
        fillValidOrder(oModel);
        oModel.setProperty("/header/SoldToParty", "");

        controller.onSave();

        expect(mockSalesOrderService.createSalesOrder).not.toHaveBeenCalled();
        expect(oModel.getProperty("/errors/SoldToParty/state")).toBe("Error");
    });

    test("onSave does not call the service when an item has no plant", () => {
        controller.onInit();
        const oModel = mockView.getModel("newOrder");
        fillValidOrder(oModel);
        oModel.setProperty("/items/0/Plant", "");

        controller.onSave();

        expect(mockSalesOrderService.createSalesOrder).not.toHaveBeenCalled();
        expect(oModel.getProperty("/items/0/errors/Plant/state")).toBe("Error");
    });

    test("onSave treats a read-back mismatch as created: warns with the order number and resets the form", async () => {
        controller.onInit();
        const oModel = mockView.getModel("newOrder");
        oModel.setProperty("/header/SalesOrderType", "ZDOM");
        oModel.setProperty("/header/SalesOrganization", "1000");
        oModel.setProperty("/header/DistributionChannel", "10");
        oModel.setProperty("/header/OrganizationDivision", "52");
        oModel.setProperty("/header/TransactionCurrency", "INR");
        oModel.setProperty("/header/SoldToParty", "10135");
        oModel.setProperty("/header/PaymentTerms", "PT11");
        oModel.setProperty("/header/ContactPerson", "25116");
        oModel.setProperty("/items/0/Material", "4000000001");
        oModel.setProperty("/items/0/Plant", "1120");
        oModel.setProperty("/items/0/OrderQuantity", "5.000");
        oModel.setProperty("/items/0/OrderQuantityUnit", "KG");

        const oErr = new Error("Sales Order 5000999 created, but read-back verification failed: Payment Terms expected 'PT11' but found 'PT01'");
        oErr.code = "SALES_ORDER_CREATED_VERIFICATION_FAILED";
        oErr.status = 502;
        mockSalesOrderService.createSalesOrder.mockRejectedValueOnce(oErr);

        controller.onSave();
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(mockMessageBox.error).not.toHaveBeenCalled();
        expect(mockMessageBox.warning).toHaveBeenCalledWith(
            expect.stringContaining("5000999"),
            expect.objectContaining({ title: "Sales Order Created with Warnings" })
        );

        // Closing the dialog resets the form, so the same order cannot be submitted again.
        const oOptions = mockMessageBox.warning.mock.calls[0][1];
        oOptions.onClose("Close");
        expect(mockView.getModel("newOrder").getProperty("/header/SoldToParty")).toBe("");
        expect(mockRouter.navTo).not.toHaveBeenCalled();
    });

    it("onSave turns submit off after a not-confirmed answer, so a second press sends nothing", async () => {
        controller.onInit();
        const oModel = mockView.getModel("newOrder");
        oModel.setProperty("/header/SalesOrderType", "ZDOM");
        oModel.setProperty("/header/SalesOrganization", "1000");
        oModel.setProperty("/header/DistributionChannel", "10");
        oModel.setProperty("/header/OrganizationDivision", "52");
        oModel.setProperty("/header/TransactionCurrency", "INR");
        oModel.setProperty("/header/SoldToParty", "10135");
        oModel.setProperty("/header/PaymentTerms", "PT11");
        oModel.setProperty("/header/ContactPerson", "25116");
        oModel.setProperty("/items/0/Material", "4000000001");
        oModel.setProperty("/items/0/Plant", "1120");
        oModel.setProperty("/items/0/OrderQuantity", "5.000");
        oModel.setProperty("/items/0/OrderQuantityUnit", "KG");

        mockSalesOrderService.createSalesOrder.mockClear();
        mockSalesOrderService.createSalesOrder.mockRejectedValueOnce(new Error("SAP did not answer this request, so the result is NOT confirmed: it may have been saved. Check it in SAP before trying again."));

        controller.onSave();
        await new Promise((resolve) => setTimeout(resolve, 0));

        expect(oModel.getProperty("/submitBlocked")).toBe(true);
        expect(mockMessageBox.error.mock.calls[0][0]).toContain("Create is turned off");
        expect(mockMessageBox.error.mock.calls[0][0]).not.toContain("Failed to create");

        controller.onSave();

        expect(mockSalesOrderService.createSalesOrder).toHaveBeenCalledTimes(1);
    });

    test("_loadConfigurationAndDefaults loads server defaults and applies to empty fields", async () => {
        controller.onInit();
        mockSalesOrderService.getSalesOrderDefaults.mockResolvedValueOnce({
            SalesOrderType: "ZDOM",
            SalesOrganization: "1000",
            DistributionChannel: "10",
            OrganizationDivision: "52",
            TransactionCurrency: "INR",
            Plant: "1120",
            OrderQuantityUnit: "KG"
        });
        mockSalesOrderService.loadConfiguration.mockResolvedValueOnce({
            defaults: { Plant: "1120" }
        });

        await controller._loadConfigurationAndDefaults();

        const oModel = mockView.getModel("newOrder");
        expect(mockSalesOrderService.getSalesOrderDefaults).toHaveBeenCalled();
        expect(oModel.getProperty("/header/SalesOrderType")).toBe("ZDOM");
        expect(oModel.getProperty("/header/SalesOrganization")).toBe("1000");
        expect(oModel.getProperty("/items/0/Plant")).toBe("1120");
    });

    test("onSoldToPartyChange sets error state and displays warning dialog when customer is not maintained for sales area", async () => {
        controller.onInit();
        const oModel = mockView.getModel("newOrder");
        oModel.setProperty("/header/SalesOrganization", "1000");
        oModel.setProperty("/header/DistributionChannel", "10");
        oModel.setProperty("/header/OrganizationDivision", "52");
        oModel.setProperty("/header/SoldToParty", "10629");

        mockSalesOrderService.getCustomerDefaults.mockResolvedValueOnce({
            Customer: "10629",
            CustomerName: "EXAMPLE PHARMACEUTICAL INDUSTRIES LTD.",
            validForSalesArea: false,
            maintainedSalesAreasSummary: "1000 10 00",
            salesAreaError: "Sold-to party 10629 not maintained for sales area 1000 10 52"
        });

        controller.onSoldToPartyChange();
        await Promise.resolve();
        await Promise.resolve();

        expect(mockSalesOrderService.getCustomerDefaults).toHaveBeenCalledWith("10629", "1000", "10", "52");
        expect(oModel.getProperty("/errors/SoldToParty/state")).toBe("Error");
        expect(oModel.getProperty("/errors/SoldToParty/text")).toContain("10629");
        expect(mockMessageBox.warning).toHaveBeenCalledWith(
            expect.stringContaining("Sold-to party 10629"),
            expect.objectContaining({ title: "Customer Sales Area Mismatch" })
        );
    });

    test("onSoldToPartyChange clears error state and applies payment terms when customer is valid for sales area", async () => {
        controller.onInit();
        const oModel = mockView.getModel("newOrder");
        oModel.setProperty("/header/SalesOrganization", "1000");
        oModel.setProperty("/header/DistributionChannel", "10");
        oModel.setProperty("/header/OrganizationDivision", "52");
        oModel.setProperty("/header/SoldToParty", "10135");

        mockSalesOrderService.getCustomerDefaults.mockResolvedValueOnce({
            Customer: "10135",
            CustomerName: "Sample Laboratories Limited",
            validForSalesArea: true,
            PaymentTerms: "PT01"
        });

        controller.onSoldToPartyChange();
        await Promise.resolve();
        await Promise.resolve();

        expect(mockSalesOrderService.getCustomerDefaults).toHaveBeenCalledWith("10135", "1000", "10", "52");
        expect(oModel.getProperty("/errors/SoldToParty/state")).toBe("None");
        expect(oModel.getProperty("/header/PaymentTerms")).toBe("PT01");
    });
});
