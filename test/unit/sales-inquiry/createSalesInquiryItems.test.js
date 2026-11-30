'use strict';

/**
 * Unit Tests for Create Sales Inquiry Controller - Line Items & Calculations
 * (CreateSalesInquiry.controller.js)
 */

const { createTestContext } = require('./createSalesInquiryHelper');

describe("Create Sales Inquiry Controller - Line Items & Calculations", () => {
    let ctx;
    let controller;
    let mockSalesInquiryService;

    beforeEach(() => {
        ctx = createTestContext();
        controller = ctx.controller;
        mockSalesInquiryService = ctx.mockSalesInquiryService;
    });

    describe("Line Items Management & Live Calculations", () => {
        it("onAddItem adds a new line item with 10-increment numbering", () => {
            controller.onAddItem();
            const aItems = ctx.mockModel.getProperty("/items");
            expect(aItems.length).toBe(2);
            expect(aItems[1].SalesInquiryItem).toBe("000020");
        });

        it("onDeleteItem removes the line, renumbers the rest and recalculates the total", () => {
            ctx.mockModel.setProperty("/items/0/OrderQuantity", 2);
            ctx.mockModel.setProperty("/items/0/NetPriceAmount", 100);
            controller.onAddItem();
            ctx.mockModel.setProperty("/items/1/OrderQuantity", 3);
            ctx.mockModel.setProperty("/items/1/NetPriceAmount", 10);

            const oEvent = {
                getParameter: () => ({
                    getBindingContext: () => ({ getPath: () => "/items/0" })
                })
            };
            controller.onDeleteItem(oEvent);
            expect(ctx.mockModel.getProperty("/items").length).toBe(1);
            expect(ctx.mockModel.getProperty("/items/0/SalesInquiryItem")).toBe("000010");
            expect(ctx.mockModel.getProperty("/header/TotalNetAmount")).toBe("30.00");
        });

        it("onItemMaterialLiveChange updates model property and clears error state without HTTP call", () => {
            const oEvent = {
                getSource: () => ({
                    getBindingContext: () => ({ getPath: () => "/items/0" })
                }),
                getParameter: () => "1000000003"
            };

            ctx.mockModel.setProperty("/items/0/errors/Material", { state: "Error", text: "Material is required" });
            controller.onItemMaterialLiveChange(oEvent);

            expect(ctx.mockModel.getProperty("/items/0/Material")).toBe("1000000003");
            expect(ctx.mockModel.getProperty("/items/0/errors/Material/state")).toBe("None");
            expect(mockSalesInquiryService.getMaterialDetails).not.toHaveBeenCalled();
        });

        it("onItemCalculationChange syncs input value and calculates totals in real time", () => {
            ctx.mockModel.setProperty("/items/0/OrderQuantity", 5);
            ctx.mockModel.setProperty("/items/0/NetPriceAmount", 100);

            const oEvent = {
                getSource: () => ({
                    getBindingContext: () => ({ getPath: () => "/items/0" }),
                    getBindingPath: () => "NetPriceAmount",
                    getValue: () => "200"
                })
            };

            controller.onItemCalculationChange(oEvent);
            expect(ctx.mockModel.getProperty("/items/0/NetPriceAmount")).toBe("200");
            expect(ctx.mockModel.getProperty("/items/0/NetAmount")).toBe("1000.00");
            expect(ctx.mockModel.getProperty("/header/TotalNetAmount")).toBe("1000.00");
        });

        it("onItemMaterialSelect applies Material details and unit from master data", async () => {
            mockSalesInquiryService.getMaterialUnit.mockResolvedValue("KG");

            const oEvent = {
                getSource: () => ({
                    getBindingContext: () => ({ getPath: () => "/items/0" })
                }),
                getParameter: () => ({
                    getKey: () => "1000000003",
                    getText: () => "1000000003",
                    getAdditionalText: () => "Polypropylene Resin (KG)",
                    getBindingContext: () => ({
                        getObject: () => ({
                            Material: "1000000003",
                            Material_Text: "Polypropylene Resin",
                            MaterialBaseUnit: "KG"
                        })
                    })
                })
            };

            controller.onItemMaterialSelect(oEvent);
            expect(ctx.mockModel.getProperty("/items/0/Material")).toBe("1000000003");
            expect(ctx.mockModel.getProperty("/items/0/SalesInquiryItemText")).toBe("Polypropylene Resin");
            expect(ctx.mockModel.getProperty("/items/0/OrderQuantityUnit")).toBe("KG");

            // Selecting a different material afterward must update description and not show stale data
            const oEvent2 = {
                getSource: () => ({
                    getBindingContext: () => ({ getPath: () => "/items/0" })
                }),
                getParameter: () => ({
                    getKey: () => "4000000002",
                    getText: () => "4000000002",
                    getBindingContext: () => ({
                        getObject: () => ({
                            Material: "4000000002",
                            MaterialName: "High Density Polyethylene",
                            MaterialBaseUnit: "TO"
                        })
                    })
                })
            };

            controller.onItemMaterialSelect(oEvent2);
            expect(ctx.mockModel.getProperty("/items/0/Material")).toBe("4000000002");
            expect(ctx.mockModel.getProperty("/items/0/SalesInquiryItemText")).toBe("High Density Polyethylene");
            expect(ctx.mockModel.getProperty("/items/0/OrderQuantityUnit")).toBe("TO");
        });

        it("onItemMaterialSelect fallback handles missing binding context without ReferenceError", () => {
            const oEvent = {
                getSource: () => ({
                    getBindingContext: () => ({ getPath: () => "/items/0" })
                }),
                getParameter: () => ({
                    getBindingContext: () => null,
                    getCells: () => [
                        { getText: () => "4000000003" },
                        { getText: () => "Fallback Polymer Description" }
                    ]
                })
            };

            controller.onItemMaterialSelect(oEvent);
            expect(ctx.mockModel.getProperty("/items/0/Material")).toBe("4000000003");
            expect(ctx.mockModel.getProperty("/items/0/SalesInquiryItemText")).toBe("Fallback Polymer Description");
        });

        it("onItemMaterialChange fetches material details and updates description", async () => {
            mockSalesInquiryService.getMaterialDetails.mockResolvedValue({
                Material: "4000000005",
                MaterialName: "Custom Spec Chemical",
                MaterialBaseUnit: "L"
            });

            const oEvent = {
                getSource: () => ({
                    getBindingContext: () => ({ getPath: () => "/items/0" }),
                    getValue: () => "4000000005"
                })
            };

            controller.onItemMaterialChange(oEvent);
            expect(ctx.mockModel.getProperty("/items/0/Material")).toBe("4000000005");

            await Promise.resolve();
            await Promise.resolve();

            expect(ctx.mockModel.getProperty("/items/0/SalesInquiryItemText")).toBe("Custom Spec Chemical");
            expect(ctx.mockModel.getProperty("/items/0/OrderQuantityUnit")).toBe("L");
        });
    });
});
