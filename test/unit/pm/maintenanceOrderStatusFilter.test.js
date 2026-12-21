'use strict';

const MaintenanceOrderAdapter = require('../../../srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter');

/** 5,300 orders, newest first; only old ones are released (REL). */
const ORDERS = Array.from({ length: 5300 }, (_, i) => ({
    MaintenanceOrder: String(4005300 - i),
    MaintenancePlant: '1120',
    SystemStatusText: i >= 4990 && i % 5 === 0 ? 'REL  MANC NMAT' : 'CRTD MANC PREL'
}));
const RELEASED = ORDERS.filter((o) => o.SystemStatusText.startsWith('REL')).map((o) => o.MaintenanceOrder);

function setup({ failPage, shortPage } = {}) {
    const urls = [];
    const client = {
        get: jest.fn(async (rawUrl) => {
            const url = decodeURIComponent(rawUrl);
            if (!url.includes('/MaintenanceOrder?')) return { data: { d: { results: [] } } };
            urls.push(url);
            const keys = [...url.matchAll(/MaintenanceOrder eq '(\d+)'/g)].map((m) => m[1]);
            // SAP may answer in any order.
            if (keys.length) return { data: { d: { results: ORDERS.filter((o) => keys.includes(o.MaintenanceOrder)).reverse() } } };
            const top = Number(/\$top=(\d+)/.exec(url)[1]);
            const skip = Number(/\$skip=(\d+)/.exec(url)[1]);
            if (skip && failPage) throw Object.assign(new Error('SAP down'), { status: 503 });
            return { data: { d: { __count: String(ORDERS.length), results: ORDERS.slice(skip, skip + (skip && shortPage ? 1 : top)) } } };
        })
    };
    const adapter = new MaintenanceOrderAdapter({ client, rfc: { call: async () => ({ DATA: [] }) } });
    return { adapter, scans: () => urls.filter((u) => u.includes('$inlinecount')).length, urls };
}

test('finds orders older than the newest 200, newest first, with the true count', async () => {
    const { adapter } = setup();
    const res = await adapter.list({ status: 'rel', top: 25 });
    expect(res.totalCount).toBe(RELEASED.length);
    expect(res.items.map((o) => o.maintenanceOrder)).toEqual(RELEASED.slice(0, 25));
});

test('further pages use the same scan, the first page reads SAP again', async () => {
    const { adapter, scans } = setup();
    await adapter.list({ status: 'REL', top: 60 });
    expect(scans()).toBe(2);
    const second = await adapter.list({ status: 'REL', top: 60, skip: 60 });
    expect(second.items.map((o) => o.maintenanceOrder)).toEqual(RELEASED.slice(60));
    expect(scans()).toBe(2);
    await adapter.list({ status: 'REL', top: 60 });
    expect(scans()).toBe(4);
});

test('the other filters stay in SAP, and a status is matched as a whole code', async () => {
    const { adapter, urls } = setup();
    const res = await adapter.list({ status: 'PRE', plant: '1120' });
    expect(res).toEqual({ totalCount: 0, items: [] });
    expect(urls.every((u) => u.includes("MaintenancePlant eq '1120'"))).toBe(true);
});

test.each([
    ['a page cannot be read', { failPage: true }, 503],
    ['a page is incomplete', { shortPage: true }, 502]
])('no shortened list when %s', async (_name, options, status) => {
    await expect(setup(options).adapter.list({ status: 'REL' })).rejects.toMatchObject({ status });
});
