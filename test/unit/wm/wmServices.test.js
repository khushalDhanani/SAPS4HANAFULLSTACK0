'use strict';

const path = require('path');
const cds = require('@sap/cds');
const express = require('express');

describe('WM CAP services (QuarantineLabelService, HandlingUnitService, PackingInstructionService)', () => {
    const clerkUser = new cds.User({ id: 'wm-clerk', roles: ['WarehouseClerk'], attr: { Plant: ['1120'] } });
    const adminUser = new cds.User({ id: 'wm-admin', roles: ['Admin'], attr: { Plant: ['1120'] } });

    test('QuarantineLabelService delegates with plantScope, handles errors, and returns plantContext', async () => {
        const mockQl = {
            generate: jest.fn(async (p) => ({ ok: true, allowedPlants: p.allowedPlants })),
            labelRows: jest.fn(async (p) => ({ rows: [], allowedPlants: p.allowedPlants })),
            listDocuments: jest.fn(async (p) => ({ docs: [], allowedPlants: p.allowedPlants }))
        };
        jest.doMock('../../../srv/integration/s4hana/wm/QuarantineLabelAdapter', () => class { constructor() { return mockQl; } });

        const csn = await cds.load(path.resolve(__dirname, '../../../srv/wm/quarantine-label/service.cds'));
        const app = express();
        const served = await cds.serve('QuarantineLabelService').from(csn).with(path.resolve(__dirname, '../../../srv/wm/quarantine-label/service.js')).in(app);
        const svc = Array.isArray(served) ? served[0] : served;

        const tx = svc.tx({ user: clerkUser });
        await expect(tx.send('generateLabels', { MaterialDocument: '4900000001', MaterialDocumentYear: '2026' }))
            .resolves.toMatchObject({ ok: true, allowedPlants: ['1120'] });
        await expect(tx.send('labelRows', { MaterialDocument: '4900000001', MaterialDocumentYear: '2026' }))
            .resolves.toMatchObject({ rows: [], allowedPlants: ['1120'] });
        await expect(tx.send('listDocuments', { Plant: '1120' }))
            .resolves.toMatchObject({ docs: [], allowedPlants: ['1120'] });
        await expect(svc.tx({ user: adminUser }).send('getPlantContext', {}))
            .resolves.toMatchObject({ unrestricted: true, plants: ['1120'] });

        mockQl.generate.mockRejectedValueOnce(Object.assign(new Error('SAP 503'), { status: 503 }));
        await expect(tx.send('generateLabels', { MaterialDocument: '4900000001', MaterialDocumentYear: '2026' }))
            .rejects.toMatchObject({ code: 503 });
        mockQl.labelRows.mockRejectedValueOnce(new Error('Read failed'));
        await expect(tx.send('labelRows', { MaterialDocument: '4900000001', MaterialDocumentYear: '2026' }))
            .rejects.toMatchObject({ code: 500 });
        mockQl.listDocuments.mockRejectedValueOnce(new Error('List failed'));
        await expect(tx.send('listDocuments', {})).rejects.toMatchObject({ code: 500 });

        jest.dontMock('../../../srv/integration/s4hana/wm/QuarantineLabelAdapter');
    });

    test('HandlingUnitService delegates all read/write handlers with plantScope and propagates errors', async () => {
        const mockHu = {
            list: jest.fn(async (p) => ({ op: 'list', allowedPlants: p.allowedPlants })),
            detail: jest.fn(async (p) => ({ op: 'detail', allowedPlants: p.allowedPlants })),
            hierarchy: jest.fn(async (p) => ({ op: 'hierarchy', allowedPlants: p.allowedPlants })),
            valueHelp: jest.fn(async (p) => ({ op: 'valueHelp', allowedPlants: p.allowedPlants })),
            statusKpis: jest.fn(async (p) => ({ op: 'statusKpis', allowedPlants: p.allowedPlants })),
            serials: jest.fn(async (p) => ({ op: 'serials', allowedPlants: p.allowedPlants })),
            labels: jest.fn(async (p) => ({ op: 'labels', allowedPlants: p.allowedPlants })),
            create: jest.fn(async (p) => ({ op: 'create', allowedPlants: p.allowedPlants })),
            pack: jest.fn(async (p) => ({ op: 'pack', allowedPlants: p.allowedPlants })),
            unpack: jest.fn(async (p) => ({ op: 'unpack', allowedPlants: p.allowedPlants })),
            remove: jest.fn(async (p) => ({ op: 'remove', allowedPlants: p.allowedPlants }))
        };
        jest.doMock('../../../srv/integration/s4hana/wm/HandlingUnitAdapter', () => class { constructor() { return mockHu; } });

        const csn = await cds.load(path.resolve(__dirname, '../../../srv/wm/handling-unit/service.cds'));
        const app = express();
        const served = await cds.serve('HandlingUnitService').from(csn).with(path.resolve(__dirname, '../../../srv/wm/handling-unit/service.js')).in(app);
        const svc = Array.isArray(served) ? served[0] : served;

        const tx = svc.tx({ user: clerkUser });
        for (const action of ['list', 'detail', 'hierarchy', 'valueHelp', 'statusKpis', 'serials', 'labels', 'create', 'pack', 'unpack', 'remove']) {
            await expect(tx.send(action, {})).resolves.toMatchObject({ op: action, allowedPlants: ['1120'] });
        }

        mockHu.list.mockRejectedValueOnce(Object.assign(new Error('HU fail'), { status: 502 }));
        await expect(tx.send('list', {})).rejects.toMatchObject({ code: 502 });

        // A limit such as '11*' becomes the plants SAP lists under it, where SAP is filtered by plant code (S4, 2026-12-25)
        mockHu.valueHelp.mockResolvedValue({ Items: [{ key: '1110' }, { key: '1120' }] });
        const patternTx = svc.tx({ user: new cds.User({ id: 'wm-range', roles: ['WarehouseClerk'], attr: { Plant: ['11*'] } }) });
        for (const action of ['list', 'statusKpis']) {
            await expect(patternTx.send(action, {})).resolves.toMatchObject({ op: action, allowedPlants: ['1110', '1120'] });
        }
        expect(mockHu.valueHelp).toHaveBeenLastCalledWith({ kind: 'plant', allowedPlants: ['11*'] });
        await expect(patternTx.send('detail', {})).resolves.toMatchObject({ allowedPlants: ['11*'] });

        jest.dontMock('../../../srv/integration/s4hana/wm/HandlingUnitAdapter');
    });

    test('PackingInstructionService delegates list, get, create and propagates errors', async () => {
        const mockPi = {
            list: jest.fn(async (p) => ({ op: 'list', externalName: p.externalName })),
            get: jest.fn(async (p) => ({ op: 'get', id: p.systemUUID })),
            create: jest.fn(async () => ({ op: 'create', ok: true }))
        };
        jest.doMock('../../../srv/integration/s4hana/wm/PackingInstructionAdapter', () => class { constructor() { return mockPi; } });

        const csn = await cds.load(path.resolve(__dirname, '../../../srv/wm/packing-instruction/service.cds'));
        const app = express();
        const served = await cds.serve('PackingInstructionService').from(csn).with(path.resolve(__dirname, '../../../srv/wm/packing-instruction/service.js')).in(app);
        const svc = Array.isArray(served) ? served[0] : served;

        const tx = svc.tx({ user: clerkUser });
        await expect(tx.send('list', { externalName: 'PI-01' })).resolves.toMatchObject({ op: 'list', externalName: 'PI-01' });
        await expect(tx.send('get', { systemUUID: 'uuid-1' })).resolves.toMatchObject({ op: 'get', id: 'uuid-1' });
        await expect(tx.send('create', {})).resolves.toMatchObject({ op: 'create', ok: true });

        mockPi.get.mockRejectedValueOnce(Object.assign(new Error('Not found'), { status: 404 }));
        await expect(tx.send('get', { systemUUID: 'missing' })).rejects.toMatchObject({ code: 404 });

        jest.dontMock('../../../srv/integration/s4hana/wm/PackingInstructionAdapter');
    });
});
