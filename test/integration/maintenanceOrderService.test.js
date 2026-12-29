'use strict';

const cds = require('@sap/cds');

jest.mock('../../srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter');
jest.mock('../../srv/integration/s4hana/pm/maintenance-order/DmsDocumentAdapter');
const OrderAdapter = require('../../srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter');
const DmsAdapter = require('../../srv/integration/s4hana/pm/maintenance-order/DmsDocumentAdapter');

const METHODS = ['list', 'getMetrics', 'getDetail', 'create', 'addOperation', 'addComponent', 'releaseOrder', 'scheduleOrder', 'tecoOrder',
    'maintainAccountAssignment', 'getValueHelps', 'searchPlants', 'searchWorkCenters', 'searchEquipment', 'searchFunctionalLocations',
    'searchNotifications', 'searchMaterials', 'searchStorageLocations', 'searchCostCenters', 'searchPurchasing'];
const mockOrder = Object.fromEntries(METHODS.map((m) => [m, jest.fn()]));
const mockDms = { createDocumentInfoRecord: jest.fn(), checkInOriginalFile: jest.fn(), attachToMaintenanceOrderGos: jest.fn(), isLinkedToOrder: jest.fn(), listOrderDocuments: jest.fn(), readOrderDocumentFile: jest.fn() };
OrderAdapter.mockImplementation(() => mockOrder);
DmsAdapter.mockImplementation(() => mockDms);

cds.test(__dirname + '/../../');

const DRAWING = 'saps4hana.pm.SupplierDrawing';
const AUDIT = 'saps4hana.pm.SupplierDrawingAudit';

