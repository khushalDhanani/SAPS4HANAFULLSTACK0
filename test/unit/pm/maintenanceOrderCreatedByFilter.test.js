'use strict';

const MaintenanceOrderAdapter = require('../../../srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter');
const { PLAN_CREATOR_SENTINEL } = MaintenanceOrderAdapter;

function order(num, createdBy, notif = '', ts = '2026-12-30T10:00:00Z', status = 'REL', plant = '1120') {
    const ms = Date.parse(ts);
    return {
        MaintenanceOrder: String(num),
        MaintenancePlant: plant,
        CreatedByUser: createdBy,
        MaintenanceNotification: notif,
        MaintOrderCreationDateTime: `/Date(${ms}+0000)/`,
        SystemStatusText: status,
        UserStatusText: ''
    };
}

function createFakeClient({ orders = [], notifications = [], shortNotif = false, shortOrder = false, notifError = null } = {}) {
    const urls = [];
    const client = {
        get: jest.fn(async (rawUrl) => {
            const url = decodeURIComponent(rawUrl);
            urls.push(url);

            if (url.includes('/API_MAINTNOTIFICATION/MaintenanceNotification')) {
                if (notifError) throw notifError;
                const keys = [...url.matchAll(/MaintenanceNotification eq '(\d+)'/g)].map((m) => m[1].replace(/^0+/, ''));
                if (keys.length) {
                    return { data: { d: { results: notifications.filter((n) => keys.includes(n.MaintenanceNotification.replace(/^0+/, ''))) } } };
                }
                const creatorMatch = /CreatedByUser eq '((?:[^']|'')*)'/.exec(url);
                let matched = notifications;
                if (url.includes("CreatedByUser eq '' or startswith(CreatedByUser,'IP')")) {
                    matched = notifications.filter((n) => !n.CreatedByUser || n.CreatedByUser.startsWith('IP'));
                } else if (creatorMatch) {
                    const target = creatorMatch[1].replace(/''/g, "'");
                    matched = notifications.filter((n) => n.CreatedByUser === target);
                }
                const top = Number(/\$top=(\d+)/.exec(url)?.[1] || 200);
                const skip = Number(/\$skip=(\d+)/.exec(url)?.[1] || 0);
                const slice = matched.slice(skip, skip + top);
                return {
                    data: {
                        d: {
                            __count: String(matched.length),
                            results: shortNotif ? slice.slice(0, Math.max(0, slice.length - 1)) : slice
                        }
                    }
                };
            }

            if (url.includes('/API_MAINTENANCEORDER;v=2/MaintenanceOrder')) {
                const orderKeys = [...url.matchAll(/MaintenanceOrder eq '([^']+)'/g)].map((m) => m[1]);
                if (orderKeys.length) {
                    return { data: { d: { results: orders.filter((o) => orderKeys.includes(o.MaintenanceOrder)) } } };
                }
                let matched = [...orders];
                const plantMatch = /MaintenancePlant eq '([^']+)'/.exec(url);
                if (plantMatch) matched = matched.filter((o) => o.MaintenancePlant === plantMatch[1]);
                const creatorMatch = /CreatedByUser eq '((?:[^']|'')*)'/.exec(url);
                if (creatorMatch) {
                    const target = creatorMatch[1].replace(/''/g, "'");
                    matched = matched.filter((o) => o.CreatedByUser === target);
                }
                if (url.includes("MaintenanceNotification eq ''")) {
                    matched = matched.filter((o) => !o.MaintenanceNotification);
                } else {
                    const notifKeys = [...url.matchAll(/MaintenanceNotification eq '(\d+)'/g)].map((m) => m[1].replace(/^0+/, ''));
                    if (notifKeys.length) {
                        matched = matched.filter((o) => notifKeys.includes(String(o.MaintenanceNotification || '').replace(/^0+/, '')));
                    }
                }
                matched.sort((a, b) => String(b.MaintenanceOrder || '').padStart(12, '0').localeCompare(String(a.MaintenanceOrder || '').padStart(12, '0')));
                const top = Number(/\$top=(\d+)/.exec(url)?.[1] || 25);
                const skip = Number(/\$skip=(\d+)/.exec(url)?.[1] || 0);
                const slice = matched.slice(skip, skip + top);
                return {
                    data: {
                        d: {
                            __count: String(matched.length),
                            results: shortOrder ? slice.slice(0, Math.max(0, slice.length - 1)) : slice
                        }
                    }
                };
            }
            return { data: { d: { results: [] } } };
        })
    };
    const rfc = {
        call: jest.fn().mockResolvedValue({ DATA: [] }),
        readTable: jest.fn(async (table) => {
            if (table === 'USER_ADDR') return [{ BNAME: 'JDOE', NAME_TEXTC: 'Jane Doe' }, { BNAME: 'JOBUSER', NAME_TEXTC: 'Job Runner' }];
            if (table === 'JEST') return orders.filter((o) => o.SystemStatusText === 'TECO').map((o) => ({ OBJNR: `OR${o.MaintenanceOrder.padStart(12, '0')}` }));
            return [];
        })
    };
    return { adapter: new MaintenanceOrderAdapter({ client, rfc }), client, rfc, urls };
}

