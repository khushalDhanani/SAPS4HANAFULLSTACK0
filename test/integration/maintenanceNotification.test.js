'use strict';

const cds = require('@sap/cds');

jest.mock('../../srv/integration/s4hana/pm/maintenance-notification/MaintenanceNotificationAdapter');
const MockAdapter = require('../../srv/integration/s4hana/pm/maintenance-notification/MaintenanceNotificationAdapter');

const mockCreate = jest.fn();
const mockGetDetail = jest.fn();
const mockGetValueHelps = jest.fn(() => ({
    notificationTypes: [{ code: 'M1', name: 'Maintenance Request' }],
    priorities: [{ code: '1', name: '1-Very high' }]
}));
const mockGetAuthorizedNotificationTypes = jest.fn().mockResolvedValue(['BD', 'I1', 'M1']);
MockAdapter.mockImplementation(() => ({
    createNotification: mockCreate,
    getNotificationDetail: mockGetDetail,
    getValueHelps: mockGetValueHelps,
    getAuthorizedNotificationTypes: mockGetAuthorizedNotificationTypes
}));

cds.test(__dirname + '/../../');

const AUDIT_ENTITY = 'saps4hana.pm.NotificationAudit';

describe('Integration: MaintenanceNotificationService idempotency, reconciliation & CAP persistence', () => {
    let srv;
    let maintSrv;

    beforeAll(async () => {
        srv = await cds.connect.to('saps4hana.pm.MaintenanceNotificationService');
        maintSrv = await cds.connect.to('saps4hana.pm.MaintenanceService');
    });

    beforeEach(async () => {
        mockCreate.mockReset();
        mockGetDetail.mockReset();
        mockGetAuthorizedNotificationTypes.mockReset().mockResolvedValue(['BD', 'I1', 'M1']);
        await cds.db.run(cds.ql.DELETE.from(AUDIT_ENTITY));
    });

    test('creates notification once and returns cached result on duplicate requestKey', async () => {
        mockCreate.mockResolvedValueOnce({
            success: true,
            notificationNumber: '000010000777',
            notificationType: 'M1',
            status: 'CREATED',
            message: 'Notification 000010000777 created and verified in SAP S/4HANA',
            sapMessages: []
        });

        const reqData = {
            requestKey: 'req-dup-1',
            notificationType: 'M1',
            description: 'Motor overheating',
            plant: '1120'
        };

        const first = await srv.tx({ user: new cds.User({ id: 'khushal', roles: ['Admin'] }) })
            .send('createNotification', reqData);
        expect(first.notificationNumber).toBe('000010000777');
        expect(mockCreate).toHaveBeenCalledTimes(1);

        const second = await srv.tx({ user: new cds.User({ id: 'khushal', roles: ['Admin'] }) })
            .send('createNotification', reqData);
        expect(second.notificationNumber).toBe('000010000777');
        expect(second.message).toContain('Duplicate request ignored');
        expect(mockCreate).toHaveBeenCalledTimes(1);
    });

    test('records UNCERTAIN_TIMEOUT on commit timeout and reconciles via BAPI_ALM_NOTIF_GET_DETAIL on retry', async () => {
        const timeoutErr = Object.assign(new Error('Commit timed out'), {
            status: 504,
            code: 'RFC_TIMEOUT',
            uncertainCommit: true,
            candidateNumber: '000010000888'
        });
        mockCreate.mockRejectedValueOnce(timeoutErr);

        const reqData = {
            requestKey: 'req-timeout-1',
            notificationType: 'M1',
            description: 'Pump leak',
            plant: '1120'
        };

        await expect(
            srv.tx({ user: new cds.User({ id: 'khushal', roles: ['Admin'] }) })
                .send('createNotification', reqData)
        ).rejects.toThrow(/10000888.*NOT confirmed. Check it in SAP before/);

        const audit = await cds.db.run(cds.ql.SELECT.one.from(AUDIT_ENTITY).where({ requestKey: 'req-timeout-1' }));
        expect(audit.status).toBe('UNCERTAIN_TIMEOUT');
        expect(audit.sapClassification).toBe('TIMEOUT');
        expect(audit.requestId).toBe('req-timeout-1');
        expect(audit.completedAt).toBeTruthy();
        expect(audit.notificationNumber).toBe('000010000888');

        mockGetDetail.mockResolvedValueOnce({
            notificationNumber: '000010000888',
            notificationType: 'M1',
            description: 'Pump leak'
        });

        const reconciled = await srv.tx({ user: new cds.User({ id: 'khushal', roles: ['Admin'] }) })
            .send('createNotification', reqData);
        expect(reconciled.notificationNumber).toBe('000010000888');
        expect(reconciled.message).toContain('Reconciled');
        expect(mockCreate).toHaveBeenCalledTimes(1);

        const updatedAudit = await cds.db.run(cds.ql.SELECT.one.from(AUDIT_ENTITY).where({ requestKey: 'req-timeout-1' }));
        expect(updatedAudit.status).toBe('CREATED');
    });

    test('getValueHelps returns PM value helps', async () => {
        const vh = await srv.tx({ user: new cds.User({ id: 'khushal', roles: ['Viewer'] }) })
            .send('getValueHelps');
        expect(vh.notificationTypes[0].code).toBe('M1');
    });

    test('a SAP 403 on value helps is answered as status 403 with code SAP_FORBIDDEN', async () => {
        const { S4HttpError } = require('../../srv/integration/s4hana/S4HttpErrors');
        mockGetValueHelps.mockRejectedValueOnce(new S4HttpError('S/4HANA refused the table read', { status: 403 }));
        await expect(
            srv.tx({ user: new cds.User({ id: 'khushal', roles: ['Viewer'] }) }).send('getValueHelps')
        ).rejects.toMatchObject({ status: 403, code: 'SAP_FORBIDDEN', message: 'S/4HANA refused the table read' });
    });

    test('SAP refusing the TQ80 table read under the user\'s session is answered 403 SAP_FORBIDDEN naming the table', async () => {
        const { tableReadRefusal } = require('../../srv/integration/s4hana/RfcClient');
        const abapErr = Object.assign(new Error('NOT_AUTHORIZED'), { name: 'ABAPError', key: 'NOT_AUTHORIZED' });
        mockGetValueHelps.mockRejectedValueOnce(tableReadRefusal(abapErr, 'TQ80'));
        const err = await srv.tx({ user: new cds.User({ id: 'khushal', roles: ['Viewer'] }) })
            .send('getValueHelps').catch((e) => e);
        expect(err).toMatchObject({ status: 403, code: 'SAP_FORBIDDEN' });
        expect(err.message).toMatch(/^Your SAP user is not authorized to read SAP table TQ80/);
    });

    test('an application 403 raised in the handler keeps a plain status code (no SAP code)', async () => {
        mockGetValueHelps.mockRejectedValueOnce(
            Object.assign(new Error('Plant 9999 is outside your authorized plants'), { status: 403 })
        );
        const err = await srv.tx({ user: new cds.User({ id: 'khushal', roles: ['Viewer'] }) })
            .send('getValueHelps').catch((e) => e);
        expect(err).toMatchObject({ code: 403, message: 'Plant 9999 is outside your authorized plants' });
        expect(String(err.code)).not.toMatch(/^SAP_/);
    });

    test('MaintenanceService.createPMNotification delegates and returns requestId', async () => {
        mockCreate.mockResolvedValueOnce({
            success: true,
            notificationNumber: '000010000555',
            notificationType: 'M1',
            status: 'CREATED',
            message: 'Notification 000010000555 created and verified in SAP S/4HANA',
            sapMessages: []
        });

        const res = await maintSrv.tx({ user: new cds.User({ id: 'khushal', roles: ['Admin'] }) })
            .send('createPMNotification', {
                requestId: 'req-maint-555',
                notificationType: 'M1',
                description: 'Alias endpoint test',
                plant: '1120'
            });
        expect(res.notificationNumber).toBe('000010000555');
        expect(res.requestId).toBe('req-maint-555');
        expect(res.status).toBe('CREATED');
    });

    test('isolates concurrent requests with distinct requestKeys and rejects concurrent PENDING duplicate', async () => {
        let releaseFirst;
        const firstGate = new Promise((resolve) => { releaseFirst = resolve; });

        mockCreate.mockImplementation(async (data) => {
            if (data.requestKey === 'req-conc-1') {
                await firstGate;
                return { success: true, notificationNumber: '000010001111', notificationType: 'M1', status: 'CREATED', message: 'ok', sapMessages: [] };
            }
            return { success: true, notificationNumber: '000010002222', notificationType: 'M1', status: 'CREATED', message: 'ok', sapMessages: [] };
        });

        const p1 = srv.tx({ user: new cds.User({ id: 'khushal', roles: ['Admin'] }) })
            .send('createNotification', { requestKey: 'req-conc-1', notificationType: 'M1', description: 'Concurrent 1' });
        const p2 = srv.tx({ user: new cds.User({ id: 'khushal', roles: ['Admin'] }) })
            .send('createNotification', { requestKey: 'req-conc-2', notificationType: 'M1', description: 'Concurrent 2' });

        // p1 calls SAP only after PENDING is stored: then fire duplicate req-conc-1
        while (!mockCreate.mock.calls.some(([d]) => d.requestKey === 'req-conc-1')) await new Promise((r) => setTimeout(r, 5));
        await expect(
            srv.tx({ user: new cds.User({ id: 'khushal', roles: ['Admin'] }) })
                .send('createNotification', { requestKey: 'req-conc-1', notificationType: 'M1', description: 'Concurrent 1' })
        ).rejects.toThrow(/already in progress/);

        releaseFirst();
        const [r1, r2] = await Promise.all([p1, p2]);
        expect(r1.notificationNumber).toBe('000010001111');
        expect(r2.notificationNumber).toBe('000010002222');
    });

    test('MaintenanceViewer reads PM value helps but is refused every notification create path', async () => {
        const viewer = new cds.User({ id: 'pmviewer', roles: ['MaintenanceViewer'] });
        const vh = await srv.tx({ user: viewer }).send('getValueHelps');
        expect(vh.notificationTypes[0].code).toBe('M1');

        const data = { requestKey: 'req-pmviewer-1', notificationType: 'M1', description: 'Viewer must not create' };
        await expect(srv.tx({ user: viewer }).send('createNotification', data)).rejects.toMatchObject({ code: 403 });
        await expect(srv.tx({ user: viewer }).send('createPMNotification', data)).rejects.toMatchObject({ code: 403 });
        await expect(maintSrv.tx({ user: viewer }).send('createPMNotification', data)).rejects.toMatchObject({ code: 403 });
        expect(mockCreate).not.toHaveBeenCalled();
    });

    test('rejects unauthorized Viewer and anonymous users on createNotification', async () => {
        await expect(
            srv.tx({ user: new cds.User({ id: 'viewer1', roles: ['Viewer'] }) })
                .send('createNotification', { notificationType: 'M1', description: 'Unauthorized' })
        ).rejects.toMatchObject({ code: 403 });

        await expect(
            srv.tx({ user: cds.User.anonymous })
                .send('createNotification', { notificationType: 'M1', description: 'Unauthenticated' })
        ).rejects.toMatchObject({ code: 401 });

        await expect(
            maintSrv.tx({ user: new cds.User({ id: 'viewer1', roles: ['Viewer'] }) })
                .send('createPMNotification', { notificationType: 'M1', description: 'Unauthorized' })
        ).rejects.toMatchObject({ code: 403 });
    });

    test('MaintenanceUser can create notifications and read PM value helps, but is denied other write access', async () => {
        const maintUser = new cds.User({ id: 'naresh', roles: ['Viewer', 'MaintenanceUser'] });
        const standaloneMaintUser = new cds.User({ id: 'pmonly', roles: ['MaintenanceUser'] });

        const vh = await srv.tx({ user: standaloneMaintUser }).send('getValueHelps');
        expect(vh.notificationTypes[0].code).toBe('M1');

        mockCreate.mockResolvedValueOnce({
            success: true,
            notificationNumber: '000010000999',
            notificationType: 'M1',
            status: 'CREATED',
            message: 'Notification 000010000999 created',
            sapMessages: []
        });
        const res1 = await srv.tx({ user: maintUser })
            .send('createNotification', { requestKey: 'req-mu-1', notificationType: 'M1', description: 'Bearing noise', plant: '1120' });
        expect(res1.notificationNumber).toBe('000010000999');

        mockCreate.mockResolvedValueOnce({
            success: true,
            notificationNumber: '000010001000',
            notificationType: 'M1',
            status: 'CREATED',
            message: 'Notification 000010001000 created',
            sapMessages: []
        });
        const res2 = await maintSrv.tx({ user: standaloneMaintUser })
            .send('createPMNotification', { requestKey: 'req-mu-2', notificationType: 'M1', description: 'Valve leak', plant: '1120' });
        expect(res2.notificationNumber).toBe('000010001000');

        const poSrv = await cds.connect.to('PurchaseOrderService');
        await expect(
            poSrv.tx({ user: maintUser }).send('createPurchaseOrder', {})
        ).rejects.toMatchObject({ code: 403 });

        const soSrv = await cds.connect.to('SalesOrderService');
        await expect(
            soSrv.tx({ user: maintUser }).send('createSalesOrder', {})
        ).rejects.toMatchObject({ code: 403 });
    });

    describe('notification types limited by the SAP check at sign-in (user attributes from the SAP session)', () => {
        const helps = {
            notificationTypes: [
                { code: 'BD', name: 'Breakdown', priorityType: 'PM' },
                { code: 'I1', name: 'Internal', priorityType: '' },
                { code: 'M1', name: 'Maintenance Request', priorityType: 'PM' }
            ],
            priorities: [{ code: '1', name: '1-Very high', priorityType: 'PM' }, { code: '9', name: 'Other', priorityType: 'ZZ' }]
        };
        const pmUser = (attr, roles = ['Viewer', 'MaintenanceUser']) => new cds.User({
            id: 'pmuser', roles, attr: { logon_name: 'PMUSER', ...attr }
        });

        test('getValueHelps returns only the allowed types and their priorities', async () => {
            mockGetValueHelps.mockReturnValueOnce(helps);
            const vh = await srv.tx({ user: pmUser({ PmNotificationTypesCheck: 'OK', PmNotificationTypes: ['BD'] }) }).send('getValueHelps');
            expect(vh.notificationTypes.map((t) => t.code)).toEqual(['BD']);
            expect(vh.priorities.map((p) => p.code)).toEqual(['1']);
            expect(vh.notificationTypesCheck).toBe('OK');
        });

        test('getValueHelps returns no type, with the reason, when none is allowed or the check failed', async () => {
            mockGetValueHelps.mockReturnValueOnce(helps);
            const none = await srv.tx({ user: pmUser({ PmNotificationTypesCheck: 'OK', PmNotificationTypes: [] }) }).send('getValueHelps');
            expect(none.notificationTypes).toEqual([]);
            expect(none.notificationTypesCheck).toBe('NONE_ALLOWED');

            mockGetValueHelps.mockReturnValueOnce(helps);
            const failed = await srv.tx({ user: pmUser({ PmNotificationTypesCheck: 'FAILED', PmNotificationTypes: [] }) }).send('getValueHelps');
            expect(failed.notificationTypes).toEqual([]);
            expect(failed.notificationTypesCheck).toBe('CHECK_FAILED');
        });

        test('Admin is unrestricted and XSUAA without sign-in attributes is checked against SAP', async () => {
            mockGetValueHelps.mockReturnValueOnce(helps);
            const admin = await srv.tx({ user: pmUser({ PmNotificationTypesCheck: 'FAILED' }, ['Admin']) }).send('getValueHelps');
            expect(admin.notificationTypes).toHaveLength(3);
            expect(admin.notificationTypesCheck).toBe('NOT_RESTRICTED');

            mockGetValueHelps.mockReturnValueOnce(helps);
            mockGetAuthorizedNotificationTypes.mockResolvedValueOnce(['BD']);
            const plain = await srv.tx({ user: pmUser({}) }).send('getValueHelps');
            expect(plain.notificationTypes.map((t) => t.code)).toEqual(['BD']);
            expect(plain.notificationTypesCheck).toBe('OK');
            expect(mockGetAuthorizedNotificationTypes).toHaveBeenCalledWith('PMUSER');
        });

        test('createNotification refuses a type SAP does not allow (403) without calling SAP, and accepts an allowed one', async () => {
            const allowedBd = pmUser({ PmNotificationTypesCheck: 'OK', PmNotificationTypes: ['BD'] });
            await expect(srv.tx({ user: allowedBd })
                .send('createNotification', { requestKey: 'req-type-1', notificationType: 'M1', description: 'Not allowed', plant: '1120' }))
                .rejects.toMatchObject({ code: 403, message: expect.stringContaining('do not allow creating notification type M1') });

            await expect(srv.tx({ user: pmUser({ PmNotificationTypesCheck: 'FAILED', PmNotificationTypes: [] }) })
                .send('createNotification', { requestKey: 'req-type-2', notificationType: 'BD', description: 'Check failed', plant: '1120' }))
                .rejects.toMatchObject({ code: 403, message: expect.stringContaining('could not be checked in SAP at sign-in') });
            expect(mockCreate).not.toHaveBeenCalled();
            expect(await cds.db.run(cds.ql.SELECT.from(AUDIT_ENTITY).where({ requestKey: { in: ['req-type-1', 'req-type-2'] } }))).toHaveLength(0);

            mockCreate.mockResolvedValueOnce({
                success: true, notificationNumber: '000010002000', notificationType: 'BD', status: 'CREATED', message: 'created', sapMessages: []
            });
            const ok = await srv.tx({ user: allowedBd })
                .send('createNotification', { requestKey: 'req-type-3', notificationType: 'bd', description: 'Pump breakdown', plant: '1120', reportedBy: 'ATTACKER' });
            expect(ok.notificationNumber).toBe('000010002000');
            expect(mockCreate).toHaveBeenCalledWith(expect.objectContaining({ reportedBy: 'PMUSER' }), expect.any(Object));
        });

        test('an XSUAA SAP check failure denies notification creation', async () => {
            mockGetAuthorizedNotificationTypes.mockRejectedValueOnce(new Error('SAP authorization unavailable'));
            await expect(srv.tx({ user: new cds.User({ id: 'pmuser', roles: ['Viewer', 'MaintenanceUser'], attr: {} }) })
                .send('createNotification', { requestKey: 'req-type-xsuaa-fail', notificationType: 'BD', description: 'Check failed', plant: '1120' }))
                .rejects.toMatchObject({ code: 403, message: expect.stringContaining('could not be checked in SAP') });
            expect(mockCreate).not.toHaveBeenCalled();
        });

        test('the alias endpoints apply the same type limit: createPMNotification and /maintenance/createPMNotification', async () => {
            const allowedBd = pmUser({ PmNotificationTypesCheck: 'OK', PmNotificationTypes: ['BD'] });
            for (const [service, key] of [[srv, 'req-type-alias-1'], [maintSrv, 'req-type-alias-2']]) {
                await expect(service.tx({ user: allowedBd })
                    .send('createPMNotification', { requestKey: key, notificationType: 'M1', description: 'Not allowed', plant: '1120' }))
                    .rejects.toMatchObject({ code: 403, message: expect.stringContaining('do not allow creating notification type M1') });
            }
            expect(mockCreate).not.toHaveBeenCalled();

            mockCreate.mockResolvedValueOnce({
                success: true, notificationNumber: '000010002001', notificationType: 'BD', status: 'CREATED', message: 'created', sapMessages: []
            });
            const ok = await maintSrv.tx({ user: allowedBd })
                .send('createPMNotification', { requestKey: 'req-type-alias-3', notificationType: 'BD', description: 'Pump breakdown', plant: '1120' });
            expect(ok.notificationNumber).toBe('000010002001');
        });
    });
});
