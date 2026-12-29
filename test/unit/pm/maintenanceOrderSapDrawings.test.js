'use strict';

const DmsDocumentAdapter = require('../../../srv/integration/s4hana/pm/maintenance-order/DmsDocumentAdapter');

// Shapes as SAP answered on 2026-12-29 (DRAD, DRAW, TDWO, BAPI_DOCUMENT_GETDETAIL2); values are made up.
const NUMBER = (n) => `00000000000000050000000${n}`;
const link = (n, more = {}) => ({ DOKNR: NUMBER(n), DOKVR: '00', DOKTL: '000', ...more });

function sap({ equipment = [], order = [], deleted = [], details = {}, allowed = false, readTable, create, checkout = {} } = {}) {
    const calls = [];
    const rfc = {
        readTable: jest.fn(readTable || (async (table, _fields, where) => {
            where.forEach((line) => expect(line.length).toBeLessThanOrEqual(72));
            if (table === 'TDWO') return allowed ? [{ DOKOB: 'PMAUFK' }] : [];
            if (table === 'DRAW') return [...equipment, ...order].map((l) => ({ ...l, LOEDK: deleted.includes(l.DOKNR) ? 'X' : '' }));
            return where[0].includes("'EQUI'") ? equipment : order;
        })),
        session: (fn) => fn(async (name, params) => {
            calls.push({ name, params });
            if (name === 'BAPI_DOCUMENT_CREATE2') return create || { DOCUMENTTYPE: 'ZPM', DOCUMENTNUMBER: NUMBER('09'), DOCUMENTPART: '000', DOCUMENTVERSION: '00', RETURN: {} };
            if (name === 'CVAPI_DOC_CHECKOUTVIEW') return checkout;
            return details[params.DOCUMENTNUMBER] || { RETURN: { TYPE: '' }, DOCUMENTDATA: {}, DOCUMENTFILES: [] };
        })
    };
    return { adapter: new DmsDocumentAdapter({ rfc }), rfc, calls };
}

describe('Documents linked in SAP to the order or its equipment', () => {
    const list = (options, input = { maintenanceOrder: '4000056007', equipment: '10000001' }) => sap(options).adapter.listOrderDocuments(input);

    test('lists the ZPM documents of the equipment, newest first, one row per file, with number and texts as shown to users', async () => {
        const { adapter, rfc } = sap({
            equipment: [link('06'), link('07')],
            details: {
                [NUMBER('07')]: {
                    RETURN: { TYPE: '' }, DOCUMENTDATA: { DESCRIPTION: 'Pump GA ', STATUSEXTERN: 'WR' },
                    DOCUMENTFILES: [{ DOCFILE: 'C:\\temp\\pump.pdf', CREATED_BY: 'E2EUSER', FILE_ID: 'F1', CHECKEDIN: 'X' }, { DOCFILE: 'pump.dwg', FILE_ID: 'F2', CHECKEDIN: '' }]
                }
            }
        });
        const rows = await adapter.listOrderDocuments({ maintenanceOrder: '4000056007', equipment: '10000001' });
        expect(rows.map((r) => [r.documentNumber, r.fileName, r.linkedTo])).toEqual([
            ['5000000007', 'pump.pdf', 'EQUIPMENT'], ['5000000007', 'pump.dwg', 'EQUIPMENT'], ['5000000006', '', 'EQUIPMENT']
        ]);
        expect(rows[0]).toEqual({ documentType: 'ZPM', documentNumber: '5000000007', documentPart: '000', revision: '00', linkedTo: 'EQUIPMENT', description: 'Pump GA', status: 'WR', fileName: 'pump.pdf', fileId: 'F1', uploadedBy: 'E2EUSER' });
        expect(rows[1].fileId).toBe(''); // not checked in: nothing to open
        const where = rfc.readTable.mock.calls.filter(([t]) => t === 'DRAD').map(([, , w]) => w.join(' '));
        expect(where).toEqual([
            "DOKAR = 'ZPM' AND DOKOB = 'PMAUFK' AND OBJKY = '004000056007'",
            "DOKAR = 'ZPM' AND DOKOB = 'EQUI' AND OBJKY = '000000000010000001'"
        ]);
    });

    test('a document linked to both counts once, as linked to the order; a deleted one is left out', async () => {
        const rows = await list({ equipment: [link('06'), link('07')], order: [link('06')], deleted: [NUMBER('07')] });
        expect(rows.map((r) => [r.documentNumber, r.linkedTo])).toEqual([['5000000006', 'ORDER']]);
    });

    test('an order without equipment reads only its own links; nothing linked reads no document', async () => {
        const { adapter, rfc, calls } = sap();
        await expect(adapter.listOrderDocuments({ maintenanceOrder: '4000056007', equipment: '' })).resolves.toEqual([]);
        expect(rfc.readTable).toHaveBeenCalledTimes(1);
        expect(calls).toEqual([]);
    });

    test('details refused by SAP still show the document; an unreadable table is an error, never an empty list', async () => {
        const refused = { RETURN: { TYPE: 'E', MESSAGE: 'No authorization' } };
        await expect(list({ equipment: [link('06')], details: { [NUMBER('06')]: refused } })).resolves.toMatchObject([{ documentNumber: '5000000006', fileName: '' }]);
        await expect(list({ readTable: async () => { throw new Error('not authorized for DRAD'); } })).rejects.toThrow('not authorized for DRAD');
    });

    test('more than 50 documents: only the newest 50 are read', async () => {
        const many = Array.from({ length: 51 }, (_, i) => link(String(i).padStart(2, '0')));
        const rows = await list({ equipment: many });
        expect(rows).toHaveLength(50);
        expect(rows.at(-1).documentNumber).toBe('5000000001');
    });
});

