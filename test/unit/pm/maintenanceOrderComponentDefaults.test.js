'use strict';

const {
    firstOperationNumber,
    deriveComponentDefaults,
    resolveMaterialDefaults,
    applyComponentInputDefaults
} = require('../../../srv/integration/s4hana/pm/maintenance-order/componentDefaults');
const { MaintenanceOrderAdapter } = require('../../../srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter');

describe('PM maintenance order componentDefaults', () => {
    describe('firstOperationNumber', () => {
        test('returns empty string when order has no operations', () => {
            expect(firstOperationNumber([])).toBe('');
            expect(firstOperationNumber()).toBe('');
        });

        test('picks lowest numeric operation even when SAP returns them unsorted', () => {
            expect(firstOperationNumber([
                { operation: '0050' },
                { operation: '0020' },
                { operation: '0010' },
                { operation: '0030' }
            ])).toBe('0010');
        });
    });

    describe('deriveComponentDefaults', () => {
        test('derives sorted first operation, plant, plantName, quantity 1, and itemCategory L', async () => {
            const adapter = {
                searchPlants: jest.fn(async () => [{ code: '1120', name: 'Genesis' }])
            };
            const result = await deriveComponentDefaults(adapter, {
                maintenancePlant: '1120',
                plantName: '',
                operations: [{ operation: '0050' }, { operation: '0010' }]
            });
            expect(result).toEqual({
                operation: '0010',
                plant: '1120',
                plantName: 'Genesis',
                requiredQuantity: 1,
                itemCategory: 'L'
            });
        });

        test('keeps existing plantName and tolerates plant lookup errors', async () => {
            const adapter = { searchPlants: jest.fn(async () => { throw new Error('no auth'); }) };
            await expect(deriveComponentDefaults(adapter, {
                maintenancePlanningPlant: '1120',
                plantName: 'Main Plant',
                operations: []
            })).resolves.toEqual({
                operation: '',
                plant: '1120',
                plantName: 'Main Plant',
                requiredQuantity: 1,
                itemCategory: 'L'
            });
            expect(adapter.searchPlants).not.toHaveBeenCalled();

            await expect(deriveComponentDefaults(adapter, {
                maintenancePlant: '1120',
                plantName: '',
                operations: []
            })).resolves.toMatchObject({ plant: '1120', plantName: '' });
        });
    });

    describe('resolveMaterialDefaults', () => {
        function mockRfc(handlers = {}) {
            return {
                readTable: jest.fn(async (table) => {
                    if (handlers[table]) return handlers[table]();
                    if (table === 'MARA') return [{ MATNR: '000000008300000205', MEINS: 'NOS' }];
                    if (table === 'MAKT') return [{ MATNR: '000000008300000205', MAKTX: 'Bearing 6205' }];
                    if (table === 'MARC') return [{ MATNR: '000000008300000205', WERKS: '1120', LGPRO: 'PT01', LGFSB: '' }];
                    if (table === 'T001L') return [{ LGORT: 'PT01', LGOBE: 'Plant Store' }];
                    return [];
                })
            };
        }

        test('reads MARA unit, MAKT description, MARC-LGPRO storage loc, and T001L name', async () => {
            const adapter = { rfc: mockRfc() };
            await expect(resolveMaterialDefaults(adapter, '000000008300000205', '1120')).resolves.toEqual({
                product: '8300000205',
                description: 'Bearing 6205',
                unit: 'NOS',
                storageLocation: 'PT01',
                storageLocationName: 'Plant Store'
            });
        });

        test('falls back to MARC-LGFSB when LGPRO is empty and never guesses when both are empty', async () => {
            const withLgfsb = { rfc: mockRfc({ MARC: () => [{ LGPRO: '', LGFSB: 'HS01' }], T001L: () => [] }) };
            await expect(resolveMaterialDefaults(withLgfsb, '8300000205', '1120')).resolves.toMatchObject({
                storageLocation: 'HS01',
                storageLocationName: ''
            });
            const emptyMarc = { rfc: mockRfc({ MARC: () => [{ LGPRO: '', LGFSB: '' }] }) };
            await expect(resolveMaterialDefaults(emptyMarc, '8300000205', '1120')).resolves.toMatchObject({
                storageLocation: '',
                storageLocationName: ''
            });
        });

        test('returns empty defaults for blank product or missing RFC and tolerates errors', async () => {
            expect(await resolveMaterialDefaults({}, ' ', '1120')).toEqual({
                product: '', description: '', unit: '', storageLocation: '', storageLocationName: ''
            });
            expect(await resolveMaterialDefaults({}, '8300000205', '1120')).toMatchObject({ product: '8300000205', unit: '' });
            const failing = {
                rfc: { readTable: jest.fn(async () => { throw new Error('no auth'); }) }
            };
            await expect(resolveMaterialDefaults(failing, '8300000205', '1120')).resolves.toEqual({
                product: '8300000205', description: '', unit: '', storageLocation: '', storageLocationName: ''
            });
        });
    });

    describe('applyComponentInputDefaults', () => {
        test('fills omitted fields only and preserves explicit empty/invalid values', () => {
            const order = { maintenancePlant: '1120', operations: [{ operation: '0030' }, { operation: '0010' }] };
            expect(applyComponentInputDefaults({ maintenanceOrder: '4000001', product: '8300000205' }, order, {
                unit: 'nos',
                storageLocation: 'pt01'
            })).toEqual({
                maintenanceOrder: '4000001',
                product: '8300000205',
                operation: '0010',
                plant: '1120',
                requiredQuantity: 1,
                itemCategory: 'L',
                unit: 'NOS',
                storageLocation: 'PT01'
            });
            expect(applyComponentInputDefaults({
                maintenanceOrder: '4000001',
                product: '8300000205',
                operation: '',
                unit: '',
                itemCategory: ''
            }, order, { unit: 'NOS' })).toMatchObject({ operation: '', unit: '', itemCategory: '' });
        });
    });

    describe('MaintenanceOrderAdapter integration', () => {
        function setup(orderRow) {
            const client = {
                get: jest.fn(async (url) => ({
                    data: { d: /MaintenanceOrder\('/.test(url) ? orderRow : { results: [] } }
                }))
            };
            const call = jest.fn(async () => ({ RETURN: [] }));
            const rfc = {
                session: jest.fn((fn) => fn(call)),
                readTable: jest.fn(async (table) => {
                    if (table === 'MARA') return [{ MATNR: '000000008300000205', MEINS: 'NOS' }];
                    if (table === 'MAKT') return [{ MATNR: '000000008300000205', MAKTX: 'Bearing 6205' }];
                    if (table === 'MARC') return [{ MATNR: '000000008300000205', WERKS: '1120', LGPRO: 'PT01', LGFSB: '' }];
                    if (table === 'T001L') return [{ LGORT: 'PT01', LGOBE: 'Plant Store' }];
                    return [];
                })
            };
            return { client, call, rfc, adapter: new MaintenanceOrderAdapter({ client, rfc }) };
        }

        test('getComponentDefaults and getMaterialDefaults return derived SAP values', async () => {
            const { adapter } = setup({
                MaintenanceOrder: '000004000001',
                MaintenancePlant: '1120',
                to_MaintenanceOrderOperation: {
                    results: [{ MaintenanceOrderOperation: '0050' }, { MaintenanceOrderOperation: '0010' }]
                }
            });
            await expect(adapter.getComponentDefaults('4000001')).resolves.toMatchObject({
                operation: '0010',
                plant: '1120',
                requiredQuantity: 1,
                itemCategory: 'L'
            });
            await expect(adapter.getMaterialDefaults('8300000205', '1120')).resolves.toMatchObject({
                product: '8300000205',
                unit: 'NOS',
                storageLocation: 'PT01',
                storageLocationName: 'Plant Store'
            });
        });

        test('addComponent derives omitted operation, plant, qty, itemCategory, unit, and storageLocation', async () => {
            const { adapter, call } = setup({
                MaintenanceOrder: '000004000001',
                MaintenancePlant: '1120',
                to_MaintenanceOrderOperation: {
                    results: [{ MaintenanceOrderOperation: '0050' }, { MaintenanceOrderOperation: '0010' }]
                }
            });
            await adapter.addComponent({ maintenanceOrder: '4000001', product: '8300000205' });
            expect(call.mock.calls[0][1].IT_COMPONENT[0]).toEqual({
                ACTIVITY: '0010',
                MATERIAL: '000000008300000205',
                REQUIREMENT_QUANTITY: 1,
                REQUIREMENT_QUANTITY_UNIT: 'NOS',
                PLANT: '1120',
                ITEM_CAT: 'L',
                STGE_LOC: 'PT01'
            });
        });
    });
});
