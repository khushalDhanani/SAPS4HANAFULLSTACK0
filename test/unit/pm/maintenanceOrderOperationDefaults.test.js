'use strict';

const {
    nextOperationNumber,
    defaultPurchasingOrgForPlant,
    resolveOrderCurrency,
    deriveOperationDefaults,
    applyOperationInputDefaults
} = require('../../../srv/integration/s4hana/pm/maintenance-order/operationDefaults');
const { MaintenanceOrderAdapter } = require('../../../srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter');

describe('PM maintenance order operationDefaults', () => {
    describe('nextOperationNumber', () => {
        test('returns 0010 when order has no operations', () => {
            expect(nextOperationNumber([])).toBe('0010');
            expect(nextOperationNumber()).toBe('0010');
        });

        test('increments max numeric operation by 10 and zero-pads to 4 chars', () => {
            expect(nextOperationNumber([{ operation: '0010' }, { operation: '0030' }, { operation: '0020' }])).toBe('0040');
            expect(nextOperationNumber([{ operation: 'abc' }, { operation: '5' }])).toBe('0015');
        });
    });

    describe('defaultPurchasingOrgForPlant', () => {
        test.each([
            ['1110', 'AE01'],
            ['1120', 'AE01'],
            ['1160', 'AE01'],
            ['2100', 'AS01'],
            ['2120', 'AS01'],
            [' 2100 ', 'AS01'],
            ['9999', ''],
            ['', ''],
            [undefined, '']
        ])('plant %p maps to purchasing org %p', (plant, expected) => {
            expect(defaultPurchasingOrgForPlant(plant)).toBe(expected);
        });
    });

    describe('deriveOperationDefaults', () => {
        function mockAdapter(overrides = {}) {
            return {
                rfc: {
                    readTable: jest.fn(async (table) => {
                        if (table === 'T001K') return [{ BWKEY: '2100', BUKRS: '1000' }];
                        if (table === 'T001') return [{ BUKRS: '1000', WAERS: 'INR' }];
                        return [];
                    })
                },
                _companyCodeOf: jest.fn(async () => '1000'),
                searchPlants: jest.fn(async () => [{ code: '2100', name: 'Plant 2100' }]),
                searchWorkCenters: jest.fn(async () => [{ code: 'ELEC', name: 'Electrical' }]),
                searchEquipment: jest.fn(async () => [{ code: '10002347', workCenter: 'ELEC' }]),
                searchPurchasing: jest.fn(async (field) => {
                    if (field === 'materialGroup') return [{ code: 'SERV', name: 'Services' }];
                    if (field === 'purchasingOrganization') return [{ code: 'AS01', name: 'AS Purch Org' }];
                    if (field === 'costElement') return [{ code: '609000', name: 'Repairs' }];
                    return [];
                }),
                ...overrides
            };
        }

        test('resolveOrderCurrency reads T001-WAERS via company code and falls back to T001K', async () => {
            const adapter = mockAdapter();
            await expect(resolveOrderCurrency(adapter, '4000001', '2100')).resolves.toBe('INR');
            const byPlant = mockAdapter({
                _companyCodeOf: jest.fn(async () => ''),
                rfc: {
                    readTable: jest.fn(async (table) => (table === 'T001K'
                        ? [{ BWKEY: '2100', BUKRS: '2000' }]
                        : [{ BUKRS: '2000', WAERS: 'USD' }]))
                }
            });
            await expect(resolveOrderCurrency(byPlant, '4000001', '2100')).resolves.toBe('USD');
            await expect(resolveOrderCurrency({}, '4000001', '2100')).resolves.toBe('');
            const ccFailed = mockAdapter({
                _companyCodeOf: jest.fn(async () => { throw new Error('no auth'); }),
                rfc: {
                    readTable: jest.fn(async (table) => (table === 'T001K'
                        ? [{ BWKEY: '2100', BUKRS: '2000' }]
                        : [{ BUKRS: '2000', WAERS: 'USD' }]))
                }
            });
            await expect(resolveOrderCurrency(ccFailed, '4000001', '2100')).resolves.toBe('USD');
            const bothFailed = mockAdapter({
                _companyCodeOf: jest.fn(async () => { throw new Error('no auth'); }),
                rfc: { readTable: jest.fn(async () => { throw new Error('no auth'); }) }
            });
            await expect(resolveOrderCurrency(bothFailed, '4000001', '2100')).resolves.toBe('');
        });

        test('derives next operation, work center from equipment fallback, plant purchasing org, and display names', async () => {
            const adapter = mockAdapter();
            const result = await deriveOperationDefaults(adapter, {
                maintenancePlant: '2100',
                plantName: '',
                mainWorkCenter: '',
                equipment: '000000000010002347',
                operations: [{ operation: '0010' }, { operation: '0020' }]
            });
            expect(result).toEqual({
                operation: '0030',
                controlKey: 'PM01',
                workCenter: 'ELEC',
                workCenterName: 'Electrical',
                plant: '2100',
                plantName: 'Plant 2100',
                materialGroup: 'SERV',
                materialGroupName: 'Services',
                purchasingOrganization: 'AS01',
                purchasingOrgName: 'AS Purch Org',
                costElement: '609000',
                costElementName: 'Repairs',
                quantity: 1,
                currency: 'INR',
                textLineUnit: 'NOS',
                textLineGlAccount: '609000'
            });
            expect(adapter.searchEquipment).toHaveBeenCalledWith('10002347', '2100');
        });

        test('keeps order plantName and tolerates optional lookup errors', async () => {
            const adapter = mockAdapter({
                searchWorkCenters: jest.fn(async () => { throw new Error('no auth'); }),
                searchEquipment: jest.fn(async () => { throw new Error('no auth'); }),
                searchPurchasing: jest.fn(async () => { throw new Error('no auth'); })
            });
            const result = await deriveOperationDefaults(adapter, {
                maintenancePlanningPlant: '1120',
                plantName: 'Main Plant',
                mainWorkCenter: '',
                equipment: '10002347',
                operations: []
            });
            expect(result).toMatchObject({
                operation: '0010',
                plant: '1120',
                plantName: 'Main Plant',
                workCenter: '',
                workCenterName: '',
                purchasingOrganization: 'AE01',
                purchasingOrgName: '',
                materialGroupName: '',
                costElementName: ''
            });
            expect(adapter.searchPlants).not.toHaveBeenCalled();
        });
    });

    describe('applyOperationInputDefaults', () => {
        test('fills omitted fields from order header and backend defaults without touching explicit values', () => {
            const order = {
                maintenancePlant: '2100',
                mainWorkCenter: 'MECH',
                operations: [{ operation: '0010' }]
            };
            expect(applyOperationInputDefaults({ maintenanceOrder: '4000001', description: 'Check' }, order)).toEqual({
                maintenanceOrder: '4000001',
                description: 'Check',
                operation: '0020',
                controlKey: 'PM01',
                plant: '2100',
                workCenter: 'MECH'
            });

            expect(applyOperationInputDefaults({
                maintenanceOrder: '4000001',
                controlKey: 'PM02',
                price: '50',
                description: 'External'
            }, order, { currency: 'USD' })).toEqual({
                maintenanceOrder: '4000001',
                controlKey: 'PM02',
                price: '50',
                description: 'External',
                operation: '0020',
                plant: '2100',
                workCenter: 'MECH',
                materialGroup: 'SERV',
                purchasingOrganization: 'AS01',
                costElement: '609000',
                quantity: 1,
                currency: 'USD'
            });

            // Explicit empty strings stay empty so validation rejects them.
            expect(applyOperationInputDefaults({
                maintenanceOrder: '4000001',
                controlKey: 'PM02',
                materialGroup: '',
                costElement: ' ',
                description: 'Bad'
            }, order)).toMatchObject({ materialGroup: '', costElement: ' ' });
        });
    });

    describe('MaintenanceOrderAdapter integration', () => {
        function setup(orderRow) {
            const client = {
                get: jest.fn(async (url) => ({
                    data: {
                        d: /MaintenanceOrder\('/.test(url)
                            ? orderRow
                            : { results: [] }
                    }
                }))
            };
            const call = jest.fn(async () => ({ RETURN: [] }));
            const rfc = {
                session: jest.fn((fn) => fn(call)),
                readTable: jest.fn(async (table) => {
                    if (table === 'T001K') return [{ BWKEY: '2100', BUKRS: '1000' }];
                    if (table === 'T001') return [{ BUKRS: '1000', WAERS: 'INR' }];
                    return [];
                })
            };
            return { client, call, rfc, adapter: new MaintenanceOrderAdapter({ client, rfc }) };
        }

        test('getOperationDefaults reads order detail and returns derived defaults', async () => {
            const { adapter } = setup({
                MaintenanceOrder: '000004000001',
                CompanyCode: '1000',
                MaintenancePlant: '2100',
                MainWorkCenter: 'MECH',
                to_MaintenanceOrderOperation: {
                    results: [{ MaintenanceOrderOperation: '0010' }]
                }
            });
            const defaults = await adapter.getOperationDefaults('4000001');
            expect(defaults).toMatchObject({
                operation: '0020',
                controlKey: 'PM01',
                plant: '2100',
                workCenter: 'MECH',
                purchasingOrganization: 'AS01',
                materialGroup: 'SERV',
                costElement: '609000',
                currency: 'INR'
            });
        });

        test('addOperation derives omitted operation, workCenter, plant, and PM02 defaults from the order', async () => {
            const { adapter, call } = setup({
                MaintenanceOrder: '000004000001',
                CompanyCode: '1000',
                MaintenancePlant: '2100',
                MainWorkCenter: 'MECH',
                to_MaintenanceOrderOperation: {
                    results: [{ MaintenanceOrderOperation: '0010' }]
                }
            });
            await adapter.addOperation({
                maintenanceOrder: '4000001',
                controlKey: 'PM02',
                description: 'External repair',
                purchasingGroup: '131',
                unit: 'H',
                price: '100'
            });
            expect(call.mock.calls[0][1].IT_OPERATION[0]).toEqual({
                ACTIVITY: '0020',
                CONTROL_KEY: 'PM02',
                WORK_CNTR: 'MECH',
                PLANT: '2100',
                DESCRIPTION: 'External repair',
                MATL_GROUP: 'SERV',
                PUR_GROUP: '131',
                PURCH_ORG: 'AS01',
                COST_ELEMENT: '0000609000',
                QUANTITY: 1,
                BASE_UOM: 'H',
                PRICE: '100.00',
                PRICE_UNIT: 1,
                CURRENCY: 'INR'
            });
        });

        test('addOperation derives workCenter from equipment when order header has none', async () => {
            const { adapter, call } = setup({
                MaintenanceOrder: '000004000001',
                CompanyCode: '1000',
                MaintenancePlant: '2100',
                MainWorkCenter: '',
                Equipment: '000000000010002347',
                to_MaintenanceOrderOperation: {
                    results: [{ MaintenanceOrderOperation: '0010' }]
                }
            });
            adapter.searchEquipment = jest.fn(async () => [{ code: '10002347', workCenter: 'ELEC' }]);
            await adapter.addOperation({
                maintenanceOrder: '4000001',
                description: 'Inspect motor'
            });
            expect(adapter.searchEquipment).toHaveBeenCalledWith('10002347', '2100');
            expect(call.mock.calls[0][1].IT_OPERATION[0]).toEqual({
                ACTIVITY: '0020',
                CONTROL_KEY: 'PM01',
                WORK_CNTR: 'ELEC',
                PLANT: '2100',
                DESCRIPTION: 'Inspect motor'
            });
        });
    });
});
