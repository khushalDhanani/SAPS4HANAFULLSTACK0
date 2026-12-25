'use strict';

const { MaintenanceOrderAdapter } = require('../../../srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter');

describe('MaintenanceOrderAdapter.searchMaterials (Option C hybrid ORDER / PLANT scopes)', () => {
    test('ORDER scope returns deduplicated RESB, Equipment BOM and FL BOM items enriched with MAKT/MARA', async () => {
        const readTable = jest.fn(async (table, _fields, where) => {
            if (table === 'RESB') {
                return [
                    { MATNR: '000000008000002437', WERKS: '1110', XLOEK: '' },
                    { MATNR: '000000008000009999', WERKS: '1110', XLOEK: 'X' } // deleted reservation ignored
                ];
            }
            if (table === 'EQST') return [{ STLNR: '00000004' }];
            if (table === 'TPST') return [{ STLNR: '00000009' }];
            if (table === 'STPO') {
                if (where[0].includes('00000004')) return [{ IDNRK: '000000008000002437' }, { IDNRK: '000000008000005001' }];
                return [{ IDNRK: '000000008000005002' }];
            }
            if (table === 'MAKT') {
                return [
                    { MATNR: '000000008000002437', MAKTX: 'Reducing flange' },
                    { MATNR: '000000008000005001', MAKTX: 'Pump seal' },
                    { MATNR: '000000008000005002', MAKTX: 'FL Gasket' }
                ];
            }
            if (table === 'MARA') {
                return [
                    { MATNR: '000000008000002437', MEINS: 'NOS' },
                    { MATNR: '000000008000005001', MEINS: 'EA' },
                    { MATNR: '000000008000005002', MEINS: 'PC' }
                ];
            }
            return [];
        });
        const adapter = new MaintenanceOrderAdapter({ client: {}, rfc: { readTable } });
        adapter.getDetail = jest.fn().mockResolvedValue({
            equipment: '10001119',
            functionalLocation: '?0100000000000001042',
            components: []
        });

        const all = await adapter.searchMaterials('', '1110', '4000057846', 'ORDER');
        expect(all).toEqual([
            { code: '8000002437', name: 'Reducing flange', plant: '1110', source: 'Order component', unit: 'NOS' },
            { code: '8000005001', name: 'Pump seal', plant: '1110', source: 'Equipment BOM', unit: 'EA' },
            { code: '8000005002', name: 'FL Gasket', plant: '1110', source: 'FL BOM', unit: 'PC' }
        ]);

        const filtered = await adapter.searchMaterials('seal', '1110', '4000057846', 'ORDER');
        expect(filtered).toEqual([
            { code: '8000005001', name: 'Pump seal', plant: '1110', source: 'Equipment BOM', unit: 'EA' }
        ]);
    });

    test('ORDER scope tolerates RESB/EQST/TPST/STPO read errors and falls back to getDetail components', async () => {
        const readTable = jest.fn(async (table) => {
            if (table === 'RESB' || table === 'EQST' || table === 'TPST') {
                throw new Error('NOT_AUTHORIZED');
            }
            if (table === 'MARA') return [{ MATNR: '000000008000002437', MEINS: 'NOS' }];
            return [];
        });
        const adapter = new MaintenanceOrderAdapter({ client: {}, rfc: { readTable } });
        adapter.getDetail = jest.fn().mockResolvedValue({
            equipment: '10001119',
            functionalLocation: '?0100000000000001042',
            components: [{ product: '8000002437', plant: '1110', description: 'Reducing flange' }]
        });

        await expect(adapter.searchMaterials('', '1110', '4000057846', 'ORDER')).resolves.toEqual([
            { code: '8000002437', name: 'Reducing flange', plant: '1110', source: 'Order component', unit: 'NOS' }
        ]);
    });

    test('PLANT scope intersects MAKT with MARC, excludes deletion flags, and keeps only ZCON materials', async () => {
        const readTable = jest.fn(async (table, _fields, where) => {
            if (table === 'MAKT') {
                return [
                    { MATNR: '000000008000002437', MAKTX: 'Reducing flange' },
                    { MATNR: '000000008000009001', MAKTX: 'Other plant flange' },
                    { MATNR: '000000008000009002', MAKTX: 'Deleted flange' },
                    { MATNR: '000000004000000001', MAKTX: 'Finished flange' }
                ];
            }
            if (table === 'MARC') {
                expect(where[0]).toBe("WERKS = '1110'");
                where.forEach((line) => expect(line.length).toBeLessThanOrEqual(72));
                return [
                    { MATNR: '000000008000002437', LVORM: '' },
                    { MATNR: '000000008000009002', LVORM: 'X' },
                    { MATNR: '000000004000000001', LVORM: '' }
                ];
            }
            if (table === 'MARA') {
                return [
                    { MATNR: '000000008000002437', MEINS: 'NOS', MTART: 'ZCON' },
                    { MATNR: '000000004000000001', MEINS: 'KG', MTART: 'ZFRT' }
                ];
            }
            return [];
        });
        const adapter = new MaintenanceOrderAdapter({ client: {}, rfc: { readTable } });

        await expect(adapter.searchMaterials('flange', '1110', '4000057846', 'PLANT')).resolves.toEqual([
            { code: '8000002437', name: 'Reducing flange', plant: '1110', source: 'Plant 1110', unit: 'NOS' }
        ]);
    });

    test('PLANT scope without query reads active MARC rows and keeps only ZCON enriched with MAKT/MARA', async () => {
        const readTable = jest.fn(async (table) => {
            if (table === 'MARC') {
                return [
                    { MATNR: '000000008000004880', LVORM: '' },
                    { MATNR: '000000008000004881', LVORM: 'X' },
                    { MATNR: '000000004000000001', LVORM: '' }
                ];
            }
            if (table === 'MARA') {
                return [
                    { MATNR: '000000008000004880', MEINS: 'NOS', MTART: 'ZCON' },
                    { MATNR: '000000004000000001', MEINS: 'KG', MTART: 'ZFRT' }
                ];
            }
            if (table === 'MAKT') return [{ MATNR: '000000008000004880', MAKTX: 'Bearing' }];
            return [];
        });
        const adapter = new MaintenanceOrderAdapter({ client: {}, rfc: { readTable } });

        await expect(adapter.searchMaterials('', '1110', '', 'PLANT')).resolves.toEqual([
            { code: '8000004880', name: 'Bearing', plant: '1110', source: 'Plant 1110', unit: 'NOS' }
        ]);
    });

    test('rejects invalid plant code with 400', async () => {
        const adapter = new MaintenanceOrderAdapter({ client: {}, rfc: { readTable: jest.fn() } });
        await expect(adapter.searchMaterials('x', 'BAD!PLANT', '4000057846', 'PLANT')).rejects.toMatchObject({ status: 400 });
    });
});
