'use strict';

const path = require('path');
const cds = require('@sap/cds');
const express = require('express');
const { setDbScope } = require('../../../srv/auth/dbScopeContext');

describe('MaintenanceOrderService handlers & drawing lifecycle', () => {
    let service;
    let mockAdapter;
    let mockDms;

    beforeAll(async () => {
        const db = await cds.connect.to('db');
        db.model = cds.compile.for.nodejs(await cds.load(path.resolve(__dirname, '../../../db')));

        mockAdapter = {
            getDetail: jest.fn(async (orderId) => ({
                maintenanceOrder: orderId,
                maintenancePlanningPlant: orderId === '4000099999' ? '1130' : '1120',
                maintenancePlant: orderId === '4000099999' ? '1130' : '1120',
                systemStatusText: 'REL', statusState: 'Information', statusLabel: 'Released', isReleased: true, componentsAllowed: true
            })),
            readPlants: jest.fn(async (orders) => ({ rows: await Promise.all(orders.map((o) => mockAdapter.getDetail(o))), refused: [] })),
            addOperation: jest.fn(async (input) => ({ ok: true, op: input.description })),
    getOperationDefaults: jest.fn(async (order) => ({ operation: '0020', controlKey: 'PM01', plant: '1120', workCenter: 'MECH', maintenanceOrder: order })),
    getComponentDefaults: jest.fn(async (order) => ({ operation: '0010', plant: '1120', plantName: 'Genesis', requiredQuantity: 1, itemCategory: 'L', maintenanceOrder: order })),
    getMaterialDefaults: jest.fn(async (product, plant) => ({ product, plant, unit: 'NOS', storageLocation: 'PT01', storageLocationName: 'Plant Store' })),
            addComponent: jest.fn(async (input) => ({ ok: true, mat: input.product })),
            readGatePass: jest.fn(async () => ({ reservation: '', items: [{ item: '0001', plant: '1520', reason: '' }] })),
            createGatePass: jest.fn(async () => ({ reservation: '536300' })),
            listPendingRequisitions: jest.fn(async () => ['4000056006', '4000099999'].map((maintenanceOrder, i) => ({
                maintenanceOrder, purchaseRequisition: `1000000${i + 1}`, approvalStatus: 'PENDING', creators: ['PM-APPROVER'] }))),
            readRequisition: jest.fn(async (no) => ({ purchaseRequisition: no, approvalStatus: 'PENDING', totalValue: '5.00 INR', creators: ['MAKER'] })),
            approveRequisition: jest.fn(async (no) => ({ purchaseRequisition: no, approvalStatus: 'APPROVED' })),
            currentSapUser: jest.fn(() => ''),
            releaseOrder: jest.fn(async (id) => ({ maintenanceOrder: id, status: 'REL' })),
            scheduleOrder: jest.fn(async (id) => ({ maintenanceOrder: id, scheduled: true })),
            tecoOrder: jest.fn(async (id) => ({ maintenanceOrder: id, status: 'TECO' })),
            maintainAccountAssignment: jest.fn(async (data) => ({ maintenanceOrder: data.maintenanceOrder, updated: true })),
            getValueHelps: jest.fn(async (plant) => ({ plant, orderTypes: ['PM01'] })),
            searchPlants: jest.fn(async (q) => [{ code: '1120', query: q }]),
            searchWorkCenters: jest.fn(async (q, p) => [{ code: 'MECH', query: q, plant: p }]),
            searchPurchasing: jest.fn(async (f, q) => [{ code: 'SERV', field: f, query: q }]),
            searchEquipment: jest.fn(async (q, p) => [{ code: 'EQ1', query: q, plant: p }]),
            searchFunctionalLocations: jest.fn(async (q, p) => [{ code: 'FL1', query: q, plant: p }]),
            searchNotifications: jest.fn(async (q) => [{ code: '10050001', query: q }]),
            searchMaterials: jest.fn(async (q, p, o, s) => [{ code: '8300000264', query: q, plant: p, maintenanceOrder: o, scope: s }]),
            searchStorageLocations: jest.fn(async (q, p) => [{ code: '0001', query: q, plant: p }]),
            searchCostCenters: jest.fn(async (q, co) => [{ code: 'CC1', query: q, controllingArea: co }])
        };

        mockDms = {
            createDocumentInfoRecord: jest.fn(async () => ({
                documentType: 'ZPM',
                documentNumber: '10000000099',
                documentPart: '000',
                documentVersion: '00'
            })),
            checkInOriginalFile: jest.fn(async () => ({ ok: true })),
            attachToMaintenanceOrderGos: jest.fn(async () => ({ ok: true })),
            isLinkedToOrder: jest.fn(async () => false),
            listOrderDocuments: jest.fn(async () => [{ documentNumber: '5', documentPart: '000', revision: '00', linkedTo: 'EQUIPMENT' }]),
            readOrderDocumentFile: jest.fn(async () => ({ fileName: 'a.pdf', content: Buffer.from('%PDF') }))
        };

        jest.doMock('../../../srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter', () => {
            return class MockMaintenanceOrderAdapter {
                constructor() { return mockAdapter; }
            };
        });
        jest.doMock('../../../srv/integration/s4hana/pm/maintenance-order/DmsDocumentAdapter', () => {
            return class MockDmsDocumentAdapter {
                constructor() { return mockDms; }
            };
        });

        const serviceCds = path.resolve(__dirname, '../../../srv/pm/maintenance-order/service.cds');
        const serviceJs = path.resolve(__dirname, '../../../srv/pm/maintenance-order/service.js');
        const csn = await cds.load([path.resolve(__dirname, '../../../db'), serviceCds]);
        const app = express();
        const services = await cds.serve('MaintenanceOrderService').from(csn).with(serviceJs).in(app);
        service = Array.isArray(services) ? services[0] : services;
    });

    afterAll(async () => {
        delete process.env.PM_DMS_GOS_ATTACH_ENABLED;
        jest.dontMock('../../../srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter');
        jest.dontMock('../../../srv/integration/s4hana/pm/maintenance-order/DmsDocumentAdapter');
        await cds.db.disconnect();
    });

    beforeEach(() => {
        jest.clearAllMocks();
        delete process.env.PM_DMS_GOS_ATTACH_ENABLED;
    });

    const user1120 = new cds.User({ id: 'pm-user-1120', roles: ['MaintenanceUser'], attr: { Plant: ['1120'] } });
    const adminAll = new cds.User({ id: 'pm-admin', roles: ['Admin', 'MaintenanceUser'] });

    describe('approval of external operations', () => {
        const approver = new cds.User({ id: 'pm-approver', roles: ['MaintenanceApprover'], attr: { Plant: ['1120'] } });
        const input = { maintenanceOrder: '4000056006', purchaseRequisition: '10000001', totalValue: '5.00 INR' };
        const withOperation = () => mockAdapter.getDetail.mockResolvedValueOnce({ maintenancePlanningPlant: '1120', maintenancePlant: '1120', operations: [{ controlKey: 'PM02', purchaseRequisition: '10000001' }] });
        const approve = (user, headers) => service.tx({ user, headers }).send({ event: 'approveRequisition', data: { input }, headers });

        test('the list holds the orders of the own plants only and names own requisitions', async () => {
            const rows = await service.tx({ user: approver }).send('listPendingRequisitions', {});
            expect(rows).toEqual([{ maintenanceOrder: '4000056006', purchaseRequisition: '10000001', ownRequisition: true }]);
        });

        test('plants that cannot be read are an error, never an unfiltered list', async () => {
            mockAdapter.readPlants.mockRejectedValueOnce(new Error('down'));
            const rows = await service.tx({ user: approver }).send('listPendingRequisitions', {}).catch((e) => e);
            expect(rows).toBeInstanceOf(Error);
            expect(rows.message).toMatch(/no approvals are shown/);
        });

        test('only an approver may list and approve; creating orders is not enough', async () => {
            await expect(approve(user1120)).rejects.toMatchObject({ code: 403 });
            await expect(service.tx({ user: user1120 }).send('listPendingRequisitions', {})).rejects.toMatchObject({ code: 403 });
            expect(mockAdapter.approveRequisition).not.toHaveBeenCalled();
        });

        test('approves in SAP once; the same request again gives the result without a second posting', async () => {
            const headers = { 'idempotency-key': `approve-${cds.utils.uuid()}` };
            withOperation();
            await expect(approve(approver, headers)).resolves.toEqual({ purchaseRequisition: '10000001', approvalStatus: 'APPROVED' });
            await expect(approve(approver, headers)).resolves.toEqual({ purchaseRequisition: '10000001', approvalStatus: 'APPROVED' });
            expect(mockAdapter.approveRequisition).toHaveBeenCalledTimes(1);
        });
    });

    describe('addComponent and the status of the order, also for an administrator', () => {
        const add = () => service.tx({ user: adminAll }).send('addComponent', { input: { maintenanceOrder: '4000056006', plant: '1120', product: '8300000264' } });
        const status = (systemStatusText, statusState, statusLabel) => mockAdapter.getDetail
            .mockResolvedValueOnce({ systemStatusText, statusState, statusLabel, isReleased: false, componentsAllowed: false });
        const failed = (error) => mockAdapter.getDetail.mockRejectedValueOnce(Object.assign(new Error('E2E reason'), error));

        test.each([
            ['not released', () => status('CRTD', 'Warning', 'Created'), 409, /^Release the order first/],
            ['only partly released', () => status('CRTD PREL', 'Warning', 'Created'), 409, /^Release the order first/],
            ['completed', () => status('TECO', 'Success', 'Technically completed'), 409, /"Technically completed".*Nothing was posted/],
            ['locked', () => status('REL LKD', 'Error', 'Locked'), 409, /"Locked".*Nothing was posted/],
            ['without a status', () => status('', 'None', 'No Status'), 503, /NOT posted/],
            ['not readable', () => failed({ status: 504 }), 503, /NOT posted/],
            ['behind an expired SAP password', () => failed({ status: 401 }), 401, /E2E reason/],
            ['unknown to SAP', () => failed({ status: 404 }), 404, /E2E reason/]
        ])('an order %s takes no component', async (_case, arrange, code, message) => {
            mockAdapter.addComponent.mockClear();
            arrange();
            const err = await add().catch((e) => e);
            expect(Number(err.status || err.code)).toBe(code);
            expect(err.message).toMatch(message);
            expect(err).not.toHaveProperty('maintenanceOrder');
            expect(mockAdapter.addComponent).not.toHaveBeenCalled();
        });

        test('a released order takes it', async () => {
            await expect(add()).resolves.toMatchObject({ ok: true });
        });
    });

    describe('gate pass request', () => {
        const ORDER = { maintenanceOrder: '4000056006' };
        const INPUT = { ...ORDER, sendingPlant: '1120', sendingStorageLocation: 'HS01', storageLocation: 'FB01', items: ['0001'] };
        const send = (event, user = user1120, data = ORDER) => service.tx({ user }).send(event, data);
        beforeEach(() => { mockAdapter.createGatePass.mockClear(); });

        test('reads the order again, for a user of the sending plant without plant 1520', async () => {
            await expect(send('getGatePass')).resolves.toMatchObject({ items: [{ item: '0001' }] });
            await expect(send('requestGatePass', user1120, { input: INPUT })).resolves.toEqual({ reservation: '536300' });
            expect(mockAdapter.readGatePass).toHaveBeenLastCalledWith(expect.objectContaining(ORDER));
            expect(mockAdapter.createGatePass).toHaveBeenCalledWith('4000056006', expect.objectContaining({ reservation: '' }), expect.objectContaining(INPUT));
        });

        test('a sending plant outside the user\'s plants is refused before SAP', async () => {
            mockAdapter.readGatePass.mockClear();
            await expect(send('requestGatePass', user1120, { input: { ...INPUT, sendingPlant: '1130' } })).rejects.toMatchObject({ status: 403, message: expect.stringContaining('1130') });
            expect(mockAdapter.readGatePass).not.toHaveBeenCalled();
            expect(mockAdapter.createGatePass).not.toHaveBeenCalled();
        });

        test.each([['getGatePass', (o) => o], ['requestGatePass', (o) => ({ input: { ...INPUT, ...o } })]])('%s is refused for an order of another plant and for an order that is not released', async (event, data) => {
            await expect(send(event, user1120, data({ maintenanceOrder: '4000099999' }))).rejects.toMatchObject({ status: 403 });
            mockAdapter.getDetail.mockResolvedValueOnce({ systemStatusText: 'CRTD', statusState: 'Warning', componentsAllowed: false });
            await expect(send(event, adminAll, data(ORDER))).rejects.toMatchObject({ status: 409, message: expect.stringMatching(/Release the order first.*no gate pass can be requested/) });
            expect(mockAdapter.createGatePass).not.toHaveBeenCalled();
        });
    });

    test('getDetail, addOperation, addComponent, and order lifecycle actions enforce plant scope', async () => {
        const tx = service.tx({ user: user1120 });

        await expect(tx.send('getDetail', { maintenanceOrder: '4000056006' }))
            .resolves.toMatchObject({ maintenanceOrder: '4000056006' });
        await expect(tx.send('getOperationDefaults', { maintenanceOrder: '4000056006' }))
            .resolves.toMatchObject({ operation: '0020', controlKey: 'PM01', plant: '1120', workCenter: 'MECH' });
        await expect(tx.send('getOperationDefaults', { maintenanceOrder: '4000099999' }))
            .rejects.toMatchObject({ status: 403 });
        await expect(tx.send('getComponentDefaults', { maintenanceOrder: '4000056006' }))
            .resolves.toMatchObject({ operation: '0010', plant: '1120', requiredQuantity: 1, itemCategory: 'L' });
        await expect(tx.send('getComponentDefaults', { maintenanceOrder: '4000099999' }))
            .rejects.toMatchObject({ status: 403 });
        await expect(tx.send('getMaterialDefaults', { product: '8300000205', plant: '1120' }))
            .resolves.toMatchObject({ product: '8300000205', unit: 'NOS', storageLocation: 'PT01' });
        await expect(tx.send('getMaterialDefaults', { product: '8300000205', plant: '1130' }))
            .rejects.toMatchObject({ status: 403 });

        await expect(tx.send('addOperation', { input: { maintenanceOrder: '4000056006', plant: '1120', description: 'Inspect' } }))
            .resolves.toMatchObject({ ok: true, op: 'Inspect' });
        await expect(tx.send('addOperation', { input: { maintenanceOrder: '4000056006', plant: '1130', description: 'Inspect' } }))
            .rejects.toMatchObject({ status: 403 });

        await expect(tx.send('addComponent', { input: { maintenanceOrder: '4000056006', plant: '1120', product: '8300000264' } }))
            .resolves.toMatchObject({ ok: true, mat: '8300000264' });
        await expect(tx.send('addComponent', { input: { maintenanceOrder: '4000099999', plant: '1120', product: '8300000264' } }))
            .rejects.toMatchObject({ status: 403 });

        await expect(tx.send('releaseOrder', { maintenanceOrder: '4000056006' })).resolves.toMatchObject({ status: 'REL' });
        await expect(tx.send('scheduleOrder', { maintenanceOrder: '4000056006' })).resolves.toMatchObject({ scheduled: true });
        await expect(tx.send('tecoOrder', { maintenanceOrder: '4000056006' })).resolves.toMatchObject({ status: 'TECO' });
        await expect(tx.send('maintainAccountAssignment', { maintenanceOrder: '4000056006', costCenter: 'CC1' }))
            .resolves.toMatchObject({ updated: true });

        await expect(tx.send('releaseOrder', { maintenanceOrder: '4000099999' })).rejects.toMatchObject({ status: 403 });
    });

    test('a user with maintenance and planning plants only may change orders of those plants', async () => {
        const user = new cds.User({ id: 'pm-no-plant', roles: ['MaintenanceUser'] });
        setDbScope(user, { plants: null, warehouses: null, dimensions: { MAINT_PLANT: { codes: ['1120'] }, WORK_PLANT: { codes: ['*'], unrestricted: true } } });
        const tx = service.tx({ user });
        await expect(tx.send('releaseOrder', { maintenanceOrder: '4000056006' })).resolves.toMatchObject({ status: 'REL' });
        mockAdapter.releaseOrder.mockClear();
        await expect(tx.send('releaseOrder', { maintenanceOrder: '4000099999' })).rejects.toMatchObject({ status: 403 });
        mockAdapter.getDetail.mockRejectedValueOnce(new Error('SAP down'));
        await expect(tx.send('releaseOrder', { maintenanceOrder: '4000056006' })).rejects.toMatchObject({ status: 503 });
        expect(mockAdapter.releaseOrder).not.toHaveBeenCalled();
    });

    test('value helps and search endpoints delegate to adapter', async () => {
        const tx = service.tx({ user: user1120 });

        await expect(tx.send('getValueHelps', { plant: '1120' })).resolves.toMatchObject({ plant: '1120' });
        await expect(tx.send('searchPlants', { query: '1120' })).resolves.toEqual([{ code: '1120', query: '1120' }]);
        await expect(tx.send('searchWorkCenters', { query: 'MECH', plant: '1120' })).resolves.toEqual([{ code: 'MECH', query: 'MECH', plant: '1120' }]);
        await expect(tx.send('searchEquipment', { query: 'EQ', plant: '1120' })).resolves.toEqual([{ code: 'EQ1', query: 'EQ', plant: '1120' }]);
        await expect(tx.send('searchFunctionalLocations', { query: 'FL', plant: '1120' })).resolves.toEqual([{ code: 'FL1', query: 'FL', plant: '1120' }]);
        await expect(tx.send('searchNotifications', { query: '1005' })).resolves.toEqual([{ code: '10050001', query: '1005' }]);
        await expect(tx.send('searchMaterials', { query: '8300', plant: '1120', maintenanceOrder: '4000056006', scope: 'ORDER' }))
            .resolves.toEqual([{ code: '8300000264', query: '8300', plant: '1120', maintenanceOrder: '4000056006', scope: 'ORDER' }]);
        await expect(tx.send('searchMaterials', { query: '8300', plant: '1130' })).rejects.toMatchObject({ status: 403 });
        await expect(tx.send('searchMaterials', { query: '8300', maintenanceOrder: '4000099999' })).rejects.toMatchObject({ status: 403 });
        await expect(tx.send('searchPurchasing', { field: 'materialGroup', query: 'S' })).resolves.toEqual([{ code: 'SERV', field: 'materialGroup', query: 'S' }]);
        await expect(tx.send('searchStorageLocations', { query: '0001', plant: '1120' })).resolves.toEqual([{ code: '0001', query: '0001', plant: '1120' }]);
        await expect(tx.send('searchCostCenters', { query: 'CC', controllingArea: '1000' })).resolves.toEqual([{ code: 'CC1', query: 'CC', controllingArea: '1000' }]);
    });

    test('uploadDrawing, listDrawings, getDrawingContent, getDrawingAuditLog, and reviewDrawing lifecycle', async () => {
        const tx1120 = service.tx({ user: user1120 });
        const txAdmin = service.tx({ user: adminAll });
        const baseInput = {
            maintenanceOrder: '4000056006',
            equipment: '10000001',
            tagNumber: 'TAG-202',
            revision: '01',
            description: 'Valve GA',
            supplier: 'FlowCorp',
            fileName: 'valve.pdf',
            mimeType: 'application/pdf',
            contentBase64: Buffer.from('%PDF-1.4').toString('base64')
        };

        // 1. Default GOS disabled
        const uploaded1 = await tx1120.send('uploadDrawing', { input: baseInput });
        expect(uploaded1).toMatchObject({
            maintenanceOrder: '4000056006',
            documentNumber: '10000000099',
            status: 'PENDING',
            orderAttached: false
        });
        expect(uploaded1.contentBase64).toBeUndefined();
        expect(mockDms.attachToMaintenanceOrderGos).not.toHaveBeenCalled();

        // 2. GOS enabled & succeeds
        process.env.PM_DMS_GOS_ATTACH_ENABLED = 'true';
        const uploaded2 = await txAdmin.send('uploadDrawing', {
            input: { ...baseInput, maintenanceOrder: '4000099999', tagNumber: 'TAG-999' }
        });
        expect(uploaded2.orderAttached).toBe(true);
        expect(mockDms.attachToMaintenanceOrderGos).toHaveBeenCalledTimes(1);

        // 3. GOS enabled & fails -> warning logged, DMS upload preserved
        mockDms.attachToMaintenanceOrderGos.mockRejectedValueOnce(new Error('SO 444 KPro error'));
        const uploaded3 = await tx1120.send('uploadDrawing', {
            input: { ...baseInput, tagNumber: 'TAG-203' }
        });
        expect(uploaded3.orderAttached).toBe(false);

        // 4. listDrawings: filters + unscoped plant filtering hides 4000099999 from user1120
        const visibleTo1120 = await tx1120.send('listDrawings', {});
        expect(visibleTo1120.some((r) => r.maintenanceOrder === '4000056006')).toBe(true);
        expect(visibleTo1120.some((r) => r.maintenanceOrder === '4000099999')).toBe(false);

        const filtered = await tx1120.send('listDrawings', {
            maintenanceOrder: '004000056006',
            tagNumber: 'TAG-202',
            status: 'PENDING',
            searchQuery: 'FlowCorp'
        });
        expect(filtered.length).toBe(1);
        expect(filtered[0].ID).toBe(uploaded1.ID);

        // Documents linked in SAP: shown for the user's plant, except those uploaded here
        await expect(tx1120.send('listSapDrawings', { maintenanceOrder: '4000056006' })).resolves.toMatchObject([{ documentNumber: '5' }]);
        await expect(tx1120.send('getSapDrawingContent', { maintenanceOrder: '4000056006', documentNumber: '5', documentPart: '000', revision: '00', fileId: 'F' }))
            .resolves.toMatchObject({ mimeType: 'application/pdf', contentBase64: 'JVBERg==' });
        await expect(tx1120.send('listSapDrawings', {})).rejects.toMatchObject({ status: 400 });

        // 5. getDrawingContent: validation + PREVIEW / DOWNLOADED audit
        await expect(tx1120.send('getDrawingContent', { drawingId: '' })).rejects.toMatchObject({ status: 400 });
        await expect(tx1120.send('getDrawingContent', { drawingId: '00000000-0000-0000-0000-000000000000' }))
            .rejects.toMatchObject({ status: 404 });

        const preview = await tx1120.send('getDrawingContent', { drawingId: uploaded1.ID, mode: 'PREVIEW' });
        expect(preview.fileName).toBe('valve.pdf');
        expect(preview.contentBase64).toBe(baseInput.contentBase64);

        const download = await tx1120.send('getDrawingContent', { drawingId: uploaded1.ID });
        expect(download.ID).toBe(uploaded1.ID);

        // 6. getDrawingAuditLog: filtered + unscoped plant filtering
        const auditAll1120 = await tx1120.send('getDrawingAuditLog', {});
        expect(auditAll1120.some((a) => a.action === 'PREVIEWED')).toBe(true);
        expect(auditAll1120.some((a) => a.action === 'DOWNLOADED')).toBe(true);
        expect(auditAll1120.some((a) => a.maintenanceOrder === '4000099999')).toBe(false);

        const auditFiltered = await tx1120.send('getDrawingAuditLog', {
            maintenanceOrder: '4000056006',
            tagNumber: 'TAG-202',
            documentNumber: '10000000099'
        });
        expect(auditFiltered.length).toBeGreaterThanOrEqual(3);

        // 7. reviewDrawing: 400/404 validation
        await expect(tx1120.send('reviewDrawing', { drawingId: '', decision: 'APPROVED' }))
            .rejects.toMatchObject({ status: 400 });
        await expect(tx1120.send('reviewDrawing', { drawingId: uploaded1.ID, decision: 'INVALID' }))
            .rejects.toMatchObject({ status: 400 });
        await expect(tx1120.send('reviewDrawing', { drawingId: '00000000-0000-0000-0000-000000000000', decision: 'APPROVED' }))
            .rejects.toMatchObject({ status: 404 });
    });
});
