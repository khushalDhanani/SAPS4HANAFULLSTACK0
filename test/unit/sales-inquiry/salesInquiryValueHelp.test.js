const { sdValueHelpConfig } = require('../../../srv/sd/sales-inquiry/handlers/valueHelp.config');
const salesInquiryAdapter = require('../../../srv/integration/s4hana/sd/sales-inquiry/SalesInquiryAdapter');
const purchaseOrderAdapter = require('../../../srv/integration/s4hana/mm/purchase-order/PurchaseOrderAdapter');

const configOf = (entity) => sdValueHelpConfig.find((cfg) => cfg.entities.includes(entity));

// The adapters are real; only the SAP service clients behind them are faked. Row values are hand-written, not a proven SAP shape.
describe('Unit: Sales Inquiry Value Help readers', () => {
    let services;

    beforeEach(() => {
        services = {
            wl: { run: jest.fn().mockResolvedValue([{ SalesOrganization: '1000' }]) },
            fs: { run: jest.fn().mockResolvedValue([{ SalesDocumentType: 'ZIN', SalesDocumentType_Text: 'Inquiry' }]) },
            poFs: { run: jest.fn().mockResolvedValue([{ UnitOfMeasure: 'KG' }]) },
            poMaint: { run: jest.fn().mockResolvedValue([{ Plant: '1120' }]) }
        };
        salesInquiryAdapter.s4hanaWL = services.wl;
        salesInquiryAdapter.s4hanaFS = services.fs;
        salesInquiryAdapter.s4hanaSO = null;
        purchaseOrderAdapter.s4hana = services.poFs;
        purchaseOrderAdapter.s4hanaMaint = services.poMaint;
        salesInquiryAdapter.clearCache();
    });

    test('ContactPersonVH reads KNVK over RFC for the requested customer', async () => {
        const calls = [];
        salesInquiryAdapter.rfc = {
            readTable: async (table, fields, where) => {
                calls.push({ table, where });
                return [{ PARNR: '0000025799', KUNNR: '0000010514', NAME1: 'Suthar', NAMEV: 'Pradip', TELF1: '' }];
            }
        };
        const query = { SELECT: { where: [{ ref: ['Customer'] }, '=', { val: '10514' }] } };

        const rows = await configOf('ContactPersonVH').read(query);

        expect(calls).toEqual([{ table: 'KNVK', where: ["KUNNR = '0000010514'"] }]);
        expect(rows[0].ContactPerson).toBe('25799');
    });

    test('CustomerGroup2VH reads the names from TVV2T once and passes on a refused read', async () => {
        const readTable = jest.fn().mockResolvedValue([{ KVGR2: 'ROD', BEZEI: 'By Road ' }]);
        salesInquiryAdapter.rfc = { readTable };
        const cfg = configOf('CustomerGroup2VH');

        expect(await cfg.read({ SELECT: {} })).toEqual([{ CustomerGroup2: 'ROD', CustomerGroup2Name: 'By Road' }]);
        await cfg.read({ SELECT: {} });
        expect(readTable.mock.calls).toEqual([['TVV2T', ['KVGR2', 'BEZEI'], ["SPRAS = 'E'"], 0]]);
        expect(cfg.filterInMemory).toBe(true);

        salesInquiryAdapter.clearCache();
        readTable.mockRejectedValue(new Error('no connection'));
        await expect(cfg.read({ SELECT: {} })).rejects.toThrow('TVV2T');
    });

    test('ContactPersonVH is filtered in memory and deduplicated by ContactPerson', () => {
        const cfg = configOf('ContactPersonVH');
        expect(cfg.filterInMemory).toBe(true);
        expect(cfg.entityDeduplicateBy).toEqual({ ContactPersonVH: 'ContactPerson' });
    });

    test('UnitOfMeasureVH reads SD_F2370_INQY_WL_SRV.SAP__UnitsOfMeasure and does not call MM PO services', async () => {
        services.wl.run.mockResolvedValueOnce([{ UnitCode: 'KGM', ExternalCode: 'KG', ISOCode: 'KGM', Text: 'Kilogram' }]);
        const query = { SELECT: {} };

        const rows = await configOf('UnitOfMeasureVH').read(query);

        expect(services.wl.run.mock.calls[0][0].SELECT.from.ref[0]).toBe('SD_F2370_INQY_WL_SRV.SAP__UnitsOfMeasure');
        expect(services.poFs.run).not.toHaveBeenCalled();
        expect(services.poMaint.run).not.toHaveBeenCalled();
        expect(rows).toEqual([{ UnitOfMeasure: 'KG', UnitOfMeasure_Text: 'Kilogram', ISOCode: 'KGM' }]);
    });

    test('PlantVH reads the purchase order maintenance service, not the FS service', async () => {
        const query = { SELECT: {} };

        const rows = await configOf('PlantVH').read(query);

        expect(services.poMaint.run).toHaveBeenCalledWith(query);
        expect(services.poFs.run).not.toHaveBeenCalled();
        expect(rows).toEqual([{ Plant: '1120' }]);
    });

    test('PlantVH is deduplicated by Plant', () => {
        expect(configOf('PlantVH').entityDeduplicateBy).toEqual({ PlantVH: 'Plant' });
    });

    test('SalesOrganizationVH reads the inquiry worklist service, not the factsheet service', async () => {
        const query = { SELECT: {} };

        const rows = await configOf('SalesOrganizationVH').read(query);

        expect(services.wl.run).toHaveBeenCalledWith(query);
        expect(services.fs.run).not.toHaveBeenCalled();
        expect(rows).toEqual([{ SalesOrganization: '1000' }]);
    });

    test('SalesInquiryTypeVH reads I_SalesDocumentType from the factsheet service and maps it', async () => {
        const rows = await configOf('SalesInquiryTypeVH').read();

        expect(services.fs.run.mock.calls[0][0].SELECT.from.ref[0]).toBe('SD_F2369_INQY_FS_SRV.I_SalesDocumentType');
        expect(services.wl.run).not.toHaveBeenCalled();
        expect(rows[0].SalesDocumentType).toBe('ZIN');
        expect(rows[0].SalesDocumentTypeName).toBe('Inquiry');
    });

    test('SalesInquiryTypeVH answers a question for one type with that type', async () => {
        services.fs.run.mockResolvedValue([{ SalesDocumentType: 'IN', SalesDocumentType_Text: 'Inquiry' }, { SalesDocumentType: 'ZIN', SalesDocumentType_Text: 'Inquiry AIL' }]);
        const handlers = {};
        const srv = { on: (_event, entities, handler) => entities.forEach((e) => { handlers[e] = handler; }) };
        require('../../../srv/handlers/valueHelp.handler')(srv, sdValueHelpConfig);
        const query = { SELECT: { where: [{ ref: ['SalesDocumentType'] }, '=', { val: 'ZIN' }], limit: { rows: { val: 1 } } } };

        const rows = await handlers.SalesInquiryTypeVH({ target: { name: 'SalesInquiryService.SalesInquiryTypeVH' }, query });

        expect(rows.map((r) => r.SalesDocumentTypeName)).toEqual(['Inquiry AIL']);
    });

    test('SalesInquiryTypeVH is deduplicated by SalesDocumentType', () => {
        expect(configOf('SalesInquiryTypeVH').entityDeduplicateBy).toEqual({ SalesInquiryTypeVH: 'SalesDocumentType' });
    });
});
