const { getSupplierCurrency } = require('../../../srv/integration/s4hana/mm/purchase-order/supplierCurrency');

const sap = (rows) => ({ get: jest.fn(async () => ({ data: { d: { results: rows } } })) });
const row = (PurchaseOrderCurrency) => ({ PurchasingOrganization: 'AE01', PurchaseOrderCurrency });
const filterOf = (client) => decodeURIComponent(client.get.mock.calls[0][0].split('$filter=')[1]);

describe('getSupplierCurrency (API_BUSINESS_PARTNER, read-only)', () => {
    it('reads the vendor in its purchasing organization, with the signed-in user', async () => {
        const client = sap([row('USD ')]);
        await expect(getSupplierCurrency('0010300001', 'AE01', client)).resolves.toBe('USD');
        expect(client.get.mock.calls[0]).toHaveLength(1); // no options, so no system credentials
        expect(client.get.mock.calls[0][0]).toMatch(/^\/sap\/opu\/odata\/sap\/API_BUSINESS_PARTNER\/A_SupplierPurchasingOrg\?/);
        expect(filterOf(client)).toBe("Supplier eq '10300001' and PurchasingOrganization eq 'AE01'");
    });

    it.each([
        ['same currency everywhere', [row('INR'), row('INR'), row('')], 'INR'],
        ['different currencies', [row('INR'), row('USD')], ''],
        ['no row', [], ''],
        ['no answer', undefined, '']
    ])('without a purchasing organization: %s', async (_name, rows, expected) => {
        const client = sap(rows);
        await expect(getSupplierCurrency('V1', '', client)).resolves.toBe(expected);
        expect(filterOf(client)).toBe("Supplier eq 'V1'");
    });

    it('a failed read or an invalid number gives no currency and never fails the form', async () => {
        await expect(getSupplierCurrency('1', '', { get: async () => { throw new Error('not authorized'); } })).resolves.toBe('');
        const client = sap([]);
        await expect(getSupplierCurrency("1' OR '1", '', client)).resolves.toBe('');
        expect(client.get).not.toHaveBeenCalled();
    });
});
