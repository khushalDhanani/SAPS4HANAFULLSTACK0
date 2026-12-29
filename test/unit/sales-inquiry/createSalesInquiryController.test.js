'use strict';

/**
 * Unit Tests for Create Sales Inquiry Controller - Initialization & Setup
 * (CreateSalesInquiry.controller.js)
 */

const { createTestContext } = require('./createSalesInquiryHelper');

describe("Create Sales Inquiry Controller - Initialization & Setup", () => {
    let ctx;
    let controller;
    let mockView;
    let mockControls;
    let mockRouter;
    let mockSalesInquiryService;
    let mockMessageBox;

    beforeEach(() => {
        ctx = createTestContext();
        controller = ctx.controller;
        mockView = ctx.mockView;
        mockControls = ctx.mockControls;
        mockRouter = ctx.mockRouter;
        mockSalesInquiryService = ctx.mockSalesInquiryService;
        mockMessageBox = ctx.mockMessageBox;
    });

    describe("Initialization & Model Reset", () => {
        it("onInit attaches _onRouteMatched to the createSalesInquiry route", () => {
            controller.onInit();
            expect(mockRouter.getRoute).toHaveBeenCalledWith("createSalesInquiry");
            const oRoute = mockRouter.getRoute.mock.results[0].value;
            expect(oRoute.attachPatternMatched).toHaveBeenCalledWith(controller._onRouteMatched, controller);
        });

        it("onInit binds a new Draft newInquiry model to the view", () => {
            controller.onInit();
            expect(mockView.setModel).toHaveBeenCalledWith(ctx.mockModel, "newInquiry");
            expect(ctx.mockModel.getProperty("/header/StatusText")).toBe("Draft");
        });

        it("_loadConfigurationAndDefaults fills in no sales area and scopes the org filters before the refetch resolves", async () => {
            controller._oConfigData = {
                inquiryTypes: [{ SalesDocumentType: "ZIN" }],
                salesOrgs: [{ SalesOrganization: "1000" }],
                distChannels: [{ SalesOrganization: "1000", DistributionChannel: "10" }],
                divisions: [{ SalesOrganization: "1000", DistributionChannel: "10", Division: "52" }]
            };

            const pLoad = controller._loadConfigurationAndDefaults();
            expect(ctx.mockModel.getProperty("/header")).toMatchObject({ SalesInquiryType: "", SalesOrganization: "", DistributionChannel: "", OrganizationDivision: "" });
            await pLoad;

            ctx.mockModel.setProperty("/header/SalesOrganization", "1000");
            ctx.mockModel.setProperty("/header/DistributionChannel", "10");
            const pSecond = controller._loadConfigurationAndDefaults();
            expect(mockControls.inDistChannel.getBinding().filter).toHaveBeenCalledWith([
                { path: "SalesOrganization", op: "EQ", val: "1000" }
            ]);
            expect(mockControls.inDivision.getBinding().filter).toHaveBeenCalledWith([
                { path: "SalesOrganization", op: "EQ", val: "1000" },
                { path: "DistributionChannel", op: "EQ", val: "10" }
            ]);
            await pSecond;
        });
    });

    describe("Organizational Data & Suggestions Selection", () => {
        it("onInquiryTypeSelect stores the type and marks it user-modified", () => {
            const oEvent = {
                getParameter: (param) => param === "selectedItem" ? { getKey: () => "IN", getText: () => "IN" } : null
            };
            controller.onInquiryTypeSelect(oEvent);
            expect(ctx.mockModel.getProperty("/header/SalesInquiryType")).toBe("IN");
            expect(ctx.mockModel.getProperty("/userModified/SalesInquiryType")).toBe(true);
        });

        it("onInquiryTypeSelect validates the field: a blank selection is flagged as mandatory", () => {
            const oEvent = {
                getParameter: (param) => param === "selectedItem" ? { getKey: () => "", getText: () => "" } : null
            };
            controller.onInquiryTypeSelect(oEvent);
            expect(ctx.mockModel.getProperty("/errors/SalesInquiryType")).toEqual({ state: "Error", text: "SalesInquiryType is mandatory" });
        });

        it("onSalesOrgSelect stores the org and scopes the distribution channel suggestions to it", () => {
            const oEvent = {
                getParameter: (param) => param === "selectedItem" ? { getKey: () => "1000", getText: () => "1000" } : null
            };
            controller.onSalesOrgSelect(oEvent);
            expect(ctx.mockModel.getProperty("/header/SalesOrganization")).toBe("1000");
            expect(mockControls.inDistChannel.getBinding().filter).toHaveBeenCalledWith([
                { path: "SalesOrganization", op: "EQ", val: "1000" }
            ]);
        });

        it("onDistChannelSelect stores the channel and scopes the division suggestions to org and channel", () => {
            ctx.mockModel.setProperty("/header/SalesOrganization", "1000");
            const oEvent = {
                getParameter: (param) => param === "selectedItem" ? { getKey: () => "10", getText: () => "10" } : null
            };
            controller.onDistChannelSelect(oEvent);
            expect(ctx.mockModel.getProperty("/header/DistributionChannel")).toBe("10");
            expect(mockControls.inDivision.getBinding().filter).toHaveBeenCalledWith([
                { path: "SalesOrganization", op: "EQ", val: "1000" },
                { path: "DistributionChannel", op: "EQ", val: "10" }
            ]);
        });

        it("onDivisionSelect updates OrganizationDivision", () => {
            const oEvent = {
                getParameter: (param) => param === "selectedItem" ? { getKey: () => "52", getText: () => "52" } : null
            };
            controller.onDivisionSelect(oEvent);
            expect(ctx.mockModel.getProperty("/header/OrganizationDivision")).toBe("52");
        });
    });

    describe("Customer Derivations & Commercial Terms", () => {
        it("onSoldToPartySelect updates SoldToParty, derives customer data, and populates name", async () => {
            mockSalesInquiryService.getCustomerDefaults.mockResolvedValue({
                derived: true,
                CustomerName: "Example Chemicals Limited",
                City: "Mumbai",
                Country: "IN",
                ShipToParty: "10135",
                Currency: "INR"
            });

            const oEvent = {
                getParameter: (param) => param === "selectedItem" ? {
                    getKey: () => "10135",
                    getText: () => "10135",
                    getAdditionalText: () => "Example Chemicals Limited"
                } : null
            };

            controller.onSoldToPartySelect(oEvent);
            expect(ctx.mockModel.getProperty("/header/SoldToParty")).toBe("10135");

            // Allow promise resolution
            await Promise.resolve();
            await Promise.resolve();

            expect(ctx.mockModel.getProperty("/header/CustomerName")).toBe("Example Chemicals Limited");
            expect(ctx.mockModel.getProperty("/header/CustomerCity")).toBe("Mumbai");
        });

        it("onValidityDateChange sets error when End Date is before Start Date", () => {
            ctx.mockModel.setProperty("/header/BindingPeriodValidityStartDate", "2026-10-01");
            ctx.mockModel.setProperty("/header/BindingPeriodValidityEndDate", "2026-09-01");
            controller.onValidityDateChange();
            expect(ctx.mockModel.getProperty("/errors/BindingPeriodValidityEndDate/state")).toBe("Error");

            ctx.mockModel.setProperty("/header/BindingPeriodValidityEndDate", "2026-10-15");
            controller.onValidityDateChange();
            expect(ctx.mockModel.getProperty("/errors/BindingPeriodValidityEndDate/state")).toBe("None");
        });
    });

    describe("Cancel Flow", () => {
        it("onCancel prompts confirmation and navigates back on OK", () => {
            const navBackSpy = jest.spyOn(controller, "onNavBack");
            controller.onCancel();

            expect(mockMessageBox.confirm).toHaveBeenCalled();
            const confirmConfig = mockMessageBox.confirm.mock.calls[0][1];
            confirmConfig.onClose("OK");

            expect(navBackSpy).toHaveBeenCalledWith("salesInquiries");
        });
    });

    it("changing the customer leaves nothing of the previous one, also when the new one has no earlier documents", async () => {
        const settle = () => new Promise((resolve) => setImmediate(resolve));
        const choose = async (customer, answer) => {
            ctx.mockModel.setProperty("/header/SoldToParty", customer);
            mockSalesInquiryService.getCustomerDefaults.mockResolvedValueOnce(answer);
            controller.onSoldToPartyChange();
            await settle();
        };
        await choose("10135", { derived: true, CustomerName: "A", ShipToParty: "10136", Currency: "USD", SalesOffice: "1010", SalesOfficeName: "Office", SalesGroup: "100" });
        expect(ctx.mockModel.getProperty("/header")).toMatchObject({ ShipToParty: "10136", TransactionCurrency: "USD", SalesOffice: "1010" });
        await choose("10629", { derived: false, CustomerName: "B" });
        expect(ctx.mockModel.getProperty("/header")).toMatchObject({ CustomerName: "B", ShipToParty: "10629", TransactionCurrency: "", SalesOffice: "", SalesOfficeName: "", SalesGroup: "" });
    });
});
