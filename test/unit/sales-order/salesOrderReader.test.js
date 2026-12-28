'use strict';

const salesOrderReader = require('../../../srv/integration/s4hana/sd/sales-inquiry/salesOrderReader');

describe('Unit: salesOrderReader', () => {
    test('getSalesOrderDefaults: domestic order in INR, sales area and plant left to the customer and the user', async () => {
        await expect(salesOrderReader.getSalesOrderDefaults()).resolves.toMatchObject({
            SalesOrderType: 'ZDOM', TransactionCurrency: 'INR', SalesOrganization: '', DistributionChannel: '',
            OrganizationDivision: '', Plant: '', RequestedDeliveryDate: '', derived: true
        });
    });

    test('getSalesOrders runs CDS query when s4hanaSO is connected', async () => {
        const mockAdapter = {
            init: jest.fn().mockResolvedValue(),
            s4hanaSO: {
                run: jest.fn().mockImplementation(() => {
                    const results = [{ SalesOrder: '500001' }];
                    results.$count = 1;
                    return Promise.resolve(results);
                })
            }
        };

        const result = await salesOrderReader.getSalesOrders(mockAdapter, {
            SELECT: { limit: { rows: 10, offset: 0 }, count: true }
        });
        expect(result).toHaveLength(1);
        expect(result[0].SalesOrder).toBe('500001');
        expect(result.$count).toBe(1);
    });

    describe('search by customer name (SAP refuses a filter on SoldToPartyName)', () => {
        const contains = (field, val) => ({ func: 'contains', args: [{ ref: [field] }, { val }] });
        const search = (val) => ({ SELECT: { where: [{ xpr: [contains('SalesOrder', val), 'or', contains('SoldToPartyName', val)] }], limit: { rows: { val: 25 } }, count: true } });
        /** Answers the read of all customers with `orders`, and records the addresses asked for. */
        const adapterWith = (orders) => {
            const urls = [];
            const executeHttpRequest = jest.fn(async (_dest, { url }) => {
                urls.push(url);
                return { data: { d: { results: url.includes('$top=10000') ? orders : [] } } };
            });
            const adapter = { init: jest.fn(), _getDestination: jest.fn().mockResolvedValue({}), client: {} };
            return { urls, run: (val) => salesOrderReader.getSalesOrders(adapter, search(val), { executeHttpRequest }) };
        };

        test('asks SAP for the numbers of the customers with that name, in any case, each once', async () => {
            const { urls, run } = adapterWith([
                { SalesOrder: '1', SoldToParty: '10082', SoldToPartyName: 'Alpha Pharma' }, { SalesOrder: '2', SoldToParty: '10082', SoldToPartyName: 'Alpha Pharma' },
                { SalesOrder: '3', SoldToParty: '10090', SoldToPartyName: 'PHARMA Two' }, { SalesOrder: '4', SoldToParty: '10099', SoldToPartyName: 'Other' }
            ]);
            await run('pharma');
            const url = decodeURIComponent(urls[1]);
            expect(url).toContain("SoldToParty eq '10082' or SoldToParty eq '10090'");
            expect(url).toContain("substringof('pharma', SalesOrder)");
            expect(url).not.toContain('SoldToPartyName');
            expect(url).not.toContain('10099');
        });

        test('no customer with that name: the other fields are still searched', async () => {
            const { urls, run } = adapterWith([{ SalesOrder: '1', SoldToParty: '10082', SoldToPartyName: 'Alpha' }]);
            await run('500');
            expect(decodeURIComponent(urls[1])).toContain("substringof('500', SalesOrder) or (SalesOrder eq '')");
        });

        test('more customers than one address can hold: asks for a longer search instead of leaving orders out', async () => {
            const { urls, run } = adapterWith(Array.from({ length: 201 }, (_, i) => ({ SalesOrder: String(i), SoldToParty: String(i), SoldToPartyName: 'Limited' })));
            await expect(run('limited')).rejects.toMatchObject({ status: 400, message: expect.stringContaining('Too many customers match') });
            expect(urls).toHaveLength(1);
        });
    });
});
