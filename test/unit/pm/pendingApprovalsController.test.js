'use strict';

const { realNewIdempotencyKey, realWriteKeys } = require('../helpers/realBlockSubmit');

const ROW = { maintenanceOrder: '4000001', operation: '0020', purchaseRequisition: '10046476', totalValue: '30,000.00 INR', itemCount: 1 };

describe('MaintenanceOrders: approvals of external work', () => {
    let mixin;
    const toast = { show: jest.fn() };
    const box = { confirm: jest.fn(), error: jest.fn(), warning: jest.fn(), Action: { OK: 'OK', YES: 'YES', NO: 'NO' } };
    const client = { post: jest.fn() };
    const dialog = { open: jest.fn(), close: jest.fn() };
    const { WriteKeys, closingChangeError, openUnlocked } = realWriteKeys(box);
    class Model {
        constructor(data) { this.data = data; }
        setProperty(p, v) { this.data[p.slice(1)] = v; }
    }

    beforeAll(() => {
        global.sap = { ui: { define: (_deps, factory) => { mixin = factory(box, toast, { load: jest.fn().mockResolvedValue(dialog) }, Model, client, WriteKeys); } } };
        require('../../../app/fiori-app/webapp/modules/pm/maintenance-order/controller/PendingApprovals.js');
        delete global.sap;
    });

    let c;
    let model;
    beforeEach(async () => {
        jest.clearAllMocks();
        client.post.mockReset().mockResolvedValue({ value: [ROW] });
        const view = { getId: () => 'v', addDependent: jest.fn(), setModel: (m) => { model = m; }, getModel: () => model };
        c = Object.assign({ getView: () => view, getText: (_k, _a, f) => f, newIdempotencyKey: realNewIdempotencyKey(), closingChangeError, openUnlocked }, mixin);
        await c.onOpenPendingApprovals();
    });
    const settle = async () => { for (let i = 0; i < 5; i += 1) await new Promise((r) => { setImmediate(r); }); };
    const press = async () => { await c.onApproveRequisition({ getSource: () => ({ getBindingContext: () => ({ getObject: () => ROW }) }) }); };
    const sent = () => client.post.mock.calls.filter(([url]) => url.endsWith('approveRequisition'));

    test('opens, loads and closes; a failed load shows the reason and no old rows', async () => {
        expect(model.data).toMatchObject({ busy: false, items: [ROW], error: '' });
        client.post.mockRejectedValue(new Error('SAP is down'));
        await expect(c.onRefreshPendingApprovals()).resolves.toBe(false);
        expect(model.data).toMatchObject({ busy: false, items: [], error: 'SAP is down' });
        client.post.mockResolvedValue([ROW]);
        await c.onOpenPendingApprovals();
        expect(model.data.items).toEqual([ROW]);
        client.post.mockResolvedValue(null);
        await c.onRefreshPendingApprovals();
        expect(model.data.items).toEqual([]);
        c.onClosePendingApprovals();
        await settle();
        expect(dialog.close).toHaveBeenCalledTimes(1);
        expect([c.formatApprovalWaiting(3), c.formatApprovalWaiting(null)]).toEqual(['3 days', '']);
    });

    test('asks with number, value and order; Cancel sends nothing, OK sends once with a key and loads again', async () => {
        box.confirm.mockImplementationOnce((_t, o) => o.onClose('CANCEL'));
        await press();
        expect(sent()).toEqual([]);
        ['10046476', '30,000.00 INR', '4000001'].forEach((part) => expect(box.confirm.mock.calls[0][0]).toContain(part));
        box.confirm.mockImplementationOnce((_t, o) => o.onClose('OK'));
        await press();
        await settle();
        expect(sent()).toEqual([[expect.any(String), { input: { maintenanceOrder: '4000001', purchaseRequisition: '10046476', totalValue: '30,000.00 INR' } }, { 'Idempotency-Key': expect.stringMatching(/^pm-approve-/) }]]);
        expect(toast.show).toHaveBeenCalledTimes(1);
        expect(client.post.mock.calls.at(-1)[0]).toMatch(/listPendingRequisitions$/);
    });

    test('a refusal shows its reason; an unconfirmed approval is locked until the user has checked SAP', async () => {
        box.confirm.mockImplementation((_t, o) => o.onClose('OK'));
        const fail = (error) => client.post.mockImplementation(async (url) => { if (url.endsWith('approveRequisition')) throw error; return { value: [ROW] }; });
        fail(Object.assign(new Error('No release right'), { status: 400 }));
        await press();
        await settle();
        expect(box.error).toHaveBeenLastCalledWith('No release right');
        fail(Object.assign(new Error('NOT confirmed'), { status: 504, code: 'SAP_WRITE_NOT_CONFIRMED' }));
        await press();
        await settle();
        expect(box.error).toHaveBeenLastCalledWith(expect.stringMatching(/^NOT confirmed\n\n.*locked/));
        expect(toast.show).not.toHaveBeenCalled();
        box.warning.mockImplementation((_t, o) => o.onClose('NO'));
        await press();
        await settle();
        expect(sent()).toHaveLength(2);
        box.warning.mockImplementation((_t, o) => o.onClose('YES'));
        await press();
        await settle();
        expect(sent()).toHaveLength(3);
        expect(sent()[2][2]).not.toEqual(sent()[1][2]);
    });
});
