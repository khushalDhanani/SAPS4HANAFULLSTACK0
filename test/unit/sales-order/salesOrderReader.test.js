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
});
