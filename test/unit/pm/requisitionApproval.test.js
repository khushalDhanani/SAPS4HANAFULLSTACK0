'use strict';

const { MaintenanceOrderAdapter } = require('../../../srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter');
const { addApprovalStatus } = require('../../../srv/integration/s4hana/pm/maintenance-order/requisitionApproval');
const { approvePending, markOwn } = require('../../../srv/pm/maintenance-order/requisitionApproval');
const { setDbScope } = require('../../../srv/auth/dbScopeContext');

const item = (more = {}) => ({
    PurchaseRequisition: '10046476', PurchaseRequisitionItem: '00010', PurchaseRequisitionType: 'ZNB', PurReqnReleaseStatus: '03', IsDeleted: false, PurchasingGroup: '127',
    CreatedByUser: 'MAKER', CreatedByUserFullName: 'E2E Maker', PurReqCreationDate: '/Date(1798502400000)/', PurReqnItemTotalAmount: '30000.00', PurReqnItemCurrency: 'INR',
    PurchaseRequisitionPrice: '30000.00', PurReqnPriceQuantity: '1', RequestedQuantity: '1', ...more
});
const operation = (more = {}) => ({ MaintenanceOrder: '4000001', MaintenanceOrderOperation: '0020', OperationControlKey: 'PM02', OperationDescription: 'Repair', Plant: '1120', PurchaseRequisition: '10046476', ...more });
const answer = (results) => ({ data: { d: { results } } });
const FINAL = [{ PREQ_NO: '0010046476', REL_CODE1: '10', REL_CD_TX1: 'Team', REL_CODE2: '' }];

/** items: one answer, or one per read as an array of arrays. */
function setup({ items = [item()], operations = [operation()], info = {}, release = {}, commit = {} } = {}) {
    const answers = Array.isArray(items[0]) ? [...items] : [items];
    const client = {
        get: jest.fn(async (url) => {
            if (url.includes('MaintenanceOrderOperation?')) return answer(operations);
            if (url.includes('PurchasingGroupValueHelp')) return answer([{ PurchasingGroup: '127', PurchasingGroupName: 'Team-1' }]);
            const next = answers.length > 1 ? answers.shift() : answers[0];
            if (next instanceof Error) throw next;
            return answer(next);
        })
    };
    const call = jest.fn(async (fm) => {
        const res = { BAPI_REQUISITION_GETRELINFO: { RELEASE_FINAL: FINAL, RELEASE_ALREADY_POSTED: [], RETURN: [], ...info }, BAPI_REQUISITION_RELEASE_GEN: release, BAPI_TRANSACTION_COMMIT: commit }[fm] || {};
        if (res instanceof Error) throw res;
        return res;
    });
    const rfc = { session: jest.fn((fn) => fn(call)) };
    return { client, call, rfc, adapter: new MaintenanceOrderAdapter({ client, rfc }), functions: () => call.mock.calls.map(([fm]) => fm) };
}

describe('approval status of an order', () => {
    const order = () => ({
        maintenanceOrder: '4000001',
        operations: [{ operation: '0010', purchaseRequisition: '' }, { operation: '0020', purchaseRequisition: '0010046476', purchaseRequisitionItem: '10' }],
        components: [{ purchaseRequisition: '10046476', purchaseRequisitionItem: '20' }]
    });

    test.each([['02', false, 'NONE'], ['03', false, 'PENDING'], ['04', false, 'PENDING'], ['05', false, 'APPROVED'], ['08', false, 'REJECTED'], ['01', false, 'UNKNOWN'], ['05', true, 'DELETED']])(
        'status %s of SAP, deleted %s: %s', async (PurReqnReleaseStatus, IsDeleted, expected) => {
            const { client } = setup({ items: [item({ PurReqnReleaseStatus, IsDeleted })] });
            const { operations, components } = await addApprovalStatus(client, order());
            expect(operations.map((o) => o.approvalStatus)).toEqual([undefined, expected]);
            expect(components[0].approvalStatus).toBe('UNKNOWN'); // SAP returned no item 20
        });

    test.each([['ZNB', false, 'PM02', 'ZNB', false], ['NB', false, 'PM03', 'NB', true], ['NB', true, 'PM02', 'NB', false], [undefined, false, 'PM02', '', false], ['NB', false, 'PM01', undefined, undefined]])(
        'type %s, deleted %s, operation %s', async (PurchaseRequisitionType, IsDeleted, controlKey, requisitionType, requisitionTypeWrong) => {
            const { client } = setup({ items: [item({ PurchaseRequisitionType, IsDeleted })] });
            const { operations: [line] } = await addApprovalStatus(client, { operations: [{ controlKey, purchaseRequisition: '10046476', purchaseRequisitionItem: '10' }], components: [] });
            expect([line.requisitionType, line.requisitionTypeWrong]).toEqual([requisitionType, requisitionTypeWrong]);
            expect(decodeURIComponent(client.get.mock.calls[0][0])).toContain('PurchaseRequisitionType,');
        });

    test('no type and no warning when the requisition cannot be read', async () => {
        const { client } = setup();
        client.get.mockRejectedValue(new Error('403'));
        const { operations: [line] } = await addApprovalStatus(client, { operations: [{ controlKey: 'PM02', purchaseRequisition: '1', purchaseRequisitionItem: '10' }], components: [] });
        expect(line).toMatchObject({ approvalStatus: 'UNKNOWN', requisitionType: '', requisitionTypeWrong: false });
    });

    test('the order opens although the status cannot be read, and nothing is read without a requisition', async () => {
        const failed = setup({ items: [Object.assign([], []), new Error('x')] });
        failed.client.get.mockRejectedValue(new Error('403'));
        expect((await addApprovalStatus(failed.client, order())).operations[1].approvalStatus).toBe('UNKNOWN');
        const { client } = setup();
        await addApprovalStatus(client, { operations: [{ purchaseRequisition: '' }], components: [] });
        expect(client.get).not.toHaveBeenCalled();
    });
});

