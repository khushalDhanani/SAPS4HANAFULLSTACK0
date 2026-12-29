'use strict';

const path = require('path');
const cds = require('@sap/cds');
const express = require('express');
const { setDbScope } = require('../../../../srv/auth/dbScopeContext');

describe('MaintenanceNotificationService handlers & NotificationAudit lifecycle', () => {
    let service;
    let mockAdapter;

    beforeAll(async () => {
        const db = await cds.connect.to('db');
        db.model = cds.compile.for.nodejs(await cds.load(path.resolve(__dirname, '../../../../db')));

        mockAdapter = {
            getAuthorizedNotificationTypes: jest.fn(async () => ['M1', 'M2']),
            createNotification: jest.fn(async (payload) => ({
                notificationNumber: '000010050901',
                notificationType: payload.notificationType || 'M1',
                status: 'CREATED',
                message: 'Notification created',
                sapMessages: []
            })),
            getNotificationDetail: jest.fn(async (num) => ({
                notificationNumber: num,
                notificationType: 'M1',
                description: 'Pump leak'
            })),
            getValueHelps: jest.fn(async () => ({
                notificationTypes: [
                    { code: 'M1', priorityType: 'PM' },
                    { code: 'Z9', priorityType: 'Z9' }
                ],
                priorities: [
                    { priorityType: 'PM', priority: '1' },
                    { priorityType: 'Z9', priority: '2' }
                ]
            })),
            searchPlants: jest.fn(async (q) => [{ code: '1120', query: q }]),
            searchEquipment: jest.fn(async (q, p) => [{ code: 'EQ1', query: q, plant: p }]),
            searchFunctionalLocations: jest.fn(async (q, p) => [{ code: 'FL1', query: q, plant: p }]),
            searchUsers: jest.fn(async (q) => [{ code: 'JDOE', query: q }]),
            listNotifications: jest.fn(async () => ({ totalCount: 1, items: [{ notificationNumber: '10050901' }] })),
            listInstalledEquipment: jest.fn(async () => ({ totalCount: 1, items: [{ equipment: 'EQ1' }] })),
            setInProcess: jest.fn(async (num) => ({ notificationNumber: num, status: 'NOPR' })),
            completeNotification: jest.fn(async (num) => ({ notificationNumber: num, status: 'NOCO' }))
        };

        jest.doMock('../../../../srv/integration/s4hana/pm/maintenance-notification/MaintenanceNotificationAdapter', () => {
            return class MockMaintenanceNotificationAdapter {
                constructor() { return mockAdapter; }
            };
        });

        const serviceCds = path.resolve(__dirname, '../../../../srv/pm/maintenance-notification/service.cds');
        const serviceJs = path.resolve(__dirname, '../../../../srv/pm/maintenance-notification/service.js');
        const csn = await cds.load([path.resolve(__dirname, '../../../../db'), serviceCds]);
        const app = express();
        const services = await cds.serve('MaintenanceNotificationService').from(csn).with(serviceJs).in(app);
        service = Array.isArray(services) ? services[0] : services;
    });

    afterAll(async () => {
        delete process.env.NODE_ENV;
        jest.dontMock('../../../../srv/integration/s4hana/pm/maintenance-notification/MaintenanceNotificationAdapter');
        await cds.db.disconnect();
    });

    beforeEach(() => {
        jest.clearAllMocks();
        delete process.env.NODE_ENV;
    });

    const userAllTypes = new cds.User({
        id: 'pm-notif-user',
        roles: ['MaintenanceUser'],
        attr: { logon_name: 'PM_SAP_USER', NotificationTypes: ['M1', 'M2'], NotificationTypesCheck: 'OK' }
    });
    const userUnrestricted = new cds.User({
        id: 'pm-admin',
        roles: ['Admin', 'MaintenanceUser']
    });

    test('createNotification checks type scope, production identity, and NotificationAudit idempotency', async () => {
        const tx = service.tx({ user: userAllTypes });

        // 1. Disallowed type -> 403
        await expect(tx.send('createNotification', {
            notificationType: 'Z9',
            description: 'Disallowed type'
        })).rejects.toMatchObject({ code: 403 });

        // 2. CHECK_REQUIRED -> adapter failure -> 403
        const checkRequiredUser = new cds.User({
            id: 'check-user',
            roles: ['MaintenanceUser'],
            attr: { logon_name: 'CHECK_SAP', NotificationTypesCheck: 'CHECK_REQUIRED' }
        });
        mockAdapter.getAuthorizedNotificationTypes.mockRejectedValueOnce(new Error('RFC down'));
        await expect(service.tx({ user: checkRequiredUser }).send('createNotification', {
            notificationType: 'M1',
            description: 'Check failed'
        })).rejects.toMatchObject({ code: 403 });

        // 3. Production without logon_name -> 403
        process.env.NODE_ENV = 'production';
        const noLogonUser = new cds.User({ id: 'no-logon', roles: ['MaintenanceUser'] });
        await expect(service.tx({ user: noLogonUser }).send('createNotification', {
            notificationType: 'M1',
            description: 'Missing SAP identity'
        })).rejects.toMatchObject({ code: 403 });
        delete process.env.NODE_ENV;

        // 4. Happy path with requestKey & warning message -> CREATED
        mockAdapter.createNotification.mockResolvedValueOnce({
            notificationNumber: '000010050901',
            notificationType: 'M1',
            status: 'CREATED',
            message: 'Created with warning',
            sapMessages: [{ type: 'W', message: 'Check equipment' }]
        });
        const key1 = 'req-notif-created-001';
        const created = await tx.send('createNotification', {
            requestId: key1,
            notificationType: 'M1',
            description: 'Pump vibration',
            plant: '1120'
        });
        expect(created).toMatchObject({
            success: true,
            notificationNumber: '000010050901',
            status: 'CREATED',
            requestId: key1
        });

        // 5. Duplicate CREATED requestKey -> idempotent replay without calling SAP again
        const replay = await tx.send('createNotification', {
            requestKey: key1,
            notificationType: 'M1',
            description: 'Pump vibration',
            plant: '1120'
        });
        expect(replay).toMatchObject({
            success: true,
            notificationNumber: '000010050901',
            status: 'CREATED'
        });
        expect(mockAdapter.createNotification).toHaveBeenCalledTimes(1);

        // 6. FAILED requestKey can be reclaimed once more
        const keyFail = 'req-notif-fail-002';
        mockAdapter.createNotification.mockRejectedValueOnce(Object.assign(new Error('Invalid plant'), {
            status: 400,
            sapMessages: [{ type: 'E', message: 'Invalid plant' }]
        }));
        await expect(tx.send('createNotification', {
            requestId: keyFail,
            notificationType: 'M1',
            description: 'Bad plant'
        })).rejects.toMatchObject({ code: 400 });

        const reclaimed = await tx.send('createNotification', {
            requestId: keyFail,
            notificationType: 'M1',
            description: 'Fixed plant'
        });
        expect(reclaimed.success).toBe(true);

        // 7. uncertainCommit -> 504 SAP_WRITE_NOT_CONFIRMED -> reconcile on retry
        const keyUncertain = 'req-notif-uncertain-003';
        mockAdapter.createNotification.mockRejectedValueOnce(Object.assign(new Error('Timeout during commit'), {
            uncertainCommit: true,
            candidateNumber: '000010050909'
        }));
        await expect(tx.send('createNotification', {
            requestId: keyUncertain,
            notificationType: 'M1',
            description: 'Timeout test'
        })).rejects.toMatchObject({ status: 504, code: 'SAP_WRITE_NOT_CONFIRMED' });

        // First retry: SAP read-back fails -> 409
        mockAdapter.getNotificationDetail.mockRejectedValueOnce(new Error('Still unreachable'));
        await expect(tx.send('createNotification', {
            requestId: keyUncertain,
            notificationType: 'M1',
            description: 'Timeout test'
        })).rejects.toMatchObject({ status: 409, code: 'SAP_WRITE_NOT_CONFIRMED' });

        // Second retry: SAP read-back succeeds -> reconciled CREATED
        const reconciled = await tx.send('createNotification', {
            requestId: keyUncertain,
            notificationType: 'M1',
            description: 'Timeout test'
        });
        expect(reconciled).toMatchObject({
            success: true,
            notificationNumber: '000010050909',
            status: 'CREATED'
        });
    });

    test('getNotificationDetail, getValueHelps, search/list, and lifecycle handlers delegate and handle errors', async () => {
        const tx = service.tx({ user: userAllTypes });
        const txUnrestricted = service.tx({ user: userUnrestricted });

        // getNotificationDetail: found, 404, 500
        await expect(tx.send('getNotificationDetail', { notificationNumber: '10050901' }))
            .resolves.toMatchObject({ notificationNumber: '10050901' });
        mockAdapter.getNotificationDetail.mockResolvedValueOnce(null);
        await expect(tx.send('getNotificationDetail', { notificationNumber: '99999999' }))
            .rejects.toMatchObject({ code: 404 });
        mockAdapter.getNotificationDetail.mockRejectedValueOnce(Object.assign(new Error('SAP down'), { status: 503 }));
        await expect(tx.send('getNotificationDetail', { notificationNumber: '10050901' }))
            .rejects.toMatchObject({ code: 503 });

        // getValueHelps: restricted vs unrestricted vs NONE_ALLOWED
        const vhRestricted = await tx.send('getValueHelps', {});
        expect(vhRestricted.notificationTypes).toEqual([{ code: 'M1', priorityType: 'PM' }]);
        expect(vhRestricted.priorities).toEqual([{ priorityType: 'PM', priority: '1' }]);
        expect(vhRestricted.notificationTypesCheck).toBe('OK');

        const vhUnrestricted = await txUnrestricted.send('getValueHelps', {});
        expect(vhUnrestricted.notificationTypes).toHaveLength(2);
        expect(vhUnrestricted.notificationTypesCheck).toBe('NOT_RESTRICTED');

        const checkReqUser = new cds.User({
            id: 'check-ok',
            roles: ['MaintenanceUser'],
            attr: { logon_name: 'CHECK_OK', NotificationTypesCheck: 'CHECK_REQUIRED' }
        });
        mockAdapter.getAuthorizedNotificationTypes.mockResolvedValueOnce(['M1']);
        const vhChecked = await service.tx({ user: checkReqUser }).send('getValueHelps', {});
        expect(vhChecked.notificationTypesCheck).toBe('OK');

        // Search & list handlers
        await expect(tx.send('searchPlants', { query: '1120' })).resolves.toEqual([{ code: '1120', query: '1120' }]);
        await expect(tx.send('searchEquipment', { query: 'EQ', plant: '1120' })).resolves.toEqual([{ code: 'EQ1', query: 'EQ', plant: '1120' }]);
        await expect(tx.send('searchFunctionalLocations', { query: 'FL', plant: '1120' })).resolves.toEqual([{ code: 'FL1', query: 'FL', plant: '1120' }]);
        await expect(tx.send('searchUsers', { query: 'JDOE' })).resolves.toEqual([{ code: 'JDOE', query: 'JDOE' }]);
        await expect(tx.send('list', {})).resolves.toMatchObject({ totalCount: 1 });
        await expect(tx.send('listInstalledEquipment', {})).resolves.toMatchObject({ totalCount: 1 });

        // Error propagation on search/list
        mockAdapter.searchPlants.mockRejectedValueOnce(new Error('Search failed'));
        await expect(tx.send('searchPlants', { query: 'X' })).rejects.toMatchObject({ code: 502 });

        // Lifecycle actions + error propagation
        await expect(tx.send('setInProcess', { notificationNumber: '10050901' }))
            .resolves.toMatchObject({ notificationNumber: '10050901', status: 'NOPR' });
        await expect(tx.send('completeNotification', { notificationNumber: '10050901' }))
            .resolves.toMatchObject({ notificationNumber: '10050901', status: 'NOCO' });

        mockAdapter.completeNotification.mockRejectedValueOnce(new Error('Complete failed'));
        await expect(tx.send('completeNotification', { notificationNumber: '10050901' }))
            .rejects.toMatchObject({ code: 500 });
    });

    describe.each(['setInProcess', 'completeNotification'])('%s checks the plants and type SAP holds', (action) => {
        // Many maintenance users hold maintenance and planning plants only, no general plant.
        const send = (row, dimensions = { MAINT_PLANT: { codes: ['1120'] }, WORK_PLANT: { codes: ['1120'] }, PM_NOTIF_TYPE: { codes: ['M1'] } }) => {
            const user = new cds.User({ id: 'pm-1120', roles: ['MaintenanceUser'] });
            setDbScope(user, { plants: null, warehouses: null, dimensions });
            if (row instanceof Error) mockAdapter.getNotificationDetail.mockRejectedValueOnce(row);
            else mockAdapter.getNotificationDetail.mockResolvedValueOnce(row);
            return service.tx({ user }).send(action, { notificationNumber: '10050901' });
        };

        test.each([
            ['both plants in scope', { notificationType: 'M1', planningPlant: '1120', maintenancePlant: '1120' }],
            ['no maintenance plant on the notification', { notificationType: 'M1', planningPlant: '1120', maintenancePlant: '' }]
        ])('allowed: %s', async (_name, row) => {
            await expect(send(row)).resolves.toMatchObject({ notificationNumber: '10050901' });
            expect(mockAdapter[action]).toHaveBeenCalledTimes(1);
        });

        test.each([
            ['other planning plant', { notificationType: 'M1', planningPlant: '1130', maintenancePlant: '1120' }, 403],
            ['other maintenance plant', { notificationType: 'M1', planningPlant: '1120', maintenancePlant: '1130' }, 403],
            ['other notification type', { notificationType: 'Z9', planningPlant: '1120', maintenancePlant: '1120' }, 403],
            ['no planning plant in the SAP answer', { notificationType: 'M1', planningPlant: '', maintenancePlant: '1120' }, 403],
            ['notification not found', null, 404],
            ['SAP cannot be read', Object.assign(new Error('SAP down'), { status: 503 }), 503]
        ])('refused without a change in SAP: %s', async (_name, row, code) => {
            const err = await send(row).catch((e) => e);
            expect(Number(err.code || err.status)).toBe(code);
            expect(mockAdapter[action]).not.toHaveBeenCalled();
        });
    });
});
