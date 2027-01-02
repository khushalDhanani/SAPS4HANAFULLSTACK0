'use strict';

const TtlCache = require('../../../srv/common/TtlCache');
const { orderCreatorNames, readUserNames, searchSapUsers } = require('../../../srv/integration/s4hana/pm/creatorNames');
const MaintenanceOrderAdapter = require('../../../srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter');
const MaintenanceNotificationAdapter = require('../../../srv/integration/s4hana/pm/maintenance-notification/MaintenanceNotificationAdapter');

const NAMES = { JDOE: 'Jane Doe', PLANNER: 'Paul Planner' };

/** SAP answers: names of the users in NAMES, creators of the notifications given. */
function fakeSap(notifications = {}) {
    return {
        cache: new TtlCache(),
        rfc: {
            readTable: jest.fn(async (_table, _fields, where) => where
                .map((line) => /'(.*)'$/.exec(line)[1])
                .filter((id) => NAMES[id])
                .map((id) => ({ BNAME: id, NAME_TEXTC: NAMES[id] })))
        },
        client: {
            get: jest.fn(async (url) => ({
                data: { d: { results: [...decodeURIComponent(url).matchAll(/MaintenanceNotification eq '(\d+)'/g)]
                    .map((m) => m[1].replace(/^0+/, '')) // SAP answers without leading zeros
                    .filter((no) => notifications[no])
                    .map((no) => ({ MaintenanceNotification: no, CreatedByUser: notifications[no] })) } }
            }))
        }
    };
}
const order = (createdByUser, maintenanceNotification = '') => ({ createdByUser, maintenanceNotification });

