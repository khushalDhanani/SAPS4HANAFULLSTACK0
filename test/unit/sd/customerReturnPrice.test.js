'use strict';

jest.mock('../../../srv/common/logger', () => () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }));
jest.mock('../../../srv/integration/s4hana/sd/customerSalesArea', () => ({
    resolveCustomerSalesArea: jest.fn().mockResolvedValue({ salesOrganization: '1000', distributionChannel: '10', division: '52' })
}));

const { priceFromReference, priceStored, readReferenceItems } = require('../../../srv/integration/s4hana/sd/customer-return/customerReturnPrice');
const { BAPI } = require('../../../srv/integration/s4hana/sd/customer-return/CustomerReturnRfcCreator');
const CustomerReturnWriter = require('../../../srv/integration/s4hana/sd/customer-return/CustomerReturnWriter');

const MAT = '000000004000000181';
const OTHER = '000000004000000200';
const row = (KPOSN, KBETR, over = {}) => ({ KPOSN, KSCHL: 'ZPR1', KBETR, WAERS: 'INR', KPEIN: '1', KMEIN: 'KG', KHERK: 'C', KSTAT: '', KINAK: '', ...over });

/** A small SAP: answers readTable from the given tables, filtered by the document or condition number. */
function sap(over = {}) {
    const tables = {
        T001W: [{ WERKS: '1130' }],
        VBRK: [{ VBELN: '0031000108', KUNAG: '0000010276', VBTYP: 'M', KNUMV: '0000006894' }],
        VBRP: [{ VBELN: '0031000108', POSNR: '000010', MATNR: OTHER }, { VBELN: '0031000108', POSNR: '000020', MATNR: MAT }],
        VBAK: [{ VBELN: '0005000446', KUNNR: '0000010276', VBTYP: 'C', KNUMV: '0000006862' }],
        VBAP: [{ VBELN: '0005000446', POSNR: '000010', MATNR: MAT }],
        PRCD_ELEMENTS: [
            { KNUMV: '0000006894', ...row('000010', '100.000000000') }, { KNUMV: '0000006894', ...row('000020', '6500.000000000') },
            { KNUMV: '0000006862', ...row('000010', '7000.000000000') }
        ],
        ...over
    };
    return {
        readTable: jest.fn(async (table, _fields, where) => {
            const [, field, value] = /^(VBELN|KNUMV|WERKS) = '([^']+)'/.exec(where[0]);
            return tables[table].filter((r) => r[field] === value);
        })
    };
}
const payload = (item = {}, over = {}) => ({
    CustomerReturnType: 'ZRET', SoldToParty: '10276', ReturnsOrderReason: '008', PurchaseOrderByCustomer: 'PO-9', CustomerReturnDate: '2026-12-25',
    ReferenceSDDocument: '31000108', ReferenceSDDocumentCategory: 'M',
    Items: [{ Material: '4000000181', OrderQuantity: 10, OrderQuantityUnit: 'KG', ProductionPlant: '1130', ReferenceSDDocumentItem: '000010', ...item }],
    ...over
});

describe('readReferenceItems', () => {
    const line = (POSNR, over = {}) => ({ VBELN: '0031000108', POSNR, MATNR: MAT, FKIMG: '150.000', VRKME: 'KG', WERKS: '1130', ...over });

    it('gives the lines with a material and a quantity, in the form the screen shows', async () => {
        const rfc = sap({ VBRP: [line('000010'), line('000020', { MATNR: '' }), line('000030', { FKIMG: '0.000' }), line('000040', { MATNR: 'AB-01' })] });
        await expect(readReferenceItems(rfc, '31000108', 'M')).resolves.toEqual([
            { ReferenceSDDocumentItem: '000010', Material: '4000000181', OrderQuantity: 150, OrderQuantityUnit: 'KG', ProductionPlant: '1130' },
            { ReferenceSDDocumentItem: '000040', Material: 'AB-01', OrderQuantity: 150, OrderQuantityUnit: 'KG', ProductionPlant: '1130' }
        ]);
    });

    it('finds an order although the form says invoice', async () => {
        const rfc = sap({ VBAP: [{ VBELN: '0005000446', POSNR: '000010', MATNR: MAT, KWMENG: '7.000', VRKME: 'KG', WERKS: '1120' }] });
        await expect(readReferenceItems(rfc, '5000446', 'M')).resolves.toMatchObject([{ OrderQuantity: 7, ProductionPlant: '1120' }]);
    });

    it('gives nothing for an empty or unknown number and refuses one that is not a number', async () => {
        await expect(readReferenceItems(sap(), ' ', 'M')).resolves.toEqual([]);
        await expect(readReferenceItems(sap(), '99', undefined)).resolves.toEqual([]);
        await expect(readReferenceItems(sap(), "1' OR", 'M')).rejects.toThrow(/Reference document is missing or invalid/);
    });

    it('is offered by the adapter through its RFC client', async () => {
        const { CustomerReturnAdapter } = jest.requireActual('../../../srv/integration/s4hana/sd/customer-return/CustomerReturnAdapter');
        const adapter = new CustomerReturnAdapter({ client: {}, rfcClient: sap({ VBRP: [line('000010')] }) });
        await expect(adapter.getReferenceItems({ document: '31000108', category: 'M' })).resolves.toHaveLength(1);
        await expect(adapter.getReferenceItems()).resolves.toEqual([]);
    });
});

