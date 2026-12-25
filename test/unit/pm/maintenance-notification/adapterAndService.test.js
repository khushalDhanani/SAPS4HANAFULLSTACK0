'use strict';

const MaintenanceNotificationAdapter = require('../../../../srv/integration/s4hana/pm/maintenance-notification/MaintenanceNotificationAdapter');

describe('MaintenanceNotificationAdapter BAPI lifecycle', () => {
    function makeRfc(callImpl) {
        return {
            call: jest.fn(callImpl),
            session: jest.fn(async (fn) => fn(jest.fn(callImpl)))
        };
    }

    test('executes CREATE -> SAVE -> COMMIT (WAIT=X) -> GET_DETAIL read-back in one session', async () => {
        const calls = [];
        const rfc = {
            session: jest.fn(async (fn) => fn(async (fm, params) => {
                calls.push({ fm, params });
                if (fm === 'BAPI_ALM_NOTIF_CREATE') {
                    return { NOTIFHEADER_EXPORT: { NOTIF_NO: '%00000000001' }, RETURN: [] };
                }
                if (fm === 'BAPI_ALM_NOTIF_SAVE') {
                    return { NOTIFHEADER: { NOTIF_NO: '000010000456' }, RETURN: [] };
                }
                if (fm === 'BAPI_TRANSACTION_COMMIT') {
                    return { RETURN: {} };
                }
                if (fm === 'BAPI_ALM_NOTIF_GET_DETAIL') {
                    return {
                        NOTIFHEADER_EXPORT: {
                            NOTIF_NO: '000010000456',
                            NOTIF_TYPE: 'M1',
                            SHORT_TEXT: 'Motor vibration',
                            PLANPLANT: '1120'
                        },
                        RETURN: []
                    };
                }
                return {};
            }))
        };

        const adapter = new MaintenanceNotificationAdapter({ rfcClient: rfc });
        const result = await adapter.createNotification({
            notificationType: 'M1',
            description: 'Motor vibration',
            plant: '1120',
            equipment: '10000000'
        });

        expect(calls.map((c) => c.fm)).toEqual([
            'BAPI_ALM_NOTIF_CREATE',
            'BAPI_ALM_NOTIF_SAVE',
            'BAPI_TRANSACTION_COMMIT',
            'BAPI_ALM_NOTIF_GET_DETAIL'
        ]);
        expect(calls[1].params).toEqual({ NUMBER: '%00000000001' });
        expect(calls[2].params).toEqual({ WAIT: 'X' });
        expect(calls[3].params).toEqual({ NUMBER: '000010000456' });
        expect(result.notificationNumber).toBe('000010000456');
        expect(result.status).toBe('CREATED');
    });

    test('rolls back via BAPI_TRANSACTION_ROLLBACK when CREATE returns E/A/X', async () => {
        const calls = [];
        const rfc = {
            session: jest.fn(async (fn) => fn(async (fm) => {
                calls.push(fm);
                if (fm === 'BAPI_ALM_NOTIF_CREATE') {
                    return { RETURN: [{ TYPE: 'E', ID: 'IM', NUMBER: '010', MESSAGE: 'Invalid equipment' }] };
                }
                return {};
            }))
        };

        const adapter = new MaintenanceNotificationAdapter({ rfcClient: rfc });
        await expect(adapter.createNotification({ notificationType: 'M1', description: 'Test', plant: '1120', equipment: '10000000' }))
            .rejects.toMatchObject({ status: 422, message: 'Invalid equipment' });
        expect(calls).toEqual(['BAPI_ALM_NOTIF_CREATE', 'BAPI_TRANSACTION_ROLLBACK']);
    });

    test('rolls back when failOnWarning is enabled and CREATE returns W', async () => {
        const calls = [];
        const rfc = {
            session: jest.fn(async (fn) => fn(async (fm) => {
                calls.push(fm);
                if (fm === 'BAPI_ALM_NOTIF_CREATE') {
                    return {
                        NOTIFHEADER_EXPORT: { NOTIF_NO: '%00000000001' },
                        RETURN: [{ TYPE: 'W', ID: 'IM', NUMBER: '020', MESSAGE: 'Minor warning' }]
                    };
                }
                return {};
            }))
        };

        const adapter = new MaintenanceNotificationAdapter({ rfcClient: rfc });
        await expect(adapter.createNotification({ notificationType: 'M1', description: 'Test', plant: '1120', equipment: '10000000' }, { failOnWarning: true }))
            .rejects.toMatchObject({ status: 422, code: 'SAP_WARNING_REJECTED' });
        expect(calls).toEqual(['BAPI_ALM_NOTIF_CREATE', 'BAPI_TRANSACTION_ROLLBACK']);
    });

    test('marks commit timeout with uncertainCommit=true and candidateNumber for reconciliation', async () => {
        const rfc = {
            session: jest.fn(async (fn) => fn(async (fm) => {
                if (fm === 'BAPI_ALM_NOTIF_CREATE') return { NOTIFHEADER_EXPORT: { NOTIF_NO: '%00000000001' }, RETURN: [] };
                if (fm === 'BAPI_ALM_NOTIF_SAVE') return { NOTIFHEADER: { NOTIF_NO: '000010000999' }, RETURN: [] };
                if (fm === 'BAPI_TRANSACTION_COMMIT') {
                    throw Object.assign(new Error('RFC call to BAPI_TRANSACTION_COMMIT timed out'), {
                        status: 504,
                        code: 'RFC_TIMEOUT',
                        timedOut: true
                    });
                }
                return {};
            }))
        };

        const adapter = new MaintenanceNotificationAdapter({ rfcClient: rfc });
        await expect(adapter.createNotification({ notificationType: 'M1', description: 'Test', plant: '1120', equipment: '10000000' }))
            .rejects.toMatchObject({ status: 504, uncertainCommit: true, candidateNumber: '000010000999' });
    });

    describe('after COMMIT was sent every failure leaves the result open', () => {
        const failingAt = (failAt, answer) => makeRfc(async (fm) => {
            if (fm === failAt) return answer();
            if (fm === 'BAPI_ALM_NOTIF_CREATE') return { NOTIFHEADER_EXPORT: { NOTIF_NO: '%00000000001' }, RETURN: [] };
            if (fm === 'BAPI_ALM_NOTIF_SAVE') return { NOTIFHEADER: { NOTIF_NO: '000010000999' }, RETURN: [] };
            return {};
        });
        const create = (rfc) => new MaintenanceNotificationAdapter({ rfcClient: rfc })
            .createNotification({ notificationType: 'M1', description: 'Test', plant: '1120', equipment: '10000000' });
        const dropped = () => { throw Object.assign(new Error('connection closed'), { code: 'RFC_COMMUNICATION_FAILURE' }); };

        test.each([
            ['connection dropped during COMMIT', 'BAPI_TRANSACTION_COMMIT', dropped],
            ['COMMIT refused', 'BAPI_TRANSACTION_COMMIT', () => ({ RETURN: { TYPE: 'E', MESSAGE: 'Update terminated' } })],
            ['read-back failed', 'BAPI_ALM_NOTIF_GET_DETAIL', dropped],
            ['read-back without the notification', 'BAPI_ALM_NOTIF_GET_DETAIL', () => ({})]
        ])('%s', async (_case, failAt, answer) => {
            await expect(create(failingAt(failAt, answer))).rejects.toMatchObject({ uncertainCommit: true, candidateNumber: '000010000999' });
        });

        test('a connection dropped before COMMIT saved nothing', async () => {
            const err = await create(failingAt('BAPI_ALM_NOTIF_SAVE', dropped)).catch((e) => e);
            expect(err.message).toBe('connection closed');
            expect(err.uncertainCommit).toBeUndefined();
        });
    });

    test('getNotificationDetail and getValueHelps return expected shapes', async () => {
        const rfc = makeRfc(async (fm) => {
            if (fm === 'BAPI_ALM_NOTIF_GET_DETAIL') {
                return { NOTIFHEADER_EXPORT: { NOTIF_NO: '000010000456', NOTIF_TYPE: 'M1', SHORT_TEXT: 'Test' }, RETURN: [] };
            }
            return {};
        });
        const adapter = new MaintenanceNotificationAdapter({ rfcClient: rfc });
        const detail = await adapter.getNotificationDetail('000010000456');
        expect(detail.notificationNumber).toBe('000010000456');

        const vh = await adapter.getValueHelps();
        expect(vh.notificationTypes.some((t) => t.code === 'M1')).toBe(true);
        expect(vh.priorities.map((p) => p.code)).toEqual(['1', '2', '3', '4']);
    });

    test('getValueHelps reads live SAP TQ80, TQ80_T, T356, and T356_T tables when readTable is available', async () => {
        const rfc = {
            session: jest.fn(),
            readTable: jest.fn(async (table) => {
                if (table === 'TQ80') return [{ QMART: 'M1', QMTYP: '01', RBNR: '000000001', AUART: 'PM01', PARGR: 'PM', STSMA: '', ARTPR: 'PM' }];
                if (table === 'TQ80_T') return [{ QMART: 'M1', QMARTX: 'Maintenance Request' }];
                if (table === 'T356') return [{ ARTPR: 'PM', PRIOK: '2', TAGBN: '00', EHTBG: '', TAGEN: '04', EHTEN: '10' }];
                if (table === 'T356_T') return [{ ARTPR: 'PM', PRIOK: '2', PRIOKX: '2-High' }];
                return [];
            })
        };
        const adapter = new MaintenanceNotificationAdapter({ rfcClient: rfc });
        const vh = await adapter.getValueHelps();
        expect(vh.notificationTypes).toEqual([{
            code: 'M1',
            name: 'Maintenance Request',
            priorityType: 'PM',
            orderType: 'PM01',
            catalogProfile: '000000001',
            partnerProcedure: 'PM',
            statusProfile: ''
        }]);
        expect(vh.priorities).toEqual([{
            code: '2',
            name: '2-High',
            priorityType: 'PM',
            startOffset: 0,
            startUnit: 'D',
            endOffset: 4,
            endUnit: 'D',
            responseSummary: 'Required Start: +0d, Required End: +4d'
        }]);
    });

    test('rolls back when BAPI_ALM_NOTIF_SAVE returns E/A/X', async () => {
        const calls = [];
        const rfc = {
            session: jest.fn(async (fn) => fn(async (fm) => {
                calls.push(fm);
                if (fm === 'BAPI_ALM_NOTIF_CREATE') return { NOTIFHEADER_EXPORT: { NOTIF_NO: '%00000000001' }, RETURN: [] };
                if (fm === 'BAPI_ALM_NOTIF_SAVE') {
                    return { RETURN: [{ TYPE: 'E', ID: 'IM', NUMBER: '050', MESSAGE: 'Save failed in SAP' }] };
                }
                return {};
            }))
        };
        const adapter = new MaintenanceNotificationAdapter({ rfcClient: rfc });
        await expect(adapter.createNotification({ notificationType: 'M1', description: 'Save error', plant: '1120', equipment: '10000000' }))
            .rejects.toMatchObject({ status: 422, message: 'Save failed in SAP' });
        expect(calls).toEqual(['BAPI_ALM_NOTIF_CREATE', 'BAPI_ALM_NOTIF_SAVE', 'BAPI_TRANSACTION_ROLLBACK']);
    });

    test('fails safely when BAPI_TRANSACTION_COMMIT returns E/A/X', async () => {
        const rfc = {
            session: jest.fn(async (fn) => fn(async (fm) => {
                if (fm === 'BAPI_ALM_NOTIF_CREATE') return { NOTIFHEADER_EXPORT: { NOTIF_NO: '%00000000001' }, RETURN: [] };
                if (fm === 'BAPI_ALM_NOTIF_SAVE') return { NOTIFHEADER: { NOTIF_NO: '000010000456' }, RETURN: [] };
                if (fm === 'BAPI_TRANSACTION_COMMIT') {
                    return { RETURN: [{ TYPE: 'E', ID: 'SY', NUMBER: '002', MESSAGE: 'Commit rejected' }] };
                }
                return {};
            }))
        };
        const adapter = new MaintenanceNotificationAdapter({ rfcClient: rfc });
        await expect(adapter.createNotification({ notificationType: 'M1', description: 'Commit error', plant: '1120', equipment: '10000000' }))
            .rejects.toMatchObject({ status: 502, message: 'Commit rejected' });
    });

    test('preserves original error if BAPI_TRANSACTION_ROLLBACK itself fails', async () => {
        const rfc = {
            session: jest.fn(async (fn) => fn(async (fm) => {
                if (fm === 'BAPI_ALM_NOTIF_CREATE') {
                    return { RETURN: [{ TYPE: 'E', ID: 'IM', NUMBER: '011', MESSAGE: 'Original CREATE error' }] };
                }
                if (fm === 'BAPI_TRANSACTION_ROLLBACK') {
                    throw new Error('Rollback transport dropped');
                }
                return {};
            }))
        };
        const adapter = new MaintenanceNotificationAdapter({ rfcClient: rfc });
        await expect(adapter.createNotification({ notificationType: 'M1', description: 'Rollback fail', plant: '1120', equipment: '10000000' }))
            .rejects.toMatchObject({ status: 422, message: 'Original CREATE error' });
    });

    test('propagates RFC connection failure cleanly', async () => {
        const rfc = {
            session: jest.fn().mockRejectedValue(Object.assign(new Error('RFC_COMMUNICATION_FAILURE'), { status: 503 }))
        };
        const adapter = new MaintenanceNotificationAdapter({ rfcClient: rfc });
        await expect(adapter.createNotification({ notificationType: 'M1', description: 'Conn error', plant: '1120', equipment: '10000000' }))
            .rejects.toMatchObject({ status: 503, message: 'RFC_COMMUNICATION_FAILURE' });
    });

    test('allows warning-only SAP response when failOnWarning is false and preserves warning', async () => {
        const rfc = {
            session: jest.fn(async (fn) => fn(async (fm) => {
                if (fm === 'BAPI_ALM_NOTIF_CREATE') {
                    return {
                        NOTIFHEADER_EXPORT: { NOTIF_NO: '%00000000001' },
                        RETURN: [{ TYPE: 'W', ID: 'IM', NUMBER: '021', MESSAGE: 'Non-blocking warning' }]
                    };
                }
                if (fm === 'BAPI_ALM_NOTIF_SAVE') return { NOTIFHEADER: { NOTIF_NO: '000010000457' }, RETURN: [] };
                if (fm === 'BAPI_TRANSACTION_COMMIT') return { RETURN: {} };
                if (fm === 'BAPI_ALM_NOTIF_GET_DETAIL') {
                    return { NOTIFHEADER_EXPORT: { NOTIF_NO: '000010000457', NOTIF_TYPE: 'M1', SHORT_TEXT: 'Warn ok' }, RETURN: [] };
                }
                return {};
            }))
        };
        const adapter = new MaintenanceNotificationAdapter({ rfcClient: rfc });
        const res = await adapter.createNotification({ notificationType: 'M1', description: 'Warn ok', plant: '1120', equipment: '10000000' });
        expect(res.notificationNumber).toBe('000010000457');
        expect(res.sapMessages.some((m) => m.type === 'W' && m.message === 'Non-blocking warning')).toBe(true);
    });

    test('searchPlants, searchEquipment, and searchFunctionalLocations query SAP OData value helps', async () => {
        const httpClient = {
            get: jest.fn(async (url) => {
                if (url.includes('I_Plant')) return { data: { d: { results: [{ Plant: '1120', PlantName: 'Genesis' }] } } };
                if (url.includes('C_ObjPgTechnicalObject') && url.includes('EAMS_EQUI')) {
                    return {
                        data: {
                            d: {
                                results: [
                                    {
                                        Equipment: '10002347',
                                        TechnicalObjectLabel: '10002347',
                                        TechnicalObjectDescription: 'Reactor',
                                        MaintenancePlant: '1120',
                                        SuperiorObjIsEquipOrFuncnlLoc: 'EAMS_FL',
                                        SuperiorTechnicalObjectLabel: '1120-P04-2-N001',
                                        SuperiorTechnicalObjectName: 'Plant 4'
                                    },
                                    {
                                        Equipment: '10002345',
                                        TechnicalObjectLabel: '10002345',
                                        TechnicalObjectDescription: 'Tank',
                                        MaintenancePlant: '1120',
                                        SuperiorObjIsEquipOrFuncnlLoc: '',
                                        SuperiorTechnicalObjectLabel: ''
                                    }
                                ]
                            }
                        }
                    };
                }
                if (url.includes('C_ObjPgTechnicalObject') && url.includes('EAMS_FL')) {
                    return { data: { d: { results: [{ TechnicalObject: '?010', TechnicalObjectLabel: '1120-P08-1', TechnicalObjectDescription: 'First Floor', MaintenancePlant: '1120' }] } } };
                }
                return { data: { d: { results: [] } } };
            })
        };
        const adapter = new MaintenanceNotificationAdapter({ rfcClient: { session: jest.fn() }, httpClient });
        expect(await adapter.searchPlants('1120')).toEqual([{ code: '1120', name: 'Genesis' }]);
        expect(await adapter.searchEquipment('1000', '1120')).toEqual([
            { code: '10002347', name: 'Reactor', plant: '1120', functionalLocation: '1120-P04-2-N001', functionalLocationName: 'Plant 4' },
            { code: '10002345', name: 'Tank', plant: '1120', functionalLocation: '', functionalLocationName: '' }
        ]);
        expect(httpClient.get.mock.calls[1][0]).toContain("MaintenancePlant%20eq%20'1120'");
        expect(await adapter.searchFunctionalLocations('1120', '1120')).toEqual([{ code: '?010', label: '1120-P08-1', name: 'First Floor', plant: '1120' }]);
    });

    test('searchUsers queries BAPI_USER_GETLIST and filters by username or full name', async () => {
        const rfc = {
            call: jest.fn().mockResolvedValue({
                USERLIST: [
                    { USERNAME: 'KHUSHAL', FULLNAME: 'Khushal Dhanani' },
                    { USERNAME: 'VSREDDY', FULLNAME: 'V S Reddy' }
                ]
            }),
            session: jest.fn()
        };
        const adapter = new MaintenanceNotificationAdapter({ rfcClient: rfc, httpClient: { get: jest.fn() } });
        expect(await adapter.searchUsers('khu')).toEqual([{ code: 'KHUSHAL', name: 'Khushal Dhanani' }]);
        expect(await adapter.searchUsers('reddy')).toEqual([{ code: 'VSREDDY', name: 'V S Reddy' }]);
        expect(rfc.call).toHaveBeenCalledTimes(1); // second call served from TtlCache
        // SAP returns no names without WITH_USERNAME, and MAX_ROWS would cut the list (READ-ONLY check, 2026-12-25).
        expect(rfc.call).toHaveBeenCalledWith('BAPI_USER_GETLIST', { WITH_USERNAME: 'X' });
    });

    test('listNotifications queries API_MAINTNOTIFICATION with filters, paging, and date parsing', async () => {
        const httpClient = {
            get: jest.fn().mockResolvedValue({
                data: {
                    d: {
                        __count: '2',
                        results: [{
                            MaintenanceNotification: '10049728',
                            NotificationType: 'M1',
                            NotificationText: 'TEST-KHUSHAL',
                            TechnicalObject: '000000000010000002',
                            TechnicalObjectLabel: '10000002',
                            TechnicalObjectDescription: 'Reactor',
                            FunctionalLocationLabelName: '1120-P08-1',
                            MaintenancePlanningPlant: '1120',
                            MaintPriority: '1',
                            MaintPriorityDesc: '1-Very high',
                            NotifProcessingPhase: '1',
                            NotifProcessingPhaseDesc: 'Outstanding',
                            CreationDate: '/Date(1796256000000)/',
                            CreationTime: 'PT12H40M00S',
                            CreatedByUser: 'SAPAETHER',
                            ReportedByUser: 'KHUSHAL'
                        }]
                    }
                }
            })
        };
        const adapter = new MaintenanceNotificationAdapter({ rfcClient: { session: jest.fn() }, httpClient });
        const res = await adapter.listNotifications({ searchQuery: 'KHUSHAL', status: '1', priority: '1', top: 25, skip: 0 });
        expect(res.totalCount).toBe(2);
        expect(res.items[0]).toMatchObject({
            notificationNumber: '10049728',
            notificationType: 'M1',
            description: 'TEST-KHUSHAL',
            technicalObjectDisplay: '10000002 / 1120-P08-1',
            priorityText: '1-Very high',
            statusText: 'Outstanding',
            createdDate: '2026-12-03',
            createdTime: '12:40:00',
            createdBy: 'SAPAETHER',
            reportedBy: 'KHUSHAL'
        });
        const calledUrl = httpClient.get.mock.calls[0][0];
        expect(calledUrl).toContain('API_MAINTNOTIFICATION/MaintenanceNotification');
        expect(calledUrl).toContain('CreatedByUser');
        expect(calledUrl).toContain('$orderby=CreationDate desc,CreationTime desc');
        expect(calledUrl).toContain("NotifProcessingPhase%20eq%20'1'");
        expect(calledUrl).toContain("MaintPriority%20eq%20'1'");
    });

    test('getValueHelps isolates cache entries per user id', async () => {
        const readTable = jest.fn(async (table) => {
            if (table === 'TQ80') return [{ QMART: 'M1', QMTYP: '01', ARTPR: 'PM' }];
            if (table === 'TQ80_T') return [{ QMART: 'M1', QMARTX: 'Maintenance Request' }];
            return [];
        });
        const adapter = new MaintenanceNotificationAdapter({ rfcClient: { session: jest.fn(), readTable } });

        await adapter.getValueHelps('alice');
        expect(readTable).toHaveBeenCalledTimes(4);

        await adapter.getValueHelps('alice');
        expect(readTable).toHaveBeenCalledTimes(4);

        await adapter.getValueHelps('bob');
        expect(readTable).toHaveBeenCalledTimes(8);
    });
});