describe('names of the creators of maintenance orders and notifications', () => {
    test('a user is shown by name, a scheduled order by the creator of its notification', async () => {
        const sap = fakeSap({ 10049224: 'PLANNER' });
        expect(await orderCreatorNames(sap, [order('JDOE'), order('IP1020261231', '10049224')])).toEqual(['Jane Doe', 'Paul Planner']);
        expect(decodeURIComponent(sap.client.get.mock.calls[0][0])).toContain("MaintenanceNotification eq '000010049224'");
        expect(sap.rfc.readTable).toHaveBeenCalledWith('USER_ADDR', ['BNAME', 'NAME_TEXTC'],
            ["BNAME = 'JDOE'", "OR BNAME = 'PLANNER'"], 0, 0, false, { allowSystemCredentials: true });
    });

    test('a user without a name keeps the user ID, an order without creator stays empty', async () => {
        const sap = fakeSap({ 7: 'NONAME' });
        expect(await orderCreatorNames(sap, [order('NONAME'), order('IP1020261231', '7'), order('')])).toEqual(['NONAME', 'NONAME', '']);
    });

    test('a scheduled order never shows the IP10 mark: no notification, unknown notification, notification with the same mark', async () => {
        const sap = fakeSap({ 9: 'IP1020261231' });
        expect(await orderCreatorNames(sap, [order('IP1020261231'), order('IP1020261231', '8'), order('IP1020261231', '9')])).toEqual(['', '', '']);
    });

    test('users whose ID only starts like the mark are users', async () => {
        expect(await orderCreatorNames(fakeSap(), [order('IP10'), order('IP10SMITH')])).toEqual(['IP10', 'IP10SMITH']);
    });

    test('failed reads cost only the names, never the list, and are not remembered', async () => {
        const sap = fakeSap({ 7: 'JDOE' });
        const { get } = sap.client;
        const { readTable } = sap.rfc;
        sap.client.get = jest.fn().mockRejectedValue(new Error('403'));
        sap.rfc.readTable = jest.fn().mockRejectedValue(new Error('NOT_AUTHORIZED'));
        const rows = [order('JDOE'), order('IP1020261231', '7')];
        expect(await orderCreatorNames(sap, rows)).toEqual(['JDOE', '']);
        sap.client.get = get;
        sap.rfc.readTable = readTable;
        expect(await orderCreatorNames(sap, rows)).toEqual(['Jane Doe', 'Jane Doe']);
    });

    test('known creators and names are not read again; many notifications are read in groups of 50', async () => {
        const notifications = Object.fromEntries(Array.from({ length: 60 }, (_, i) => [String(1000 + i), 'JDOE']));
        const sap = fakeSap(notifications);
        const rows = Object.keys(notifications).map((no) => order('IP1020261231', no));
        for (let i = 0; i < 2; i++) expect(new Set(await orderCreatorNames(sap, rows))).toEqual(new Set(['Jane Doe']));
        expect(sap.client.get).toHaveBeenCalledTimes(2);
        expect(sap.rfc.readTable).toHaveBeenCalledTimes(1);
    });

    test('an apostrophe in a user ID is escaped', async () => {
        const { rfc, cache } = fakeSap();
        await readUserNames(rfc, ["O'NEIL"], cache);
        expect(rfc.readTable.mock.calls[0][2]).toEqual(["BNAME = 'O''NEIL'"]);
    });

    test('the orders list and the order page return the name beside the SAP value', async () => {
        const row = { MaintenanceOrder: '4000001', MaintenanceNotification: '10049224', CreatedByUser: 'IP1020261231' };
        const { rfc, client } = fakeSap({ 10049224: 'PLANNER' });
        const notificationRead = client.get;
        client.get = jest.fn(async (url) => {
            if (url.includes('/API_MAINTNOTIFICATION/')) return notificationRead(url);
            if (url.includes("MaintenanceOrder('4000001')")) return { data: { d: row } };
            return { data: { d: { __count: '1', results: url.includes('/API_MAINTENANCEORDER') ? [row] : [] } } };
        });
        const adapter = new MaintenanceOrderAdapter({ client, rfc: { ...rfc, call: jest.fn().mockResolvedValue({ DATA: [] }) } });
        const expected = { createdByUser: 'IP1020261231', createdByName: 'Paul Planner' };
        expect((await adapter.list({})).items[0]).toMatchObject(expected);
        expect(await adapter.getDetail('4000001')).toMatchObject(expected);
    });

    test('the notifications list returns the name, or the user ID when SAP has none', async () => {
        const results = [{ MaintenanceNotification: '1', CreatedByUser: 'JDOE' }, { MaintenanceNotification: '2', CreatedByUser: 'NONAME' }, { MaintenanceNotification: '3' }];
        const adapter = new MaintenanceNotificationAdapter({ rfcClient: fakeSap().rfc, httpClient: { get: jest.fn().mockResolvedValue({ data: { d: { results } } }) } });
        expect((await adapter.listNotifications()).items.map((i) => i.createdByName)).toEqual(['Jane Doe', 'NONAME', '']);
    });

    test('searchSapUsers caches BAPI_USER_GETLIST, matches ID or name case-insensitively, falls back to ID, and caps at 20', async () => {
        const users = Array.from({ length: 25 }, (_, i) => ({
            USERNAME: `U${String(i).padStart(2, '0')}`,
            FULLNAME: i === 0 ? '' : `User Name ${i}`,
            FIRSTNAME: i === 1 ? 'Alice' : '',
            LASTNAME: i === 1 ? 'Smith' : ''
        }));
        const rfc = { call: jest.fn().mockResolvedValue({ USERLIST: users }) };
        const cache = new TtlCache();

        const first = await searchSapUsers(rfc, cache, '');
        expect(first).toHaveLength(20);
        expect(first[0]).toEqual({ code: 'U00', name: 'U00' });
        expect(first[1]).toEqual({ code: 'U01', name: 'User Name 1' });

        expect(await searchSapUsers(rfc, cache, 'name 22')).toEqual([{ code: 'U22', name: 'User Name 22' }]);
        expect(await searchSapUsers(rfc, cache, 'u00')).toEqual([{ code: 'U00', name: 'U00' }]);
        expect(rfc.call).toHaveBeenCalledTimes(1);
        expect(rfc.call).toHaveBeenCalledWith('BAPI_USER_GETLIST', { WITH_USERNAME: 'X' });
    });
});