describe('priceFromReference', () => {
    it('takes the price of the invoice line with this material, not of the line with the form\'s row number', async () => {
        const out = await priceFromReference(sap(), payload());
        expect(out.prices).toEqual([{ COND_TYPE: 'ZPR1', COND_VALUE: '6500.000000000', CURRENCY: 'INR', COND_UNIT: 'KG', COND_P_UNT: '1' }]);
        expect(out.payload.Items[0]).toMatchObject({ ReferenceSDDocument: '31000108', ReferenceSDDocumentItem: '000020', ReferenceSDDocumentCategory: 'M' });
        expect(out.otherPriceParts).toBe(false);
    });

    it('finds a sales order and corrects a missing or wrong document category from SAP', async () => {
        for (const category of ['', 'M', 'C']) {
            const out = await priceFromReference(sap(), payload({}, { ReferenceSDDocument: '5000446', ReferenceSDDocumentCategory: category }));
            expect(out.prices[0].COND_VALUE).toBe('7000.000000000');
            expect(out.payload.ReferenceSDDocumentCategory).toBe('C');
        }
    });

    it('reads each reference document once and gives an item without a reference no price', async () => {
        const rfc = sap();
        const items = [{ Material: '4000000181', ReferenceSDDocument: '31000108' }, { Material: '4000000200', ReferenceSDDocument: '31000108' }, { Material: '4000000181' }];
        const out = await priceFromReference(rfc, payload({}, { ReferenceSDDocument: '', Items: items }));
        expect(out.prices.map((p) => p && p.COND_VALUE)).toEqual(['6500.000000000', '100.000000000', null]);
        expect(rfc.readTable.mock.calls.filter(([t]) => t === 'VBRK')).toHaveLength(1);
        expect(out.payload.Items[2]).toBe(items[2]);
    });

    it.each([
        ['another customer', {}, {}, { SoldToParty: '10999' }, /belongs to another customer/],
        ['an unknown document', {}, {}, { ReferenceSDDocument: '99' }, /was not found in SAP as an invoice or a sales order/],
        ['a document of another kind', { VBRK: [{ VBELN: '0031000108', KUNAG: '0000010276', VBTYP: 'O', KNUMV: '0000006894' }] }, {}, {}, /was not found/],
        ['a document number that is not a number', {}, {}, { ReferenceSDDocument: "1' OR" }, /Reference document is missing or invalid/],
        ['a material that is not in the document', {}, { Material: '4000000999' }, {}, /is not in reference document 31000108/],
        ['a line without a price', { PRCD_ELEMENTS: [] }, {}, {}, /has no sales price/],
        ['an inactive or statistical price', { PRCD_ELEMENTS: [{ KNUMV: '0000006894', ...row('000020', '5', { KINAK: 'Y' }) }, { KNUMV: '0000006894', ...row('000020', '5', { KSTAT: 'X' }) }] }, {}, {}, /has no sales price/]
    ])('refuses %s with a 400', async (_l, tables, item, over, msg) => {
        await expect(priceFromReference(sap(tables), payload(item, over))).rejects.toMatchObject({ status: 400, message: expect.stringMatching(msg) });
    });

    it('accepts a material on several lines at one price and refuses it at different prices', async () => {
        const VBRP = ['000010', '000020'].map((POSNR) => ({ VBELN: '0031000108', POSNR, MATNR: MAT }));
        const prices = (second) => ({ VBRP, PRCD_ELEMENTS: [{ KNUMV: '0000006894', ...row('000010', '50.00') }, { KNUMV: '0000006894', ...row('000020', second) }] });
        const out = await priceFromReference(sap(prices('50.000')), payload({ ReferenceSDDocumentItem: '000020' }));
        expect(out.payload.Items[0].ReferenceSDDocumentItem).toBe('000020');
        await expect(priceFromReference(sap(prices('60.00')), payload())).rejects.toMatchObject({ status: 400, message: expect.stringContaining('with different prices') });
    });

    it('reports freight and other manual price parts of the referenced line, not taxes', async () => {
        const withPart = (KSCHL, KHERK) => sap({ PRCD_ELEMENTS: [{ KNUMV: '0000006894', ...row('000020', '6500') }, { KNUMV: '0000006894', ...row('000020', '18', { KSCHL, KHERK }) }] });
        await expect(priceFromReference(withPart('ZFRT', 'A'), payload())).resolves.toMatchObject({ otherPriceParts: true });
        await expect(priceFromReference(withPart('ZDIS', 'C'), payload())).resolves.toMatchObject({ otherPriceParts: true });
        await expect(priceFromReference(withPart('JOIG', 'A'), payload())).resolves.toMatchObject({ otherPriceParts: false });
    });
});

