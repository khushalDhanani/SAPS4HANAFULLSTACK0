// G-03: PM value-help searches on MAKT / T001L / CSKT run as the signed-in SAP user, never the connection user,
// so SAP's table authorization (PFCG) decides what each user may see.
const { MaintenanceOrderAdapter } = require('../../../srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter');
const { RfcClient } = require('../../../srv/integration/s4hana/RfcClient');

function rfcReturning(rows) {
    return { readTable: jest.fn().mockResolvedValue(rows), call: jest.fn() };
}

describe('MaintenanceOrderAdapter searches use the user\'s SAP identity', () => {
    it.each([
        ['searchMaterials', ['PUMP'], 'MAKT', ['MATNR', 'MAKTX'],
            ["SPRAS = 'E'", "AND ( MATNR LIKE '%PUMP%' OR MAKTX LIKE '%PUMP%' )"],
            [{ MATNR: '000000004000000123', MAKTX: 'Pump seal' }], [{ code: '4000000123', name: 'Pump seal' }]],
        ['searchStorageLocations', ['ra', '1120'], 'T001L', ['LGORT', 'LGOBE'],
            ["WERKS = '1120'", "AND ( LGORT LIKE '%RA%' OR LGOBE LIKE '%RA%' )"],
            [{ LGORT: 'RA01', LGOBE: 'Raw materials' }], [{ code: 'RA01', name: 'Raw materials' }]],
        ['searchCostCenters', ['', '1000'], 'CSKT', ['KOSTL', 'KTEXT'],
            ["SPRAS = 'E' AND KOKRS = '1000'"],
            [{ KOSTL: '0000101000', KTEXT: 'Maintenance' }], [{ code: '101000', name: 'Maintenance' }]]
    ])('%s reads %s without system credentials and maps the rows', async (method, args, table, fields, where, rows, expected) => {
        const rfc = rfcReturning(rows);
        const adapter = new MaintenanceOrderAdapter({ client: {}, rfc });

        await expect(adapter[method](...args)).resolves.toEqual(expected);

        expect(rfc.readTable).toHaveBeenCalledWith(table, fields, where, 25);
        expect(rfc.call).not.toHaveBeenCalled();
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
