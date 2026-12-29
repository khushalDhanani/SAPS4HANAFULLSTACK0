'use strict';

const {
    MockMessageToast,
    MockCustomData,
    MockCustomerReturnService,
    createControllerContext
} = require('./createCustomerReturnHelper');

describe('CreateCustomerReturn Controller — value help & items', () => {
    let controller, models;

    beforeEach(() => {
        ({ controller, models } = createControllerContext());
    });

    describe("Value Help Dialogs", () => {
        test("onCustomerValueHelp opens dialog, searches, and sets customer on confirm", async () => {
            controller.onInit();
            controller.onCustomerValueHelp();

            expect(controller._oCustomerSelectDialog).toBeDefined();
            expect(controller._oCustomerSelectDialog.open).toHaveBeenCalled();
            expect(MockCustomerReturnService.getCustomers).toHaveBeenCalled();

            const createModel = models["createReturnModel"];
            const oSelected = {
                getCells: () => [
                    { getTitle: () => "10082" },
                    { getText: () => "Sample Healthcare Limited" },
                    { getText: () => "Mumbai" }
                ]
            };
            controller._oCustomerSelectDialog.opts.confirm({
                getParameter: () => oSelected
            });

            expect(createModel.getProperty("/SoldToParty")).toBe("10082");
            expect(createModel.getProperty("/SoldToPartyName")).toBe("Sample Healthcare Limited");
        });

        test("onMaterialValueHelp opens dialog, searches, and sets material on active item context", async () => {
            controller.onInit();
            const oSource = {
                getBindingContext: () => ({
                    getPath: () => "/Items/0"
                })
            };
            const oEvent = { getSource: () => oSource };
            controller.onMaterialValueHelp(oEvent);

            expect(controller._oMaterialSelectDialog).toBeDefined();
            expect(controller._oMaterialSelectDialog.open).toHaveBeenCalled();
            expect(MockCustomerReturnService.getMaterials).toHaveBeenCalled();

            const createModel = models["createReturnModel"];
            const oSelected = {
                getCells: () => [
                    { getTitle: () => "4000000001" },
                    { getText: () => "X-265 Active Substance" }
                ]
            };
            controller._oMaterialSelectDialog.opts.confirm({
                getParameter: () => oSelected
            });

            expect(createModel.getProperty("/Items/0/Material")).toBe("4000000001");
        });

        test("onReferenceDocValueHelp opens dialog, searches, and populates header and items", async () => {
            controller.onInit();
            controller.onReferenceDocValueHelp();

            expect(controller._oRefDocSelectDialog).toBeDefined();
            expect(controller._oRefDocSelectDialog.open).toHaveBeenCalled();
            // The form starts with the category "Invoice".
            expect(MockCustomerReturnService.getReferenceDocuments.mock.calls[0][3]).toBe("M");

            const createModel = models["createReturnModel"];
            const mockCustomData = new MockCustomData({
                value: {
                    SoldToParty: "10082",
                    SDDocumentCategory: "M",
                    SalesOrganization: "1000",
                    DistributionChannel: "10",
                    Division: "52"
                }
            });
            const oSelected = {
                getCells: () => [
                    { getTitle: () => "31000007" },
                    { getText: () => "Invoice" },
                    { getText: () => "10082" },
                    { getText: () => "1000/10/52" }
                ],
                getCustomData: () => [mockCustomData]
            };
            controller._oRefDocSelectDialog.opts.confirm({
                getParameter: () => oSelected
            });

            expect(createModel.getProperty("/ReferenceSDDocument")).toBe("31000007");
            expect(createModel.getProperty("/SoldToParty")).toBe("10082");
            expect(createModel.getProperty("/ReferenceSDDocumentCategory")).toBe("M");
            expect(createModel.getProperty("/SalesOrganization")).toBe("1000");
            expect(createModel.getProperty("/DistributionChannel")).toBe("10");
            expect(createModel.getProperty("/OrganizationDivision")).toBe("52");
            expect(createModel.getProperty("/Items/0/ReferenceSDDocument")).toBe("31000007");
        });
    });

    test("customer and reference document leave the user's material and plant alone", () => {
        controller.onInit();
        const createModel = models["createReturnModel"];
        controller._onSelectReferenceDoc("31000007", []);
        controller.onCustomerChange({ getParameter: () => "10135" });
        expect(createModel.getProperty("/Items/0/Material")).toBe("");

        createModel.setProperty("/Items", [{ Material: "M1", ProductionPlant: "2000" }]);
        controller._onSelectReferenceDoc("31000007", []);
        expect(createModel.getProperty("/Items/0")).toEqual({ Material: "M1", ProductionPlant: "2000", ReferenceSDDocument: "31000007" });
    });

    describe("Item Management", () => {
        test("onAddReturnItem and onDeleteReturnItem manipulate items list", () => {
            controller.onInit();
            const createModel = models["createReturnModel"];
            expect(createModel.getProperty("/Items").length).toBe(1);

            controller.onAddReturnItem();
            expect(createModel.getProperty("/Items").length).toBe(2);
            expect(createModel.getProperty("/Items")[1]).toMatchObject({ ItemIndex: 2, OrderQuantity: "", OrderQuantityUnit: "", ProductionPlant: "", StorageLocation: "" });

            createModel.setProperty("/Items/1/Material", "M2");
            const deleteRow = (index) => controller.onDeleteReturnItem({
                getParameter: () => ({ getBindingContext: () => ({ getPath: () => "/Items/" + index }) })
            });
            deleteRow(0);
            expect(createModel.getProperty("/Items")).toMatchObject([{ ItemIndex: 1, Material: "M2" }]);

            // Cannot delete last remaining item
            deleteRow(0);
            expect(createModel.getProperty("/Items").length).toBe(1);
            expect(MockMessageToast.show).toHaveBeenCalled();
        });
    });

});
