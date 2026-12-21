/**
 * Create Sales Order: values of a previous customer or sales area never stay in the order
 * (CreateSalesOrderPartnerManager.js, SalesOrderModel.js, modules/sd/common/CustomerValues.js).
 */

const { MockJSONModel } = require("../sales-inquiry/createSalesInquiryHelper");

const mockSalesOrderService = { getCustomerDefaults: jest.fn() };
const models = {};
const mockView = { getModel: (name) => models[name] };
let SalesOrderModel;
let controller;

beforeAll(() => {
    global.sap = { ui: { define: (deps, factory) => factory(MockJSONModel) } };
    SalesOrderModel = require("../../../app/fiori-app/webapp/modules/sd/sales-order/model/SalesOrderModel");
    const { createCreateSalesOrderPartnerManager } = require("../../../app/fiori-app/webapp/modules/sd/sales-order/controller/CreateSalesOrderPartnerManager");
    controller = createCreateSalesOrderPartnerManager({ SalesOrderModel, SalesOrderService: mockSalesOrderService, MessageBox: { warning: jest.fn(), error: jest.fn() }, MessageToast: { show: jest.fn() } });
    controller.getView = () => mockView;
});

const start = () => { models.newOrder = SalesOrderModel.createInitialModel("khushal"); };

describe("changing the customer or sales area", () => {
    const CUSTOMER_A = { Customer: "10135", CustomerName: "A", validForSalesArea: true, PaymentTerms: "PT01", Incoterms: "CIF", IncotermsLocation1: "Mumbai", SalesOffice: "1010", Currency: "USD" };
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    const header = () => mockView.getModel("newOrder").getProperty("/header");
    async function choose(customer, answer) {
        mockView.getModel("newOrder").setProperty("/header/SoldToParty", customer);
        mockSalesOrderService.getCustomerDefaults.mockReturnValueOnce(answer);
        controller.onSoldToPartyChange();
        await settle();
    }

    test("nothing of the previous customer is left when the new one has no values in SAP", async () => {
        start();
        await choose("10135", Promise.resolve(CUSTOMER_A));
        expect(header()).toMatchObject({ PaymentTerms: "PT01", INCO1: "CIF", SalesOffice: "1010", TransactionCurrency: "USD" });
        const oModel = mockView.getModel("newOrder");
        oModel.setProperty("/header/ContactPerson", "25116");
        oModel.setProperty("/modifiedFields/ContactPerson", true);
        oModel.setProperty("/header/ShipToParty", "10136");

        await choose("10629", Promise.resolve({ Customer: "10629", CustomerName: "B", validForSalesArea: true }));

        expect(header()).toMatchObject({ CustomerName: "B", PaymentTerms: "", Incoterms: "", INCO1: "", IncotermsLocation1: "", INCO2_L: "", SalesOffice: "", TransactionCurrency: "", ContactPerson: "", ShipToParty: "" });
        expect(JSON.stringify(SalesOrderModel.buildPayload(oModel))).not.toMatch(/PT01|CIF|Mumbai|25116|10136/);
    });

    test("nor when the new customer cannot be read, or the customer is emptied", async () => {
        start();
        await choose("10135", Promise.resolve(CUSTOMER_A));
        await choose("10629", Promise.reject(new Error("SAP down")));
        expect(header()).toMatchObject({ CustomerName: "", PaymentTerms: "", INCO1: "" });
        await choose("10135", Promise.resolve(CUSTOMER_A));
        mockView.getModel("newOrder").setProperty("/header/SoldToParty", "");
        controller.onSoldToPartyChange();
        expect(header()).toMatchObject({ PaymentTerms: "", SalesOffice: "" });
    });

    test("another sales area of the same customer replaces the terms and keeps what the user entered", async () => {
        start();
        await choose("10135", Promise.resolve(CUSTOMER_A));
        const oModel = mockView.getModel("newOrder");
        oModel.setProperty("/header/ContactPerson", "25116");
        oModel.setProperty("/header/IncotermsLocation1", "Hamburg");
        oModel.setProperty("/modifiedFields/IncotermsLocation1", true);
        await choose("10135", Promise.resolve({ ...CUSTOMER_A, PaymentTerms: "PT02" }));
        expect(header()).toMatchObject({ PaymentTerms: "PT02", ContactPerson: "25116", IncotermsLocation1: "Hamburg" });
    });

    test("a late answer for the previous customer is ignored", async () => {
        start();
        let answerA;
        await choose("10135", new Promise((resolve) => { answerA = resolve; }));
        await choose("10629", Promise.resolve({ Customer: "10629", CustomerName: "B", validForSalesArea: true, PaymentTerms: "PT09" }));
        answerA({ ...CUSTOMER_A, validForSalesArea: false });
        await settle();
        expect(header()).toMatchObject({ CustomerName: "B", PaymentTerms: "PT09" });
        expect(mockView.getModel("newOrder").getProperty("/errors/SoldToParty/state")).toBe("None");
    });
});