describe('MaintenanceOrderAdapter Created By filter', () => {
    test('fast path merges direct orders and scheduled orders linked to user notifications, deduped and newest first', async () => {
        const orders = [
            order('4000001', 'JDOE', '', '2026-12-28T10:00:00Z'),
            order('4000002', 'IP1020261229', '1001', '2026-12-29T10:00:00Z'),
            order('4000003', 'OTHER', '1001', '2026-12-30T10:00:00Z'), // manual order by OTHER linked to JDOE notif -> excluded
            order('4000004', 'JDOE', '1001', '2026-12-31T10:00:00Z'), // appears in both direct and linked -> deduped
            order('4000005', 'OTHER', '', '2026-12-31T11:00:00Z')
        ];
        const notifications = [{ MaintenanceNotification: '1001', CreatedByUser: 'JDOE' }];
        const { adapter, urls } = createFakeClient({ orders, notifications });

        const res = await adapter.list({ createdBy: 'jdoe', top: 25, skip: 0 });
        expect(res.totalCount).toBe(3);
        expect(res.items.map((i) => i.maintenanceOrder)).toEqual(['4000004', '4000002', '4000001']);
        expect(res.items.every((i) => i.createdByName === 'Jane Doe')).toBe(true);
        // Fast path must not scan all orders without a CreatedByUser or MaintenanceNotification filter
        const unfilteredOrderScans = urls.filter((u) => u.includes('/API_MAINTENANCEORDER') && u.includes('$inlinecount') && !u.includes('CreatedByUser') && !u.includes('MaintenanceNotification'));
        expect(unfilteredOrderScans).toHaveLength(0);
    });

    test('fast path works when user has zero notifications', async () => {
        const orders = [
            order('4000010', 'JDOE', '', '2026-12-30T10:00:00Z'),
            order('4000011', 'OTHER', '', '2026-12-30T11:00:00Z')
        ];
        const { adapter } = createFakeClient({ orders, notifications: [] });
        const res = await adapter.list({ createdBy: 'JDOE' });
        expect(res.totalCount).toBe(1);
        expect(res.items.map((i) => i.maintenanceOrder)).toEqual(['4000010']);
    });

    test('PLAN sentinel returns scheduled orders with no notification or scheduled/empty notification creator', async () => {
        const orders = [
            order('4000020', 'IP1020261229', '', '2026-12-29T10:00:00Z'),
            order('4000021', 'IP1020261230', '2001', '2026-12-30T10:00:00Z'), // notif has IP10 creator -> included
            order('4000022', 'IP1020261230', '2002', '2026-12-30T11:00:00Z'), // notif has empty creator -> included
            order('4000023', 'IP1020261230', '2003', '2026-12-30T12:00:00Z'), // notif has human creator -> excluded
            order('4000024', 'JDOE', '', '2026-12-31T10:00:00Z'), // direct human order -> excluded
            order('4000025', 'IP10SMITH', '', '2026-12-31T11:00:00Z') // human ID starting with IP10 -> excluded
        ];
        const notifications = [
            { MaintenanceNotification: '2001', CreatedByUser: 'IP1020261230' },
            { MaintenanceNotification: '2002', CreatedByUser: '' },
            { MaintenanceNotification: '2003', CreatedByUser: 'JDOE' }
        ];
        const { adapter } = createFakeClient({ orders, notifications });
        const res = await adapter.list({ createdBy: PLAN_CREATOR_SENTINEL });
        expect(res.totalCount).toBe(3);
        expect(res.items.map((i) => i.maintenanceOrder)).toEqual(['4000022', '4000021', '4000020']);
    });

    test('high-volume creator (>200 notifications) uses full scan path and caches subsequent pages', async () => {
        const notifications = Array.from({ length: 205 }, (_, i) => ({
            MaintenanceNotification: String(3000 + i),
            CreatedByUser: 'JOBUSER'
        }));
        const orders = [
            order('4000030', 'JOBUSER', '', '2026-12-31T12:00:00Z'),
            order('4000031', 'IP1020261230', '3000', '2026-12-30T12:00:00Z'),
            order('4000032', 'IP1020261229', '3204', '2026-12-29T12:00:00Z'),
            order('4000033', 'OTHER', '', '2026-12-28T12:00:00Z')
        ];
        const { adapter, urls } = createFakeClient({ orders, notifications });

        const page1 = await adapter.list({ createdBy: 'JOBUSER', top: 2, skip: 0 });
        expect(page1.totalCount).toBe(3);
        expect(page1.items.map((i) => i.maintenanceOrder)).toEqual(['4000032', '4000031']);

        const scansAfterPage1 = urls.filter((u) => u.includes('$inlinecount')).length;
        const page2 = await adapter.list({ createdBy: 'JOBUSER', top: 2, skip: 2 });
        expect(page2.items.map((i) => i.maintenanceOrder)).toEqual(['4000030']);
        expect(urls.filter((u) => u.includes('$inlinecount')).length).toBe(scansAfterPage1);

        // First page always re-reads SAP
        await adapter.list({ createdBy: 'JOBUSER', top: 2, skip: 0 });
        expect(urls.filter((u) => u.includes('$inlinecount')).length).toBeGreaterThan(scansAfterPage1);
    });

    test('combines createdBy with status and plant filters in one scan pass', async () => {
        const notifications = [{ MaintenanceNotification: '4001', CreatedByUser: 'JDOE' }];
        const orders = [
            order('4000040', 'JDOE', '', '2026-12-31T10:00:00Z', 'TECO', '1120'),
            order('4000041', 'IP1020261230', '4001', '2026-12-30T10:00:00Z', 'REL', '1120'),
            order('4000042', 'JDOE', '', '2026-12-29T10:00:00Z', 'TECO', '1110')
        ];
        const { adapter, urls } = createFakeClient({ orders, notifications });
        const res = await adapter.list({ createdBy: 'JDOE', status: 'TECO', plant: '1120' });
        expect(res.totalCount).toBe(1);
        expect(res.items.map((i) => i.maintenanceOrder)).toEqual(['4000040']);
        expect(urls.some((u) => u.includes("MaintenancePlant eq '1120'"))).toBe(true);
    });

    test('escapes apostrophes in createdBy', async () => {
        const { adapter, urls } = createFakeClient({ orders: [order('4000050', "O'BRIEN")], notifications: [] });
        const res = await adapter.list({ createdBy: "O'BRIEN" });
        expect(res.totalCount).toBe(1);
        expect(urls.some((u) => u.includes("CreatedByUser eq 'O''BRIEN'"))).toBe(true);
    });

    test('fails closed on incomplete notification read or notification API error', async () => {
        const notifications = [{ MaintenanceNotification: '5001', CreatedByUser: 'JDOE' }];
        const orders = [order('4000060', 'IP1020261230', '5001')];
        await expect(createFakeClient({ orders, notifications, shortNotif: true }).adapter.list({ createdBy: 'JDOE' }))
            .rejects.toMatchObject({ status: 502 });
        await expect(createFakeClient({ orders, notifications, shortOrder: true }).adapter.list({ createdBy: 'JDOE' }))
            .rejects.toMatchObject({ status: 502 });
        await expect(createFakeClient({ orders, notifications, notifError: Object.assign(new Error('down'), { status: 503 }) }).adapter.list({ createdBy: 'JDOE' }))
            .rejects.toMatchObject({ status: 503 });
    });

    test('searchUsers delegates to BAPI_USER_GETLIST', async () => {
        const { adapter, rfc } = createFakeClient();
        rfc.call = jest.fn().mockResolvedValue({ USERLIST: [{ USERNAME: 'JDOE', FULLNAME: 'Jane Doe' }] });
        const users = await adapter.searchUsers('jane');
        expect(users).toEqual([{ code: 'JDOE', name: 'Jane Doe' }]);
    });
});

