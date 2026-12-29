'use strict';

const { MaintenanceOrderAdapter } = require('../../../srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter');
const { realWriteKeys, realNewIdempotencyKey } = require('../helpers/realBlockSubmit');

const row = (more = {}) => ({
    RSPOS: '0001', MATNR: '000000008300000264', WERKS: '1120', LGORT: 'HS01', CHARG: '', BDMNG: '5.000', ENMNG: '2.000', MEINS: 'NOS', POSTP: 'L', SHKZG: 'H', KZEAR: '', XLOEK: '', ...more
});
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
            reservation: '', receivingPlant: '1520', storageLocation: 'FB01',
            items: [{ item: '0001', material: '8300000264', description: 'Bearing', quantity: 3, unit: 'NOS', plant: '1120', storageLocation: 'HS01', batch: '', reason: '' }]
        });
        expect(rfc.readTable.mock.calls.map(([table, , where]) => [table, where])).toEqual([
            ['RESB', ["AUFNR = '000004000001'"]],
            ['RESB', ["BWART = '301' AND UMWRK = '1520'", "AND SGTXT = 'PM order 4000001'", "AND XLOEK = ' ' AND KZEAR = ' '"]]
        ]);
    });

    test('keeps what cannot be moved in the list, with the reason; deleted components are left out', async () => {
        await expect(reasons([
            row({ XLOEK: 'X' }), row({ WERKS: '1520' }), row({ MATNR: '' }), row({ POSTP: 'N' }), row({ SHKZG: 'S' }), row({ KZEAR: 'X' }), row({ ENMNG: '5.000' }), row()
        ])).resolves.toEqual(['PLANT', 'CATEGORY', 'CATEGORY', 'CATEGORY', 'DONE', 'DONE', '']);
    });

    test('names an open request, and does not guess an unreadable quantity', async () => {
        await expect(setup({ open: [{ RSNUM: '0000536299' }] }).adapter.readGatePass(ORDER)).resolves.toMatchObject({ reservation: '536299' });
        await expect(setup({ rows: [row({ BDMNG: '*' })] }).adapter.readGatePass(ORDER)).rejects.toMatchObject({ status: 502 });
        await expect(setup().adapter.readGatePass({ maintenanceOrder: "1' OR" })).rejects.toMatchObject({ status: 400 });
    });

    const send = async (options, location = 'fb01') => {
        const s = setup(options);
        const request = await s.adapter.readGatePass(ORDER);
        return { ...s, result: s.adapter.createGatePass(ORDER.maintenanceOrder, request, location) };
    };

    test('creates one reservation with all movable components, commits and reads it back', async () => {
        const long = 'M'.repeat(25);
        const { call, result } = await send({
            rows: [row(), row({ RSPOS: '0002', WERKS: '1520' }), row({ RSPOS: '0003', MATNR: long, WERKS: '1130', LGORT: '', CHARG: 'B1', BDMNG: '0.300', ENMNG: '0.100', MEINS: 'M' })],
            open: [[], [{ RSNUM: '0000536300' }]]
        });
        await expect(result).resolves.toEqual({ reservation: '536300' });
        expect(call.mock.calls.map(([fm]) => fm)).toEqual(['BAPI_RESERVATION_CREATE1', 'BAPI_TRANSACTION_COMMIT']);
        const { RESERVATIONHEADER: header, RESERVATIONITEMS: items, PROFITABILITYSEGMENT: segment } = call.mock.calls[0][1];
        const date = header.RES_DATE;
        expect(date).toMatch(/^20\d{6}$/);
        expect(header).toEqual({ RES_DATE: date, MOVE_TYPE: '301', MOVE_PLANT: '1520', MOVE_STLOC: 'FB01' });
        const common = { REQ_DATE: date, ITEM_TEXT: 'PM order 4000001', MOVEMENT: 'X' };
        expect(items).toEqual([
            { MATERIAL: '000000008300000264', PLANT: '1120', STGE_LOC: 'HS01', ENTRY_QNT: 3, ENTRY_UOM: 'NOS', ...common },
            { MATERIAL_LONG: long, PLANT: '1130', BATCH: 'B1', ENTRY_QNT: 0.2, ENTRY_UOM: 'M', ...common }
        ]);
        expect(segment).toEqual([]);
        expect(call.mock.calls[1][1]).toEqual({ WAIT: 'X' });
    });

    test.each([
        ['an open request', { open: [{ RSNUM: '0000536299' }] }, 'FB01', 409, /536299/],
        ['nothing to move', { rows: [row({ WERKS: '1520' })] }, 'FB01', 409, /no component/i],
        ['no storage location', {}, ' ', 400, /storage location/i],
        ['an unreadable storage location', {}, "F'1", 400, /storage location/i]
    ])('refuses %s without a call to SAP', async (_name, options, location, status, text) => {
        const { rfc, result } = await send(options, location);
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
    const REQUEST = { reservation: '', receivingPlant: '1520', storageLocation: 'FB01', items: [{ material: 'A', reason: '' }, { material: 'B', reason: 'PLANT' }] };

    async function open(answer = REQUEST) {
        jest.clearAllMocks();
        client.get.mockImplementation(async (url) => {
            if (url.includes('searchStorageLocations')) return { value: [{ code: 'FB01', name: 'Fabrication' }] };
            if (answer instanceof Error) throw answer;
            return answer;
        });
        const data = {};
        const model = {
            setProperty: (p, v) => { const [, a, b] = p.split('/'); if (b) data[a][b] = v; else data[a] = v; },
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

    test('shows the components and the proposed location with its name', async () => {
        const { gatePass } = await open();
        expect(client.get).toHaveBeenCalledWith("/odata/v4/maintenance-order/getGatePass(maintenanceOrder='4000001')");
        expect(gatePass()).toMatchObject({ busy: false, error: '', count: 1, reservation: '', storageLocation: 'FB01', storageLocationName: 'Fabrication', items: REQUEST.items });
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

    test('sends the order and the location once, and shows the reservation number', async () => {
        const { c } = await open();
        client.post.mockResolvedValue({ reservation: '536300' });
        c.onSubmitGatePass();
        c.onSubmitGatePass();
        await settle();
        expect(client.post.mock.calls.map(([url, body, headers]) => [url, body, !!headers['Idempotency-Key']])).toEqual([
            ['/odata/v4/maintenance-order/requestGatePass', { maintenanceOrder: '4000001', storageLocation: 'FB01' }, true]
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

    test('an open request or an empty location sends nothing', async () => {
        const first = await open({ ...REQUEST, reservation: '536299' });
        expect(first.c.formatGatePassOpenRequest('536299')).toContain('536299');
        expect(first.c.formatGatePassOpenRequest('')).toBe('');
        first.c.onSubmitGatePass();
        const second = await open();
        second.gatePass().storageLocation = ' ';
        second.c.onSubmitGatePass();
        expect(client.post).not.toHaveBeenCalled();
        expect(second.gatePass().error).toMatch(/storage location/i);
    });

    test('the location comes from plant 1520, by suggestion or value help', async () => {
        const { c, gatePass } = await open();
        c.onSuggestGatePassLocation({ getParameter: () => 'mt' });
        await c._debouncedSuggest.mock.calls[0][1]();
        expect(client.get).toHaveBeenLastCalledWith("/odata/v4/maintenance-order/searchStorageLocations(query='mt',plant='1520')");
        c.onSelectGatePassLocation({ getParameter: () => ({ getKey: () => 'MT01', getAdditionalText: () => 'Maintenance' }) });
        c.onSelectGatePassLocation({ getParameter: () => null });
        expect(gatePass()).toMatchObject({ storageLocation: 'MT01', storageLocationName: 'Maintenance' });
        c.onLiveChangeGatePassLocation();
        expect(gatePass().storageLocationName).toBe('');
        c.onValueHelpGatePassLocation();
        await settle();
        valueHelp.openTableSelectDialog.mock.calls[0][3]({ code: 'HS01', name: 'Main store' });
        expect(gatePass()).toMatchObject({ storageLocation: 'HS01', storageLocationName: 'Main store' });
        client.get.mockRejectedValue(new Error('no access'));
        c.onValueHelpGatePassLocation();
        await settle();
        expect(gatePass().error).toBe('no access');
    });

    test('each reason has its own text', () => {
        const c = { getText: (_k, _a, f) => f };
        const texts = ['PLANT', 'CATEGORY', 'DONE', ''].map((r) => mixin.formatGatePassReason.call(c, r));
        expect(new Set(texts).size).toBe(4);
        expect(texts[0]).toMatch(/1520/);
    });
});
