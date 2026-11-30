'use strict';

/**
 * Unit Tests for Create Sales Inquiry Controller - Incompletion & Validation
 * (CreateSalesInquiry.controller.js)
 */

const { createTestContext } = require('./createSalesInquiryHelper');

describe("Create Sales Inquiry Controller - Incompletion & Validation", () => {
    let ctx;
    let controller;
    let mockControls;
    let mockMessageToast;
    let SalesInquiryModel;

    beforeEach(() => {
        ctx = createTestContext();
        controller = ctx.controller;
        mockControls = ctx.mockControls;
        mockMessageToast = ctx.mockMessageToast;
        SalesInquiryModel = ctx.SalesInquiryModel;
    });

    function setupCompleteDocument(m) {
        m.setProperty("/header/SalesInquiryType", "ZIN");
        m.setProperty("/header/SalesOrganization", "1000");
        m.setProperty("/header/DistributionChannel", "10");
        m.setProperty("/header/OrganizationDivision", "52");
        m.setProperty("/header/TransactionCurrency", "INR");
        m.setProperty("/header/SoldToParty", "10135");
        m.setProperty("/items/0/Material", "1000000003");
        m.setProperty("/items/0/OrderQuantity", 10);
        m.setProperty("/items/0/OrderQuantityUnit", "KG");
        m.setProperty("/items/0/Plant", "1120");
    }

    describe("Incompletion Log & Message Popover (No ReferenceError)", () => {
        it("onCheckIncompletion lists a missing mandatory header field in the message popover", () => {
            controller.onCheckIncompletion();
            expect(controller._oMessagePopover.getModel().getData()).toContainEqual({
                type: "Error",
                title: "Sold-to Party is mandatory",
                subtitle: "Header: SoldToParty"
            });
            expect(mockMessageToast.show).not.toHaveBeenCalled();
        });

        it("onCheckIncompletion lists a value SAP requires but the form cannot enforce as a warning", () => {
            setupCompleteDocument(ctx.mockModel);
            ctx.mockModel.setProperty("/header/PortOfLoading", "INMAA");
            ctx.mockModel.setProperty("/header/PortOfDischarge", "ESBCN");
            ctx.mockModel.setProperty("/header/ContactPerson", "25116");

            controller.onCheckIncompletion();

            expect(controller._oMessagePopover.getModel().getData()).toEqual([{
                type: "Warning",
                title: "Customer Group 2 is missing",
                subtitle: "Required by SAP; not yet supported by the SAP inquiry service, maintain directly in SAP after creation"
            }]);
        });

        it("onCheckIncompletion shows the complete toast and no popover when nothing is missing", () => {
            setupCompleteDocument(ctx.mockModel);
            ctx.mockModel.setProperty("/header/CustomerGroup2", "SEA");
            ctx.mockModel.setProperty("/header/PortOfLoading", "INMAA");
            ctx.mockModel.setProperty("/header/PortOfDischarge", "ESBCN");
            ctx.mockModel.setProperty("/header/ContactPerson", "25116");

            controller.onCheckIncompletion();

            expect(mockMessageToast.show).toHaveBeenCalledWith("Document is complete. No incompletions detected.");
            expect(controller._oMessagePopover).toBeUndefined();
        });

        it("onMessageButtonPress lists header and item errors with where they apply", () => {
            SalesInquiryModel.validateForm(ctx.mockModel);

            controller.onMessageButtonPress();

            const aMessages = controller._oMessagePopover.getModel().getData();
            expect(aMessages).toContainEqual({ type: "Error", title: "Sold-to Party is mandatory", subtitle: "Header: SoldToParty" });
            expect(aMessages).toContainEqual({ type: "Error", title: "Material is required", subtitle: "Item 1: Material" });
        });

        it("onMessageButtonPress opens the popover on the messages button after its 50 ms delay", (done) => {
            SalesInquiryModel.validateForm(ctx.mockModel);

            controller.onMessageButtonPress();
            expect(controller._oMessagePopover.isOpen()).toBe(false);

            setTimeout(() => {
                expect(controller._oMessagePopover.isOpen()).toBe(true);
                expect(controller._oMessagePopover._anchor).toBe(mockControls.btnInquiryMessages);
                done();
            }, 60);
        });
    });
});