describe('BAPI route with the price of the reference document', () => {
    const NEW = '0004500190';
    /** SAP after the create: the return is stored with the given price rows. */
    const run = async ({ stored = [row('000010', '6500.00')], p = payload(), readBackFails = false, freight = [] } = {}) => {
        const rfc = sap();
        const before = rfc.readTable;
        const calls = [];
        rfc.readTable = jest.fn(async (table, fields, where) => {
            if (table === 'VBAK' && where[0].includes(NEW)) {
                if (readBackFails) throw new Error('connection lost');
                return [{ VBELN: NEW, AUGRU: '008', VGBEL: '', KNUMV: '0000009999' }];
            }
            if (table === 'VBAP' && where[0].includes(NEW)) return p.Items.map((_it, i) => ({ POSNR: String((i + 1) * 10).padStart(6, '0'), VGBEL: '0031000108', LGORT: '' }));
            if (table === 'PRCD_ELEMENTS') return where[0].includes('0000009999') ? stored : [...await before(table, fields, where), ...freight];
            return before(table, fields, where);
        });
        rfc.session = async (fn) => fn(async (fm, params) => { calls.push({ fm, params }); return fm === BAPI ? { SALESDOCUMENT: NEW, RETURN: [] } : {}; });
        const writer = new CustomerReturnWriter({ rfc, getCustomerReturn: async () => ({ TotalNetAmount: 65000, TransactionCurrency: 'INR' }) });
        return { calls, result: writer.createCustomerReturnViaRfc(p) };
    };

    it('sends the price as a condition of the item and confirms it in SAP', async () => {
        const { calls, result } = await run();
        await expect(result).resolves.toMatchObject({ CustomerReturn: '4500190', TotalNetAmount: 65000, NotSentToSap: [], Success: true });
        const sent = calls[0].params;
        expect(sent.RETURN_CONDITIONS_IN).toEqual([{ ITM_NUMBER: '000010', COND_TYPE: 'ZPR1', COND_VALUE: '6500.000000000', CURRENCY: 'INR', COND_UNIT: 'KG', COND_P_UNT: '1' }]);
        expect(sent.RETURN_ITEMS_IN[0]).toMatchObject({ REF_DOC: '0031000108', REF_DOC_IT: '000020', REF_DOC_CA: 'M' });
        expect(sent).not.toHaveProperty('LOGIC_SWITCH');
    });

    it.each([['no price', []], ['another price', [row('000010', '1.00')]], ['an inactive price', [row('000010', '6500.00', { KINAK: 'X' })]]])('is not confirmed when SAP stored %s', async (_l, stored) => {
        const { result } = await run({ stored });
        await expect(result).rejects.toMatchObject({ CustomerReturn: NEW, name: 'PartialCustomerReturnError', message: expect.stringContaining('did not store: sales price 6500 INR') });
    });

    it('checks every item and names the one that lost its price', async () => {
        const p = payload();
        p.Items.push({ ...p.Items[0], Material: '4000000200' });
        const { result } = await run({ p });
        await expect(result).rejects.toThrow(/did not store: sales price 100 INR \(item 000020\)$/);
    });

    it('names the document when the read-back fails after the commit', async () => {
        const { result } = await run({ readBackFails: true });
        await expect(result).rejects.toMatchObject({ CustomerReturn: NEW, name: 'PartialCustomerReturnError', message: expect.stringContaining('NOT confirmed') });
    });

    it('tells the user that a return without a reference has no price, and that freight was not copied', async () => {
        const open = await run({ p: payload({}, { ReferenceSDDocument: '' }) });
        await expect(open.result).resolves.toMatchObject({ NotSentToSap: ['Price'] });
        expect(open.calls[0].params).not.toHaveProperty('RETURN_CONDITIONS_IN');
        const freight = await run({ freight: [row('000020', '500', { KSCHL: 'ZFRT', KHERK: 'G' })] });
        await expect(freight.result).resolves.toMatchObject({ NotSentToSap: ['PriceParts'] });
    });
});

test('priceStored compares numbers, not their text', () => {
    const price = { COND_TYPE: 'ZPR1', COND_VALUE: '6500.000000000', CURRENCY: 'INR', COND_UNIT: 'KG', COND_P_UNT: '1' };
    expect(priceStored([row('000010', '6500.00', { KPEIN: ' 1' })], '000010', price)).toBe(true);
    expect(priceStored([row('000010', '6500.00', { WAERS: 'USD' })], '000010', price)).toBe(false);
    expect(priceStored(undefined, '000010', price)).toBe(false);
});
