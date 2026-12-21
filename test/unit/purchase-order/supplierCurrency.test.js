const { getSupplierCurrency } = require('../../../srv/integration/s4hana/mm/purchase-order/supplierCurrency');

const rfc = (rows) => ({ readTable: jest.fn(async () => rows) });

describe('getSupplierCurrency (LFM1, read-only)', () => {
    it('reads the vendor in its purchasing organization', async () => {
        const r = rfc([{ EKORG: 'AE01', WAERS: 'USD ' }]);
        await expect(getSupplierCurrency('10300001', 'AE01', r)).resolves.toBe('USD');
        expect(r.readTable).toHaveBeenCalledWith('LFM1', ['EKORG', 'WAERS'], ["LIFNR = '0010300001'", "AND EKORG = 'AE01'"]);
    });

    it.each([
        ['same currency everywhere', [{ WAERS: 'INR' }, { WAERS: 'INR' }, { WAERS: '' }], 'INR'],
        ['different currencies', [{ WAERS: 'INR' }, { WAERS: 'USD' }], ''],
        ['no row', [], ''],
        ['no answer', undefined, '']
    ])('without a purchasing organization: %s', async (_name, rows, expected) => {
        await expect(getSupplierCurrency('V1', '', rfc(rows))).resolves.toBe(expected);
    });

    it('a failed read or an invalid number gives no currency and never fails the form', async () => {
        await expect(getSupplierCurrency('1', '', { readTable: async () => { throw new Error('not authorized'); } })).resolves.toBe('');
        const r = rfc([]);
        await expect(getSupplierCurrency("1' OR '1", '', r)).resolves.toBe('');
        expect(r.readTable).not.toHaveBeenCalled();
    });
});
