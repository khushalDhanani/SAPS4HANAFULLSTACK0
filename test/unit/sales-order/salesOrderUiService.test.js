/**
 * Unit Tests for the Fiori SalesOrderService (app/.../sales-order/service/SalesOrderService.js)
 */

let SalesOrderService;
const mockODataClient = { post: jest.fn(), get: jest.fn() };

function MockFilter(path, operator, value1) {
    this.sPath = path;
    this.sOperator = operator;
    this.oValue1 = value1;
}
const MockFilterOperator = { EQ: "EQ", Contains: "Contains" };

beforeAll(() => {
    // Exercise the shared reader with mocked transport, rather than duplicating its logic.
    require('vm').runInNewContext(require('fs').readFileSync(
        require('path').resolve(__dirname, '../../../app/fiori-app/webapp/service/ODataClient.js'), 'utf8'), {
        sap: { ui: { define: (_deps, factory) => {
            mockODataClient.readEntitySet = factory({}).readEntitySet;
        } } }
    });
    global.sap = {
        ui: {
            define: function (deps, factory) {
                SalesOrderService = factory(mockODataClient, MockFilter, MockFilterOperator);
            }
        }
    };
    require("../../../app/fiori-app/webapp/modules/sd/sales-order/service/SalesOrderService");
});

describe("Fiori SalesOrderService", () => {
    beforeEach(() => jest.clearAllMocks());

    test("getMaterialDetails reads one row through the V4 list binding without passing $top as a binding parameter", async () => {
        const oContext = { getObject: () => ({ Material: "4000000001", MaterialName: "X-265", MaterialBaseUnit: "KG" }) };
        const oBinding = { requestContexts: jest.fn().mockResolvedValue([oContext]) };
        const oModel = { bindList: jest.fn().mockReturnValue(oBinding) };

        const oMaterial = await SalesOrderService.getMaterialDetails(oModel, " 4000000001 ");

        expect(oMaterial).toEqual({ Material: "4000000001", MaterialName: "X-265", MaterialBaseUnit: "KG" });
        const [sPath, , , aFilters, mParameters] = oModel.bindList.mock.calls[0];
        expect(sPath).toBe("/MaterialVH");
        expect(aFilters).toHaveLength(1);
        expect(aFilters[0].sPath).toBe("Material");
        expect(aFilters[0].oValue1).toBe("4000000001");
        expect(mParameters).toBeUndefined();
        expect(oBinding.requestContexts).toHaveBeenCalledWith(0, 1);
    });

    test("createSalesOrder returns the number and hands over the fields named in sap-messages", async () => {
        let ODataClient;
        const answer = (sHeader) => ({ ok: true, status: 200, headers: { get: (n) => (n === "sap-messages" ? sHeader : null) }, json: async () => ({ value: "5000465" }) });
        const fetchMock = jest.fn();
        require('vm').runInNewContext(require('fs').readFileSync(
            require('path').resolve(__dirname, '../../../app/fiori-app/webapp/service/ODataClient.js'), 'utf8'), {
            fetch: fetchMock, setTimeout, sap: { ui: { define: (_deps, factory) => { ODataClient = factory({}, {}, { HEADER: 'x-diagnostic-id' }); } } }
        });
        ODataClient.fetchCsrfToken = async () => "t";
        ODataClient.authHeaders = () => ({});
        mockODataClient.post.mockImplementation((...args) => ODataClient.post(...args));
        const create = async (sHeader) => {
            fetchMock.mockResolvedValueOnce(answer(sHeader));
            const fnNotSent = jest.fn();
            expect(await SalesOrderService.createSalesOrder({ header: {}, items: [] }, "key-1", fnNotSent)).toBe("5000465");
            return fnNotSent.mock.calls.map((c) => Array.from(c[0]));
        };

        expect(await create(JSON.stringify([{ code: "FIELD_NOT_SENT_TO_SAP", target: "Incoterms" }, { code: "OTHER", target: "x" }]))).toEqual([["Incoterms"]]);
        expect(await create(null)).toEqual([[]]);
        expect(await create("not json")).toEqual([[]]); // a broken header never turns a created order into a failure
        expect(fetchMock.mock.calls[0][1].headers["Idempotency-Key"]).toBe("key-1");
        mockODataClient.post.mockReset();
    });

    test("getMaterialDetails resolves null when nothing matches or the model is missing", async () => {
        const oBinding = { requestContexts: jest.fn().mockResolvedValue([]) };
        const oModel = { bindList: jest.fn().mockReturnValue(oBinding) };
        expect(await SalesOrderService.getMaterialDetails(oModel, "NOPE")).toBeNull();
        expect(await SalesOrderService.getMaterialDetails(oModel, "")).toBeNull();
    });

    test("_sanitizePayload keeps only the CAP OrderHeader / OrderItem fields (passes Incoterms, strips IncotermsClassification and UI state)", () => {
        const clean = SalesOrderService._sanitizePayload({
            header: {
                SalesOrderType: "ZDOM", SoldToParty: "10135", PaymentTerms: "0001", PaymentTermCode: "0001", ContactPerson: "25363",
                IncotermsClassification: "FOB", IncotermsLocation1: "Mumbai", StatusText: "Ready", CustomerCity: "Hyderabad"
            },
            items: [{ Material: "4000000001", OrderQuantity: 5, OrderQuantityUnit: "KG", Plant: "1120", errors: {} }]
        });
        expect(Object.keys(clean.header).sort()).toEqual(["ContactPerson", "Incoterms", "IncotermsLocation1", "PaymentTermCode", "PaymentTerms", "SalesOrderType", "SoldToParty"]);
        expect(clean.header.Incoterms).toBe("FOB");
        expect(clean.header.IncotermsLocation1).toBe("Mumbai");
        expect(clean.header.IncotermsClassification).toBeUndefined();
        expect(clean.items[0]).toEqual({ Material: "4000000001", OrderQuantity: 5, OrderQuantityUnit: "KG", Plant: "1120" });
    });

    test("_sanitizePayload normalizes INCO1 and INCO2 to Incoterms while preserving INCO1/INCO2 fields", () => {
        const clean = SalesOrderService._sanitizePayload({
            header: {
                SalesOrderType: "ZDOM", SoldToParty: "10135",
                INCO1: "CIF", INCO2: "Rotterdam"
            },
            items: []
        });
        expect(clean.header.INCO1).toBe("CIF");
        expect(clean.header.Incoterms).toBe("CIF");
        expect(clean.header.INCO2).toBe("Rotterdam");
        expect(clean.header.IncotermsLocation1).toBe("Rotterdam");
    });

    test("createSalesOrder posts the sanitized payload to the CAP action and returns the document number", async () => {
        mockODataClient.post.mockResolvedValue({ value: "5000501" });
        const sId = await SalesOrderService.createSalesOrder({ header: { SalesOrderType: "ZDOM", Foo: "x" }, items: [] });
        expect(sId).toBe("5000501");
        expect(mockODataClient.post).toHaveBeenCalledWith("/odata/v4/sales-order/createSalesOrder", { header: { SalesOrderType: "ZDOM" }, items: [] }, undefined, undefined);
    });
});