describe('File of a document kept in SAP', () => {
    const FILE = { ORIGINALTYPE: '1', WSAPPLICATION: 'LIM', DOCFILE: 'C:\\a\\pump.jpg', STORAGECATEGORY: 'DMS_C1_ST', APPLICATION_ID: 'L1', FILE_ID: 'F1', CHECKEDIN: 'X' };
    // As SAP answers: every row is full, the last one is filled up beyond the end of the file (ORLN).
    const content = (size, rows = [Buffer.from('abcd'), Buffer.from('ef\0\0')]) => ({ PSX_MESSAGE: { MSG_TYPE: '' }, PTX_CONTENT: rows.map((ORBLK) => ({ ORLN: String(size).padStart(12, '0'), ORBKL: 4, ORBLK })) });
    const open = (options, file = {}) => {
        const mock = sap({ equipment: [link('07')], details: { [NUMBER('07')]: { DOCUMENTFILES: [FILE] } }, checkout: content(6), ...options });
        return { ...mock, result: mock.adapter.readOrderDocumentFile({ maintenanceOrder: '4000056007', equipment: '10000001' }, { documentNumber: '5000000007', documentPart: '000', revision: '00', fileId: 'F1', ...file }) };
    };

    test('is opened by its ids and cut to its real length', async () => {
        const { result, calls } = open();
        await expect(result).resolves.toEqual({ fileName: 'pump.jpg', content: Buffer.from('abcdef') });
        expect(calls.map((c) => c.name)).toEqual(['BAPI_DOCUMENT_GETDETAIL2', 'CVAPI_DOC_CHECKOUTVIEW']);
        expect(calls[1].params).toMatchObject({
            PF_DOKAR: 'ZPM', PF_DOKNR: NUMBER('07'), PF_DOKVR: '00', PF_DOKTL: '000', PF_CONTENT_PROVIDE: 'TBL',
            PT_FILES: [{ APPNR: '1', LO_OBJID: 'L1', PH_OBJID: 'F1', FILE_ID: 'F1', STORAGE_CAT: 'DMS_C1_ST' }]
        });
    });

    test.each([
        ['a document that is not linked to this order', {}, { documentNumber: '5000000001' }],
        ['another version', {}, { revision: '01' }],
        ['a deleted document', { deleted: [NUMBER('07')] }, {}],
        ['a file of another document', {}, { fileId: 'F9' }],
        ['no file id', {}, { fileId: '' }]
    ])('%s is refused with 404 and never opened', async (_name, options, file) => {
        const { result, calls } = open(options, file);
        await expect(result).rejects.toMatchObject({ status: 404 });
        expect(calls.map((c) => c.name)).not.toContain('CVAPI_DOC_CHECKOUTVIEW');
    });

    test.each([
        ['no content', {}, 502],
        ['less content than the length SAP names', content(9), 502],
        ['a refusal', { PSX_MESSAGE: { MSG_TYPE: 'E', MSG_TXT: 'No authorization' } }, 422],
        ['a file over 10 MB', content(10 * 1024 * 1024 + 1, [Buffer.alloc(10 * 1024 * 1024 + 4)]), 413]
    ])('%s is an error, never a broken file', async (_name, checkout, status) => {
        if (status === 413) checkout.PTX_CONTENT[0].ORBKL = 10 * 1024 * 1024 + 4;
        await expect(open({ checkout }).result).rejects.toMatchObject({ status });
    });
});

