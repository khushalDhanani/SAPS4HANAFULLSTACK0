'use strict';

const { realBlockSubmit, realNewIdempotencyKey, realWriteKeys } = require('../helpers/realBlockSubmit');

const NOT_CONFIRMED = 'SAP did not confirm saving the change to maintenance order 4000001, so it is NOT confirmed. Check it in SAP before trying again.';

describe('MaintenanceOrderDetail: errors of order changes', () => {
    let Controller;
    let toast;
    let box;
    let client;

    beforeAll(() => {
        toast = { show: jest.fn() };
        box = { error: jest.fn(), warning: jest.fn(), Action: { YES: 'YES', NO: 'NO' } };
        client = { get: jest.fn(), post: jest.fn() };
        const Base = { extend: (_name, proto) => function C() { Object.assign(this, proto); } };
        const define = (_deps, factory) => { Controller = factory(Base, class {}, toast, box, {}, {}, client); };
        global.sap = { ui: { define } };
        require('../../../app/fiori-app/webapp/modules/pm/maintenance-order/controller/MaintenanceOrderDetail.controller.js');
    });
    afterAll(() => { delete global.sap; });

    function open() {
        jest.clearAllMocks();
        const data = {
            '/ccForm/costCenter': '101120',
            '/opForm': { operation: '0020', controlKey: 'PM01', workCenter: 'MECH', plant: '1120', description: 'x' },
            '/compForm': { operation: '0010', product: 'A', requiredQuantity: '1', unit: 'KG', plant: '1120', itemCategory: 'L' }
        };
        const model = { getProperty: (p) => data[p], setProperty: (p, v) => { data[p] = v; } };
        const c = new Controller();
        Object.assign(c, { _orderId: '4000001', getView: () => ({ getModel: () => model }), getText: (_k, _a, f) => f, blockSubmitIfNotConfirmed: realBlockSubmit(), newIdempotencyKey: realNewIdempotencyKey(), _loadDetail: jest.fn().mockResolvedValue(true) });
        const { WriteKeys, closingChangeError, openUnlocked } = realWriteKeys(box);
        Object.assign(c, { closingChangeError, openUnlocked, _oWriteKeys: new WriteKeys(c.newIdempotencyKey.bind(c, 'pm-add-')) });
        return { c, data };
    }
    const settle = () => new Promise((resolve) => setImmediate(resolve));

    test('cost center: an unconfirmed change turns submit off and reloads the order', async () => {
        const { c, data } = open();
        client.post.mockRejectedValue(new Error(NOT_CONFIRMED));
        c.onSubmitCostCenter();
        await settle();
        expect(data['/submitBlocked']).toBe(true);
        expect(box.error).toHaveBeenCalledWith(expect.stringContaining(NOT_CONFIRMED));
        expect(c._loadDetail).toHaveBeenCalledTimes(1);
    });

    test.each([
        ['saved but not read back', { status: 502, code: 'SAP_READBACK_UNCONFIRMED' }, true],
        ['connection lost', {}, true],
        ['refused by SAP', { status: 400 }, false]
    ])('release, schedule, completion, %s: message box and fresh order only when unclear', async (_name, more, unclear) => {
        const { c, data } = open();
        box.confirm = (_text, options) => options.onClose('OK');
        box.Action.OK = 'OK';
        client.post.mockRejectedValue(Object.assign(new Error('E2E reason'), more));
        c.onReleaseOrder();
        await settle();
        expect(data['/busy']).toBe(false);
        expect(box.error.mock.calls).toEqual(unclear ? [['E2E reason']] : []);
        expect(c._loadDetail).toHaveBeenCalledTimes(unclear ? 1 : 0);
        expect(data['/errorText']).toBe(unclear ? '' : 'E2E reason');
    });

    test('an unclear answer for an order that was left does not reload the order now shown', async () => {
        const { c } = open();
        box.confirm = (_text, options) => options.onClose('OK');
        box.Action.OK = 'OK';
        client.post.mockRejectedValue(new Error('E2E reason'));
        c.onReleaseOrder();
        c._orderId = '4000002';
        await settle();
        expect(box.error).toHaveBeenCalledTimes(1);
        expect(c._loadDetail).not.toHaveBeenCalled();
    });

    describe.each([
        ['operation', 'onOpenAddOperation', 'onSubmitAddOperation', '_oAddOpDlg'],
        ['component', 'onOpenAddComponent', 'onSubmitAddComponent', '_oAddCompDlg']
    ])('adding an %s cannot be booked twice', (_name, openDialog, submit, dialogField) => {
        const fail = (message, code) => client.post.mockRejectedValue(Object.assign(new Error(message), { code }));
        const keys = () => client.post.mock.calls.map((call) => call[2]['Idempotency-Key']);
        const send = async (c) => { c[submit](); await settle(); };
        function page() {
            const { c, data } = open();
            const dialog = { open: jest.fn(), close: jest.fn() };
            c[dialogField] = Promise.resolve(dialog);
            const reopen = async () => {
                const forms = { op: data['/opForm'], comp: data['/compForm'] };
                c[openDialog]();
                await settle();
                Object.assign(data, { '/opForm': forms.op, '/compForm': forms.comp });
            };
            return { c, dialog, reopen };
        }

        test('the key is sent, kept after a refusal, a lost answer and closing, and new once the change is saved', async () => {
            const { c, reopen } = page();
            fail('Work center does not exist');
            await send(c);
            fail('Failed to fetch');
            await send(c);
            await reopen();
            client.post.mockResolvedValue({});
            await send(c);
            await send(c);
            const [first, second, third, next] = keys();
            expect(first).toMatch(/^pm-add-/);
            expect([second, third]).toEqual([first, first]);
            expect(next).not.toBe(first);
        });

        test('not confirmed: the dialog closes and opens again only after the user has checked SAP', async () => {
            const { c, dialog, reopen } = page();
            box.warning.mockImplementation(() => {});
            fail(NOT_CONFIRMED, 'SAP_WRITE_NOT_CONFIRMED');
            await send(c);
            expect(dialog.close).toHaveBeenCalledTimes(1);
            expect(box.error).toHaveBeenCalledWith(expect.stringMatching(/NOT confirmed[^]*locked/));
            expect(c._loadDetail).toHaveBeenCalledTimes(1);
            c._loadDetail.mockResolvedValueOnce(false);
            await reopen();
            expect(box.warning).not.toHaveBeenCalled();
            await reopen();
            box.warning.mock.calls[0][1].onClose('NO');
            await settle();
            expect(dialog.open).not.toHaveBeenCalled();
            await reopen();
            box.warning.mock.calls[1][1].onClose('YES');
            await settle();
            expect(dialog.open).toHaveBeenCalledTimes(1);
        });

        test('already saved: the dialog closes, the order is reloaded and nothing is reported as added', async () => {
            const { c, dialog } = page();
            fail('An earlier request from this form was already saved in SAP', 'REQUEST_ALREADY_SAVED');
            await send(c);
            expect(dialog.close).toHaveBeenCalledTimes(1);
            expect(c._loadDetail).toHaveBeenCalledTimes(1);
            expect(toast.show).not.toHaveBeenCalled();
        });
    });

    test.each(['onSubmitAddOperation', 'onSubmitAddComponent', 'onSubmitCostCenter'])('%s: a refusal by SAP leaves submit on, so the user can correct it', async (submit) => {
        const { c, data } = open();
        client.post.mockRejectedValue(new Error('Work center does not exist'));
        c[submit]();
        await settle();
        expect(data['/submitBlocked']).toBeUndefined();
        expect(toast.show).toHaveBeenCalledWith('Work center does not exist');
        expect(c._loadDetail).not.toHaveBeenCalled();
    });

    test.each([
        ['onSubmitAddOperation', '/opForm', 'controlKey'],
        ['onSubmitAddComponent', '/compForm', 'operation'],
        ['onSubmitAddComponent', '/compForm', 'unit'],
        ['onSubmitAddComponent', '/compForm', 'itemCategory']
    ])('%s refuses an empty %s/%s instead of filling it in', (submit, form, field) => {
        const { c, data } = open();
        data[form][field] = '';
        c[submit]();
        expect(client.post).not.toHaveBeenCalled();
        expect(toast.show).toHaveBeenCalledWith(expect.stringContaining('required'));
    });

    test('the dialogs open without a guessed work center, operation or unit', async () => {
        const { c, data } = open();
        data['/order'] = { maintenancePlant: '2100', operations: [] };
        const dialog = Promise.resolve({ open: jest.fn() });
        Object.assign(c, { _oAddOpDlg: dialog, _oAddCompDlg: dialog, _nextOperationNumber: () => '0010' });
        c.onOpenAddOperation();
        c.onOpenAddComponent();
        await settle();
        expect(data['/opForm']).toMatchObject({ workCenter: '', plant: '2100' });
        expect(data['/compForm']).toMatchObject({ operation: '', unit: '', plant: '2100' });
    });

    test.each([['10050929', true], ['', false]])('TECO names the linked notification "%s" before the user confirms: %s', (notification, named) => {
        const { c, data } = open();
        data['/order/maintenanceNotification'] = notification;
        c._runLifecycleAction = jest.fn();
        c.onTecoOrder();
        const [action, confirmText] = c._runLifecycleAction.mock.calls[0];
        expect(action).toBe('tecoOrder');
        expect(confirmText.includes('Notification 10050929 will be completed')).toBe(named);
    });

    test('a drawing that could not be attached to the order gives a warning, not plain success', async () => {
        const { c, data } = open();
        Object.assign(c, { _loadDrawings: jest.fn() });
        data['/drawingForm'] = { maintenanceOrder: '4000001', tagNumber: 'T', documentNumber: 'D', revision: 'A', supplier: 'S', fileName: 'a.pdf', contentBase64: 'QQ==' };
        client.post.mockResolvedValue({ documentNumber: 'DOC-9', orderAttached: false });
        c.onConfirmUploadDrawing();
        await settle();
        expect(box.warning).toHaveBeenCalledWith(expect.stringContaining('DOC-9'));
        expect(toast.show).not.toHaveBeenCalled();
        client.post.mockResolvedValue({ documentNumber: 'DOC-9', orderAttached: true });
        c.onConfirmUploadDrawing();
        await settle();
        expect(toast.show).toHaveBeenCalledWith('Drawing uploaded successfully.');
        expect(box.warning).toHaveBeenCalledTimes(1);
    });

    test('upload: one key per opened dialog, sent again after a refusal; an unconfirmed answer turns the button off', async () => {
        const { c, data } = open();
        Object.assign(c, { _loadDrawings: jest.fn(), _oUploadDrawingDialog: { open: jest.fn(), close: jest.fn() } });
        const upload = async (error) => {
            data['/drawingForm'].contentBase64 = 'QQ==';
            client.post.mockRejectedValue(new Error(error));
            c.onConfirmUploadDrawing();
            await settle();
        };
        data['/order'] = { maintenanceOrder: '4000001', functionalLocation: 'FL1', createdByUser: 'X' };
        c.onOpenUploadDrawing();
        await upload('Storage category not allowed');
        expect(box.error).toHaveBeenLastCalledWith('Storage category not allowed');
        await upload(NOT_CONFIRMED);
        expect(data['/submitBlocked']).toBe(true);
        await upload('never sent');
        expect(client.post).toHaveBeenCalledTimes(2);
        c.onOpenUploadDrawing();
        await upload('x');
        const [first, second, reopened] = client.post.mock.calls.map((call) => call[2]['Idempotency-Key']);
        expect(first).toMatch(/^pm-drw-/);
        expect(second).toBe(first);
        expect(reopened).not.toBe(first);
        expect(client.post.mock.calls[0][1].input).not.toHaveProperty('idempotencyKey');
    });
});

