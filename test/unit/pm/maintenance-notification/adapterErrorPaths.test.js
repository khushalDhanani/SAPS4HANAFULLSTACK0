'use strict';

/**
 * MaintenanceNotificationAdapter error and mapping paths not covered by adapterAndService.test.js (readiness M-E).
 * SAP RFC and OData are scripted fakes; nothing reaches SAP.
 */

const MaintenanceNotificationAdapter = require('../../../../srv/integration/s4hana/pm/maintenance-notification/MaintenanceNotificationAdapter');

const INPUT = { notificationType: 'M1', description: 'Motor vibration', plant: '1120', equipment: '10000000' };

/** RFC fake: `answers[fm]` returns the answer (or throws); records every function module called. */
function rfcFake(answers = {}) {
    const fms = [];
    const call = async (fm, params) => {
        fms.push(fm);
        const a = answers[fm];
        return typeof a === 'function' ? a(params) : (a || {});
    };
    return { fms, rfc: { call: jest.fn(call), session: jest.fn(async (fn) => fn(call)) } };
}
const created = { NOTIFHEADER_EXPORT: { NOTIF_NO: '%00000000001' }, RETURN: [] };
const httpFake = (data) => ({ get: jest.fn().mockResolvedValue({ data }), post: jest.fn().mockResolvedValue({ data }) });

