'use strict';

/**
 * SD list filters over real HTTP (audit finding 10, not reproduced): CAP 10 sets no req._queryOptions, so the handlers
 * decode $filter from the raw URL. An encoded '%' or '&' in a search value reaches SAP whole; a bare '%' never reaches
 * the handler, because CAP's URL parser answers 400 first.
 */

const cds = require('@sap/cds');
const invoiceAdapter = require('../../srv/integration/s4hana/sd/customer-invoice/CustomerInvoiceAdapter');
const returnAdapter = require('../../srv/integration/s4hana/sd/customer-return/CustomerReturnAdapter');

const { axios } = cds.test(__dirname + '/../../');
const AUTH = { auth: { username: 'khushal', password: '' }, validateStatus: () => true };

describe('Integration: SD list $filter read from the request', () => {
    let invoices;
    let returns;
    beforeEach(() => {
        invoices = jest.spyOn(invoiceAdapter, 'getBillingDocuments').mockResolvedValue({ results: [], count: 0 });
        returns = jest.spyOn(returnAdapter, 'getCustomerReturns').mockResolvedValue({ results: [], count: 0 });
    });
    afterEach(() => jest.restoreAllMocks());

    test.each([['50%'], ['A&B'], ['plain']])('invoice search %j reaches SAP whole', async (term) => {
        const filter = `contains(SoldToPartyFullName,'${term}')`;
        const res = await axios.get(`/odata/v4/customer-invoice/CustomerInvoices?$filter=${encodeURIComponent(filter)}`, AUTH);
        expect(res.status).toBe(200);
        expect(invoices.mock.calls[0][0].criteria.anyText).toEqual([term]);
    });

    test.each([["contains(SoldToPartyFullName,'50%')"], ["contains(SoldToPartyFullName,'%zz')"]])(
        'a bare %% left unencoded in %s is refused by CAP (400) before the handler runs', async (filter) => {
            const url = `/odata/v4/customer-invoice/CustomerInvoices?$filter=${filter.replace(/'/g, '%27')}`;
            const res = await axios.get(url, AUTH);
            expect(res.status).toBe(400);
            expect(invoices).not.toHaveBeenCalled();
        });

    test('invoice open tab (ne C) is still detected', async () => {
        const filter = "AccountingTransferStatus ne 'C' and contains(SoldToPartyFullName,'50%')";
        const res = await axios.get(`/odata/v4/customer-invoice/CustomerInvoices?$filter=${encodeURIComponent(filter)}`, AUTH);
        expect(res.status).toBe(200);
        expect(invoices.mock.calls[0][0].criteria.status).toBe('open');
    });

    test('$top, $skip and $count reach SAP from CAP\'s parsed query (no req._queryOptions)', async () => {
        invoices.mockResolvedValueOnce({ results: [], count: 42 });
        const res = await axios.get('/odata/v4/customer-invoice/CustomerInvoices?$top=20&$skip=40&$count=true', AUTH);
        expect(res.status).toBe(200);
        expect(invoices.mock.calls[0][0]).toMatchObject({ top: 20, skip: 40 });
        expect(res.data['@odata.count']).toBe(42);
    });

    test('returns $search reaches the handler as CAP\'s parsed search', async () => {
        returns.mockResolvedValueOnce({ results: [{ CustomerReturn: '1', SoldToPartyName: 'Bajaj Healthcare' }, { CustomerReturn: '2', SoldToPartyName: 'R L Fine Chem' }], count: 2 });
        const res = await axios.get('/odata/v4/customer-return/CustomerReturns?$search=Bajaj', AUTH);
        expect(res.status).toBe(200);
        expect(res.data.value.map((r) => r.CustomerReturn)).toEqual(['1']);
    });

    test('the returns "Other reasons" tab sends its exclusions to SAP', async () => {
        const filter = "(ReturnsOrderReason ne '101' and ReturnsOrderReason ne '102')";
        const res = await axios.get(`/odata/v4/customer-return/CustomerReturns?$filter=${encodeURIComponent(filter)}`, AUTH);
        expect(res.status).toBe(200);
        expect(returns.mock.calls[0][0].criteria.excludedReasons).toEqual(['101', '102']);
    });

    test.each([['50%'], ['A&B']])('returns search %j does not fail the request', async (term) => {
        const filter = `contains(SoldToPartyName,'${term}')`;
        const res = await axios.get(`/odata/v4/customer-return/CustomerReturns?$filter=${encodeURIComponent(filter)}`, AUTH);
        expect(res.status).toBe(200);
        expect(returns).toHaveBeenCalled();
    });
});