describe('list of waiting requisitions', () => {
    test('external operations only, with the value of the whole requisition; the numbers are read before the values', async () => {
        const { adapter, client } = setup({
            items: [[{ PurchaseRequisition: '10046476' }, { PurchaseRequisition: '10000009' }, { PurchaseRequisition: '10000008' }],
                [item(), item({ PurchaseRequisitionItem: '00020', PurReqnItemTotalAmount: '0.50' }), item({ PurchaseRequisitionItem: '00030', PurReqnItemTotalAmount: '7', PurReqnItemCurrency: 'EUR' })]],
            operations: [operation(), operation({ OperationControlKey: 'PM01', PurchaseRequisition: '10000009' }), operation({ PurchaseRequisition: '10000007' }), operation({ OperationControlKey: 'PM03', PurchaseRequisition: '10000008' })]
        });
        const rows = await adapter.listPendingRequisitions();
        expect(rows).toEqual([expect.objectContaining({
            maintenanceOrder: '4000001', operation: '0020', description: 'Repair', plant: '1120', purchaseRequisition: '10046476', itemCount: 3,
            totalValue: '7.00 EUR + 30,000.50 INR', purchasingGroup: '127', purchasingGroupName: 'Team-1', creators: ['MAKER'], createdByName: 'E2E Maker', createdOn: '2026-12-29'
        })]);
        const urls = client.get.mock.calls.map(([url]) => decodeURIComponent(url));
        expect(urls.find((u) => u.includes('PurReqnReleaseStatus eq'))).not.toContain('PurReqnItemTotalAmount');
        // Without price and quantity SAP answers the value 0.
        expect(urls.find((u) => u.includes('PurReqnItemTotalAmount'))).toMatch(/PurchaseRequisitionPrice,PurReqnPriceQuantity,RequestedQuantity,BaseUnit/);
    });

    test('reads every page, and one approved meanwhile is left out', async () => {
        const page = Array.from({ length: 2000 }, (_, i) => ({ PurchaseRequisition: String(20000000 + i) }));
        const { adapter, client } = setup({ items: [page, [{ PurchaseRequisition: '10046476' }], [item({ PurReqnReleaseStatus: '05' })]] });
        await expect(adapter.listPendingRequisitions()).resolves.toEqual([]);
        expect(client.get.mock.calls.some(([url]) => url.includes('$skip=2000'))).toBe(true);
        expect(client.get.mock.calls.every(([url]) => url.includes('PurchasingGroupValueHelp') || url.includes('$orderby='))).toBe(true);
    });

    test('a missing name of the group costs only the name; a failed read is an error, not an empty list', async () => {
        const { adapter, client } = setup();
        adapter.searchPurchasing = jest.fn().mockRejectedValue(new Error('403'));
        await expect(adapter.listPendingRequisitions()).resolves.toEqual([expect.objectContaining({ purchasingGroupName: '' })]);
        client.get.mockRejectedValue(Object.assign(new Error('down'), { status: 503 }));
        await expect(adapter.listPendingRequisitions()).rejects.toMatchObject({ status: 503 });
    });

    test.each([['0.00'], ['*']])('a value SAP does not give (%s) is empty, never 0', async (PurReqnItemTotalAmount) => {
        await expect(setup({ items: [item({ PurReqnItemTotalAmount })] }).adapter.readRequisition('10046476')).resolves.toMatchObject({ totalValue: '' });
    });
});

