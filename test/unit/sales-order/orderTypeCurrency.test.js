/**
 * Sales order currency and sales area come from the customer; domestic orders (ZDOM) are in INR only (owner decisions
 * 2026-12-21): form, server check and the check of the order SAP created (the order service cannot take a currency).
 */

const { MockJSONModel } = require('../sales-inquiry/createSalesInquiryHelper');
const { validateCreateSalesOrderPayload } = require('../../../srv/sd/sales-inquiry/validation/salesInquiry.validation');
const { SalesInquiryAdapter } = require('../../../srv/integration/s4hana/sd/sales-inquiry/SalesInquiryAdapter');

const ORDER = '../../../app/fiori-app/webapp/modules/sd/sales-order/';

describe('order form', () => {
    const service = { getCustomerDefaults: jest.fn() };
    let SalesOrderModel;
    let controller;
    let model;

    beforeAll(() => {
        global.sap = { ui: { define: (_deps, factory) => factory(MockJSONModel) } };
        SalesOrderModel = require(ORDER + 'model/SalesOrderModel');
        const deps = { SalesOrderModel, SalesOrderService: service, MessageBox: {}, MessageToast: { show: jest.fn() } };
        controller = Object.assign({ getView: () => ({ getModel: () => model }) },
            require(ORDER + 'controller/CreateSalesOrderHeaderSync').createCreateSalesOrderHeaderSync(deps),
            require(ORDER + 'controller/CreateSalesOrderPartnerManager').createCreateSalesOrderPartnerManager(deps));
    });
    afterAll(() => { delete global.sap; });
    beforeEach(() => {
        model = SalesOrderModel.createInitialModel('khushal');
        service.getCustomerDefaults.mockResolvedValue({ CustomerName: 'C', validForSalesArea: true, Currency: 'USD' });
    });

    const currency = () => model.getProperty('/header/TransactionCurrency');
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    function type(value) {
        model.setProperty('/header/SalesOrderType', value);
        controller.onOrderTypeChange();
        return settle();
    }
    function customer(value) {
        model.setProperty('/header/SoldToParty', value);
        controller.onSoldToPartyChange();
        return settle();
    }

    const answer = (over) => service.getCustomerDefaults.mockResolvedValue({ validForSalesArea: true, Currency: 'INR', ...over });

    test('ZDOM shows INR; a customer in another currency is refused for it', async () => {
        await type('zdom');
        expect(currency()).toBe('INR');
        answer();
        await customer('10629');
        expect([currency(), model.getProperty('/errors/TransactionCurrency/state')]).toEqual(['INR', 'None']);
        answer({ Currency: 'USD' });
        await customer('10135');
        expect(currency()).toBe('USD');
        expect(model.getProperty('/errors/TransactionCurrency/text')).toBe('Order type ZDOM allows only INR');
        await type('ZEXP');
        expect([currency(), model.getProperty('/errors/TransactionCurrency/state')]).toEqual(['USD', 'None']);
    });

    test('the customer decides, not what was typed, and nothing of a previous customer stays', async () => {
        await type('ZEXP');
        model.setProperty('/header/TransactionCurrency', 'EUR');
        await customer('10135');
        expect([currency(), model.getProperty('/customerCurrency')]).toEqual(['USD', 'USD']);
        answer({ Currency: '' });
        await customer('10629');
        expect([currency(), model.getProperty('/customerCurrency')]).toEqual(['', '']);
    });

    describe('sales area', () => {
        const area = () => ['SalesOrganization', 'DistributionChannel', 'OrganizationDivision'].map((f) => model.getProperty('/header/' + f));
        const AREA = { SalesOrganization: '1000', DistributionChannel: '10', OrganizationDivision: '52' };

        test('the only sales area of the customer is filled in and goes with the customer', async () => {
            answer(AREA);
            await customer('10135');
            expect(area()).toEqual(['1000', '10', '52']);
            model.setProperty('/header/OrganizationDivision', '53');
            controller.onDivisionChange();
            await settle();
            expect(area()).toEqual(['1000', '10', '53']); // same customer: what is there stays
            answer({ SalesOrganization: '', DistributionChannel: '', OrganizationDivision: '' });
            await customer('10629');
            expect(area()).toEqual(['', '', '53']);
            expect(service.getCustomerDefaults).toHaveBeenLastCalledWith('10629', '', '', '53');
        });

        test('a sales area the user entered is not replaced', async () => {
            ['SalesOrganization', 'DistributionChannel', 'OrganizationDivision'].forEach((f) => model.setProperty('/header/' + f, '20'));
            answer(AREA);
            await customer('10135');
            expect(area()).toEqual(['20', '20', '20']);
        });
    });

    test('a currency the user chose for another type stays when the type changes again', async () => {
        await type('ZEXP');
        model.setProperty('/header/TransactionCurrency', 'EUR');
        await type('ZDEX');
        expect(currency()).toBe('EUR');
    });

    test('typing another currency for ZDOM is refused, for ZEXP it is fine', async () => {
        await type('ZDOM');
        model.setProperty('/header/TransactionCurrency', 'USD');
        expect(SalesOrderModel.validateSingleField(model, 'TransactionCurrency')).toBe(false);
        expect(model.getProperty('/errors/TransactionCurrency/text')).toBe('Order type ZDOM allows only INR');
        model.setProperty('/header/SalesOrderType', 'ZEXP');
        expect(SalesOrderModel.validateSingleField(model, 'TransactionCurrency')).toBe(true);
    });

    test('the default INR of ZDOM is not put into an order of another type', () => {
        const defaults = { SalesOrderType: 'ZDOM', TransactionCurrency: 'INR' };
        model.setProperty('/header/SalesOrderType', 'ZEXP');
        SalesOrderModel.applyServerDefaults(model, defaults);
        expect(currency()).toBe('');
        model.setProperty('/header/SalesOrderType', '');
        SalesOrderModel.applyServerDefaults(model, defaults);
        expect(model.getProperty('/header')).toMatchObject({ SalesOrderType: 'ZDOM', TransactionCurrency: 'INR' });
    });
});

