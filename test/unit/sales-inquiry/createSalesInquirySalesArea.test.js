/**
 * Create Sales Inquiry: the form opens without a sales area; the customer's only one is filled in, and currency and
 * terms are read again when the sales area changes (owner decision 2026-12-21).
 */

const { createTestContext } = require('./createSalesInquiryHelper');

const AREA = { SalesOrganization: '1000', DistributionChannel: '10', OrganizationDivision: '52' };
const NO_AREA = { SalesOrganization: '', DistributionChannel: '', OrganizationDivision: '' };
const settle = () => new Promise((resolve) => setImmediate(resolve));

describe('sales inquiry sales area', () => {
    let ctx;
    let service;
    const header = () => ctx.mockModel.getProperty('/header');
    const answer = (over) => service.mockResolvedValue({ validForSalesArea: true, Currency: 'INR', ...over });
    function customer(value) {
        ctx.mockModel.setProperty('/header/SoldToParty', value);
        ctx.controller.onSoldToPartyChange();
        return settle();
    }

    beforeEach(() => {
        ctx = createTestContext();
        service = ctx.mockSalesInquiryService.getCustomerDefaults;
        ctx.controller._resetModel(true);
        return settle();
    });

    test('opens empty and takes the only sales area of the customer, which goes with the customer', async () => {
        expect(header()).toMatchObject({ ...NO_AREA, TransactionCurrency: '' });
        answer(AREA);
        await customer('10135');
        expect(header()).toMatchObject({ ...AREA, TransactionCurrency: 'INR' });
        answer({ ...NO_AREA, Currency: 'USD' });
        await customer('10629');
        expect(header()).toMatchObject({ ...NO_AREA, TransactionCurrency: 'USD' });
        expect(service).toHaveBeenLastCalledWith('10629', '', '', '');
    });

    test.each([
        ['SalesOrganization', 'onSalesOrgChange', ['2000', '', '']],
        ['DistributionChannel', 'onDistChannelChange', ['', '2000', '']],
        ['OrganizationDivision', 'onDivisionChange', ['', '', '2000']]
    ])('%s chosen after the customer: the customer is read again for it', async (field, handler, area) => {
        ctx.controller[handler]();
        expect(service).not.toHaveBeenCalled(); // no customer yet
        answer({ ...NO_AREA, Currency: '', validForSalesArea: false });
        await customer('10135');
        expect(ctx.mockModel.getProperty('/errors/SoldToParty/state')).toBe('Error');
        answer({ ...NO_AREA, Currency: 'USD' });
        ctx.mockModel.setProperty('/header/' + field, '2000');
        ctx.controller[handler]();
        await settle();
        expect(service).toHaveBeenLastCalledWith('10135', ...area);
        expect(header().TransactionCurrency).toBe('USD');
        expect(ctx.mockModel.getProperty('/errors/SoldToParty/state')).toBe('None');
    });

    test('a late answer for the sales area before is ignored', async () => {
        let late;
        service.mockReturnValueOnce(new Promise((resolve) => { late = resolve; }));
        await customer('10135');
        answer({ Currency: 'USD' });
        ctx.mockModel.setProperty('/header/SalesOrganization', '2000');
        ctx.controller.onSalesOrgChange();
        await settle();
        late({ ...AREA, validForSalesArea: true, Currency: 'INR' });
        await settle();
        expect(header()).toMatchObject({ SalesOrganization: '2000', DistributionChannel: '', TransactionCurrency: 'USD' });
    });
});
