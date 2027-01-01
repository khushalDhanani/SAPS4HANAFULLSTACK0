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
        let external;
        global.sap = { ui: { define: (_deps, factory) => { external = factory(toast, {}, client); } } };
        require('../../../app/fiori-app/webapp/modules/pm/maintenance-order/controller/ExternalOperation.js');
        global.sap.ui.define = (_deps, factory) => { Controller = factory(Base, class {}, toast, box, {}, {}, client, undefined, external); };
        require('../../../app/fiori-app/webapp/modules/pm/maintenance-order/controller/MaintenanceOrderDetail.controller.js');
    });
    afterAll(() => { delete global.sap; });

    function open() {
        jest.clearAllMocks();
        client.get.mockResolvedValue({ operation: '0020', controlKey: 'PM01', plant: '1120', workCenter: 'MECH' });
        const data = {
            '/ccForm/costCenter': '101120',
            '/opForm': { operation: '0020', controlKey: 'PM01', workCenter: 'MECH', plant: '1120', description: 'x' },
            '/compForm': { operation: '0010', product: 'A', requiredQuantity: '1', unit: 'KG', plant: '1120', itemCategory: 'L' }
        };
        const model = { getProperty: (p) => data[p], setProperty: (p, v) => { data[p] = v; } };
        const c = new Controller();
        Object.assign(c, { _orderId: '4000001', _suggestTimers: {}, _suggestSeq: {}, getView: () => ({ getModel: () => model }), getText: (_k, _a, f) => f, blockSubmitIfNotConfirmed: realBlockSubmit(), newIdempotencyKey: realNewIdempotencyKey(), _loadDetail: jest.fn().mockResolvedValue(true) });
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
        client.get.mockResolvedValue({ operation: '0010', controlKey: 'PM01', plant: '2100', workCenter: '' });
        const dialog = Promise.resolve({ open: jest.fn() });
        Object.assign(c, { _oAddOpDlg: dialog, _oAddCompDlg: dialog });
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

    test.each([
        ['CRTD', 'Warning', 'Created', 'Release the order first'],
        ['REL LKD', 'Error', 'Locked', 'Locked'],
        ['', 'None', 'No Status', 'The order status could not be read']
    ])('reason beside "Add Component" for status "%s"', (codes, state, label, reason) => {
        expect(open().c.formatAddComponentReason(codes, state, label)).toBe(reason);
    });

    test('upload: the supplier starts empty, the order creator is not taken for it', () => {
        const { c, data } = open();
        Object.assign(c, { _oUploadDrawingDialog: { open: jest.fn() } });
        data['/order'] = { maintenanceOrder: '4000001', createdByUser: 'E2EUSER' };
        c.onOpenUploadDrawing();
        expect(data['/drawingForm']).toMatchObject({ maintenanceOrder: '4000001', supplier: '', linkEquipment: false });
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
        expect(toast.show).toHaveBeenCalledWith('Document uploaded successfully.');
        expect(box.warning).toHaveBeenCalledTimes(1);
    });

    test('upload: one key per opened dialog, sent again after a refusal; an unconfirmed answer turns the button off', async () => {
        const { c, data } = open();
        Object.assign(c, { _loadDrawings: jest.fn(), _oUploadDrawingDialog: { open: jest.fn(), close: jest.fn() } });
        const upload = async (error) => {
            Object.assign(data['/drawingForm'], { supplier: 'S', contentBase64: 'QQ==' });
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

    test('upload: the supplier is searched and picked; number and name are sent, a typed text goes as it is', async () => {
        const { c, data } = open();
        Object.assign(c, { _loadDrawings: jest.fn(), _oUploadDrawingDialog: { open: jest.fn(), close: jest.fn() }, _openSelectDialog: jest.fn() });
        data['/order'] = { maintenanceOrder: '4000001', functionalLocation: 'FL1' };
        const supplier = { code: '10300001', name: 'Acme Pumps, Surat' };
        client.get.mockResolvedValue({ value: [supplier] });
        client.post.mockResolvedValue({ orderAttached: true });
        c.onOpenUploadDrawing();
        c.onValueHelpDocumentSupplier();
        await settle();
        const [title, list, pick, search] = c._openSelectDialog.mock.calls[0];
        expect([title, list]).toEqual(['Select Supplier', [supplier]]);
        await search("O'Neil");
        expect(decodeURIComponent(client.get.mock.calls[1][0])).toContain("/searchPurchasing(field='supplier',query='O''Neil')");
        pick(supplier);
        expect([data['/drawingForm/supplier'], data['/drawingSupplierName']]).toEqual(['10300001', 'Acme Pumps, Surat']);

        const send = () => { data['/drawingForm'] = { tagNumber: 'T', revision: 'A', contentBase64: 'QQ==', supplier: data['/drawingForm/supplier'] }; c.onConfirmUploadDrawing(); };
        send();
        await settle();
        c.onLiveChangeDocumentSupplier(); // another text is typed: the name of the picked number must not stay
        data['/drawingForm/supplier'] = 'Local workshop';
        send();
        await settle();
        expect(client.post.mock.calls.map(([, body]) => body.input.supplier)).toEqual(['10300001 Acme Pumps, Surat', 'Local workshop']);
    });

    test('upload: a supplier list SAP refuses is explained, not shown as empty', async () => {
        const { c } = open();
        c._openSelectDialog = jest.fn();
        client.get.mockRejectedValue(new Error('no authorization'));
        c.onValueHelpDocumentSupplier();
        await settle();
        expect(toast.show).toHaveBeenCalledWith('no authorization');
        expect(c._openSelectDialog).not.toHaveBeenCalled();
    });

    describe('search for a material of a component', () => {
        beforeEach(() => jest.useFakeTimers({ doNotFake: ['setImmediate'] }));
        afterEach(() => jest.useRealTimers());
        const dialog = (plant = '1110') => {
            const { c, data } = open();
            client.get.mockResolvedValue({ operation: '', plant, requiredQuantity: 1, itemCategory: 'L' });
            Object.assign(c, { _oAddCompDlg: Promise.resolve({ open: jest.fn(), close: jest.fn() }), _oMaterialVhDialog: { open: jest.fn(), setBusy: jest.fn() } });
            data['/order'] = { operations: [], maintenancePlant: plant };
            c._openAddComponent();
            client.get.mockClear();
            data['/compForm/plant'] = plant;
            const type = async (suggestValue) => {
                c.onSuggestMaterial({ getParameter: () => suggestValue });
                jest.advanceTimersByTime(200);
                await settle();
            };
            const source = (key) => c.onMaterialScopeChange({ getParameter: () => ({ getKey: () => key }) });
            return { c, data, type, source };
        };

        test('starts with "Plant Materials" and searches from 3 characters, "Order & BOM" from 1', async () => {
            const { data, type, source } = dialog();
            client.get.mockResolvedValue({ value: [{ code: 'M1' }] });
            expect(data['/materialVhScope']).toBe('PLANT');
            await type('BE');
            expect(client.get).not.toHaveBeenCalled();
            await type('BEA');
            expect(client.get).toHaveBeenCalledWith(expect.stringMatching(/scope=.*PLANT/));
            expect(data['/materialSuggestions']).toEqual([{ code: 'M1' }]);
            source('ORDER');
            expect(data['/materialSuggestions']).toEqual([]);
            await type('B');
            expect(client.get).toHaveBeenLastCalledWith(expect.stringMatching(/scope=.*ORDER/));
        });

        test('without a plant it asks for one and sends nothing, while typing and in the window', async () => {
            const { c, data, type } = dialog('');
            await type('BEA');
            expect(data['/materialError']).toBe('Select a plant first');
            data['/materialError'] = '';
            c.onValueHelpMaterial();
            expect(data['/materialError']).toBe('Select a plant first');
            expect(c._oMaterialVhDialog.open).not.toHaveBeenCalled();
            expect(client.get).not.toHaveBeenCalled();
            c.onSelectCompPlant({ getParameter: () => ({ getKey: () => '1110' }) });
            expect(data['/materialError']).toBe('');
        });

        test('a failed search says why; a good one, a chosen material and a new dialog clear it', async () => {
            const { c, data, type } = dialog();
            const fail = async () => {
                client.get.mockRejectedValueOnce(new Error('MARA not authorized'));
                data['/materialSuggestions'] = [{ code: 'OLD' }];
                await type('BEA');
                expect(data['/materialError']).toBe('MARA not authorized');
                expect(data['/materialSuggestions']).toEqual([]);
            };
            client.get.mockResolvedValue({ value: [] });
            await fail();
            await type('BEAR');
            expect(data['/materialError']).toBe('');
            await fail();
            c.onSelectMaterial({ getParameter: () => ({ getKey: () => 'M1' }) });
            expect(data['/materialError']).toBe('');
            await fail();
            c.onMaterialVhConfirm({ getParameter: () => ({ getBindingContext: () => ({ getObject: () => ({ code: 'M1' }) }) }) });
            expect(data['/materialError']).toBe('');
            await fail();
            c._openAddComponent();
            expect(data['/materialError']).toBe('');
        });

        test('the window shows the reason of a failed search until the next good one', async () => {
            const { c, data } = dialog();
            client.get.mockRejectedValueOnce(new Error('MARA not authorized'));
            c.onValueHelpMaterial();
            await settle();
            expect(data['/materialVhError']).toBe('MARA not authorized');
            client.get.mockResolvedValueOnce({ value: [{ code: 'M1' }] });
            c._loadMaterialVh('x', c._oMaterialVhDialog);
            await settle();
            expect(data['/materialVhError']).toBe('');
            expect(data['/materialVhItems']).toEqual([{ code: 'M1' }]);
            data['/materialVhError'] = 'MARA not authorized';
            c.onValueHelpMaterial();
            expect(data['/materialVhError']).toBe('');
            await settle();
        });

        test.each([
            ['another source', ({ source }) => source('ORDER')],
            ['a too short text', ({ type }) => type('B')],
            ['a new dialog', ({ c }) => c._openAddComponent()],
            ['a chosen material', ({ c }) => c.onSelectMaterial({ getParameter: () => ({ getKey: () => 'M1' }) })],
            ['a chosen plant', ({ c }) => c.onSelectCompPlant({ getParameter: () => ({ getKey: () => '1120' }) })],
            ['a plant from the value help', async ({ c }) => {
                c._openSelectDialog = (_title, _items, confirm) => confirm({ code: '1120' });
                c.onValueHelpCompPlant();
                await settle();
            }],
            ['a typed plant', ({ c }) => c.onChangeCompPlant()],
            ['emptying the field', ({ c }) => c.onLiveChangeMaterial({ getParameter: () => '' })],
            ['opening the search window', ({ c }) => c.onValueHelpMaterial()]
        ])('a late answer or failure is dropped after %s', async (_name, change) => {
            for (const end of ['resolve', 'reject']) {
                const d = dialog();
                const late = {};
                client.get.mockResolvedValue({ value: [] });
                client.get.mockReturnValueOnce(new Promise((resolve, reject) => Object.assign(late, { resolve, reject })));
                await d.type('BEA');
                await change(d);
                late[end](end === 'resolve' ? { value: [{ code: 'OLD' }] } : new Error('late'));
                await settle();
                expect(d.data['/materialSuggestions']).toEqual([]);
                expect(d.data['/materialError']).toBe('');
            }
        });

        test('typing on does not drop the search', async () => {
            const { c, data, type } = dialog();
            client.get.mockResolvedValue({ value: [{ code: 'M1' }] });
            await type('BEA');
            c.onLiveChangeMaterial({ getParameter: () => 'BEA' });
            expect(data['/materialSuggestions']).toEqual([{ code: 'M1' }]);
        });

        test('clearing or changing material clears stale unit, storage location, name, and invalidates late defaults', async () => {
            const { c, data } = dialog();
            let resolveLate;
            client.get.mockReturnValueOnce(new Promise((resolve) => { resolveLate = resolve; }));
            data['/compForm/product'] = 'MAT-A';
            data['/compForm/unit'] = 'NOS';
            data['/compForm/storageLocation'] = 'PT01';
            data['/compNames/storageLocation'] = 'Plant Store';
            data['/selectedMaterialName'] = 'MAT-A — Old';

            c._loadMaterialDefaults('MAT-A');
            c.onLiveChangeMaterial({ getParameter: () => '' });
            resolveLate({ product: 'MAT-A', unit: 'KG', storageLocation: 'HS01', storageLocationName: 'Old Store', description: 'Old' });
            await settle();

            expect(data['/compForm/unit']).toBe('');
            expect(data['/compForm/storageLocation']).toBe('');
            expect(data['/compNames/storageLocation']).toBe('');
            expect(data['/selectedMaterialName']).toBe('');

            client.get.mockResolvedValueOnce({ product: 'MAT-B', unit: 'EA', storageLocation: 'PT02', storageLocationName: 'Store 2', description: 'New Part' });
            data['/compForm/product'] = 'MAT-B';
            c.onChangeMaterial({ getParameter: () => 'MAT-B' });
            await settle();
            expect(data['/compForm/unit']).toBe('EA');
            expect(data['/compForm/storageLocation']).toBe('PT02');
            expect(data['/compNames/storageLocation']).toBe('Store 2');
            expect(data['/selectedMaterialName']).toBe('MAT-B — New Part');
        });
    });
});
