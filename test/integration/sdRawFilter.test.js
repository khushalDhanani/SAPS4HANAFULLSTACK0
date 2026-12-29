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
        returns.mockResolvedValueOnce({ results: [{ CustomerReturn: '1', SoldToPartyName: 'Sample Healthcare' }, { CustomerReturn: '2', SoldToPartyName: 'Example Fine Chem' }], count: 2 });
        const res = await axios.get('/odata/v4/customer-return/CustomerReturns?$search=Sample', AUTH);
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

    const read = (path, filter) => axios.get(`/odata/v4/${path}?$filter=${encodeURIComponent(filter)}`, AUTH);

    test.each([
        ['sales-order/SalesOrders', 'SalesOrder', 'getSalesOrder', 'getSalesOrders'],
        ['sales-inquiry/SalesInquiries', 'SalesInquiry', 'getInquiry', 'getInquiries']
    ])('%s: a filter that is more than the key reads the list with the whole filter', async (path, key, single, list) => {
        const adapter = require('../../srv/integration/s4hana/sd/sales-inquiry/SalesInquiryAdapter');
        const one = jest.spyOn(adapter, single).mockResolvedValue({ [key]: '1' });
        const many = jest.spyOn(adapter, list).mockResolvedValue([]);
        for (const filter of [`${key} eq '1' or ${key} eq '2'`, `not (${key} eq '1')`, `${key} eq '1' and SoldToParty eq '3'`]) {
            expect((await read(path, filter)).status).toBe(200);
        }
        expect(one).not.toHaveBeenCalled();
        expect(many).toHaveBeenCalledTimes(3);
        expect(many.mock.calls[0][0].SELECT.where).toHaveLength(7);

        expect((await read(path, `${key} eq '1'`)).status).toBe(200);
        expect(one).toHaveBeenCalledWith('1');
    });

    test.each([
        ['customer-invoice/CustomerInvoices', 'BillingDocument'],
        ['customer-return/CustomerReturns', 'CustomerReturn'],
        ['outbound-delivery/OrdersDueForDelivery', 'Plant']
    ])('%s: "or" and "not" on %s are refused with 400 instead of answering with the first value', async (path, field) => {
        for (const filter of [`${field} eq '1' or ${field} eq '2'`, `not (${field} eq '1')`]) {
            const res = await read(path, filter);
            expect(res.status).toBe(400);
            expect(res.data.error.message).toContain(`filter on ${field} is not supported`);
        }
        expect(invoices).not.toHaveBeenCalled();
        expect(returns).not.toHaveBeenCalled();
    });

    test.each([
        ['customer-invoice/CustomerInvoices', "SalesOrganization eq '1000'"],
        ['customer-invoice/CustomerInvoices', "AccountingTransferStatus ne 'D'"],
        ['customer-invoice/CustomerInvoices', "BillingDocumentType eq 'F2'"],
        ['customer-invoice/CustomerInvoices', "startswith(SoldToParty,'1')"],
        ['customer-invoice/CustomerInvoices', "not contains(SoldToParty,'1')"],
        ['customer-invoice/CustomerInvoices', "contains(SoldToParty,'1') and contains(SoldToPartyFullName,'A')"],
        ['customer-return/CustomerReturns', "SalesOrganization eq '1000'"],
        ['customer-return/CustomerReturns', "contains(SoldToParty,'1') or ReturnsOrderReason ne '101'"],
        ['outbound-delivery/OrdersDueForDelivery', "Plant eq '1120' and Route eq 'R1'"]
    ])('%s: $filter=%s is refused with 400 instead of being ignored', async (path, filter) => {
        const res = await read(path, filter);
        expect(res.status).toBe(400);
        expect(res.data.error.message).toMatch(/supported/);
        expect(invoices).not.toHaveBeenCalled();
        expect(returns).not.toHaveBeenCalled();
    });

    const anyOf = (fields) => `(${fields.map((f) => `contains(${f},'x')`).join(' or ')})`;
    test.each([
        ['customer-invoice/CustomerInvoices', `(AccountingTransferStatus ne 'C' and BillingDocumentIsCancelled eq false) and ${anyOf(['BillingDocument', 'SoldToPartyFullName', 'SoldToParty', 'BillingDocumentType'])}`],
        ['customer-return/CustomerReturns', `(ReturnsOrderReason ne '101' and ReturnsOrderReason ne '102') and ${anyOf(['CustomerReturn', 'SoldToParty', 'SoldToPartyName', 'ReferenceSDDocument', 'SDDocumentReasonText'])}`]
    ])('%s: the filter its screen sends is accepted', async (path, filter) => {
        expect((await read(path, filter)).status).toBe(200);
    });

    test('orders due: the screen filter is accepted and $orderby sorts the rows before the page is cut', async () => {
        const adapter = require('../../srv/integration/s4hana/le/outbound-delivery/OutboundDeliveryAdapter');
        const row = (SalesOrder, GoodsIssueDate) => ({ SalesOrder, SalesOrderItem: '10', ScheduleLine: '1', GoodsIssueDate, IsDeliverable: true, ShipToParty: 'x' });
        jest.spyOn(adapter, 'getOrdersDueForDelivery').mockResolvedValue([row('3', '2026-02-01'), row('2', '2026-01-01'), row('1', '2026-02-01')]);
        const filter = `Plant eq '1120' and IsDeliverable eq true and ShippingPoint eq '1120' and ${anyOf(['SalesOrder', 'ShipToParty', 'ShippingPoint'])}`;
        const list = async (order) => {
            const res = await axios.get(`/odata/v4/outbound-delivery/OrdersDueForDelivery?$filter=${encodeURIComponent(filter)}&$orderby=${encodeURIComponent(order)}&$top=2`, AUTH);
            expect(res.status).toBe(200);
            return res.data.value.map((r) => r.SalesOrder);
        };
        expect(await list('GoodsIssueDate,SalesOrder')).toEqual(['2', '1']);
        expect(await list('GoodsIssueDate desc,SalesOrder desc')).toEqual(['3', '1']);
    });

    test('shipping points: $filter and $orderby are applied to the whole list', async () => {
        const adapter = require('../../srv/integration/s4hana/le/outbound-delivery/OutboundDeliveryAdapter');
        jest.spyOn(adapter, 'getShippingPoints').mockResolvedValue(['30', '10', '20'].map((ShippingPoint) => ({ ShippingPoint })));
        const res = await axios.get(`/odata/v4/outbound-delivery/ShippingPointVH?$filter=${encodeURIComponent("ShippingPoint in ('30','20')")}&$orderby=ShippingPoint&$count=true`, AUTH);
        expect(res.status).toBe(200);
        expect(res.data.value.map((r) => r.ShippingPoint)).toEqual(['20', '30']);
        expect(res.data['@odata.count']).toBe(2);
    });

    test.each([['with a search', '$search=Sample&'], ['without a search', '']])('returns %s follow $orderby before the page is cut', async (_name, search) => {
        const row = (CustomerReturn, CustomerReturnDate) => ({ CustomerReturn, CustomerReturnDate, SoldToPartyName: 'Sample' });
        returns.mockResolvedValue({ results: [row('3', '2026-01-01'), row('2', '2026-02-01'), row('1', '2026-02-01')], count: 3 });
        const res = await axios.get(`/odata/v4/customer-return/CustomerReturns?${search}$count=true&$top=2&$orderby=${encodeURIComponent('CustomerReturnDate desc,CustomerReturn desc')}`, AUTH);
        expect(res.status).toBe(200);
        expect(res.data.value.map((r) => r.CustomerReturn)).toEqual(['2', '1']);
        expect(res.data['@odata.count']).toBe(3);
    });

    test('orders due: item and schedule line select the row, with or without leading zeros', async () => {
        const adapter = require('../../srv/integration/s4hana/le/outbound-delivery/OutboundDeliveryAdapter');
        const row = (SalesOrderItem, ScheduleLine) => ({ SalesOrder: '1', SalesOrderItem, ScheduleLine });
        jest.spyOn(adapter, 'getOrdersDueForDelivery').mockResolvedValue([row('10', '1'), row('10', '2'), row('20', '1')]);
        const res = await read('outbound-delivery/OrdersDueForDelivery', "Plant eq '1120' and SalesOrderItem eq '000010' and ScheduleLine eq '2'");
        expect(res.status).toBe(200);
        expect(res.data.value.map((r) => [r.SalesOrderItem, r.ScheduleLine])).toEqual([['10', '2']]);
    });
});
