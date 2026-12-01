'use strict';

const {
    mockMessageBox,
    mockMessageToast,
    mockCustomerReturnService,
    mockSelectDialog,
    createControllerContext
} = require('./createCustomerReturnHelper');

describe('CreateCustomerReturn Controller — lifecycle & form', () => {
    let controller, mockView, mockRouter, mockRoute, models;

    beforeEach(() => {
        ({ controller, mockView, mockRouter, mockRoute, models } = createControllerContext());
    });

    describe("Initialization & Lifecycle", () => {
        test("onInit sets up initial models and registers route pattern matched", () => {
            controller.onInit();

            expect(mockView.setModel).toHaveBeenCalledWith(expect.any(MockJSONModel), "createReturnModel");
            expect(mockView.setModel).toHaveBeenCalledWith(expect.any(MockJSONModel), "returnReasons");
            expect(mockView.setModel).toHaveBeenCalledWith(expect.any(MockJSONModel), "documentTypes");
            expect(mockView.setModel).toHaveBeenCalledWith(expect.any(MockJSONModel), "plants");

            expect(mockRouter.getRoute).toHaveBeenCalledWith("createCustomerReturn");
            expect(mockRoute.attachPatternMatched).toHaveBeenCalled();

            const createModel = models["createReturnModel"];
            expect(createModel.getProperty("/CustomerReturnType")).toBe("ZRET");
            expect(createModel.getProperty("/ReturnsOrderReason")).toBe("101");
            expect(createModel.getProperty("/Items").length).toBe(1);
        });

        test("_onRouteMatched resets model and calls _loadConfigData", async () => {
            controller.onInit();
            const createModel = models["createReturnModel"];
            createModel.setProperty("/SoldToParty", "99999");

            controller._onRouteMatched();

            expect(createModel.getProperty("/SoldToParty")).toBe("");
            expect(MockCustomerReturnService.getReturnReasons).toHaveBeenCalled();
            expect(MockCustomerReturnService.getDocumentTypes).toHaveBeenCalled();
            expect(MockCustomerReturnService.getPlants).toHaveBeenCalled();

            await Promise.resolve();
            await Promise.resolve();
        });
    });

    describe("Navigation", () => {
        test("onNavBack navigates to customerReturns route", () => {
            controller.onInit();
            controller.onNavBack();
            expect(mockRouter.navTo).toHaveBeenCalledWith("customerReturns", {}, true);
        });
    });

    describe("Form Field Changes", () => {
        test("onCategoryChange clears ReferenceSDDocument when category is empty", () => {
            controller.onInit();
            const createModel = models["createReturnModel"];
            createModel.setProperty("/ReferenceSDDocument", "31000007");
            createModel.setProperty("/Items", [{ ReferenceSDDocument: "31000007" }]);

            const oEvent = {
                getParameter: jest.fn().mockReturnValue({ getKey: () => "" })
            };
            controller.onCategoryChange(oEvent);

            expect(createModel.getProperty("/ReferenceSDDocument")).toBe("");
            expect(createModel.getProperty("/Items")[0].ReferenceSDDocument).toBe("");
        });

        test("onReferenceDocChange updates ReferenceSDDocument on all items", () => {
            controller.onInit();
            const createModel = models["createReturnModel"];
            createModel.setProperty("/Items", [{ ReferenceSDDocument: "" }]);

            const oEvent = {
                getParameter: jest.fn().mockReturnValue("31000007")
            };
            controller.onReferenceDocChange(oEvent);

            expect(createModel.getProperty("/Items")[0].ReferenceSDDocument).toBe("31000007");
        });

        test("onHeaderReasonChange updates ReturnReason on items", () => {
            controller.onInit();
            const createModel = models["createReturnModel"];

            const oEvent = {
                getParameter: jest.fn().mockReturnValue({ getKey: () => "102" })
            };
            controller.onHeaderReasonChange(oEvent);

            expect(createModel.getProperty("/Items")[0].ReturnReason).toBe("102");
        });

        test("onCustomerChange fetches customer name and updates SoldToPartyName", async () => {
            controller.onInit();
            const createModel = models["createReturnModel"];

            const oEvent = {
                getParameter: jest.fn().mockReturnValue("10082")
            };
            controller.onCustomerChange(oEvent);

            await Promise.resolve();
            await Promise.resolve();

            expect(MockCustomerReturnService.getCustomers).toHaveBeenCalledWith("10082", 1);
            expect(createModel.getProperty("/SoldToPartyName")).toBe("Bajaj Healthcare Limited");
        });

        test("onCustomerChange clears SoldToPartyName when empty", () => {
            controller.onInit();
            const createModel = models["createReturnModel"];
            createModel.setProperty("/SoldToPartyName", "Bajaj");

            const oEvent = {
                getParameter: jest.fn().mockReturnValue("")
            };
            controller.onCustomerChange(oEvent);

            expect(createModel.getProperty("/SoldToPartyName")).toBe("");
        });
    });

});
