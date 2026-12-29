'use strict';

const {
    MockJSONModel,
    MockMessageToast,
    MockCustomerReturnService,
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
            expect(createModel.getProperty("/Items").length).toBe(1);
            // Nothing is guessed: the user enters every business value.
            for (const path of ["ReturnsOrderReason", "SalesOrganization", "DistributionChannel", "OrganizationDivision",
                "Items/0/Material", "Items/0/OrderQuantity", "Items/0/OrderQuantityUnit", "Items/0/ProductionPlant", "Items/0/StorageLocation"]) {
                expect(createModel.getProperty("/" + path)).toBe("");
            }
            expect(models["plants"].getData()).toEqual([]);
            expect(models["returnReasons"].getData()).toEqual([]);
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

    test("drop-down lists that start empty do not pick their first entry", () => {
        const view = require("fs").readFileSync(require.resolve("../../../app/fiori-app/webapp/modules/sd/customer-return/view/CreateCustomerReturn.view.xml"), "utf8");
        for (const path of ["/ReturnsOrderReason", "ProductionPlant", "ReturnReason"]) {
            expect(view).toContain(`selectedKey="{createReturnModel>${path}}" forceSelection="false"`);
        }
    });

    test("tells the user when reasons or plants cannot be read", async () => {
        controller.onInit();
        MockMessageToast.show.mockClear();
        MockCustomerReturnService.getPlants.mockRejectedValueOnce(new Error("SAP down"));
        controller._loadConfigData();
        await new Promise((resolve) => setImmediate(resolve));
        expect(MockMessageToast.show).toHaveBeenCalledWith("msgReturnListLoadFailed");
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

        test("a changed reference document replaces the old one on the items, by typing, value help or clearing", () => {
            controller.onInit();
            const createModel = models["createReturnModel"];
            const type = (value) => controller.onReferenceDocChange({ getParameter: () => value });
            const refs = () => createModel.getProperty("/Items").map((it) => it.ReferenceSDDocument);

            type("31000108");
            createModel.setProperty("/ReferenceSDDocument", "31000108");
            controller.onAddReturnItem();
            createModel.getProperty("/Items").push({ ReferenceSDDocument: "77" }); // entered on the item by the user
            expect(refs()).toEqual(["31000108", "31000108", "77"]);

            controller._onSelectReferenceDoc("5000446", []);
            expect(refs()).toEqual(["5000446", "5000446", "77"]);
            type("");
            expect(refs()).toEqual(["", "", "77"]);

            type("5000446");
            controller._resetModel();
            createModel.setProperty("/Items/0/ReferenceSDDocument", "5000446");
            type("31000108");
            expect(refs()).toEqual(["5000446"]); // entered by the user in the new form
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
            createModel.setProperty("/SoldToParty", "10082");
            controller.onCustomerChange(oEvent);

            await Promise.resolve();
            await Promise.resolve();

            expect(MockCustomerReturnService.getCustomers).toHaveBeenCalledWith("10082", 1);
            expect(createModel.getProperty("/SoldToPartyName")).toBe("Sample Healthcare Limited");
        });

        test("onCustomerChange never leaves the previous customer's name, nor takes a late answer for it", async () => {
            controller.onInit();
            const createModel = models["createReturnModel"];
            createModel.setProperty("/SoldToPartyName", "Previous customer");
            createModel.setProperty("/SoldToParty", "10082");
            controller.onCustomerChange({ getParameter: () => "10082" });
            expect(createModel.getProperty("/SoldToPartyName")).toBe("");
            createModel.setProperty("/SoldToParty", "10629");
            await new Promise((resolve) => setImmediate(resolve));
            expect(createModel.getProperty("/SoldToPartyName")).toBe("");
        });

        test("onCustomerChange clears SoldToPartyName when empty", () => {
            controller.onInit();
            const createModel = models["createReturnModel"];
            createModel.setProperty("/SoldToPartyName", "Sample");

            const oEvent = {
                getParameter: jest.fn().mockReturnValue("")
            };
            controller.onCustomerChange(oEvent);

            expect(createModel.getProperty("/SoldToPartyName")).toBe("");
        });
    });

});
