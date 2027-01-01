'use strict';

const { MaintenanceOrderAdapter } = require('../../../srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter');
const { realWriteKeys, realNewIdempotencyKey } = require('../helpers/realBlockSubmit');

const row = (more = {}) => ({
    RSPOS: '0001', MATNR: '000000008300000264', WERKS: '1520', LGORT: 'FB01', BDMNG: '5.000', ENMNG: '2.000', MEINS: 'NOS', POSTP: 'L', SHKZG: 'H', KZEAR: '', XLOEK: '', ...more
});
const INPUT = { sendingPlant: '1120', sendingStorageLocation: 'hs01', storageLocation: 'fb01', items: ['0001'] };
const ORDER = { maintenanceOrder: '4000001', components: [{ product: '8300000264', description: 'Bearing' }] };

describe('MaintenanceOrderAdapter: gate pass request (301 reservation to plant 1520)', () => {
    function setup({ rows = [row()], open = [], create = { RESERVATION: '0000536300', RETURN: [] }, commit = { RETURN: [] } } = {}) {
        const call = jest.fn(async (fm) => {
            const answer = fm === 'BAPI_RESERVATION_CREATE1' ? create : fm === 'BAPI_TRANSACTION_COMMIT' ? commit : {};
            if (answer instanceof Error) throw answer;
            return answer;
        });
        const answers = [...(Array.isArray(open[0]) ? open : [open])];
        const rfc = {
            session: jest.fn((fn) => fn(call)),
            readTable: jest.fn(async (_t, _f, where) => (where[0].startsWith('AUFNR') ? rows : (answers.length > 1 ? answers.shift() : answers[0])))
        };
        return { call, rfc, adapter: new MaintenanceOrderAdapter({ client: {}, rfc }) };
    }
    const reasons = async (rows) => (await setup({ rows }).adapter.readGatePass(ORDER)).items.map((i) => i.reason);

    test('lists the open quantity of each component in the unit of SAP, and asks for an open request of this order', async () => {
        const { adapter, rfc } = setup();
        await expect(adapter.readGatePass(ORDER)).resolves.toEqual({
            reservation: '', receivingPlant: '1520', sendingPlant: '1120', sendingStorageLocation: 'HS01', storageLocation: 'FB01',
            items: [{ item: '0001', material: '8300000264', description: 'Bearing', quantity: 3, unit: 'NOS', plant: '1520', storageLocation: 'FB01', reason: '' }]
        });
        expect(rfc.readTable.mock.calls.map(([table, , where]) => [table, where])).toEqual([
            ['RESB', ["AUFNR = '000004000001'"]],
            ['RESB', ["BWART = '301' AND UMWRK = '1520'", "AND SGTXT = 'PM order 4000001'", "AND XLOEK = ' ' AND KZEAR = ' '"]]
        ]);
    });

    test('keeps what cannot be moved in the list, with the reason; deleted components are left out', async () => {
        await expect(reasons([
            row({ XLOEK: 'X' }), row({ WERKS: '1120' }), row({ MATNR: '' }), row({ POSTP: 'N' }), row({ SHKZG: 'S' }), row({ KZEAR: 'X' }), row({ ENMNG: '5.000' }), row()
        ])).resolves.toEqual(['PLANT', 'CATEGORY', 'CATEGORY', 'CATEGORY', 'DONE', 'DONE', '']);
    });

    test('names an open request, and does not guess an unreadable quantity', async () => {
        await expect(setup({ open: [{ RSNUM: '0000536299' }] }).adapter.readGatePass(ORDER)).resolves.toMatchObject({ reservation: '536299' });
        await expect(setup({ rows: [row({ BDMNG: '*' })] }).adapter.readGatePass(ORDER)).rejects.toMatchObject({ status: 502 });
        await expect(setup().adapter.readGatePass({ maintenanceOrder: "1' OR" })).rejects.toMatchObject({ status: 400 });
    });

    const send = async (options, input = {}) => {
        const s = setup(options);
        const request = await s.adapter.readGatePass(ORDER);
        return { ...s, result: s.adapter.createGatePass(ORDER.maintenanceOrder, request, { ...INPUT, ...input }) };
    };

    test('creates one reservation from the sending plant with the chosen components, commits and reads it back', async () => {
        const long = 'M'.repeat(25);
        const { call, result } = await send({
            rows: [row(), row({ RSPOS: '0002' }), row({ RSPOS: '0003', MATNR: long, BDMNG: '0.300', ENMNG: '0.100', MEINS: 'M' })],
            open: [[], [{ RSNUM: '0000536300' }]]
        }, { items: ['0001', '0003'] });
        await expect(result).resolves.toEqual({ reservation: '536300' });
        expect(call.mock.calls.map(([fm]) => fm)).toEqual(['BAPI_RESERVATION_CREATE1', 'BAPI_TRANSACTION_COMMIT']);
        const { RESERVATIONHEADER: header, RESERVATIONITEMS: items, PROFITABILITYSEGMENT: segment } = call.mock.calls[0][1];
        const date = header.RES_DATE;
        expect(date).toMatch(/^20\d{6}$/);
        expect(header).toEqual({ RES_DATE: date, MOVE_TYPE: '301', MOVE_PLANT: '1520', MOVE_STLOC: 'FB01' });
        const common = { REQ_DATE: date, ITEM_TEXT: 'PM order 4000001', MOVEMENT: 'X' };
        expect(items).toEqual([
            { MATERIAL: '000000008300000264', PLANT: '1120', STGE_LOC: 'HS01', ENTRY_QNT: 3, ENTRY_UOM: 'NOS', ...common },
            { MATERIAL_LONG: long, PLANT: '1120', STGE_LOC: 'HS01', ENTRY_QNT: 0.2, ENTRY_UOM: 'M', ...common }
        ]);
        expect(segment).toEqual([]);
        expect(call.mock.calls[1][1]).toEqual({ WAIT: 'X' });
    });

    test('the sending storage location is optional', async () => {
        const { call, result } = await send({ open: [[], [{ RSNUM: '0000536300' }]] }, { sendingStorageLocation: '' });
        await result;
        expect(call.mock.calls[0][1].RESERVATIONITEMS[0]).not.toHaveProperty('STGE_LOC');
    });

    test('sorts RESB items numerically ascending and normalizes duplicate/padded item numbers', async () => {
        const sorted = await setup({
            rows: [row({ RSPOS: '0003' }), row({ RSPOS: '0001' }), row({ RSPOS: '0002' })]
        }).adapter.readGatePass(ORDER);
        expect(sorted.items.map((i) => i.item)).toEqual(['0001', '0002', '0003']);

        const dedup = await send({
            rows: [row()],
            open: [[], [{ RSNUM: '0000536300' }]]
        }, { items: [' 0001 ', '0001', ''] });
        await expect(dedup.result).resolves.toEqual({ reservation: '536300' });
    });

    test.each([
        ['an open request', { open: [{ RSNUM: '0000536299' }] }, {}, 409, /536299/],
        ['no chosen component', {}, { items: [] }, 400, /at least one component/],
        ['no list of components', {}, { items: undefined }, 400, /at least one component/],
        ['a component that has nothing open any more', { rows: [row({ KZEAR: 'X' })] }, {}, 409, /have changed/],
        ['an unknown component', {}, { items: ['0001', '0009'] }, 409, /have changed/],
        ['no receiving storage location', {}, { storageLocation: ' ' }, 400, /receiving storage location/],
        ['an unreadable receiving storage location', {}, { storageLocation: "F'1" }, 400, /receiving storage location/],
        ['an unreadable sending storage location', {}, { sendingStorageLocation: "F'1" }, 400, /sending storage location/],
        ['no sending plant', {}, { sendingPlant: undefined }, 400, /sending plant/],
        ['the receiving plant as sending plant', {}, { sendingPlant: '1520' }, 400, /sending plant other than 1520/]
    ])('refuses %s without a call to SAP', async (_name, options, input, status, text) => {
        const { rfc, result } = await send(options, input);
        await expect(result).rejects.toMatchObject({ status, message: expect.stringMatching(text) });
        expect(rfc.session).not.toHaveBeenCalled();
    });

    test.each([
        ['an error of SAP', { RESERVATION: '', RETURN: [{ TYPE: 'E', MESSAGE: 'Plant not allowed' }] }, { status: 400, message: 'Plant not allowed' }],
        ['no number', { RESERVATION: '0000000000', RETURN: [] }, { status: 502 }]
    ])('%s: rolled back, nothing committed', async (_name, create, error) => {
        const { call, result } = await send({ create });
        await expect(result).rejects.toMatchObject(error);
        await expect(result).rejects.not.toHaveProperty('documentNumber');
        expect(call.mock.calls.map(([fm]) => fm)).toEqual(['BAPI_RESERVATION_CREATE1', 'BAPI_TRANSACTION_ROLLBACK']);
    });

    test('when SAP returns no reservation number, checks RESB before reporting nothing was saved', async () => {
        const { result } = await send({
            create: { RESERVATION: '', RETURN: [] },
            open: [[], [{ RSNUM: '0000536399' }]]
        });
        await expect(result).rejects.toMatchObject({
            code: 'SAP_READBACK_UNCONFIRMED',
            status: 502,
            documentNumber: '536399',
            message: expect.stringContaining('536399')
        });
    });

    test.each([
        ['the commit gets no answer', { commit: new Error('timeout') }, 'SAP_WRITE_NOT_CONFIRMED', 504],
        ['the commit reports an error', { commit: { RETURN: { TYPE: 'E', MESSAGE: 'x' } } }, 'SAP_WRITE_NOT_CONFIRMED', 504],
        ['it is not found on read-back', { open: [[], []] }, 'SAP_READBACK_UNCONFIRMED', 502]
    ])('not confirmed when %s, and names the reservation', async (_name, options, code, status) => {
        const { result } = await send(options);
        await expect(result).rejects.toMatchObject({ code, status, documentNumber: '536300', message: expect.stringContaining('536300') });
    });
});