describe('CreateMaintenanceOrder', () => {
    function openCreate(post, notification = '') {
        let Controller;
        const client = { get: jest.fn().mockResolvedValue({}), post };
        const Base = { extend: (_name, proto) => function C() { Object.assign(this, proto); } };
        global.sap = { ui: { define: (_deps, factory) => { Controller = factory(Base, class {}, { show: jest.fn() }, {}, client, {}); } } };
        jest.isolateModules(() => require('../../../app/fiori-app/webapp/modules/pm/maintenance-order/controller/CreateMaintenanceOrder.controller.js'));
        delete global.sap;
        const data = { '/form': { maintenanceOrderType: 'ZBDN', maintenanceOrderDesc: 'x', maintenancePlanningPlant: '1120', mainWorkCenter: 'MECH', maintPriority: '2', maintenanceNotification: notification } };
        const model = { getProperty: (p) => data[p], setProperty: (p, v) => { data[p] = v; } };
        const c = new Controller();
        Object.assign(c, {
            getView: () => ({ getModel: () => model }), getOwnerComponent: () => null, getText: (_k, args, f) => f.replace(/\{(\d)\}/g, (_m, i) => args[i]),
            blockSubmitIfNotConfirmed: realBlockSubmit(), _canCreateOrder: () => true, _loadValueHelps: jest.fn()
        });
        return { c, data };
    }
    const submit = async (c) => { c.onSubmit(); await new Promise((resolve) => setImmediate(resolve)); };

    test.each([
        ['10050929', '10050929', false],
        ['000010050929', '10050929', false],
        ['', '', false],
        ['10050929', '', true]
    ])('notification "%s" sent, "%s" read back from SAP: missing link reported = %s', async (sent, linked, reported) => {
        const { c, data } = openCreate(jest.fn().mockResolvedValue({ maintenanceOrder: '4000001', maintenanceNotification: linked }), sent);
        await submit(c);
        expect(data['/successText']).toContain('4000001');
        expect(data['/submitBlocked']).toBe(true);
        expect(/Do not create the order again/.test(data['/errorText'])).toBe(reported);
    });

    test('a created order cannot be sent twice; Reset or coming back starts a new, empty one', async () => {
        const post = jest.fn().mockResolvedValue({ maintenanceOrder: '4000001' });
        const { c, data } = openCreate(post);
        c.onSubmit();
        await submit(c);
        await submit(c);
        expect(post).toHaveBeenCalledTimes(1);
        expect(data['/successText']).toContain('Press Reset');
        c._onRouteMatched();
        expect(data['/submitBlocked']).toBe(false);
        expect(data['/form'].maintenanceOrderDesc).toBe('');
    });

    test('a create SAP refused can be corrected and sent again', async () => {
        const post = jest.fn().mockRejectedValue(new Error('Work center WC01 does not exist'));
        const { c } = openCreate(post);
        await submit(c);
        await submit(c);
        expect(post).toHaveBeenCalledTimes(2);
    });

    test('an unconfirmed create turns submit off, and coming back to the page starts with an empty form', async () => {
        const { c, data } = openCreate(jest.fn().mockRejectedValue(new Error(NOT_CONFIRMED)));
        await submit(c);
        expect(data['/submitBlocked']).toBe(true);
        expect(data['/errorText']).toContain(NOT_CONFIRMED);
        c._onRouteMatched();
        expect(data['/submitBlocked']).toBe(false);
        expect(data['/form'].maintenanceOrderDesc).toBe('');
    });
});