describe('Link of a new document to the maintenance order', () => {
    const create = async (options) => {
        const { adapter, calls } = sap(options);
        await adapter.createDocumentInfoRecord({ equipment: '10000001', maintenanceOrder: '4000056007', linkEquipment: options.linkEquipment });
        return calls[0].params.OBJECTLINKS;
    };
    const ORDER = { OBJECTTYPE: 'PMAUFK', OBJECTKEY: '004000056007' };
    const EQUIPMENT = { OBJECTTYPE: 'EQUI', OBJECTKEY: '000000000010000001' };

    test('is the only link, unless the equipment is asked for too', async () => {
        await expect(create({ allowed: true })).resolves.toEqual([ORDER]);
        await expect(create({ allowed: true, linkEquipment: true })).resolves.toEqual([ORDER, EQUIPMENT]);
    });

    test.each([[true, [ORDER]], [false, []]])('without equipment, allowed %s: no equipment link is invented', async (allowed, links) => {
        const { adapter, calls } = sap({ allowed });
        await adapter.createDocumentInfoRecord({ maintenanceOrder: '4000056007', linkEquipment: true });
        expect(calls[0].params.OBJECTLINKS).toEqual(links);
    });

    test('is not sent when SAP does not allow it for ZPM (TDWO): the equipment is linked instead', async () => {
        await expect(create({ allowed: false })).resolves.toEqual([EQUIPMENT]);
        await expect(create({ allowed: false, linkEquipment: true })).resolves.toEqual([EQUIPMENT]);
    });

    test('is left out when the setting cannot be read, but a refused sign-in stops before the create', async () => {
        await expect(create({ readTable: async () => { throw new Error('no rights'); } })).resolves.toEqual([EQUIPMENT]);
        const { adapter, calls } = sap({ readTable: async () => { throw Object.assign(new Error('sign in'), { status: 401 }); } });
        await expect(adapter.createDocumentInfoRecord({ maintenanceOrder: '4000056007' })).rejects.toMatchObject({ status: 401 });
        expect(calls).toEqual([]);
    });

    test('is read back by number, part and version', async () => {
        const { adapter } = sap({ order: [link('06')] });
        const document = { documentType: 'ZPM', documentNumber: '5000000006', documentPart: '000', documentVersion: '00', maintenanceOrder: '4000056007' };
        await expect(adapter.isLinkedToOrder(document)).resolves.toBe(true);
        await expect(adapter.isLinkedToOrder({ ...document, documentVersion: '01' })).resolves.toBe(false);
    });
});

