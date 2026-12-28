"use strict";

const { MockMessageToast, MockCustomerReturnService, MockValueHelpService, createControllerContext } = require("./createCustomerReturnHelper");

const flush = () => new Promise(setImmediate);
const LINES = [
    { ReferenceSDDocumentItem: "000010", Material: "4000000181", OrderQuantity: 150, OrderQuantityUnit: "KG", ProductionPlant: "1130" },
    { ReferenceSDDocumentItem: "000030", Material: "4000000033", OrderQuantity: "2.500", OrderQuantityUnit: "KG", ProductionPlant: "1120" }
];

describe("CreateCustomerReturn: items taken over from the reference document", () => {
    let controller, model;
    const items = () => model.getProperty("/Items");
    const type = (value) => controller.onReferenceDocChange({ getParameter: () => value });

    beforeEach(() => {
        const context = createControllerContext();
        controller = context.controller;
        controller.onInit();
        model = context.models.createReturnModel;
        MockCustomerReturnService.getReferenceItems.mockResolvedValue(LINES);
    });

    test("the lines become the items, with SAP's item numbers; the storage location stays open", async () => {
        model.setProperty("/ReturnsOrderReason", "101");
        type("31000108");
        await flush();
        expect(MockCustomerReturnService.getReferenceItems).toHaveBeenCalledWith("31000108", "M");
        expect(items()).toMatchObject([
            { ItemIndex: 1, Material: "4000000181", OrderQuantity: 150, OrderQuantityUnit: "KG", ProductionPlant: "1130", StorageLocation: "", ReturnReason: "101", ReferenceSDDocument: "31000108", ReferenceSDDocumentItem: "000010" },
            { ItemIndex: 2, Material: "4000000033", OrderQuantity: 2.5, ReferenceSDDocumentItem: "000030" }
        ]);
    });

    test("items the user has entered are never replaced, also when the answer comes late", async () => {
        model.setProperty("/Items/0/Material", "M1");
        type("31000108");
        expect(MockCustomerReturnService.getReferenceItems).not.toHaveBeenCalled();

        model.setProperty("/Items/0/Material", "");
        type("31000109");
        model.setProperty("/Items/0/Material", "M2");
        await flush();
        expect(items()).toHaveLength(1);
        expect(items()[0].Material).toBe("M2");
    });

    test("another document replaces the lines; the answer for the earlier one is dropped", async () => {
        type("31000108");
        await flush();
        let answerFirst;
        MockCustomerReturnService.getReferenceItems.mockReturnValueOnce(new Promise((resolve) => { answerFirst = resolve; })).mockResolvedValueOnce([LINES[1]]);
        type("1");
        expect(items()).toMatchObject([{ Material: "", ReferenceSDDocument: "1" }]);
        type("2");
        await flush();
        answerFirst(LINES);
        await flush();
        expect(items()).toMatchObject([{ Material: "4000000033", ReferenceSDDocument: "2" }]);
    });

    test("no lines and a failed read are said, and nothing is read without a number", async () => {
        MockCustomerReturnService.getReferenceItems.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error("SAP is down"));
        type("99");
        await flush();
        expect(MockMessageToast.show).toHaveBeenLastCalledWith("msgReturnNoReferenceItems 99");
        type("98");
        await flush();
        expect(MockMessageToast.show).toHaveBeenLastCalledWith("msgReturnReferenceItemsFailed SAP is down");
        type("");
        expect(MockCustomerReturnService.getReferenceItems).toHaveBeenCalledTimes(2);
    });
});

describe("CreateCustomerReturn: value helps", () => {
    const setup = (path, plant) => {
        const { controller, models } = createControllerContext();
        controller.onInit();
        Object.assign(models.createReturnModel.getData(), { SalesOrganization: "1000", DistributionChannel: "10" });
        const input = {
            getModel: () => models.createReturnModel,
            getBindingContext: () => (plant === undefined ? undefined : { getProperty: () => plant }),
            getBinding: () => ({ getPath: () => path })
        };
        return { controller, input };
    };

    test.each([
        ["/SalesOrganizationVH", undefined, []],
        ["/DistributionChannelVH", undefined, [["SalesOrganization", "1000"]]],
        ["/DivisionVH", undefined, [["SalesOrganization", "1000"], ["DistributionChannel", "10"]]],
        ["/StorageLocationVH", "1130", [["Plant", "1130"]]],
        ["/StorageLocationVH", "", []]
    ])("%s (plant %p) offers only entries that fit the form", (path, plant, expected) => {
        const { controller, input } = setup(path, plant);
        controller.onSuggest({ getSource: () => input, getParameter: () => "x" });
        controller.onValueHelpRequest({ getSource: () => input });
        const suggested = MockValueHelpService.applySuggestionFilter.mock.calls[0];
        expect(suggested[1]).toBe("x");
        expect(suggested[2].map((f) => [f.path, f.value])).toEqual(expected);
        expect(MockValueHelpService.openValueHelp.mock.calls[0][3].map((f) => [f.path, f.value])).toEqual(expected);
    });
});