describe('Gate pass dialog', () => {
    const MODULE = '../../../app/fiori-app/webapp/modules/pm/maintenance-order/controller/GatePass.js';
    const box = { success: jest.fn(), error: jest.fn() };
    const client = { get: jest.fn(), post: jest.fn() };
    const valueHelp = { openTableSelectDialog: jest.fn() };
    const Fragment = { load: jest.fn(async () => ({ open: jest.fn(), close: jest.fn() })) };
    let mixin;
    beforeAll(() => {
        global.sap = { ui: { define: (_deps, factory) => { mixin = factory(box, valueHelp, Fragment, client); } } };
        require(MODULE);
        delete global.sap;
    });
    const settle = () => new Promise((resolve) => setImmediate(resolve));
    const REQUEST = { reservation: '', receivingPlant: '1520', sendingPlant: '1120', sendingStorageLocation: 'HS01', storageLocation: 'FB01', items: [{ item: '0001', reason: '' }, { item: '0002', reason: 'PLANT' }, { item: '0003', reason: '' }] };
    const field = (name, parameter = {}) => ({ getSource: () => ({ data: () => name }), getParameter: (p) => parameter[p] });

    async function open(answer = REQUEST) {
        jest.clearAllMocks();
        client.get.mockImplementation(async (url) => {
            if (url.includes('searchPlants')) return { value: [{ code: '1120', name: 'Main plant' }, { code: '1520', name: 'Fabrication plant' }] };
            if (url.includes("plant='1520'")) return [{ code: 'FB01', name: 'Fabrication' }];
            if (url.includes('searchStorageLocations')) return { value: [{ code: 'HS01', name: 'Main store' }] };
            if (answer instanceof Error) throw answer;
            return answer;
        });
        const data = {};
        const model = {
            setProperty: (p, v) => { const keys = p.split('/').slice(1); const last = keys.pop(); keys.reduce((o, k) => o[k], data)[last] = v; },
            getProperty: (p) => p.split('/').slice(1).reduce((o, k) => o?.[k], data)
        };
        const { WriteKeys, openUnlocked, closingChangeError } = realWriteKeys({});
        const c = Object.assign({
            _orderId: '4000001', getView: () => ({ getModel: () => model, getId: () => 'v', addDependent: jest.fn() }), getText: (_k, a, f) => (a || []).reduce((t, v, i) => t.replace(`{${i}}`, v), f),
            openUnlocked, closingChangeError, newIdempotencyKey: realNewIdempotencyKey(), _loadDetail: jest.fn(), _debouncedSuggest: jest.fn()
        }, mixin);
        c._oWriteKeys = new WriteKeys(c.newIdempotencyKey.bind(c, 'pm-add-'));
        await c.onOpenGatePass();
        await settle();
        return { c, gatePass: () => data.gatePass };
    }

    test('selects what can be sent and shows the proposed plant and locations with their names', async () => {
        const { gatePass } = await open();
        expect(client.get).toHaveBeenCalledWith("/odata/v4/maintenance-order/getGatePass(maintenanceOrder='4000001')");
        expect(gatePass()).toMatchObject({ busy: false, error: '', count: 2, reservation: '', sendingPlant: '1120', sendingStorageLocation: 'HS01', storageLocation: 'FB01',
            names: { sendingPlant: 'Main plant', sendingStorageLocation: 'Main store', storageLocation: 'Fabrication' } });
        expect(gatePass().items.map((i) => i.selected)).toEqual([true, false, true]);
    });

    test('a failed read shows the reason and offers nothing to send', async () => {
        const { c, gatePass } = await open(new Error('SAP down'));
        expect(gatePass()).toMatchObject({ busy: false, error: 'SAP down', count: 0 });
        c.onSubmitGatePass();
        expect(client.post).not.toHaveBeenCalled();
    });

    test('an answer for the previous order is not shown', async () => {
        const { c, gatePass } = await open();
        let answer;
        client.get.mockImplementation(() => new Promise((resolve) => { answer = resolve; }));
        await c.onOpenGatePass();
        await settle();
        c._orderId = '4000002';
        answer(REQUEST);
        await settle();
        expect(gatePass()).toMatchObject({ count: 0, items: [] });
    });

    test('sends the chosen components once, and shows the reservation number', async () => {
        const { c, gatePass } = await open();
        client.post.mockResolvedValue({ reservation: '536300' });
        gatePass().items[2].selected = false;
        c.onSelectGatePassItem();
        expect(gatePass().count).toBe(1);
        c.onSubmitGatePass();
        c.onSubmitGatePass();
        await settle();
        expect(client.post.mock.calls.map(([url, body, headers]) => [url, body, !!headers['Idempotency-Key']])).toEqual([
            ['/odata/v4/maintenance-order/requestGatePass', { input: { maintenanceOrder: '4000001', sendingPlant: '1120', sendingStorageLocation: 'HS01', storageLocation: 'FB01', items: ['0001'] } }, true]
        ]);
        expect(box.success).toHaveBeenCalledWith(expect.stringContaining('536300'));
        expect((await c._oGatePassDlg).close).toHaveBeenCalled();
    });

    test('a refusal stays in the dialog; an unconfirmed one closes it and reads the order again', async () => {
        const { c, gatePass } = await open();
        client.post.mockRejectedValue(Object.assign(new Error('Plant not allowed'), { status: 400 }));
        c.onSubmitGatePass();
        await settle();
        expect(gatePass()).toMatchObject({ busy: false, error: 'Plant not allowed' });
        client.post.mockRejectedValue(Object.assign(new Error('NOT confirmed'), { status: 504, code: 'SAP_WRITE_NOT_CONFIRMED' }));
        c.onSubmitGatePass();
        await settle();
        expect(box.error).toHaveBeenCalledWith(expect.stringContaining('NOT confirmed'));
        expect(c._loadDetail).toHaveBeenCalled();
    });

    test('an open request, no chosen component or an empty field sends nothing', async () => {
        const first = await open({ ...REQUEST, reservation: '536299' });
        expect(first.c.formatGatePassOpenRequest('536299')).toContain('536299');
        expect(first.c.formatGatePassOpenRequest('')).toBe('');
        first.c.onSubmitGatePass();
        for (const change of [{ storageLocation: ' ' }, { sendingPlant: '' }]) {
            const next = await open();
            Object.assign(next.gatePass(), change);
            next.c.onSubmitGatePass();
            expect(client.post).not.toHaveBeenCalled();
            expect(next.gatePass().error).toMatch(/are required/);
        }
        const none = await open();
        none.gatePass().items.forEach((i) => { i.selected = false; });
        none.c.onSelectGatePassItem();
        none.c.onSubmitGatePass();
        expect(client.post).not.toHaveBeenCalled();
    });

    test('codes come from their own plant, and another sending plant empties its storage location', async () => {
        const { c, gatePass } = await open();
        c.onSuggestGatePassCode(field('storageLocation', { suggestValue: 'mt' }));
        c.onSuggestGatePassCode(field('sendingStorageLocation', { suggestValue: 'hs' }));
        for (const [, search] of c._debouncedSuggest.mock.calls) await search();
        expect(client.get.mock.calls.slice(-2).map(([url]) => url)).toEqual([
            "/odata/v4/maintenance-order/searchStorageLocations(query='mt',plant='1520')",
            "/odata/v4/maintenance-order/searchStorageLocations(query='hs',plant='1120')"
        ]);
        c.onSelectGatePassCode(field('sendingPlant', { selectedItem: { getKey: () => '1130', getAdditionalText: () => 'Second plant' } }));
        c.onSelectGatePassCode(field('sendingPlant'));
        expect(gatePass()).toMatchObject({ sendingPlant: '1130', sendingStorageLocation: '', names: { sendingPlant: 'Second plant', sendingStorageLocation: '', storageLocation: 'Fabrication' } });
        c.onLiveChangeGatePassCode(field('storageLocation'));
        expect(gatePass()).toMatchObject({ storageLocation: 'FB01', names: { storageLocation: '', sendingPlant: 'Second plant' } });
    });

    test('the value help never offers 1520 as sending plant; its error is shown in the dialog', async () => {
        const { c, gatePass } = await open();
        c.onValueHelpGatePassCode(field('sendingPlant'));
        await settle();
        const [, title, list, choose] = valueHelp.openTableSelectDialog.mock.calls[0];
        expect([title, list.map((o) => o.code)]).toEqual(['Select Sending Plant', ['1120']]);
        choose({ code: '1130', name: 'Second plant' });
        expect(gatePass()).toMatchObject({ sendingPlant: '1130', names: { sendingPlant: 'Second plant' } });
        c.onValueHelpGatePassCode(field('storageLocation'));
        await settle();
        expect(valueHelp.openTableSelectDialog.mock.calls[1][1]).toBe('Select Storage Location');
        client.get.mockRejectedValue(new Error('no access'));
        c.onValueHelpGatePassCode(field('storageLocation'));
        await settle();
        expect(gatePass().error).toBe('no access');
    });

    test('each reason has its own text', () => {
        const c = { getText: (_k, _a, f) => f };
        const texts = ['PLANT', 'CATEGORY', 'DONE', ''].map((r) => mixin.formatGatePassReason.call(c, r));
        expect(new Set(texts).size).toBe(4);
        expect(texts[0]).toMatch(/1520/);
    });

    test('rejects sendingPlant equal to receivingPlant in UI before calling SAP', async () => {
        const { c, gatePass } = await open();
        gatePass().sendingPlant = '1520';
        c.onSubmitGatePass();
        expect(client.post).not.toHaveBeenCalled();
        expect(gatePass().error).toMatch(/other than 1520/);
    });

    test('drops stale sendingStorageLocation name lookup after sendingPlant changes', async () => {
        const { c, gatePass } = await open();
        let resolveLate;
        gatePass().names.sendingStorageLocation = '';
        client.get.mockImplementationOnce(() => new Promise((resolve) => { resolveLate = resolve; }));
        c.onChangeGatePassCode();
        gatePass().sendingPlant = '1130';
        resolveLate([{ code: 'HS01', name: 'Old Plant Store' }]);
        await settle();
        expect(gatePass().names.sendingStorageLocation).toBe('');
    });
});
