'use strict';

const {
    MockMessageBox,
    MockBusyIndicator,
    MockCustomerReturnService,
    createControllerContext
} = require('./createCustomerReturnHelper');

describe('CreateCustomerReturn Controller — submission', () => {
    let controller, mockRouter, models;

    beforeEach(() => {
        ({ controller, mockRouter, models } = createControllerContext());
    });

    describe("Create Return Submission", () => {
        test("onConfirmCreateReturn rejects when SoldToParty is missing", () => {
            controller.onInit();
            const createModel = models["createReturnModel"];
            createModel.setProperty("/SoldToParty", "");

            controller.onConfirmCreateReturn();

            expect(MockMessageBox.error).toHaveBeenCalled();
            expect(MockCustomerReturnService.createCustomerReturn).not.toHaveBeenCalled();
        });

        test("onConfirmCreateReturn rejects when Material is missing", () => {
            controller.onInit();
            const createModel = models["createReturnModel"];
            createModel.setProperty("/SoldToParty", "10082");
            createModel.setProperty("/Items", [{ Material: "" }]);

            controller.onConfirmCreateReturn();

            expect(MockMessageBox.error).toHaveBeenCalled();
            expect(MockCustomerReturnService.createCustomerReturn).not.toHaveBeenCalled();
        });

        function fillValidReturn(createModel) {
            createModel.setProperty("/SoldToParty", " 10082 ");
            createModel.setProperty("/ReturnsOrderReason", "101");
            createModel.setProperty("/PurchaseOrderByCustomer", " PO-1 ");
            createModel.setProperty("/ReferenceSDDocument", "31000007");
            createModel.setProperty("/CustomerReturnDate", "2026-10-29");
            createModel.setProperty("/SalesOrganization", "1000");
            createModel.setProperty("/DistributionChannel", "10");
            createModel.setProperty("/OrganizationDivision", "52");
            createModel.setProperty("/Items", [
                {
                    Material: "4000000001",
                    OrderQuantity: "10.000",
                    OrderQuantityUnit: "KG",
                    ProductionPlant: "1110",
                    StorageLocation: "FG01"
                }
            ]);
        }

        test("onConfirmCreateReturn sends the form values to the service, trimmed and with item references filled in", () => {
            controller.onInit();
            fillValidReturn(models["createReturnModel"]);

            controller.onConfirmCreateReturn();

            expect(MockCustomerReturnService.createCustomerReturn).toHaveBeenCalledTimes(1);
            expect(MockCustomerReturnService.createCustomerReturn).toHaveBeenCalledWith({
                CustomerReturnType: "ZRET",
                SoldToParty: "10082",
                ReturnsOrderReason: "101",
                ReferenceSDDocument: "31000007",
                ReferenceSDDocumentCategory: "M",
                SalesOrganization: "1000",
                DistributionChannel: "10",
                OrganizationDivision: "52",
                CustomerReturnDate: "2026-10-29",
                PurchaseOrderByCustomer: "PO-1",
                Items: [{
                    Material: "4000000001",
                    OrderQuantity: 10,
                    OrderQuantityUnit: "KG",
                    ProductionPlant: "1110",
                    StorageLocation: "FG01",
                    ReturnReason: "101",
                    ReferenceSDDocument: "31000007",
                    ReferenceSDDocumentItem: "000010"
                }]
            }, expect.stringMatching(/^sd-ret-/));
        });

        test("a repeat of the same form sends the same key; a form opened again gets a new one", () => {
            controller.onInit();
            for (const reopen of [false, false, true]) {
                if (reopen) controller._resetModel();
                fillValidReturn(models["createReturnModel"]);
                controller.onConfirmCreateReturn();
            }
            const keys = MockCustomerReturnService.createCustomerReturn.mock.calls.map((call) => call[1]);
            expect(keys[1]).toBe(keys[0]);
            expect(keys[2]).not.toBe(keys[0]);
        });

        test.each([
            ["/Items/0/OrderQuantity", ""], ["/Items/0/OrderQuantity", "0"], ["/Items/0/OrderQuantityUnit", " "],
            ["/Items/0/ProductionPlant", ""], ["/Items/1", { Material: "" }], ["/SalesOrganization", ""],
            ["/PurchaseOrderByCustomer", ""], ["/PurchaseOrderByCustomer", " "]
        ])("sends nothing instead of filling in a value when %s is %j", (path, value) => {
            controller.onInit();
            fillValidReturn(models["createReturnModel"]);
            models["createReturnModel"].setProperty(path, value);
            MockCustomerReturnService.createCustomerReturn.mockClear();

            controller.onConfirmCreateReturn();

            expect(MockMessageBox.error).toHaveBeenCalledWith("msgCreateReturnValidationFailed");
            expect(MockCustomerReturnService.createCustomerReturn).not.toHaveBeenCalled();
        });

        test("an empty sales area is sent empty, so the server reads it from SAP", () => {
            controller.onInit();
            fillValidReturn(models["createReturnModel"]);
            ["SalesOrganization", "DistributionChannel", "OrganizationDivision"].forEach((f) => models["createReturnModel"].setProperty("/" + f, ""));
            MockCustomerReturnService.createCustomerReturn.mockClear();

            controller.onConfirmCreateReturn();

            expect(MockCustomerReturnService.createCustomerReturn.mock.calls[0][0]).toMatchObject({ SalesOrganization: "", DistributionChannel: "", OrganizationDivision: "" });
        });

        test("a blank storage location stays blank", () => {
            controller.onInit();
            fillValidReturn(models["createReturnModel"]);
            models["createReturnModel"].setProperty("/Items/0/StorageLocation", "");
            MockCustomerReturnService.createCustomerReturn.mockClear();

            controller.onConfirmCreateReturn();

            expect(MockCustomerReturnService.createCustomerReturn.mock.calls[0][0].Items[0].StorageLocation).toBe("");
        });

        test("onConfirmCreateReturn shows the SAP return number on success and navigates back when closed", async () => {
            controller.onInit();
            fillValidReturn(models["createReturnModel"]);

            controller.onConfirmCreateReturn();
            expect(MockBusyIndicator.show).toHaveBeenCalledWith(0);

            await Promise.resolve();
            await Promise.resolve();

            expect(MockBusyIndicator.hide).toHaveBeenCalledTimes(1);
            expect(MockMessageBox.success).toHaveBeenCalledWith("msgReturnCreatedSuccess 4500099", expect.any(Object));
            expect(mockRouter.navTo).toHaveBeenCalledWith("customerReturns", {}, true);
        });

        test("a return SAP saved without some entries shows a warning that names them, not plain success", async () => {
            controller.onInit();
            fillValidReturn(models["createReturnModel"]);
            MockMessageBox.success.mockClear();
            MockMessageBox.warning = jest.fn();
            MockCustomerReturnService.createCustomerReturn.mockResolvedValueOnce({ CustomerReturn: "4500099", NotSentToSap: ["ReturnsOrderReason", "StorageLocation"] });

            controller.onConfirmCreateReturn();
            await Promise.resolve();
            await Promise.resolve();

            expect(MockMessageBox.success).not.toHaveBeenCalled();
            const [sText, mOptions] = MockMessageBox.warning.mock.calls[0];
            ["msgReturnCreatedNotSent", "4500099", "lblReturnReason", "colReturnStorageLocation"].forEach((s) => expect(sText).toContain(s));
            mOptions.onClose();
            expect(mockRouter.navTo).toHaveBeenCalledWith("customerReturns", {}, true);
        });

        test("onConfirmCreateReturn names a missing price and price parts that were not copied", async () => {
            controller.onInit();
            fillValidReturn(models["createReturnModel"]);
            MockMessageBox.warning = jest.fn();
            MockCustomerReturnService.createCustomerReturn.mockResolvedValueOnce({ CustomerReturn: "4500099", NotSentToSap: ["Price", "PriceParts"] });

            controller.onConfirmCreateReturn();
            await Promise.resolve();
            await Promise.resolve();

            const [sText] = MockMessageBox.warning.mock.calls[0];
            ["msgReturnCreatedNotSent", "lblReturnPrice", "lblReturnPriceParts"].forEach((s) => expect(sText).toContain(s));
        });

        test("onConfirmCreateReturn turns submit off after a not-confirmed answer, so a second press sends nothing", async () => {
            controller.onInit();
            const createModel = models["createReturnModel"];
            createModel.setProperty("/SoldToParty", "10082");
            createModel.setProperty("/ReturnsOrderReason", "101");
            createModel.setProperty("/PurchaseOrderByCustomer", " PO-1 ");
            createModel.setProperty("/Items", [{ Material: "4000000001", OrderQuantity: "10", OrderQuantityUnit: "KG", ProductionPlant: "1110" }]);
            MockCustomerReturnService.createCustomerReturn.mockClear();
            MockCustomerReturnService.createCustomerReturn.mockRejectedValueOnce(new Error("SAP did not answer this request, so the result is NOT confirmed: it may have been saved. Check it in SAP before trying again."));

            controller.onConfirmCreateReturn();
            await Promise.resolve();
            await Promise.resolve();

            expect(createModel.getProperty("/submitBlocked")).toBe(true);
            expect(MockMessageBox.error.mock.calls[0][0]).toContain("SAP did not answer this request, so the result is NOT confirmed: it may have been saved. Check it in SAP before trying again.");
            expect(MockMessageBox.error.mock.calls[0][0]).not.toContain("msgCreateReturnFailed");

            controller.onConfirmCreateReturn();

            expect(MockCustomerReturnService.createCustomerReturn).toHaveBeenCalledTimes(1);
        });

        test("onConfirmCreateReturn shows the backend error text in MessageBox.error and stays on the form", async () => {
            controller.onInit();
            const createModel = models["createReturnModel"];
            createModel.setProperty("/SoldToParty", "10082");
            createModel.setProperty("/ReturnsOrderReason", "101");
            createModel.setProperty("/PurchaseOrderByCustomer", " PO-1 ");
            createModel.setProperty("/Items", [{ Material: "4000000001", OrderQuantity: "10", OrderQuantityUnit: "KG", ProductionPlant: "1110" }]);

            MockCustomerReturnService.createCustomerReturn.mockRejectedValueOnce(new Error("SAP Backend 500 error"));

            controller.onConfirmCreateReturn();

            expect(MockBusyIndicator.show).toHaveBeenCalled();

            await Promise.resolve();
            await Promise.resolve();

            expect(MockBusyIndicator.hide).toHaveBeenCalledTimes(1);
            expect(MockMessageBox.error).toHaveBeenCalledWith("msgCreateReturnFailed SAP Backend 500 error", expect.any(Object));
            expect(mockRouter.navTo).not.toHaveBeenCalled();
        });
    });
});
