'use strict';

/**
 * Detail pages act on the number in the URL, so they must never show another object: neither the previous one while
 * (or because) the new one cannot be read, nor a late answer for it.
 */

const { MockJSONModel } = require('../sales-inquiry/createSalesInquiryHelper');

const MODULES = '../../../app/fiori-app/webapp/modules/';
const settle = () => new Promise((resolve) => setImmediate(resolve));

class Model extends MockJSONModel {
    setData(data) { this.data = data; }
}

/** Loads a controller; imports: its dependencies by the last part of their path. */
function load(path, imports) {
    let Controller;
    const Base = { extend: (_name, proto) => function C() { Object.assign(this, proto); }, prototype: {} };
    global.sap = { ui: { define: (deps, factory) => {
        Controller = factory(...deps.map((d) => ({ BaseController: Base, JSONModel: Model, ...imports })[d.split('/').pop()] || {}));
    } } };
    jest.isolateModules(() => { require(MODULES + path); });
    delete global.sap;
    return new Controller();
}

/** Client whose answers are given by hand: answers[i](value | Error). */
function manualClient() {
    const answers = [];
    const get = jest.fn(() => new Promise((resolve, reject) => {
        answers.push((v) => { (v instanceof Error ? reject : resolve)(v); return settle(); });
    }));
    return { get, post: jest.fn(), answers };
}
const route = (args) => ({ getParameter: () => args });

describe('maintenance order', () => {
    let client;
    let c;
    let model;
    beforeEach(() => {
        client = manualClient();
        const MessageBox = { confirm: (_text, o) => o.onClose('OK'), Action: { OK: 'OK' } };
        c = load('pm/maintenance-order/controller/MaintenanceOrderDetail.controller.js', { ODataClient: client, MessageBox, MessageToast: { show: jest.fn() } });
        model = new Model({ order: {}, drawings: [], drawingFilters: {} });
        c.getView = () => ({ getModel: () => model });
    });
    const shown = () => model.getProperty('/order').maintenanceOrder;

    test('the previous order is not shown when the next one cannot be read', async () => {
        c._onRouteMatched(route({ orderId: '1' }));
        await client.answers[0]({ maintenanceOrder: '1' });
        expect(shown()).toBe('1');
        await client.answers[2]([{ documentNumber: 'D1' }]); // 1: the documents in SAP, 2: the uploads
        expect(model.getProperty('/drawings')).toHaveLength(1);
        expect(model.getProperty('/drawingsBusy')).toBe(true);
        c._onRouteMatched(route({ orderId: '2' }));
        expect(shown()).toBeUndefined();
        await client.answers[1]([{ documentNumber: 'D2' }]); // SAP is slow: the answer for order 1 arrives now
        expect(model.getProperty('/drawingsBusy')).toBe(false);
        await client.answers[3](new Error('SAP down'));
        expect(shown()).toBeUndefined();
        expect(model.getProperty('/drawings')).toEqual([]);
        expect(model.getProperty('/errorText')).toBe('SAP down');
    });

    test('late answers for the previous order are ignored: data, error, drawings and a changed order', async () => {
        c._onRouteMatched(route({ orderId: '1' }));
        await client.answers[0]({ maintenanceOrder: '1' }); // its drawings are requests 1 and 2
        let changed;
        client.post.mockReturnValue(new Promise((resolve) => { changed = resolve; }));
        c._runLifecycleAction('releaseOrder', '', '');
        c.onRefresh();
        c.onRefresh();
        c._onRouteMatched(route({ orderId: '2' }));
        await client.answers[5]({ maintenanceOrder: '2' });
        await client.answers[6]([]);
        await client.answers[7]([]);
        await client.answers[1]([{ documentNumber: 'D1' }]);
        await client.answers[2](new Error('late'));
        await client.answers[3]({ maintenanceOrder: '1' });
        await client.answers[4](new Error('late'));
        changed({ maintenanceOrder: '1' });
        await settle();
        expect(shown()).toBe('2');
        expect(model.getProperty('/drawings')).toEqual([]);
        expect(model.getProperty('/errorText')).toBe('');
        expect(model.getProperty('/drawingsError')).toBe('');
    });
});

test('handling unit: a late answer for the previous one does not reach the page', async () => {
    const client = manualClient();
    const c = load('wm/handling-unit/controller/HandlingUnitDetail.controller.js', { ODataClient: client });
    const model = new Model({});
    Object.assign(c, { getModel: () => model, getText: (k) => k });
    c.onRouteMatched(route({ hu: '1' }));
    c.onRouteMatched(route({ hu: '2' }));
    await client.answers[1]({ HandlingUnitExternalID: '2', Items: [{ Material: 'B' }] });
    await client.answers[0]({ HandlingUnitExternalID: '1', Items: [{ Material: 'A' }], HandlingUnitInternalNumber: '9' });
    expect(model.getProperty('/header').HandlingUnitExternalID).toBe('2');
    expect(model.getProperty('/items')).toEqual([{ Material: 'B' }]);
    expect(model.getProperty('/busy')).toBe(false);
    expect(client.get).toHaveBeenCalledTimes(2); // no serials read for the old one
});

test('packing instruction: a late answer or error for the previous one does not reach the page', async () => {
    const client = manualClient();
    const c = load('wm/packing-instruction/controller/PackingInstructionDetail.controller.js', { ODataClient: client });
    const model = new Model({});
    Object.assign(c, { getModel: () => model, getText: (k) => k });
    ['1', '2', '3'].forEach((id) => c.onRouteMatched(route({ systemUUID: id })));
    await client.answers[0]({ id: '1' });
    await client.answers[1](new Error('late'));
    expect(model.getProperty('/busy')).toBe(true);
    await client.answers[2]({ id: '3' });
    expect(model.data).toMatchObject({ header: { id: '3' }, message: '', busy: false });
});

test('sales inquiry: neither the previous inquiry nor its late answer is shown', async () => {
    const answers = manualClient();
    const box = { error: jest.fn() };
    const c = load('sd/sales-inquiry/controller/SalesInquiryDetail.controller.js', {
        SalesInquiryService: { getSalesInquiry: answers.get }, MessageBox: box, BusyIndicator: { show: jest.fn(), hide: jest.fn() }
    });
    let model;
    c.getView = () => ({ setModel: (m) => { model = m; } });
    const open = (id) => c._onRouteMatched(route({ SalesInquiry: id }));
    open('1');
    await answers.answers[0]({ SalesInquiry: '1' });
    expect(model.getProperty('/header').SalesInquiry).toBe('1');
    open('2');
    expect(model.getProperty('/header')).toEqual({});
    open('3');
    open('4');
    await answers.answers[1]({ SalesInquiry: '2' });
    await answers.answers[2](new Error('late'));
    expect(model.getProperty('/header')).toEqual({});
    expect(box.error).not.toHaveBeenCalled();
    await answers.answers[3]({ SalesInquiry: '4' });
    expect(model.getProperty('/header').SalesInquiry).toBe('4');
});
