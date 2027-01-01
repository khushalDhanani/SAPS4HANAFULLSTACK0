'use strict';

const { MaintenanceOrderAdapter } = require('../../../srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter');
const { realWriteKeys, realNewIdempotencyKey } = require('../helpers/realBlockSubmit');

const INTERNAL = { maintenanceOrder: '4000001', operation: '20', controlKey: 'PM01', workCenter: 'MECH', plant: '1120', description: 'Repair' };
const EXTERNAL = {
    ...INTERNAL, controlKey: 'pm02', materialGroup: 'serv', purchasingGroup: '131', purchasingOrganization: 'ae01',
    costElement: '609000', quantity: 1, unit: 'h'
};

describe('MaintenanceOrderAdapter: external operation (PM02)', () => {
    function setup(rows = []) {
        const client = { get: jest.fn(async (url) => ({ data: { d: /MaintenanceOrder\('/.test(url) ? { MaintenanceOrder: '4000001' } : { results: rows } } })) };
        const call = jest.fn(async () => ({ RETURN: [] }));
        const rfc = { session: jest.fn((fn) => fn(call)) };
        return { client, call, rfc, adapter: new MaintenanceOrderAdapter({ client, rfc }) };
    }
    const sent = (call) => call.mock.calls[0][1].IT_OPERATION[0];
    const BASE = { ACTIVITY: '0020', WORK_CNTR: 'MECH', PLANT: '1120', DESCRIPTION: 'Repair' };
    const PURCHASING = { MATL_GROUP: 'SERV', PUR_GROUP: '131', PURCH_ORG: 'AE01', COST_ELEMENT: '0000609000', QUANTITY: 1, BASE_UOM: 'H' };

    test('sends the purchasing data, and no price fields without a price', async () => {
        const { adapter, call } = setup();
        await adapter.addOperation(EXTERNAL);
        expect(sent(call)).toEqual({ ...BASE, CONTROL_KEY: 'PM02', ...PURCHASING });
    });

    test('a price goes with its currency and price unit 1', async () => {
        const { adapter, call } = setup();
        await adapter.addOperation({ ...EXTERNAL, price: '1250.5', currency: 'inr' });
        expect(sent(call)).toEqual({ ...BASE, CONTROL_KEY: 'PM02', ...PURCHASING, PRICE: '1250.50', PRICE_UNIT: 1, CURRENCY: 'INR' });
    });

    test('an internal operation never carries purchasing data', async () => {
        const { adapter, call } = setup();
        await adapter.addOperation({ ...EXTERNAL, controlKey: 'PM01', price: 5, currency: 'INR' });
        expect(sent(call)).toEqual({ ...BASE, CONTROL_KEY: 'PM01' });
    });

    test.each([
        ['material group', { materialGroup: ' ' }], ['purchasing group', { purchasingGroup: '' }],
        ['purchasing organization', { purchasingOrganization: '' }], ['cost element', { costElement: '' }], ['unit', { unit: '' }],
        ['quantity', { quantity: 0 }], ['readable quantity', { quantity: 'abc' }],
        ['positive price', { price: 0, currency: 'INR' }], ['readable price', { price: 'abc', currency: 'INR' }],
        ['price with two decimals', { price: 1.005, currency: 'INR' }], ['currency', { price: 5, currency: '' }]
    ])('refuses it without a %s, before calling SAP', async (_name, change) => {
        const { adapter, rfc } = setup();
        await expect(adapter.addOperation({ ...EXTERNAL, ...change })).rejects.toMatchObject({ status: 400 });
        expect(rfc.session).not.toHaveBeenCalled();
    });

    const SERVICES = {
        ...INTERNAL, controlKey: 'pm03', materialGroup: 'serv', purchasingGroup: '131', purchasingOrganization: 'ae01', supplier: '10300001',
        serviceLines: [{ service: '3000203', shortText: 'Pipeline', quantity: 1, unit: 'nos', price: 1 }, { shortText: 'Text line', quantity: '2.5', unit: 'NOS', price: '10.5', glAccount: '609000' }]
    };

    test('external services (PM03) go with one outline and their lines, as proven in SAP on 2026-12-29', async () => {
        const { adapter, call } = setup();
        await adapter.addOperation(SERVICES);
        const key = '0000040000010020';
        const line = { ACTIVITY: '0020', OUTLINE: '0000000001' };
        expect(call.mock.calls[0][1]).toEqual({
            IT_METHODS: [
                { REFNUMBER: '000001', OBJECTTYPE: 'OPERATION', METHOD: 'CREATE', OBJECTKEY: key },
                { REFNUMBER: '000001', OBJECTTYPE: 'SERVICEOUTLINE', METHOD: 'CREATE', OBJECTKEY: key },
                { REFNUMBER: '000001', OBJECTTYPE: 'SERVICELINE', METHOD: 'CREATE', OBJECTKEY: key },
                { REFNUMBER: '000002', OBJECTTYPE: 'SERVICELINE', METHOD: 'CREATE', OBJECTKEY: key },
                { REFNUMBER: '000001', OBJECTTYPE: '', METHOD: 'SAVE', OBJECTKEY: '000004000001' }
            ],
            IT_OPERATION: [{ ...BASE, CONTROL_KEY: 'PM03', MATL_GROUP: 'SERV', PUR_GROUP: '131', PURCH_ORG: 'AE01', QUANTITY: 1, BASE_UOM: 'LE', VENDOR_NO: '0010300001' }],
            IT_SERVICEOUTLINE: [line],
            // No PRICE_UNIT: SAP refuses it (SRV 007). No account for a service: SAP takes the one of the service.
            IT_SERVICELINES: [
                { ...line, SRV_LINE: '0000000010', SERVICE: '000000000003000203', SHORT_TEXT: 'Pipeline', QUANTITY: 1, UOM: 'NOS', GROSS_PRICE: '1.00' },
                { ...line, SRV_LINE: '0000000020', SHORT_TEXT: 'Text line', QUANTITY: 2.5, UOM: 'NOS', GROSS_PRICE: '10.50', GL_ACCOUNT: '0000609000' }
            ]
        });
        const other = setup();
        await other.adapter.addOperation({ ...SERVICES, supplier: ' ' });
        expect(sent(other.call)).not.toHaveProperty('VENDOR_NO');
    });

    const line1 = SERVICES.serviceLines[0];
    test.each([
        ['lines', { serviceLines: [] }, /1 to 50/], ['a list of lines', { serviceLines: undefined }, /1 to 50/], ['fewer than 51 lines', { serviceLines: Array(51).fill(line1) }, /1 to 50/],
        ['purchasing group', { purchasingGroup: '' }, /Purchasing Group/],
        ['text', { serviceLines: [line1, { ...line1, shortText: ' ' }] }, /line 2/], ['unit', { serviceLines: [{ ...line1, unit: '' }] }, /line 1/],
        ['quantity', { serviceLines: [{ ...line1, quantity: 0 }] }, /quantity/], ['quantity with three decimals', { serviceLines: [{ ...line1, quantity: 1.0005 }] }, /quantity/],
        ['price', { serviceLines: [{ ...line1, price: undefined }] }, /price/], ['price with two decimals', { serviceLines: [{ ...line1, price: 1.005 }] }, /price/],
        ['service or account', { serviceLines: [{ ...line1, service: '' }] }, /G\/L account/], ['readable line', { serviceLines: [null] }, /line 1/]
    ])('refuses PM03 without %s, before calling SAP', async (_name, change, message) => {
        const { adapter, rfc } = setup();
        await expect(adapter.addOperation({ ...SERVICES, ...change })).rejects.toMatchObject({ status: 400, message: expect.stringMatching(message) });
        expect(rfc.session).not.toHaveBeenCalled();
    });

    test('searches services by number and text, with their unit and without deleted ones', async () => {
        const { adapter, rfc } = setup();
        const master = [['000000000003000203', '', 'NOS'], ['000000000003000010', '', 'M3'], ['000000000003000011', 'X', 'NOS'], ['ZTEXT', '', 'EA']];
        rfc.readTable = jest.fn(async (table) => (table === 'ASMD'
            ? master.map(([ASNUM, LVORM, MEINS]) => ({ ASNUM, LVORM, MEINS }))
            : [{ ASNUM: '000000000003000203', ASKTX: 'Pipeline Fabrication' }, { ASNUM: '000000000003000010', ASKTX: 'Excavation' }]));
        await expect(adapter.searchPurchasing('service')).resolves.toEqual([
            { code: '3000010', name: 'Excavation', unit: 'M3' }, { code: '3000203', name: 'Pipeline Fabrication', unit: 'NOS' }, { code: 'ZTEXT', name: '', unit: 'EA' }
        ]);
        await expect(adapter.searchPurchasing('service', ' FABRI ')).resolves.toMatchObject([{ code: '3000203' }]);
        await expect(adapter.searchPurchasing('service', '30000')).resolves.toMatchObject([{ code: '3000010' }]);
    });

    test.each([
        ['materialGroup', 'I_MaterialGroup', 'MaterialGroup', 'MaterialGroup_Text'],
        ['purchasingGroup', 'C_PurchasingGroupValueHelp', 'PurchasingGroup', 'PurchasingGroupName'],
        ['purchasingOrganization', 'C_PurchasingOrgValueHelp', 'PurchasingOrganization', 'PurchasingOrganizationName'],
        ['costElement', 'I_GLAccountStdVH', 'GLAccount', 'GLAccount_Text']
    ])('searches %s in %s by code and name, each code once', async (field, set, code, name) => {
        const { adapter, client } = setup([{ [code]: '0000609000', [name]: 'Repairs' }, { [code]: '0000609000', [name]: 'Repairs' }, { [code]: 'SERV', [name]: 'Services' }, {}]);
        // Only a cost element has padding zeros; in the other lists 001 and 1 are different codes.
        const first = field === 'costElement' ? '609000' : '0000609000';
        await expect(adapter.searchPurchasing(field, 'er')).resolves.toEqual([{ code: first, name: 'Repairs' }, { code: 'SERV', name: 'Services' }]);
        const url = decodeURIComponent(client.get.mock.calls[0][0]);
        expect(url).toContain(`/C_PURCHASEORDER_FS_SRV/${set}?$select=${code},${name}`);
        expect(url).toContain(`substringof('er',${code}) or substringof('er',${name})`);
    });

    test('searches suppliers by number, name and city in the usual ways of writing, each supplier once', async () => {
        const row = (Supplier, SupplierName, CityName) => ({ Supplier, SupplierName, CityName });
        const { adapter, client } = setup([row('0010300001', 'Acme Pumps', 'Surat'), row('0010300001', 'Acme Pumps', 'Surat'), row('ZX1', 'Acme Pumps', ''), {}]);
        await expect(adapter.searchPurchasing('supplier', ' acme pumps co ')).resolves.toEqual([{ code: '10300001', name: 'Acme Pumps, Surat' }, { code: 'ZX1', name: 'Acme Pumps' }]);
        const url = decodeURIComponent(client.get.mock.calls[0][0]);
        expect(url).toContain('/MM_PUR_PO_MAINT_V2_SRV/C_MM_SupplierValueHelp?$select=Supplier,SupplierName,CityName&$top=100');
        ['acme pumps co', 'ACME PUMPS CO', 'Acme Pumps Co'].forEach((t) => expect(url).toContain(`substringof('${t}',SupplierName) or substringof('${t}',CityName)`));
        expect(url).not.toContain(',Supplier)'); // longer than the number can be: SAP would refuse the search
        await adapter.searchPurchasing('supplier', "10300'");
        expect(decodeURIComponent(client.get.mock.calls[1][0]).split("substringof('10300''',Supplier)")).toHaveLength(2);
        await adapter.searchPurchasing('supplier');
        expect(client.get.mock.calls[2][0]).not.toContain('$filter');
    });

    test('an empty search has no filter; an unknown list is refused', async () => {
        const { adapter, client } = setup();
        await adapter.searchPurchasing('materialGroup');
        expect(client.get.mock.calls[0][0]).not.toContain('$filter');
        await expect(adapter.searchPurchasing('constructor', 'x')).rejects.toMatchObject({ status: 400 });
        expect(client.get).toHaveBeenCalledTimes(1);
    });
});

describe('Add Operation dialog: external operation', () => {
    const MODULE = '../../../app/fiori-app/webapp/modules/pm/maintenance-order/controller/';
    let Controller;
    let toast;
    let client;
    let valueHelp;

    beforeAll(() => {
        toast = { show: jest.fn() };
        client = { get: jest.fn(), post: jest.fn() };
        valueHelp = { openTableSelectDialog: jest.fn() };
        let mixin;
        const Base = { extend: (_name, proto) => function C() { Object.assign(this, proto); } };
        global.sap = { ui: { define: (_deps, factory) => { mixin = factory(toast, valueHelp, client); } } };
        require(`${MODULE}ExternalOperation.js`);
        global.sap.ui.define = (_deps, factory) => { Controller = factory(Base, class {}, toast, {}, valueHelp, {}, client, class {}, mixin, {}); };
        jest.isolateModules(() => require(`${MODULE}MaintenanceOrderDetail.controller.js`));
    });
    afterAll(() => { delete global.sap; });

    const BACKEND_DEFAULTS = {
        operation: '0010',
        controlKey: 'PM01',
        workCenter: 'MECH',
        workCenterName: 'Mechanical',
        plant: '1120',
        plantName: 'Plant 1120',
        materialGroup: 'SERV',
        materialGroupName: 'Services',
        purchasingOrganization: 'AE01',
        purchasingOrgName: 'AE Purch Org',
        costElement: '609000',
        costElementName: 'Repairs',
        quantity: 1,
        currency: 'INR',
        textLineUnit: 'NOS',
        textLineGlAccount: '609000'
    };

    function open(form = {}, defaults = BACKEND_DEFAULTS) {
        jest.clearAllMocks();
        client.get.mockImplementation(async (url) => (url.includes('getOperationDefaults') ? defaults : []));
        const data = { '/order': { maintenancePlant: '1120', mainWorkCenter: 'MECH' }, '/order/operations': [] };
        const model = {
            getProperty: (p) => (p in data ? data[p] : p.split('/').slice(1).reduce((o, k) => o?.[k], { opForm: data['/opForm'], opNames: data['/opNames'], opTextLineDefaults: data['/opTextLineDefaults'] })),
            setProperty: (p, v) => {
                const parts = p.split('/').slice(1);
                if (parts.length === 1) { data[p] = v; return; }
                const root = data[`/${parts[0]}`];
                if (!root) { data[p] = v; return; }
                const last = parts.pop();
                parts.slice(1).reduce((o, k) => o[k], root)[last] = v;
            }
        };
        const c = new Controller();
        const { WriteKeys, openUnlocked } = realWriteKeys({});
        Object.assign(c, {
            _orderId: '4000001', _suggestTimers: {}, _suggestSeq: {}, getView: () => ({ getModel: () => model }), getText: (_k, _a, f) => f, openUnlocked,
            newIdempotencyKey: realNewIdempotencyKey(), _loadDetail: jest.fn(), _oAddOpDlg: Promise.resolve({ open: jest.fn(), close: jest.fn() }), _showUpdatedOrder: jest.fn()
        });
        c._oWriteKeys = new WriteKeys(c.newIdempotencyKey.bind(c, 'pm-add-'));
        c._openAddOperation();
        if (defaults) { c._applyOperationDefaults(defaults); }
        Object.assign(data['/opForm'], { description: 'Repair' }, form);
        return { c, data };
    }
    const source = (field, params) => ({ getSource: () => ({ data: () => field }), getParameter: (p) => params?.[p] });
    const settle = () => new Promise((resolve) => setImmediate(resolve));

    test('opens without hardcoded purchasing defaults and populates from backend getOperationDefaults', async () => {
        const empty = open({}, null);
        expect(empty.data['/opForm']).toMatchObject({
            controlKey: 'PM01', materialGroup: '', purchasingOrganization: '', costElement: '', purchasingGroup: '', quantity: '1', unit: '', price: '', currency: ''
        });
        await settle();
        const filled = open();
        expect(filled.data['/opForm']).toMatchObject({
            operation: '0010', controlKey: 'PM01', materialGroup: 'SERV', purchasingOrganization: 'AE01', costElement: '609000', purchasingGroup: '', quantity: '1', unit: '', price: '', currency: 'INR'
        });
        expect(filled.data['/opNames']).toMatchObject({
            plant: 'Plant 1120', workCenter: 'Mechanical', materialGroup: 'Services', purchasingOrganization: 'AE Purch Org', costElement: 'Repairs'
        });
        await settle();
    });

    test('PM02 and PM03 show the purchasing fields, only PM03 the service lines', () => {
        const { c } = open();
        expect(['PM02', ' pm02 ', 'PM01', 'PM03', '', undefined].map((k) => c.isExternalOperation(k))).toEqual([true, true, false, false, false, false]);
        expect(['APPROVED', 'PENDING', 'REJECTED', 'NONE', 'DELETED', 'UNKNOWN', undefined].map((a) => [c.formatApprovalText(a), c.formatApprovalState(a)])).toEqual([
            ['Approved', 'Success'], ['Waiting for approval', 'Warning'], ['Rejected', 'Error'], ['No approval set up in SAP', 'Error'],
            ['Requisition deleted', 'None'], ['Approval status not available', 'None'], ['', 'None']
        ]);
        expect([c.formatRequisitionType('ZNB', false), c.formatRequisitionType('NB', true), c.formatRequisitionType('', false)])
            .toEqual(['Type ZNB', 'Type NB is not ZNB, the type for external work. Contact Purchasing.', '']);
        expect(['PM02', 'pm03', 'PM01', undefined].map((k) => [c.isPurchased(k), c.isExternalService(k), c.formatAddOperationWidth(k)]))
            .toEqual([[true, false, '32rem'], [true, true, '72rem'], [false, false, '32rem'], [false, false, '32rem']]);
    });

    test('PM02 sends numbers and leaves out an empty price; PM01 sends no purchasing data', async () => {
        client.post.mockResolvedValue({});
        const external = open({ controlKey: 'PM02', purchasingGroup: '131', unit: 'H' });
        client.post.mockResolvedValue({});
        external.c.onSubmitAddOperation();
        expect(client.post.mock.calls[0][1].input).toEqual({
            maintenanceOrder: '4000001', operation: '0010', controlKey: 'PM02', workCenter: 'MECH', plant: '1120', description: 'Repair',
            materialGroup: 'SERV', purchasingGroup: '131', purchasingOrganization: 'AE01', costElement: '609000', quantity: 1, unit: 'H'
        });
        await settle();
        const priced = open({ controlKey: 'PM02', purchasingGroup: '131', unit: 'H', price: '99.5' });
        client.post.mockResolvedValue({});
        priced.c.onSubmitAddOperation();
        expect(client.post.mock.calls[0][1].input).toMatchObject({ price: 99.5, currency: 'INR' });
        await settle();
        const internal = open();
        client.post.mockResolvedValue({});
        internal.c.onSubmitAddOperation();
        expect(client.post.mock.calls[0][1].input).not.toHaveProperty('materialGroup');
        await settle();
    });

    test.each([
        ['no purchasing group', { controlKey: 'PM02', unit: 'H' }, /purchasing group/i],
        ['no quantity', { controlKey: 'PM02', unit: 'H', purchasingGroup: '131', quantity: '0' }, /quantity/i],
        ['a price of 0', { controlKey: 'PM02', unit: 'H', purchasingGroup: '131', price: '0' }, /price/i],
        ['PM03 without a purchasing group', { controlKey: 'PM03' }, /purchasing group/i],
        ['PM03 without a text', { controlKey: 'PM03', purchasingGroup: '131' }, /line 1/i],
        ['PM03 without lines', { controlKey: 'PM03', purchasingGroup: '131', serviceLines: [] }, /line 1/i]
    ])('%s sends nothing and says why', (_name, form, text) => {
        const { c } = open(form);
        c.onSubmitAddOperation();
        expect(client.post).not.toHaveBeenCalled();
        expect(toast.show).toHaveBeenCalledWith(expect.stringMatching(text));
    });

    test('PM03: a picked service brings text, unit and no account; a text line keeps the proposed account; both are sent', async () => {
        const { c, data } = open({ controlKey: 'PM03', purchasingGroup: '131', supplier: '10300001' });
        const form = data['/opForm'];
        expect(form.serviceLines).toEqual([{ service: '', shortText: '', quantity: '1', price: '', unit: 'NOS', glAccount: '609000' }]);
        const at = (i, field, params) => ({ ...source(field, params), getSource: () => ({ data: () => field, getBindingContext: () => ({ getPath: () => `/opForm/serviceLines/${i}`, getObject: () => form.serviceLines[i] }) }) });
        const model = c.getView().getModel();
        model.getProperty = (p) => {
            if (p === '/opTextLineDefaults') return data['/opTextLineDefaults'];
            return p.split('/').slice(2).reduce((o, k) => o?.[k], form);
        };
        model.setProperty = (p, v) => { const keys = p.split('/').slice(2); const last = keys.pop(); if (last) keys.reduce((o, k) => o[k], form)[last] = v; };

        c.onLiveChangeService(at(0, 'service', { value: '3' }));
        expect(form.serviceLines[0].glAccount).toBe('');
        c.onLiveChangeService(at(0, 'service', { value: '' }));
        expect(form.serviceLines[0].glAccount).toBe('609000');
        c.onSelectService(at(0, 'service', {}));
        c.onSelectService(at(0, 'service', { selectedItem: { getBindingContext: () => ({ getObject: () => ({ code: '3000203', name: 'Pipeline', unit: 'M3' }) }) } }));
        expect(form.serviceLines[0]).toMatchObject({ service: '3000203', shortText: 'Pipeline', unit: 'M3', glAccount: '' });

        c.onAddServiceLine();
        c.onAddServiceLine();
        c.onRemoveServiceLine(at(2));
        expect(form.serviceLines).toHaveLength(2);
        client.get.mockResolvedValue([{ code: '609040', name: 'Repairs' }]);
        c.onValueHelpServiceLine(at(1, 'costElement'));
        c.onValueHelpServiceLine(at(0, 'service'));
        await settle();
        const [account, service] = valueHelp.openTableSelectDialog.mock.calls;
        account[3]({ code: '609040' });
        service[3]({ code: '3000001', name: 'Other', unit: '' });
        expect([account[1], service[1], form.serviceLines[1].glAccount]).toEqual(['Select Cost Element', 'Select Service', '609040']);
        expect(form.serviceLines[0]).toMatchObject({ service: '3000001', unit: 'NOS' });

        Object.assign(form.serviceLines[0], { price: '5' });
        Object.assign(form.serviceLines[1], { shortText: ' Cleaning ', quantity: '2', price: '7.5' });
        expect(c._readPurchasing(form)).toEqual({
            materialGroup: 'SERV', purchasingGroup: '131', purchasingOrganization: 'AE01', supplier: '10300001',
            serviceLines: [
                { service: '3000001', shortText: 'Other', quantity: 1, unit: 'NOS', price: 5, glAccount: '' },
                { service: '', shortText: 'Cleaning', quantity: 2, unit: 'NOS', price: 7.5, glAccount: '609040' }
            ]
        });
        client.get.mockRejectedValue(new Error('no access to ASMD'));
        c.onValueHelpServiceLine(at(0, 'service'));
        await settle();
        expect(toast.show).toHaveBeenLastCalledWith('no access to ASMD');
    });

    test('choosing PM02 reads only missing names for proposed codes; a failed or late answer changes nothing', async () => {
        const { c, data } = open({ controlKey: 'PM02' });
        await settle();
        data['/opNames'] = {};
        client.get.mockClear();
        client.get.mockImplementation(async (url) => {
            if (url.includes("'materialGroup'")) return { value: [{ code: 'SERV2', name: 'Other' }, { code: 'SERV', name: 'Services' }] };
            if (url.includes("'costElement'")) throw new Error('no access');
            return [{ code: 'AE01', name: 'Purchasing' }];
        });
        c.onControlKeyChange();
        data['/opForm'].purchasingOrganization = 'AS01';
        await settle();
        expect(client.get).toHaveBeenCalledTimes(3);
        expect(data['/opNames']).toEqual({ materialGroup: 'Services' });
        data['/opForm'].controlKey = 'PM01';
        c.onControlKeyChange();
        expect(client.get).toHaveBeenCalledTimes(3);
    });

    test('a suggestion fills code and name, typing drops the name, and the search names its field', async () => {
        const { c, data } = open();
        client.get.mockClear();
        c.onSelectPurchasing(source('purchasingGroup', { selectedItem: { getKey: () => '131', getAdditionalText: () => 'Buyer' } }));
        c.onSelectPurchasing(source('purchasingGroup', {}));
        expect([data['/opForm'].purchasingGroup, data['/opNames'].purchasingGroup]).toEqual(['131', 'Buyer']);
        c.onLiveChangePurchasing(source('purchasingGroup'));
        expect(data['/opNames'].purchasingGroup).toBe('');
        c._debouncedSuggest = jest.fn();
        c.onSuggestPurchasing(source('purchasingGroup', { suggestValue: '13' }));
        const [key, fetch, target] = c._debouncedSuggest.mock.calls[0];
        await fetch();
        expect([key, target]).toEqual(['purchasingGroup', '/purchasingSuggestions/purchasingGroup']);
        expect(client.get).toHaveBeenCalledWith("/odata/v4/maintenance-order/searchPurchasing(field='purchasingGroup',query='13')");
    });

    test('the value help fills code and name, and says when SAP refuses the list', async () => {
        const { c, data } = open();
        client.get.mockResolvedValue({ value: [{ code: '131', name: 'Buyer' }] });
        c.onValueHelpPurchasing(source('purchasingGroup'));
        await settle();
        const [, title, list, confirm] = valueHelp.openTableSelectDialog.mock.calls[0];
        expect([title, list]).toEqual(['Select Purchasing Group', [{ code: '131', name: 'Buyer' }]]);
        confirm(list[0]);
        expect([data['/opForm'].purchasingGroup, data['/opNames'].purchasingGroup]).toEqual(['131', 'Buyer']);
        client.get.mockRejectedValue(new Error('no access'));
        c.onValueHelpPurchasing(source('costElement'));
        await settle();
        expect(toast.show).toHaveBeenCalledWith('no access');
    });

    test('plant-change race: late defaults for the original plant do not fill another plant\'s org, work center or currency', async () => {
        const { c, data } = open({}, null);
        data['/opForm'].plant = '2100';
        c._applyOperationDefaults(BACKEND_DEFAULTS);
        expect(data['/opForm'].plant).toBe('2100');
        expect(data['/opForm'].purchasingOrganization).toBe('');
        expect(data['/opForm'].currency).toBe('');
        expect(data['/opNames'].purchasingOrganization).toBe('');
        await settle();
    });

    test('the unit comes from the list of units for operations', () => {
        const { c, data } = open();
        c.onSelectOpUnit(source('', { selectedItem: { getKey: () => 'H' } }));
        c.onSelectOpUnit(source('', {}));
        expect(data['/opForm'].unit).toBe('H');
        c.onValueHelpOpUnit();
        valueHelp.openTableSelectDialog.mock.calls[0][3]({ code: 'EA' });
        expect(data['/opForm'].unit).toBe('EA');
    });
});
