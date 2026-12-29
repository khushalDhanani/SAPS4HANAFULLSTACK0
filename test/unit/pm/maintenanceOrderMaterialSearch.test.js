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

    describe('PLANT scope', () => {
        const WANTED = '000000008000004880';
        const number = (i) => String(4000000000 + i).padStart(18, '0');
        const others = (count) => Array.from({ length: count }, (_, i) => number(i));

        /** Tables of a simulated SAP that applies the conditions and the row limit it is sent. */
        const sap = ({ mara = [], marc = [], makt = [], fail = '' }) => {
            let running = 0;
            const readTable = jest.fn(async (table, _fields, where, rowCount = 0) => {
                expect(++running).toBe(1); // each parallel read would be its own sign-in
                await new Promise(setImmediate);
                running -= 1;
                if (table === fail) throw Object.assign(new Error(`${table} not authorized`), { status: 403 });
                where.forEach((line) => expect(line.length).toBeLessThanOrEqual(72));
                const text = where.join(' ');
                const like = (field) => (text.match(new RegExp(`${field} LIKE '%(.*?)%'`)) || [])[1];
                const listed = / IN |MATNR = /.test(text) ? new Set(text.match(/\d{18}/g)) : null;
                const type = (text.match(/MTART = '(\w+)'/) || [])[1];
                const rows = { MARA: mara, MARC: marc, MAKT: makt }[table].filter((r) => (!listed || listed.has(r.MATNR))
                    && (!type || r.MTART === type)
                    && (!/LVORM = ' '/.test(text) || !r.LVORM)
                    && (!/LIKE/.test(text) || r.MATNR.includes(like('MATNR') || '\0') || r.MAKTX.toUpperCase().includes(like('MAKTG') || '\0')));
                return rowCount ? rows.slice(0, rowCount) : rows;
            });
            const withSharedConnection = jest.fn((fn) => fn({ readTable }));
            return { readTable, withSharedConnection, search: (q, plant = '1110') => new MaintenanceOrderAdapter({ client: {}, rfc: { withSharedConnection } }).searchMaterials(q, plant, '4000057846', 'PLANT') };
        };
        const wanted = { mara: { MATNR: WANTED, MTART: 'ZCON', MEINS: 'NOS' }, marc: { MATNR: WANTED, LVORM: '' }, makt: { MATNR: WANTED, MAKTX: 'Bearing 6204' } };
        const FOUND = [{ code: '8000004880', name: 'Bearing 6204', plant: '1110', source: 'Plant 1110', unit: 'NOS' }];

        test('without a search text, 300 materials of another type do not hide it', async () => {
            const { search } = sap({
                mara: [...others(300).map((MATNR) => ({ MATNR, MTART: 'ZFRT', MEINS: 'KG' })), wanted.mara],
                marc: [...others(300).map((MATNR) => ({ MATNR, LVORM: '' })), wanted.marc],
                makt: [wanted.makt]
            });
            await expect(search('')).resolves.toEqual(FOUND);
        });

        test.each([['number', '4880', (i) => ({ MATNR: `4880${String(i).padStart(14, '0')}`, MAKTX: 'x' })], ['text', 'bearing', (i) => ({ MATNR: number(i), MAKTX: 'Bearing of another plant' })]])('by %s, 200 matches outside the plant do not hide it', async (_by, query, other) => {
            const { search } = sap({ mara: [wanted.mara], marc: [wanted.marc], makt: [...Array.from({ length: 200 }, (_, i) => other(i)), wanted.makt] });
            await expect(search(query)).resolves.toEqual(FOUND);
        });

        test('is found by number without an English text', async () => {
            const { search } = sap({ mara: [wanted.mara], marc: [wanted.marc] });
            await expect(search('8000004880')).resolves.toEqual([{ ...FOUND[0], name: '' }]);
        });

        test.each([
            ['flagged for deletion in the plant', { ...wanted.marc, LVORM: 'X' }, wanted.mara],
            ['of another type', wanted.marc, { ...wanted.mara, MTART: 'ZFRT' }]
        ])('a material %s is not offered', async (_name, marc, mara) => {
            const { search } = sap({ mara: [mara], marc: [marc], makt: [wanted.makt] });
            await expect(search('')).resolves.toEqual([]);
            await expect(search('bearing')).resolves.toEqual([]);
        });

        test('shows at most 25', async () => {
            const { search } = sap({ mara: others(30).map((MATNR) => ({ MATNR, MTART: 'ZCON' })), marc: others(30).map((MATNR) => ({ MATNR, LVORM: '' })) });
            await expect(search('')).resolves.toHaveLength(25);
        });

        test.each([['MARA', 1], ['MARC', 2], ['MAKT', 3]])('a failed read of %s is an error and stops the search', async (fail, reads) => {
            const { search, readTable, withSharedConnection } = sap({ mara: [wanted.mara], marc: [wanted.marc], fail });
            await expect(search('bearing')).rejects.toThrow(`${fail} not authorized`);
            expect(readTable).toHaveBeenCalledTimes(reads);
            expect(withSharedConnection).toHaveBeenCalledTimes(1);
        });

        test('without a plant it is refused and SAP is not asked', async () => {
            const { search, readTable } = sap({});
            await expect(search('x', '')).rejects.toMatchObject({ status: 400, $sanitize: false });
            expect(readTable).not.toHaveBeenCalled();
        });
    });

    test('rejects invalid plant code with 400', async () => {
        const adapter = new MaintenanceOrderAdapter({ client: {}, rfc: { readTable: jest.fn() } });
        await expect(adapter.searchMaterials('x', 'BAD!PLANT', '4000057846', 'PLANT')).rejects.toMatchObject({ status: 400 });
    });
});