describe('one requisition', () => {
    test('deleted items do not count, different states are not clear, an unknown number is 404', async () => {
        const read = (items) => setup({ items }).adapter.readRequisition('0010046476');
        await expect(read([item(), item({ IsDeleted: true, PurchaseRequisitionItem: '20' })])).resolves.toMatchObject({ itemCount: 1, approvalStatus: 'PENDING', totalValue: '30,000.00 INR' });
        await expect(read([item({ IsDeleted: true })])).resolves.toMatchObject({ approvalStatus: 'DELETED' });
        await expect(read([item(), item({ PurReqnReleaseStatus: '05' })])).resolves.toMatchObject({ approvalStatus: 'UNKNOWN' });
        await expect(read([item({ PurReqCreationDate: null, CreatedByUserFullName: '' })])).resolves.toMatchObject({ createdOn: '', waitingDays: null, createdByName: 'MAKER' });
        await expect(read([])).rejects.toMatchObject({ status: 404 });
        await expect(setup().adapter.readRequisition("1' or")).rejects.toMatchObject({ status: 400 });
    });
});

describe('approve in SAP', () => {
    const approved = [item({ PurReqnReleaseStatus: '05' })];

    test('posts the open release step without its own commit, commits and reads back', async () => {
        const { adapter, call } = setup({ items: approved });
        await expect(adapter.approveRequisition('10046476')).resolves.toEqual({ purchaseRequisition: '10046476', approvalStatus: 'APPROVED' });
        expect(call.mock.calls).toEqual([
            ['BAPI_REQUISITION_GETRELINFO', { NUMBER: '0010046476' }],
            ['BAPI_REQUISITION_RELEASE_GEN', { NUMBER: '0010046476', REL_CODE: '10', NO_COMMIT_WORK: 'X' }],
            ['BAPI_TRANSACTION_COMMIT', { WAIT: 'X' }]
        ]);
    });

    test.each([
        ['no step', { RELEASE_FINAL: [] }, 409, /0 open release steps/],
        ['a step that is already posted', { RELEASE_ALREADY_POSTED: FINAL }, 409, /0 open release steps/],
        ['two steps', { RELEASE_FINAL: [{ REL_CODE1: '10', REL_CODE2: '20' }] }, 409, /2 open release steps/],
        ['a refusal to read', { RETURN: [{ TYPE: 'E', MESSAGE: 'does not exist' }] }, 400, /does not exist/],
        ['a refusal without a text', { RETURN: [{ TYPE: 'E' }] }, 400, /did not return the release data/]
    ])('%s: nothing is posted', async (_name, info, status, message) => {
        const { adapter, functions } = setup({ info });
        await expect(adapter.approveRequisition('10046476')).rejects.toMatchObject({ status, message: expect.stringMatching(message) });
        expect(functions()).toEqual(['BAPI_REQUISITION_GETRELINFO']);
    });

    test.each([['No release right', /No release right/], ['', /SAP refused the approval/]])('a refusal of SAP (%s) is rolled back and names no document', async (MESSAGE, text) => {
        const { adapter, functions } = setup({ release: { RETURN: [{ TYPE: 'E', MESSAGE }] } });
        const error = await adapter.approveRequisition('10046476').catch((e) => e);
        expect(error).toMatchObject({ status: 400, code: 'SAP_BAPI_ERROR', message: expect.stringMatching(text) });
        expect(error).not.toHaveProperty('documentNumber');
        expect(functions()).toEqual(['BAPI_REQUISITION_GETRELINFO', 'BAPI_REQUISITION_RELEASE_GEN', 'BAPI_TRANSACTION_ROLLBACK']);
    });

    test('a lost answer before the commit keeps its own error', async () => {
        await expect(setup({ release: new Error('no answer') }).adapter.approveRequisition('10046476')).rejects.toThrow('no answer');
    });

    test.each([['no answer', new Error('timeout')], ['a failed commit', { RETURN: { TYPE: 'E', MESSAGE: 'x' } }]])('%s to the commit is "not confirmed", never a success', async (_name, commit) => {
        await expect(setup({ commit }).adapter.approveRequisition('10046476')).rejects.toMatchObject({ status: 504, code: 'SAP_WRITE_NOT_CONFIRMED', documentNumber: '10046476' });
    });

    test.each([['still waiting', [item()]], ['not readable', [new Error('down')]]])('read back %s: not confirmed', async (_name, items) => {
        await expect(setup({ items: [items[0] instanceof Error ? items[0] : items, items[0] instanceof Error ? items[0] : items] }).adapter.approveRequisition('10046476'))
            .rejects.toMatchObject({ status: 502, code: 'SAP_READBACK_UNCONFIRMED' });
    });

    test('outside a signed-in request there is no SAP user', () => { expect(setup().adapter.currentSapUser()).toBe(''); });
});