describe('Documents section of the order page', () => {
    let Controller;
    const client = { get: jest.fn() };
    beforeAll(() => {
        const Base = { extend: (_name, proto) => function C() { Object.assign(this, proto); } };
        global.sap = { ui: { define: (_deps, factory) => { Controller = factory(Base, class {}, {}, {}, {}, {}, client, undefined, {}); } } };
        jest.isolateModules(() => require('../../../app/fiori-app/webapp/modules/pm/maintenance-order/controller/MaintenanceOrderDetail.controller.js'));
    });
    afterAll(() => { delete global.sap; });

    const SAP = [{ documentNumber: '5000000007', description: 'Pump GA', fileName: 'pump.pdf', linkedTo: 'EQUIPMENT' }, { documentNumber: '5000000006', description: '', fileName: '', linkedTo: 'EQUIPMENT' }];
    const UPLOAD = { ID: '1', documentNumber: 'DOC-1' };
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    async function open(answers) {
        client.get.mockReset().mockImplementation(async (url) => {
            const answer = answers[url.includes('listSapDrawings') ? 'sap' : 'app'];
            if (answer instanceof Error) throw answer;
            return { value: answer };
        });
        const data = { '/drawingFilters': { tagNumber: '', searchQuery: '' } };
        const c = Object.assign(new Controller(), {
            _orderId: '4000001', getText: (_k, _a, f) => f,
            getView: () => ({ getModel: () => ({ getProperty: (p) => data[p], setProperty: (p, v) => { data[p] = v; } }) })
        });
        c._loadDrawings();
        expect(data['/drawingsBusy']).toBe(true);
        await settle();
        const sapReads = () => client.get.mock.calls.filter(([url]) => url.includes('listSapDrawings')).length;
        return { c, data, sapReads, numbers: () => data['/drawings'].map((d) => d.documentNumber) };
    }

    test('shows uploads and SAP documents together; a filter does not read SAP again', async () => {
        const { c, data, sapReads, numbers } = await open({ app: [UPLOAD], sap: SAP });
        expect(numbers()).toEqual(['DOC-1', '5000000007', '5000000006']);
        expect([data['/drawingsBusy'], data['/drawingsError']]).toEqual([false, '']);
        data['/drawingFilters'].searchQuery = 'pump';
        c.onFilterDrawings();
        await settle();
        expect(numbers()).toEqual(['DOC-1', '5000000007']);
        data['/drawingFilters'].tagNumber = 'TAG';
        c.onFilterDrawings();
        await settle();
        expect(numbers()).toEqual(['DOC-1']);
        expect(sapReads()).toBe(1);
    });

    test('an upload is opened by its ID, a SAP drawing by order, document and file', async () => {
        const { c } = await open({ app: [], sap: [] });
        client.get.mockClear().mockRejectedValue(new Error('stop'));
        await c._fetchDrawingBlob({ ID: '1' }, 'PREVIEW').catch(() => {});
        await c._fetchDrawingBlob({ documentNumber: '5', documentPart: '000', revision: '00', fileId: 'F1' }, 'DOWNLOAD').catch(() => {});
        expect(client.get.mock.calls.map(([url]) => url.split('/').pop())).toEqual([
            "getDrawingContent(drawingId=1,mode='PREVIEW')",
            "getSapDrawingContent(maintenanceOrder='4000001',documentNumber='5',documentPart='000',revision='00',fileId='F1',mode='DOWNLOAD')"
        ]);
    });

    test('SAP or the app\'s list fails: the other list stays and the reason is shown; the next filter asks SAP again', async () => {
        const failed = await open({ app: [UPLOAD], sap: new Error('SAP does not answer') });
        expect(failed.numbers()).toEqual(['DOC-1']);
        expect(failed.data['/drawingsError']).toBe('SAP does not answer');
        failed.c.onFilterDrawings();
        await settle();
        expect(failed.sapReads()).toBe(2);
        const other = await open({ app: new Error(''), sap: SAP });
        expect(other.numbers()).toHaveLength(2);
        expect(other.data['/drawingsError']).toBe('The documents could not be read.');
    });
});