describe('MaintenanceOrderAdapter date range filter (_buildFilter)', () => {
    const { _buildFilter } = MaintenanceOrderAdapter;

    test('builds inclusive OData V2 datetime clauses for dateFrom, dateTo, or both', () => {
        expect(_buildFilter({ dateFrom: '2026-12-01', dateTo: '2026-12-31' })).toBe(
            "MaintOrdBasicStartDate ge datetime'2026-12-01T00:00:00' and MaintOrdBasicStartDate le datetime'2026-12-31T23:59:59'"
        );
        expect(_buildFilter({ dateFrom: '2026-12-01' })).toBe("MaintOrdBasicStartDate ge datetime'2026-12-01T00:00:00'");
        expect(_buildFilter({ dateTo: '2026-12-31' })).toBe("MaintOrdBasicStartDate le datetime'2026-12-31T23:59:59'");
    });

    test.each([
        [{ dateFrom: '01-12-2026' }, 'YYYY-MM-DD format'],
        [{ dateTo: '2026-02-30' }, 'valid calendar date'],
        [{ dateFrom: '2026-12-31', dateTo: '2026-12-01' }, 'cannot be after Date To']
    ])('rejects invalid date filter %j with 400', (params, msg) => {
        expect(() => _buildFilter(params)).toThrow(msg);
        try {
            _buildFilter(params);
        } catch (err) {
            expect(err.status).toBe(400);
        }
    });
});
