'use strict';

const MaintenanceOrderAdapter = require('../../../srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter');

// Newest first. JEST also holds production orders (900000000001), which are no maintenance orders.
const ORDERS = [['4000005', 'CRTD'], ['4000004', 'REL'], ['4000003', 'CRTD'], ['4000002', 'TECO'], ['4000001', 'CRTD']]
    .map(([MaintenanceOrder, SystemStatusText]) => ({ MaintenanceOrder, SystemStatusText }));

function setup(readTable) {
    const urls = [];
    const client = {
        get: jest.fn(async (rawUrl) => {
            const url = decodeURIComponent(rawUrl);
            if (!url.includes('/MaintenanceOrder?')) return { data: { d: { results: [] } } };
            urls.push(url);
            const keys = [...url.matchAll(/MaintenanceOrder eq '(\d+)'/g)].map((m) => m[1]);
            const results = keys.length ? ORDERS.filter((o) => keys.includes(o.MaintenanceOrder)) : ORDERS;
            return { data: { d: { __count: String(results.length), results } } };
        })
    };
    const rfc = { call: async () => ({ DATA: [] }), readTable: jest.fn(readTable) };
    return { adapter: new MaintenanceOrderAdapter({ client, rfc }), rfc, scan: () => urls.find((u) => u.includes('$inlinecount')) };
}
const orders = (...numbers) => async () => numbers.map((no) => ({ OBJNR: `OR${no}` }));
const numbersOf = (res) => res.items.map((o) => o.maintenanceOrder);

test.each([
    ['REL', "STAT = 'I0002' AND INACT = ' '", orders('000004000004', '900000000001'), ['4000004']],
    ['TECO', "STAT = 'I0045' AND INACT = ' '", orders('000004000002'), ['4000002']],
    ['CLSD', "STAT = 'I0046' AND INACT = ' '", orders(), []],
    ['CRTD', "( STAT = 'I0001' AND INACT = 'X'", orders('000004000004', '000004000002'), ['4000005', '4000003', '4000001']]
])('%s is read from the status table, without the slow status texts', async (status, where, readTable, expected) => {
    const { adapter, rfc, scan } = setup(readTable);
    const res = await adapter.list({ status, plant: '1120' });
    expect(numbersOf(res)).toEqual(expected);
    expect(res.totalCount).toBe(expected.length);
    const [table, , lines] = rfc.readTable.mock.calls[0];
    expect(table).toBe('JEST');
    expect(lines).toContain(where);
    expect(lines.every((line) => line.length <= 72)).toBe(true);
    expect(scan()).not.toContain('SystemStatusText');
    expect(scan()).toContain("MaintenancePlant eq '1120'");
});

test('a user who may not read the status table gets the same orders from the status texts', async () => {
    const { adapter, scan } = setup(async () => { throw Object.assign(new Error('no right'), { status: 403 }); });
    expect(numbersOf(await adapter.list({ status: 'REL' }))).toEqual(['4000004']);
    expect(scan()).toContain('SystemStatusText');
});

test('a status that is no order status in the table is compared with the status texts', async () => {
    const { adapter, rfc } = setup(orders());
    expect((await adapter.list({ status: 'MANC' })).totalCount).toBe(0);
    expect(rfc.readTable).not.toHaveBeenCalled();
});
