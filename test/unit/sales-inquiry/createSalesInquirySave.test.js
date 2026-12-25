'use strict';

/**
 * Unit Tests for Create Sales Inquiry Controller - Submission & Save Flow
 * (CreateSalesInquiry.controller.js)
 */

const { createTestContext } = require('./createSalesInquiryHelper');

describe("Create Sales Inquiry Controller - Submission & Save Flow", () => {
    let ctx;
    let controller;
    let mockSalesInquiryService;
    let mockMessageBox;
    let mockBusyIndicator;
    let mockRouter;

    beforeEach(() => {
        ctx = createTestContext();
        controller = ctx.controller;
        mockSalesInquiryService = ctx.mockSalesInquiryService;
        mockMessageBox = ctx.mockMessageBox;
        mockBusyIndicator = ctx.mockBusyIndicator;
        mockRouter = ctx.mockRouter;
    });

    function setupValidHeader(m) {
        m.setProperty("/header/SalesInquiryType", "ZIN");
        m.setProperty("/header/SalesOrganization", "1000");
        m.setProperty("/header/DistributionChannel", "10");
        m.setProperty("/header/OrganizationDivision", "52");
        m.setProperty("/header/TransactionCurrency", "INR");
    }

    function setupSavableInquiry(m) {
        setupValidHeader(m);
        m.setProperty("/header/SoldToParty", "10135");
        m.setProperty("/items/0/Material", "1000000003");
        m.setProperty("/items/0/OrderQuantity", 10);
        m.setProperty("/items/0/OrderQuantityUnit", "KG");
        m.setProperty("/items/0/Plant", "1120");
        m.setProperty("/items/0/NetPriceAmount", "50.00");
    }

    async function saveSuccessfully(sInquiry) {
        mockSalesInquiryService.createSalesInquiry.mockResolvedValue(sInquiry);
        controller.onSave();
        await Promise.resolve();
        await Promise.resolve();
        return mockMessageBox.success.mock.calls[0][1];
    }

    describe("Submission & Save Flow", () => {
        it("onSave blocks when incomplete and opens message popover", () => {
            ctx.mockModel.setProperty("/header/SoldToParty", "");
            const popoverSpy = jest.spyOn(controller, "onMessageButtonPress");
            controller.onSave();
            expect(popoverSpy).toHaveBeenCalled();
            expect(mockSalesInquiryService.createSalesInquiry).not.toHaveBeenCalled();
        });

        it("onSave blocks when item Plant is empty and highlights Plant with error state", () => {
            setupValidHeader(ctx.mockModel);
            ctx.mockModel.setProperty("/header/SoldToParty", "10135");
            ctx.mockModel.setProperty("/items/0/Material", "1000000003");
            ctx.mockModel.setProperty("/items/0/OrderQuantity", 10);
            ctx.mockModel.setProperty("/items/0/OrderQuantityUnit", "KG");
            ctx.mockModel.setProperty("/items/0/Plant", "");
            const popoverSpy = jest.spyOn(controller, "onMessageButtonPress");

            controller.onSave();

            expect(popoverSpy).toHaveBeenCalled();
            expect(mockSalesInquiryService.createSalesInquiry).not.toHaveBeenCalled();
            const aItems = ctx.mockModel.getProperty("/items");
            expect(aItems[0].errors.Plant.state).toBe("Error");
            expect(aItems[0].errors.Plant.text).toContain("Plant is required for each line item");
        });

        it("onSave sends the form values to the service once", async () => {
            setupSavableInquiry(ctx.mockModel);

            await saveSuccessfully("10000005");

            expect(mockSalesInquiryService.createSalesInquiry).toHaveBeenCalledTimes(1);
            const oPayload = mockSalesInquiryService.createSalesInquiry.mock.calls[0][0];
            expect(oPayload.header).toMatchObject({
                SalesInquiryType: "ZIN",
                SalesOrganization: "1000",
                DistributionChannel: "10",
                OrganizationDivision: "52",
                SoldToParty: "10135",
                TransactionCurrency: "INR"
            });
            expect(oPayload.items).toHaveLength(1);
            expect(oPayload.items[0]).toMatchObject({
                SalesInquiryItem: "000010",
                Material: "1000000003",
                OrderQuantity: 10,
                OrderQuantityUnit: "KG",
                Plant: "1120",
                NetPriceAmount: 50
            });
        });

        it("onSave shows the SAP number in a success dialog and hides the busy indicator", async () => {
            setupSavableInquiry(ctx.mockModel);

            await saveSuccessfully("10000005");

            expect(mockBusyIndicator.show).toHaveBeenCalledWith(0);
            expect(mockBusyIndicator.hide).toHaveBeenCalledTimes(1);
            expect(mockMessageBox.success).toHaveBeenCalledWith(
                "Sales Inquiry 10000005 has been successfully created.",
                expect.objectContaining({
                    title: "Sales Inquiry Created",
                    actions: ["Display Inquiry", "Create Another", "Close"]
                })
            );
        });

        it("onSave success dialog: Create Another blanks the form", async () => {
            ctx.controller._resetModel(false);
            setupSavableInquiry(ctx.mockModel);
            const oDialog = await saveSuccessfully("10000005");

            const sKey = mockSalesInquiryService.createSalesInquiry.mock.calls[0][1];
            expect(sKey).toMatch(/^sd-inq-/);

            oDialog.onClose("Create Another");

            expect(ctx.mockModel.getProperty("/header/SoldToParty")).toBe("");
            expect(ctx.mockModel.getProperty("/items/0/Material")).toBe("");
            expect(ctx.mockModel.getProperty("/idempotencyKey")).toMatch(/^sd-inq-/);
            expect(ctx.mockModel.getProperty("/idempotencyKey")).not.toBe(sKey);
        });

        it("onSave success dialog: Display Inquiry opens the created inquiry", async () => {
            setupSavableInquiry(ctx.mockModel);
            const oDialog = await saveSuccessfully("10000005");

            oDialog.onClose("Display Inquiry");

            expect(mockRouter.navTo).toHaveBeenCalledWith("salesInquiryDetail", { SalesInquiry: "10000005" });
        });

        it("onSave success dialog: Close returns to the inquiry list", async () => {
            setupSavableInquiry(ctx.mockModel);
            const oDialog = await saveSuccessfully("10000005");

            oDialog.onClose("Close");

            expect(mockRouter.navTo).toHaveBeenCalledWith("salesInquiries");
        });

        it("onSave handles backend rejection gracefully", async () => {
            setupValidHeader(ctx.mockModel);
            ctx.mockModel.setProperty("/header/SoldToParty", "10135");
            ctx.mockModel.setProperty("/items/0/Material", "1000000003");
            ctx.mockModel.setProperty("/items/0/OrderQuantity", 10);
            ctx.mockModel.setProperty("/items/0/OrderQuantityUnit", "KG");
            ctx.mockModel.setProperty("/items/0/Plant", "1120");

            mockSalesInquiryService.createSalesInquiry.mockRejectedValue(new Error("Customer credit limit exceeded"));

            controller.onSave();
            await Promise.resolve();
            await Promise.resolve();

            expect(mockBusyIndicator.hide).toHaveBeenCalled();
            expect(ctx.mockModel.getProperty("/hasError")).toBe(true);
            expect(ctx.mockModel.getProperty("/errorMessage")).toContain("Customer credit limit exceeded");
            expect(mockMessageBox.error).toHaveBeenCalledWith(expect.stringContaining("Customer credit limit exceeded"));
        });

        it("onSave turns submit off after a not-confirmed answer, so a second press sends nothing", async () => {
            setupValidHeader(ctx.mockModel);
            ctx.mockModel.setProperty("/header/SoldToParty", "10135");
            ctx.mockModel.setProperty("/items/0/Material", "1000000003");
            ctx.mockModel.setProperty("/items/0/OrderQuantity", 10);
            ctx.mockModel.setProperty("/items/0/OrderQuantityUnit", "KG");
            ctx.mockModel.setProperty("/items/0/Plant", "1120");
            mockSalesInquiryService.createSalesInquiry.mockClear();
            mockSalesInquiryService.createSalesInquiry.mockRejectedValue(new Error("SAP did not answer this request, so the result is NOT confirmed: it may have been saved. Check it in SAP before trying again."));

            controller.onSave();
            await Promise.resolve();
            await Promise.resolve();

            expect(ctx.mockModel.getProperty("/submitBlocked")).toBe(true);
            expect(mockMessageBox.error).toHaveBeenCalledWith(expect.stringContaining("Create is turned off"));
            expect(mockMessageBox.error).toHaveBeenCalledWith(expect.not.stringContaining("Failed to create"));

            controller.onSave();

            expect(mockSalesInquiryService.createSalesInquiry).toHaveBeenCalledTimes(1);
        });

        it("onSave handles partial backend creation with warning and navigation to detail", async () => {
            setupValidHeader(ctx.mockModel);
            ctx.mockModel.setProperty("/header/SoldToParty", "10135");
            ctx.mockModel.setProperty("/items/0/Material", "1000000003");
            ctx.mockModel.setProperty("/items/0/OrderQuantity", 10);
            ctx.mockModel.setProperty("/items/0/OrderQuantityUnit", "KG");
            ctx.mockModel.setProperty("/items/0/Plant", "1120");

            const partialErrMsg = "Sales Inquiry 1000529 was created in SAP S/4HANA, but adding item 000010 failed: Material blocked. Do not retry: check or complete inquiry 1000529 in SAP.";
            const partialError = new Error(partialErrMsg);
            partialError.SalesInquiry = "1000529";

            mockSalesInquiryService.createSalesInquiry.mockRejectedValue(partialError);

            controller.onSave();
            await Promise.resolve();
            await Promise.resolve();

            expect(mockBusyIndicator.hide).toHaveBeenCalled();
            expect(ctx.mockModel.getProperty("/hasError")).toBe(true);
            expect(ctx.mockModel.getProperty("/errorMessage")).toContain("1000529");
            expect(mockMessageBox.warning).toHaveBeenCalledWith(
                expect.stringContaining("1000529"),
                expect.objectContaining({
                    title: "Partial Creation in SAP",
                    actions: expect.arrayContaining(["Display Inquiry 1000529", "Close"])
                })
            );

            // Test navigation on "Display Inquiry 1000529"
            const warningConfig = mockMessageBox.warning.mock.calls[0][1];
            warningConfig.onClose("Display Inquiry 1000529");
            expect(mockRouter.navTo).toHaveBeenCalledWith("salesInquiryDetail", {
                SalesInquiry: "1000529"
            });
        });

        it("onSave partial creation: closing the warning blanks the form so the same inquiry cannot be resubmitted", async () => {
            setupSavableInquiry(ctx.mockModel);
            const partialError = new Error("Sales Inquiry 1000529 was created in SAP S/4HANA, but adding item 000010 failed");
            partialError.SalesInquiry = "1000529";
            mockSalesInquiryService.createSalesInquiry.mockRejectedValue(partialError);

            controller.onSave();
            await Promise.resolve();
            await Promise.resolve();
            mockMessageBox.warning.mock.calls[0][1].onClose("Close");

            expect(ctx.mockModel.getProperty("/header/SoldToParty")).toBe("");
            expect(ctx.mockModel.getProperty("/items/0/Material")).toBe("");
            expect(mockRouter.navTo).not.toHaveBeenCalled();
        });
    });
});