describe('MaintenanceNotificationAdapter — error and mapping paths', () => {
    describe('createNotification before COMMIT: rollback, nothing saved', () => {
        test('CREATE without a notification number: 502 SAP_MISSING_NOTIF_NO, rollback, no SAVE', async () => {
            const f = rfcFake({ BAPI_ALM_NOTIF_CREATE: { NOTIFHEADER_EXPORT: {}, RETURN: [] } });
            const err = await new MaintenanceNotificationAdapter({ rfcClient: f.rfc }).createNotification(INPUT).catch((e) => e);
            expect(err).toMatchObject({ status: 502, code: 'SAP_MISSING_NOTIF_NO' });
            expect(err.uncertainCommit).toBeUndefined();
            expect(f.fms).toEqual(['BAPI_ALM_NOTIF_CREATE', 'BAPI_TRANSACTION_ROLLBACK']);
        });

        test('SAVE keeps only the temporary %-number: 502 SAP_UNCONFIRMED_NOTIF_NO, rollback, no COMMIT', async () => {
            const f = rfcFake({ BAPI_ALM_NOTIF_CREATE: created, BAPI_ALM_NOTIF_SAVE: { NOTIFHEADER: {}, RETURN: [] } });
            const err = await new MaintenanceNotificationAdapter({ rfcClient: f.rfc }).createNotification(INPUT).catch((e) => e);
            expect(err).toMatchObject({ status: 502, code: 'SAP_UNCONFIRMED_NOTIF_NO' });
            expect(err.uncertainCommit).toBeUndefined();
            expect(f.fms).toEqual(['BAPI_ALM_NOTIF_CREATE', 'BAPI_ALM_NOTIF_SAVE', 'BAPI_TRANSACTION_ROLLBACK']);
        });

        test.each([
            ['an authorization message', { TYPE: 'E', ID: 'IM', NUMBER: '123', MESSAGE: 'You are not authorized for plant 1120' }, 403, 'IM/123'],
            ['a system abort', { TYPE: 'A', MESSAGE: 'Update terminated' }, 502, 'SAP_CREATE_ERROR'],
            ['a plain error', { TYPE: 'E', MESSAGE: 'Equipment 10000000 does not exist' }, 422, 'SAP_CREATE_ERROR']
        ])('CREATE refused with %s maps to %s', async (_case, message, status, code) => {
            const f = rfcFake({ BAPI_ALM_NOTIF_CREATE: { RETURN: [message] } });
            await expect(new MaintenanceNotificationAdapter({ rfcClient: f.rfc }).createNotification(INPUT))
                .rejects.toMatchObject({ status, code, sapOrigin: true, message: message.MESSAGE });
        });

        test('an error without text gets the stage name', async () => {
            const f = rfcFake({ BAPI_ALM_NOTIF_CREATE: { RETURN: [{ TYPE: 'E' }] } });
            await expect(new MaintenanceNotificationAdapter({ rfcClient: f.rfc }).createNotification(INPUT))
                .rejects.toMatchObject({ message: 'SAP create failed' });
        });
    });

    describe('getNotificationDetail', () => {
        test('refuses an empty number without calling SAP', async () => {
            const f = rfcFake();
            await expect(new MaintenanceNotificationAdapter({ rfcClient: f.rfc }).getNotificationDetail('  ')).rejects.toMatchObject({ status: 400 });
            expect(f.fms).toHaveLength(0);
        });

        test('a number without leading zeros, as the list shows it, is sent in the SAP format', async () => {
            const rfc = { call: jest.fn(async () => ({ NOTIFHEADER_EXPORT: { NOTIF_NO: '000010050901' } })) };
            await new MaintenanceNotificationAdapter({ rfcClient: rfc }).getNotificationDetail('10050901');
            expect(rfc.call).toHaveBeenCalledWith('BAPI_ALM_NOTIF_GET_DETAIL', { NUMBER: '000010050901' });
        });

        test('a SAP error is answered 404 with the SAP message', async () => {
            const f = rfcFake({ BAPI_ALM_NOTIF_GET_DETAIL: { RETURN: [{ TYPE: 'E', MESSAGE: 'Notification 1 does not exist' }] } });
            await expect(new MaintenanceNotificationAdapter({ rfcClient: f.rfc }).getNotificationDetail('1'))
                .rejects.toMatchObject({ status: 404, message: 'Notification 1 does not exist' });
        });
    });

    describe('getAuthorizedNotificationTypes fails closed', () => {
        test.each(['USER_IS_LOCKED', 'USER_DONT_EXIST', undefined])('AUTHORITY_CHECK exception %s is passed on', async (key) => {
            const f = rfcFake({
                RFC_READ_TABLE: { DATA: [{ WA: 'M1' }] },
                AUTHORITY_CHECK: () => { throw Object.assign(new Error('check failed'), { key }); }
            });
            await expect(new MaintenanceNotificationAdapter({ rfcClient: f.rfc }).getAuthorizedNotificationTypes('jdoe'))
                .rejects.toMatchObject({ message: 'check failed' });
        });

        test('returns only the types SAP authorizes, sorted and without duplicates', async () => {
            const f = rfcFake({
                RFC_READ_TABLE: { DATA: [{ WA: 'M2' }, { WA: 'M1' }, { WA: 'M1' }, { WA: ' ' }] },
                AUTHORITY_CHECK: (p) => { throw Object.assign(new Error('x'), { key: p.VALUE1 === 'M1' ? 'USER_IS_AUTHORIZED' : 'USER_NOT_AUTHORIZED' }); }
            });
            await expect(new MaintenanceNotificationAdapter({ rfcClient: f.rfc }).getAuthorizedNotificationTypes('jdoe')).resolves.toEqual(['M1']);
            expect(f.fms.filter((fm) => fm === 'AUTHORITY_CHECK')).toHaveLength(2);
        });
    });

    describe('status changes (setInProcess / completeNotification)', () => {
        test('refuses an empty or all-zero number without calling SAP', async () => {
            const http = httpFake({});
            const adapter = new MaintenanceNotificationAdapter({ rfcClient: rfcFake().rfc, httpClient: http });
            await expect(adapter.setInProcess('')).rejects.toMatchObject({ status: 400 });
            await expect(adapter.completeNotification('0000')).rejects.toMatchObject({ status: 400 });
            expect(http.post).not.toHaveBeenCalled();
        });

        test('strips leading zeros, escapes quotes and maps the answer', async () => {
            const http = httpFake({ d: { MaintenanceNotification: '10000456', NotifProcessingPhase: '2', NotifProcessingPhaseDesc: 'In process' } });
            const adapter = new MaintenanceNotificationAdapter({ rfcClient: rfcFake().rfc, httpClient: http });
            await expect(adapter.setInProcess('00010000456')).resolves.toEqual({ notificationNumber: '10000456', status: '2', statusText: 'In process' });
            expect(http.post.mock.calls[0][0]).toBe(`/sap/opu/odata/sap/API_MAINTNOTIFICATION/SetMaintNotifToInProcess?MaintenanceNotification=${encodeURIComponent("'10000456'")}&$format=json`);
            await adapter.completeNotification("A'B");
            expect(http.post.mock.calls[1][0]).toContain(`CompleteMaintNotification?MaintenanceNotification=${encodeURIComponent("'A''B'")}`);
        });

        test('an empty answer keeps the requested number', async () => {
            const http = { post: jest.fn().mockResolvedValue({}) };
            const adapter = new MaintenanceNotificationAdapter({ rfcClient: rfcFake().rfc, httpClient: http });
            await expect(adapter.completeNotification('77')).resolves.toEqual({ notificationNumber: '77', status: '', statusText: '' });
        });
    });

    describe('listInstalledEquipment', () => {
        test('filters by plant and query, clamps paging and strips leading zeros', async () => {
            const http = httpFake({ d: { __count: '2', results: [
                { Equipment: '000000000010000001', TechnicalObjectDescription: 'Pump', MaintenancePlanningPlant: '1120', SuperiorTechnicalObjectLabel: 'FL-1', SuperiorTechnicalObjectName: 'Line 1' },
                { TechnicalObjectLabel: 'PUMP-B' },
                { Equipment: '' }
            ] } });
            const adapter = new MaintenanceNotificationAdapter({ rfcClient: rfcFake().rfc, httpClient: http });
            const res = await adapter.listInstalledEquipment({ plant: '1120', searchQuery: 'pump', top: '999', skip: '-5' });
            expect(res).toEqual({ totalCount: 2, items: [
                { equipment: '10000001', description: 'Pump', plant: '1120', functionalLocation: 'FL-1', functionalLocationName: 'Line 1' },
                { equipment: 'PUMP-B', description: '', plant: '', functionalLocation: '', functionalLocationName: '' }
            ] });
            const url = decodeURIComponent(http.get.mock.calls[0][0]);
            expect(url).toContain("MaintenancePlant eq '1120'");
            expect(url).toContain("substringof('pump',SuperiorTechnicalObjectLabel)");
            expect(url).toContain('$top=200&$skip=0');
        });

        test('counts the rows when SAP sends no __count', async () => {
            const http = httpFake({ d: { results: [{ Equipment: '1' }] } });
            const res = await new MaintenanceNotificationAdapter({ rfcClient: rfcFake().rfc, httpClient: http }).listInstalledEquipment();
            expect(res.totalCount).toBe(1);
            expect(decodeURIComponent(http.get.mock.calls[0][0])).toContain('$top=25&$skip=0');
        });
    });

    describe('value helps and list mapping', () => {
        test('a repeated plant search is answered from the cache', async () => {
            const http = httpFake({ d: { results: [{ Plant: '1120', PlantName: 'Main' }, { Plant: '' }] } });
            const adapter = new MaintenanceNotificationAdapter({ rfcClient: rfcFake().rfc, httpClient: http });
            expect(await adapter.searchPlants('11')).toEqual([{ code: '1120', name: 'Main' }]);
            expect(await adapter.searchPlants('11')).toEqual([{ code: '1120', name: 'Main' }]);
            expect(http.get).toHaveBeenCalledTimes(1);
        });

        test('listNotifications reads ISO dates and leaves unknown date and time formats empty', async () => {
            const http = httpFake({ d: { results: [
                { MaintenanceNotification: '1', CreationDate: '2026-12-18T00:00:00', CreationTime: 'PT09H05M07S' },
                { MaintenanceNotification: '2', CreationDate: 'yesterday', CreationTime: '9:05' }
            ] } });
            const res = await new MaintenanceNotificationAdapter({ rfcClient: rfcFake().rfc, httpClient: http }).listNotifications();
            expect(res.totalCount).toBe(2);
            expect(res.items.map((i) => [i.createdDate, i.createdTime])).toEqual([['2026-12-18', '09:05:07'], ['', '']]);
            expect(http.get.mock.calls[0][0]).not.toContain('$filter=');
        });
    });
});

describe('names of the notification types in the list', () => {
    const httpClient = { get: async () => ({ data: { d: { __count: '1', results: [{ MaintenanceNotification: '1', NotificationType: 'BD' }] } } }) };
    const read = async (rfcClient) => (await new MaintenanceNotificationAdapter({ httpClient, rfcClient }).listNotifications({})).items[0];

    test('come from SAP and are read once', async () => {
        const readTable = jest.fn().mockResolvedValue([{ QMART: 'BD', QMARTX: 'Breakdown' }]);
        const adapter = new MaintenanceNotificationAdapter({ httpClient, rfcClient: { readTable } });
        await adapter.listNotifications({});
        expect((await adapter.listNotifications({})).items[0]).toMatchObject({ notificationType: 'BD', notificationTypeName: 'Breakdown' });
        expect(readTable).toHaveBeenCalledTimes(1);
    });

    test('the list still loads when SAP refuses them, with the app\'s own names', async () => {
        expect(await read({ readTable: jest.fn().mockRejectedValue(new Error('no authorization')) })).toMatchObject({ notificationNumber: '1', notificationTypeName: 'Breakdown Notification' });
    });
});