describe('Integration: MaintenanceOrderService', () => {
    let srv;
    const admin = new cds.User({ id: 'khushal', roles: ['Admin'] });
    const maint = new cds.User({ id: 'maint', roles: ['MaintenanceUser'], attr: { Plant: ['1120'] } });
    const send = (event, data = {}, user = admin) => srv.tx({ user }, (tx) => tx.send(event, data));

    beforeAll(async () => { srv = await cds.connect.to('saps4hana.pm.MaintenanceOrderService'); });
    beforeEach(async () => {
        Object.values(mockOrder).forEach((m) => m.mockReset().mockResolvedValue({ maintenanceOrder: '4000001' }));
        mockDms.createDocumentInfoRecord.mockReset().mockResolvedValue({ documentType: 'ZPM', documentNumber: 'DOC-9', documentPart: '000', documentVersion: '00' });
        mockDms.checkInOriginalFile.mockReset().mockResolvedValue({ ok: true });
        mockDms.attachToMaintenanceOrderGos.mockReset().mockResolvedValue({ ok: true });
        mockDms.isLinkedToOrder.mockReset().mockResolvedValue(false);
        mockDms.listOrderDocuments.mockReset().mockResolvedValue([]);
        await cds.db.run(cds.ql.DELETE.from(DRAWING));
        await cds.db.run(cds.ql.DELETE.from(AUDIT));
    });

    test.each([
        ['getDetail', { maintenanceOrder: '1' }, 'getDetail', ['1']],
        ['releaseOrder', { maintenanceOrder: '1' }, 'releaseOrder', ['1']],
        ['scheduleOrder', { maintenanceOrder: '1' }, 'scheduleOrder', ['1']],
        ['tecoOrder', { maintenanceOrder: '1' }, 'tecoOrder', ['1']],
        ['maintainAccountAssignment', { maintenanceOrder: '1', costCenter: '2' }, 'maintainAccountAssignment', [{ maintenanceOrder: '1', costCenter: '2' }]],
        ['getValueHelps', { plant: '1120' }, 'getValueHelps', ['1120']],
        ['searchPlants', { query: 'a' }, 'searchPlants', ['a']],
        ['searchWorkCenters', { query: 'a', plant: '1120' }, 'searchWorkCenters', ['a', '1120']],
        ['searchEquipment', { query: 'a', plant: '1120' }, 'searchEquipment', ['a', '1120']],
        ['searchFunctionalLocations', { query: 'a', plant: '1120' }, 'searchFunctionalLocations', ['a', '1120']],
        ['searchNotifications', { query: 'a' }, 'searchNotifications', ['a']],
        ['searchMaterials', { query: 'a', plant: '1120', maintenanceOrder: '4000057846', scope: 'ORDER' }, 'searchMaterials', ['a', '1120', '4000057846', 'ORDER']],
        ['searchStorageLocations', { query: 'a', plant: '1120' }, 'searchStorageLocations', ['a', '1120']],
        ['searchCostCenters', { query: 'a', controllingArea: '1000' }, 'searchCostCenters', ['a', '1000']],
        ['searchPurchasing', { field: 'materialGroup', query: 'a' }, 'searchPurchasing', ['materialGroup', 'a']]
    ])('%s hands its input to the SAP adapter', async (event, data, method, args) => {
        await send(event, data);
        expect(mockOrder[method]).toHaveBeenCalledTimes(1);
        expect(mockOrder[method]).toHaveBeenCalledWith(...args);
    });

    test('create, operation and component are refused for a plant outside the user\'s scope, before SAP', async () => {
        const op = { maintenanceOrder: '1', operation: '0020', workCenter: 'MECH', description: 'x' };
        await expect(send('createOrder', { input: { maintenancePlanningPlant: '9999' } }, maint)).rejects.toMatchObject({ status: 403 });
        await expect(send('addOperation', { input: { ...op, plant: '9999' } }, maint)).rejects.toMatchObject({ status: 403 });
        await expect(send('addComponent', { input: { maintenanceOrder: '1', product: 'A', requiredQuantity: 1, plant: '9999' } }, maint)).rejects.toMatchObject({ status: 403 });
        await expect(send('searchMaterials', { query: 'a', plant: '9999' }, maint)).rejects.toMatchObject({ status: 403 });
        expect(mockOrder.searchMaterials).not.toHaveBeenCalled();
        expect(mockOrder.create).not.toHaveBeenCalled();
        expect(mockOrder.addOperation).not.toHaveBeenCalled();
        expect(mockOrder.addComponent).not.toHaveBeenCalled();
        mockOrder.getDetail.mockResolvedValue({ maintenancePlanningPlant: '1120', maintenancePlant: '1120' });
        const serviceLines = [{ service: '3000203', shortText: 'Pipeline', quantity: 2, unit: 'NOS', price: 10.5 }];
        await send('addOperation', { input: { ...op, plant: '1120', serviceLines } }, maint);
        expect(mockOrder.addOperation).toHaveBeenCalledWith(expect.objectContaining({ plant: '1120', serviceLines: [expect.objectContaining(serviceLines[0])] }));
    });

    describe.each([
        ['releaseOrder', { maintenanceOrder: '1' }],
        ['scheduleOrder', { maintenanceOrder: '1' }],
        ['tecoOrder', { maintenanceOrder: '1' }],
        ['maintainAccountAssignment', { maintenanceOrder: '1', costCenter: '2' }],
        ['addOperation', { input: { maintenanceOrder: '1', operation: '0020', workCenter: 'MECH', description: 'x', plant: '1120' } }],
        ['addComponent', { input: { maintenanceOrder: '1', product: 'A', requiredQuantity: 1, plant: '1120' } }],
        ['uploadDrawing', { input: { maintenanceOrder: '1', tagNumber: 'T', documentNumber: '', revision: 'A', supplier: 'S', fileName: 'a.pdf', contentBase64: Buffer.from('%PDF-1.4 x').toString('base64') } }]
    ])('%s and the plant of the order', (action, data) => {
        const sapCall = action === 'uploadDrawing' ? mockDms.createDocumentInfoRecord : mockOrder[action];
        const order = (planning, maintenance) => mockOrder.getDetail.mockResolvedValue({ maintenancePlanningPlant: planning, maintenancePlant: maintenance, systemStatusText: 'REL', componentsAllowed: true });

        test('is sent to SAP when both plants are the user\'s', async () => {
            order('1120', '1120');
            await send(action, data, maint);
            expect(sapCall).toHaveBeenCalledTimes(1);
        });

        test.each([
            ['the maintenance plant is another', () => order('1120', '9999'), 403],
            ['the planning plant is another', () => order('9999', '1120'), 403],
            ['SAP returns no plant', () => order('', ''), 503],
            ['the order cannot be read', () => mockOrder.getDetail.mockRejectedValue(new Error('gateway down')), 503],
            ['the order does not exist', () => mockOrder.getDetail.mockRejectedValue(Object.assign(new Error('not found'), { status: 404, $sanitize: false })), 404]
        ])('is refused before SAP when %s', async (_case, arrange, status) => {
            arrange();
            await expect(send(action, data, maint)).rejects.toMatchObject({ status });
            expect(sapCall).not.toHaveBeenCalled();
        });
    });

    test('a user who may only display cannot change an order or a drawing', async () => {
        const viewer = new cds.User({ id: 'viewer', roles: ['MaintenanceViewer'] });
        await expect(send('releaseOrder', { maintenanceOrder: '1' }, viewer)).rejects.toMatchObject({ code: 403 });
        await expect(send('reviewDrawing', { drawingId: cds.utils.uuid(), decision: 'APPROVED' }, viewer)).rejects.toMatchObject({ code: 403 });
        expect(mockOrder.releaseOrder).not.toHaveBeenCalled();
    });

    test('the SAP status and text of a refusal reach the caller', async () => {
        mockOrder.releaseOrder.mockRejectedValue(Object.assign(new Error('Order is locked'), { status: 409 }));
        await expect(send('releaseOrder', { maintenanceOrder: '1' })).rejects.toMatchObject({ message: expect.stringContaining('Order is locked') });
    });

    describe('supplier drawings', () => {
        const CONTENT = Buffer.from('%PDF-1.4 drawing').toString('base64');
        const input = { maintenanceOrder: '4000001', tagNumber: 'tag-1', documentNumber: '', revision: 'a', supplier: 'Acme', fileName: 'pump.pdf', contentBase64: CONTENT };
        afterEach(() => { delete process.env.PM_DMS_GOS_ATTACH_ENABLED; });
        const audit = () => send('getDrawingAuditLog').then((rows) => rows.map((r) => r.action));

        test('upload stores the drawing in SAP first, then locally with the SAP document number and without sending the file back', async () => {
            const out = await send('uploadDrawing', { input });
            expect(out).toMatchObject({ documentNumber: 'DOC-9', tagNumber: 'TAG-1', status: 'PENDING', uploadedBy: 'khushal', dmsSynced: true });
            expect(out).not.toHaveProperty('contentBase64');
            expect(mockDms.checkInOriginalFile).toHaveBeenCalledWith(expect.objectContaining({ documentNumber: 'DOC-9', contentBase64: CONTENT }));
            expect(await audit()).toEqual(['UPLOADED']);
        });

        test('a failed attachment to the order is reported and logged; the drawing itself is kept', async () => {
            process.env.PM_DMS_GOS_ATTACH_ENABLED = 'true';
            expect((await send('uploadDrawing', { input })).orderAttached).toBe(true);
            mockDms.attachToMaintenanceOrderGos.mockRejectedValue(new Error('no folder'));
            expect(await send('uploadDrawing', { input })).toMatchObject({ orderAttached: false, documentNumber: 'DOC-9', status: 'PENDING' });
            expect((await send('getDrawingAuditLog')).filter((r) => /^Not attached to the order in SAP/.test(r.comment))).toHaveLength(1);
            expect(await send('listDrawings')).toHaveLength(2);
        });

        test('without PM_DMS_GOS_ATTACH_ENABLED the attachment to the order is not attempted', async () => {
            expect(await send('uploadDrawing', { input })).toMatchObject({ orderAttached: false, documentNumber: 'DOC-9' });
            expect(mockDms.attachToMaintenanceOrderGos).not.toHaveBeenCalled();
        });

        test('a document SAP linked to the order counts as attached, and no second attachment is made', async () => {
            process.env.PM_DMS_GOS_ATTACH_ENABLED = 'true';
            mockDms.isLinkedToOrder.mockResolvedValue(true);
            expect((await send('uploadDrawing', { input })).orderAttached).toBe(true);
            expect(mockDms.createDocumentInfoRecord).toHaveBeenCalledWith(expect.objectContaining({ maintenanceOrder: '4000001' }));
            expect(mockDms.isLinkedToOrder).toHaveBeenCalledWith({ documentType: 'ZPM', documentNumber: 'DOC-9', documentPart: '000', documentVersion: '00', maintenanceOrder: '4000001' });
            expect(mockDms.attachToMaintenanceOrderGos).not.toHaveBeenCalled();
        });

        test('the choice to link the equipment reaches SAP; without it only the order is meant', async () => {
            const equipment = '10000001';
            await send('uploadDrawing', { input: { ...input, equipment } });
            await send('uploadDrawing', { input: { ...input, equipment, linkEquipment: true } });
            expect(mockDms.createDocumentInfoRecord.mock.calls.slice(-2).map(([d]) => [d.equipment, d.linkEquipment])).toEqual([[equipment, false], [equipment, true]]);
        });

        test('a link that cannot be read back is not reported as attached; the upload itself is kept', async () => {
            mockDms.isLinkedToOrder.mockRejectedValue(new Error('no answer'));
            expect(await send('uploadDrawing', { input })).toMatchObject({ orderAttached: false, status: 'PENDING' });
        });

        describe('listSapDrawings', () => {
            const linked = (documentNumber, linkedTo = 'EQUIPMENT') => ({ documentType: 'ZPM', documentNumber, documentPart: '000', revision: '00', linkedTo, fileName: 'a.pdf' });
            const read = (user, maintenanceOrder = '004000001') => send('listSapDrawings', { maintenanceOrder }, user);

            test('asks SAP for the order and its equipment and leaves out what listDrawings already shows', async () => {
                mockOrder.getDetail.mockResolvedValue({ maintenanceOrder: '4000001', equipment: '10000001' });
                await send('uploadDrawing', { input });
                mockDms.listOrderDocuments.mockResolvedValue([linked('DOC-9'), linked('7'), linked('8', 'ORDER')]);
                expect((await read()).map((d) => [d.documentNumber, d.equipment])).toEqual([['7', '10000001'], ['8', '']]);
                expect(mockDms.listOrderDocuments).toHaveBeenCalledWith({ maintenanceOrder: '4000001', equipment: '10000001' });
            });

            test('refuses an order of another plant before SAP documents are read, and a missing number', async () => {
                mockOrder.getDetail.mockResolvedValue({ maintenanceOrder: '4000001', maintenancePlanningPlant: '1130', maintenancePlant: '1130' });
                await expect(read(maint)).rejects.toMatchObject({ status: 403 });
                await expect(read(admin, '')).rejects.toMatchObject({ status: 400 });
                expect(mockDms.listOrderDocuments).not.toHaveBeenCalled();
            });

            test('getSapDrawingContent returns the file, records who opened it, and refuses an order of another plant', async () => {
                mockOrder.getDetail.mockResolvedValue({ maintenanceOrder: '4000001', equipment: '10000001', maintenancePlanningPlant: '1130', maintenancePlant: '1130' });
                mockDms.readOrderDocumentFile.mockReset().mockResolvedValue({ fileName: 'pump.jpg', content: Buffer.from('abc') });
                const key = { documentNumber: '7', documentPart: '000', revision: '00', fileId: 'F1' };
                const open = (mode, user) => send('getSapDrawingContent', { maintenanceOrder: '004000001', ...key, mode }, user);
                await expect(open('PREVIEW')).resolves.toMatchObject({ fileName: 'pump.jpg', mimeType: 'image/jpeg', fileExtension: 'JPG', contentBase64: 'YWJj' });
                expect(mockDms.readOrderDocumentFile).toHaveBeenCalledWith({ maintenanceOrder: '4000001', equipment: '10000001' }, key);
                mockDms.readOrderDocumentFile.mockResolvedValue({ fileName: 'page.html', content: Buffer.from('<p>') });
                await expect(open('DOWNLOAD')).resolves.toMatchObject({ mimeType: 'application/octet-stream' });
                const log = await send('getDrawingAuditLog', { maintenanceOrder: '4000001', documentNumber: '7' });
                expect(log.map((r) => [r.action, r.actor, r.comment]).sort()).toEqual([['DOWNLOADED', 'khushal', 'Downloaded page.html'], ['PREVIEWED', 'khushal', 'Previewed pump.jpg']]);
                expect(new Set(log.map((r) => r.drawingId)).size).toBe(1);
                await expect(open('PREVIEW', maint)).rejects.toMatchObject({ status: 403 });
                expect(mockDms.readOrderDocumentFile).toHaveBeenCalledTimes(2);
            });

            test('a failed SAP read is an error, not an empty list', async () => {
                mockDms.listOrderDocuments.mockRejectedValue(Object.assign(new Error('Your SAP user is not authorized to read SAP table DRAD'), { status: 403 }));
                await expect(read()).rejects.toThrow('not authorized to read SAP table DRAD');
            });
        });

        test('nothing is stored locally when SAP refuses the document or the file', async () => {
            mockDms.checkInOriginalFile.mockRejectedValue(Object.assign(new Error('No storage'), { status: 422, $sanitize: false }));
            await expect(send('uploadDrawing', { input })).rejects.toThrow('No storage');
            mockDms.createDocumentInfoRecord.mockRejectedValue(Object.assign(new Error('No number'), { status: 422, $sanitize: false }));
            await expect(send('uploadDrawing', { input })).rejects.toThrow('No number');
            expect(await send('listDrawings')).toEqual([]);
        });

        test('a check-in whose commit is not confirmed reaches the caller as 504 with the SAP document, nothing stored locally', async () => {
            mockDms.checkInOriginalFile.mockRejectedValue(Object.assign(new Error('SAP accepted the file for document ZPM DOC-9, but the commit is NOT confirmed.'), { status: 504, code: 'SAP_WRITE_NOT_CONFIRMED', $sanitize: false }));
            await expect(send('uploadDrawing', { input })).rejects.toMatchObject({ status: 504, message: expect.stringContaining('DOC-9, but the commit is NOT confirmed') });
            expect(await send('listDrawings')).toEqual([]);
        });

        test('the list filters by order, tag, status and text', async () => {
            await send('uploadDrawing', { input });
            const count = async (data) => (await send('listDrawings', data)).length;
            expect(await count({ maintenanceOrder: '004000001', tagNumber: 'tag', status: 'pending', searchQuery: 'acme' })).toBe(1);
            expect(await count({ maintenanceOrder: '4000002' })).toBe(0);
            expect(await count({ tagNumber: 'other' })).toBe(0);
            expect(await count({ status: 'APPROVED' })).toBe(0);
            expect(await count({ searchQuery: 'nothing' })).toBe(0);
        });

        test('preview and download return the file and are recorded with the user', async () => {
            const { ID } = await send('uploadDrawing', { input });
            expect(await send('getDrawingContent', { drawingId: ID, mode: 'preview' })).toMatchObject({ ID, fileName: 'pump.pdf', contentBase64: CONTENT });
            await send('getDrawingContent', { drawingId: ID });
            expect((await audit()).sort()).toEqual(['DOWNLOADED', 'PREVIEWED', 'UPLOADED']);
            const log = (data) => send('getDrawingAuditLog', data);
            expect(await log({ maintenanceOrder: '4000001', tagNumber: 'TAG-1', documentNumber: 'DOC-9' })).toHaveLength(3);
            expect(await log({ maintenanceOrder: '4000002' })).toEqual([]);
            expect(await log({ tagNumber: 'TAG-2' })).toEqual([]);
            expect(await log({ documentNumber: 'DOC-1' })).toEqual([]);
        });

        test('a review records the decision, the reviewer and the comment', async () => {
            mockOrder.getDetail.mockResolvedValue({ maintenancePlanningPlant: '1120', maintenancePlant: '1120' });
            const { ID } = await send('uploadDrawing', { input });
            const out = await send('reviewDrawing', { drawingId: ID, decision: 'rejected', comment: 'Wrong revision' }, maint);
            expect(out).toMatchObject({ status: 'REJECTED', reviewedBy: 'maint', reviewComment: 'Wrong revision' });
            expect((await audit()).sort()).toEqual(['REJECTED', 'UPLOADED']);
        });

        test('missing, unknown and invalid requests are refused', async () => {
            const unknown = cds.utils.uuid();
            await expect(send('getDrawingContent', {})).rejects.toMatchObject({ status: 400 });
            await expect(send('getDrawingContent', { drawingId: unknown })).rejects.toMatchObject({ status: 404 });
            await expect(send('reviewDrawing', { decision: 'APPROVED' })).rejects.toMatchObject({ status: 400 });
            await expect(send('reviewDrawing', { drawingId: unknown, decision: 'MAYBE' })).rejects.toMatchObject({ status: 400 });
            await expect(send('reviewDrawing', { drawingId: unknown, decision: 'APPROVED' })).rejects.toMatchObject({ status: 404 });
            await expect(send('uploadDrawing', { input: { ...input, fileName: 'x.exe' } })).rejects.toMatchObject({ status: 400 });
            expect(mockDms.createDocumentInfoRecord).not.toHaveBeenCalled();
        });
    });
});
