// G-03: PM value-help searches on MAKT / T001L / CSKT run as the signed-in SAP user, never the connection user,
// so SAP's table authorization (PFCG) decides what each user may see.
const { MaintenanceOrderAdapter } = require('../../../srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter');
const { RfcClient } = require('../../../srv/integration/s4hana/RfcClient');

function rfcReturning(rows) {
    return { readTable: jest.fn().mockResolvedValue(rows), call: jest.fn() };
}

describe('MaintenanceOrderAdapter searches use the user\'s SAP identity', () => {
    it.each([
        ['searchMaterials', ['pump'], 'MAKT', ['MATNR', 'MAKTX'],
            ["SPRAS = 'E'", "AND ( MATNR LIKE '%PUMP%'", "OR MAKTG LIKE '%PUMP%' )"], 25,
            [{ MATNR: '000000004000000123', MAKTX: 'Pump seal' }], [{ code: '4000000123', name: 'Pump seal' }]],
        ['searchStorageLocations', ['ra', '1120'], 'T001L', ['LGORT', 'LGOBE'],
            ["WERKS = '1120'"], 1000,
            [{ LGORT: 'RA01', LGOBE: 'Raw materials' }], [{ code: 'RA01', name: 'Raw materials' }]],
        ['searchCostCenters', ['', '1000'], 'CSKT', ['KOSTL', 'KTEXT'],
            ["SPRAS = 'E' AND KOKRS = '1000'"], 25,
            [{ KOSTL: '0000101000', KTEXT: 'Maintenance' }], [{ code: '101000', name: 'Maintenance' }]]
    ])('%s reads %s without system credentials and maps the rows', async (method, args, table, fields, where, rowCount, rows, expected) => {
        const rfc = rfcReturning(rows);
        const adapter = new MaintenanceOrderAdapter({ client: {}, rfc });

        await expect(adapter[method](...args)).resolves.toEqual(expected);

        expect(rfc.readTable).toHaveBeenCalledWith(table, fields, where, rowCount);
        expect(rfc.call).not.toHaveBeenCalled();
    });

    // Live 2026-12-11 (READ-ONLY): "APPLE" / "FIN" found nothing because MAKTX / KTEXT are mixed case, and
    // "Analytical" failed on T001L because '%ANALYTICAL%' is longer than LGORT (CHAR 4).
    it('searches cost-centre names case-insensitively through the upper-case search term MCTXT', async () => {
        const rfc = rfcReturning([{ KOSTL: '1011301801', KTEXT: 'AIL 8202 Finance' }]);
        const adapter = new MaintenanceOrderAdapter({ client: {}, rfc });

        await expect(adapter.searchCostCenters('Fin', '1000')).resolves.toEqual([{ code: '1011301801', name: 'AIL 8202 Finance' }]);
        expect(rfc.readTable.mock.calls[0][2]).toEqual(["SPRAS = 'E' AND KOKRS = '1000'", "AND ( KOSTL LIKE '%FIN%'", "OR MCTXT LIKE '%FIN%' )"]);
    });

    it.each([[undefined], [''], ['  ']])('asks for the controlling area instead of assuming one (%p)', async (area) => {
        const rfc = rfcReturning([]);
        const adapter = new MaintenanceOrderAdapter({ client: {}, rfc });
        await expect(adapter.searchCostCenters('x', area)).rejects.toMatchObject({ status: 400, message: 'Controlling area is required.' });
        expect(rfc.readTable).not.toHaveBeenCalled();
    });

    it('leaves out a field the pattern does not fit, and skips SAP when no field fits', async () => {
        const rfc = rfcReturning([]);
        const adapter = new MaintenanceOrderAdapter({ client: {}, rfc });

        await adapter.searchCostCenters('MAINTENANCE', '1000'); // '%MAINTENANCE%' = 13 > KOSTL 10, <= MCTXT 20
        expect(rfc.readTable.mock.calls[0][2]).toEqual(["SPRAS = 'E' AND KOKRS = '1000'", "AND ( MCTXT LIKE '%MAINTENANCE%' )"]);

        await expect(adapter.searchCostCenters('X'.repeat(19), '1000')).resolves.toEqual([]);
        expect(rfc.readTable).toHaveBeenCalledTimes(1);
    });

    it('keeps every WHERE line within 72 characters for the longest material query', async () => {
        const rfc = rfcReturning([]);
        const adapter = new MaintenanceOrderAdapter({ client: {}, rfc });

        await adapter.searchMaterials("O'" + 'A'.repeat(36));
        const where = rfc.readTable.mock.calls[0][2];
        expect(where).toHaveLength(3);
        where.forEach((line) => expect(line.length).toBeLessThanOrEqual(72));
        expect(where[1]).toContain("'%O''AAAA"); // quote escaped for SAP
    });

    it('matches storage locations by code or description, ignoring case, and returns at most 25', async () => {
        const rows = [
            { LGORT: 'AD01', LGOBE: 'Analytical Team' },
            { LGORT: 'RM01', LGOBE: 'Raw materials' },
            ...Array.from({ length: 30 }, (_, i) => ({ LGORT: `Z${String(i).padStart(3, '0')}`, LGOBE: 'Zone store' }))
        ];
        const adapter = new MaintenanceOrderAdapter({ client: {}, rfc: rfcReturning(rows) });

        await expect(adapter.searchStorageLocations('analytical', '1120')).resolves.toEqual([{ code: 'AD01', name: 'Analytical Team' }]);
        await expect(adapter.searchStorageLocations('rm0', '1120')).resolves.toEqual([{ code: 'RM01', name: 'Raw materials' }]);
        await expect(adapter.searchStorageLocations('zone', '1120')).resolves.toHaveLength(25);
    });

    it('drops rows without a code', async () => {
        const adapter = new MaintenanceOrderAdapter({ client: {}, rfc: rfcReturning([{ LGORT: '', LGOBE: 'x' }]) });
        await expect(adapter.searchStorageLocations('', '1120')).resolves.toEqual([]);
    });

    it('answers 403 naming the user (not the connection user) when SAP refuses the table', async () => {
        const rfc = new RfcClient();
        const sapRefusal = Object.assign(new Error('User not authorized to access QUERY_TABLE'), { name: 'ABAPError', key: 'NOT_AUTHORIZED' });
        rfc.call = jest.fn().mockRejectedValue(sapRefusal);
        const adapter = new MaintenanceOrderAdapter({ client: {}, rfc });

        const err = await adapter.searchMaterials('PUMP').catch((e) => e);

        expect(err).toMatchObject({ status: 403, code: 'SAP_TABLE_NOT_AUTHORIZED', table: 'MAKT' });
        expect(err.message).toMatch(/^Your SAP user is not authorized to read SAP table MAKT/);
        const options = rfc.call.mock.calls[0][2];
        expect(options && options.allowSystemCredentials).toBeFalsy();
    });
});