describe('server', () => {
    const header = (over) => ({
        SalesOrderType: 'ZDOM', SalesOrganization: '1000', DistributionChannel: '10', OrganizationDivision: '52',
        SoldToParty: '10135', TransactionCurrency: 'INR', ...over
    });
    const items = [{ Material: 'M1', OrderQuantity: '1', OrderQuantityUnit: 'KG', Plant: '1120' }];

    test.each([
        ['ZDOM', 'INR', true], ['zdom', 'USD', false], ['ZEXP', 'USD', true]
    ])('order type %s in %s: accepted %s', (SalesOrderType, TransactionCurrency, valid) => {
        const result = validateCreateSalesOrderPayload({ header: header({ SalesOrderType, TransactionCurrency }), items });
        expect(result.isValid).toBe(valid);
        if (!valid) expect(result.message).toBe('Order type ZDOM allows only INR');
    });

    test.each([
        ['ZDOM', 'USD', "Currency expected 'INR' but found 'USD'"], ['ZDOM', 'INR', null], ['ZEXP', 'USD', null],
        ['ZEXP', 'INR', "Currency expected 'USD' but found 'INR'"]
    ])('created %s order that SAP saved in %s: %s', async (SalesOrderType, DocumentCurrency, message) => {
        const TransactionCurrency = SalesOrderType === 'ZDOM' ? 'INR' : 'USD';
        const executeHttpRequest = jest.fn().mockResolvedValue({ status: 201, data: { d: { SalesOrderID: '5000900', DocumentCurrency } } });
        const created = new SalesInquiryAdapter().createSalesOrder(header({ SalesOrderType, TransactionCurrency }), items, { destination: { url: 'http://sap.mock' }, executeHttpRequest });
        if (message) {
            // The order exists, so the number goes back to the screen with the reason.
            await expect(created).rejects.toMatchObject({ SalesOrder: '5000900', message: expect.stringContaining(message) });
        } else {
            await expect(created).resolves.toMatchObject({ SalesOrder: '5000900', TransactionCurrency: DocumentCurrency });
        }
    });
});