describe('who may approve what', () => {
    const user = (id = 'APPROVER') => ({ id, is: () => false, attr: { Plant: ['1120'] } });
    function sap({ requisition = {}, op = {}, plant = '1120', sapUser = '' } = {}) {
        return {
            getDetail: jest.fn(async () => ({ maintenancePlanningPlant: plant, maintenancePlant: plant, operations: [{ controlKey: 'PM03', purchaseRequisition: '10046476', ...op }] })),
            readRequisition: jest.fn(async () => ({ purchaseRequisition: '10046476', approvalStatus: 'PENDING', totalValue: '30,000.00 INR', creators: ['MAKER'], ...requisition })),
            approveRequisition: jest.fn(async () => ({ purchaseRequisition: '10046476', approvalStatus: 'APPROVED' })),
            currentSapUser: () => sapUser
        };
    }
    const INPUT = { maintenanceOrder: '000004000001', purchaseRequisition: '0010046476', totalValue: '30,000.00 INR' };

    test('another person, own plant, unchanged value: approved', async () => {
        const adapter = sap();
        await expect(approvePending(adapter, user(), INPUT)).resolves.toMatchObject({ approvalStatus: 'APPROVED' });
        expect(adapter.approveRequisition).toHaveBeenCalledWith('10046476');
    });

    test.each([
        ['the creator, in other letters', {}, 'maker', {}, 403, /another person/],
        ['the creator behind another app user', { sapUser: 'MAKER' }, 'someone@example.com', {}, 403, /another person/],
        ['a creator of one item', { requisition: { creators: ['OTHER', 'APPROVER'] } }, undefined, {}, 403, /another person/],
        ['an unknown creator', { requisition: { creators: [''] } }, undefined, {}, 409, /does not name the creator/],
        ['no creator', { requisition: { creators: [] } }, undefined, {}, 409, /does not name the creator/],
        ['an order of another plant', { plant: '1130' }, undefined, {}, 403, /Plant 1130/],
        ['a requisition of another order', { op: { purchaseRequisition: '10000001' } }, undefined, {}, 409, /does not belong/],
        ['a requisition of an internal operation', { op: { controlKey: 'PM01' } }, undefined, {}, 409, /does not belong/],
        ['a changed value', { requisition: { totalValue: '90,000.00 INR' } }, undefined, {}, 409, /now 90,000.00 INR/],
        ['an unreadable value', { requisition: { totalValue: '' } }, undefined, { totalValue: '' }, 409, /no readable value/],
        ['no value sent', {}, undefined, { totalValue: undefined }, 409, /has changed/],
        ['an approved one', { requisition: { approvalStatus: 'APPROVED' } }, undefined, {}, 409, /already approved/],
        ['a rejected one', { requisition: { approvalStatus: 'REJECTED' } }, undefined, {}, 409, /was rejected/],
        ['a deleted one', { requisition: { approvalStatus: 'DELETED' } }, undefined, {}, 409, /is deleted/],
        ['one without a strategy', { requisition: { approvalStatus: 'NONE' } }, undefined, {}, 409, /no approval set up/],
        ['an unclear one', { requisition: { approvalStatus: 'UNKNOWN' } }, undefined, {}, 409, /not clear/],
        ['no order', {}, undefined, { maintenanceOrder: '' }, 400, /are required/],
        ['no requisition', {}, undefined, { purchaseRequisition: null }, 400, /are required/]
    ])('refused before SAP: %s', async (_name, options, id, input, status, message) => {
        const adapter = sap(options);
        const caller = user(id);
        setDbScope(caller, { plants: ['1120'] });
        await expect(approvePending(adapter, caller, { ...INPUT, ...input })).rejects.toMatchObject({ status, message: expect.stringMatching(message) });
        expect(adapter.approveRequisition).not.toHaveBeenCalled();
    });

    test('the list marks own requisitions and keeps the user ID of the creator back', () => {
        const row = { purchaseRequisition: '1', creators: ['MAKER'], approvalStatus: 'PENDING' };
        expect(markOwn(sap(), user('maker'), row)).toEqual({ purchaseRequisition: '1', ownRequisition: true });
        expect(markOwn(sap(), user(), row).ownRequisition).toBe(false);
    });
});
