'use strict';

/** What the two PM create forms fill by themselves, and that a value the user entered always stays. */

const PM = '../../../app/fiori-app/webapp/modules/pm/';

class Model {
    constructor(data) { this.data = data; }
    getProperty(path) { return path.split('/').slice(1).reduce((o, k) => (o === undefined || o === null ? undefined : o[k]), this.data); }
    setProperty(path, value) {
        const keys = path.split('/').slice(1);
        const last = keys.pop();
        keys.reduce((o, k) => o[k], this.data)[last] = value;
    }
}

/** Loads a controller with simulated searches: `answers` maps the name of a search to its rows, or to a function of the URL. */
function open(file, modelName, doubles, answers, prefill = null) {
    let Controller;
    const get = jest.fn(async (url) => {
        const name = /\/(\w+)\(/.exec(url)[1];
        const answer = typeof answers[name] === 'function' ? answers[name](decodeURIComponent(url)) : answers[name];
        return Array.isArray(answer) ? { value: answer } : await (answer || {});
    });
    const Base = { extend: (_name, proto) => function C() { Object.assign(this, proto); } };
    global.sap = { ui: { define: (_deps, factory) => { Controller = factory(...doubles(Base, { get })); } } };
    jest.isolateModules(() => require(PM + file));
    delete global.sap;
    const models = {};
    const c = new Controller();
    Object.assign(c, {
        getView: () => ({ setModel: (m, name) => { models[name] = m; }, getModel: (name) => models[name] }),
        getOwnerComponent: () => ({ getRouter: () => ({ getRoute: () => null }), setModel: jest.fn(), getModel: (name) => (name === 'pmPrefillOrderNotif' && prefill ? { getData: () => prefill } : null) }),
        getText: (_k, args, fallback) => fallback.replace(/\{(\d)\}/g, (_m, i) => args[i]), trackInput: jest.fn()
    });
    c.onInit();
    return { c, model: models[modelName], get, form: () => models[modelName].data.form };
}
const settle = async () => { for (let i = 0; i < 5; i += 1) await new Promise((resolve) => setImmediate(resolve)); };
const change = (value) => ({ getParameter: () => value });
const picked = (key) => ({ getParameter: () => ({ getKey: () => key }) });

const NOTIFICATION = { code: '10050929', notificationType: 'BD', orderType: 'ZBDN', name: 'Pump leaks', plant: '1120', equipment: '10002347', functionalLocation: 'FL1', workCenter: 'MECH', workCenterPlant: '1120', priority: '2' };
const PUMP = { code: '10002347', name: 'Pump', plant: '1120', planningPlant: '1120', workCenter: 'MECH', workCenterPlant: '1120', functionalLocation: 'FL1', functionalLocationName: 'Hall' };
const MOTOR = { code: '10002348', name: 'Motor', plant: '1130', planningPlant: '1130', workCenter: 'ELEC', workCenterPlant: '1130', functionalLocation: '', functionalLocationName: '' };

describe('Create Maintenance Order fills what SAP knows', () => {
    const openOrder = (answers = {}, prefill = null) => open('maintenance-order/controller/CreateMaintenanceOrder.controller.js', 'pmCreateOrderView',
        (Base, client) => [Base, Model, { show: jest.fn() }, {}, client, { can: () => true }, {}], {
            getValueHelps: { orderTypes: [{ code: 'ZBDN', name: 'Breakdown' }], priorities: [{ code: '2', name: 'High' }] },
            searchNotifications: [NOTIFICATION], searchEquipment: [PUMP, MOTOR],
            searchPlants: [{ code: '1120', name: 'Works' }, { code: '1130', name: 'Other' }], searchWorkCenters: [{ code: 'MECH', name: 'Mechanics' }], ...answers
        }, prefill);
    const FILLED = { maintenanceOrderType: 'ZBDN', mainWorkCenter: 'MECH', maintenancePlanningPlant: '1120', maintenancePlant: '1120', equipment: '10002347', functionalLocation: 'FL1', maintPriority: '2', maintenanceOrderDesc: 'Pump leaks' };

    test('a typed notification fills every field, and names stand beside the codes', async () => {
        const { c, model, form } = openOrder();
        form().maintenanceNotification = '000010050929';
        c.onNotificationChange(change('000010050929'));
        await settle();
        expect(form()).toMatchObject(FILLED);
        expect(model.data).toMatchObject({ selectedWorkCenterName: 'MECH — Mechanics', selectedPlanPlantName: '1120 — Works', selectedMaintPlantName: '1120 — Works', filledFromText: expect.stringContaining('10050929') });
    });

    test('a notification handed over by its detail screen gets order type and work center by its number', async () => {
        const { c, form } = openOrder({}, { code: '10050929', name: 'Pump leaks', plant: '1120', equipment: '10002347', functionalLocation: 'FL1', priority: '2' });
        c._onRouteMatched();
        await settle();
        expect(form()).toMatchObject(FILLED);
    });

    test.each([
        ['an order type the plant does not have', { orderType: 'PM01' }, { maintenanceOrderType: '', mainWorkCenter: 'MECH' }],
        ['no order type in the customizing', { orderType: '' }, { maintenanceOrderType: '' }],
        ['a work center of another plant', { workCenterPlant: '1130', equipment: '' }, { mainWorkCenter: '' }],
        ['no work center: the equipment has one', { workCenter: '', workCenterPlant: '' }, { mainWorkCenter: 'MECH' }]
    ])('notification with %s', async (_name, change1, expected) => {
        const { c, model, form } = openOrder();
        model.data.notificationSuggestions = [{ ...NOTIFICATION, ...change1 }];
        c.onSelectNotification(picked('10050929'));
        await settle();
        expect(form()).toMatchObject(expected);
    });

    test('order type and work center the user entered stay', async () => {
        const { c, model, form } = openOrder({ getValueHelps: { orderTypes: [{ code: 'ZBDN', name: '' }, { code: 'ZCAL', name: '' }], priorities: [] } });
        Object.assign(form(), { maintenanceOrderType: 'ZCAL', mainWorkCenter: 'INST' });
        model.data.notificationSuggestions = [NOTIFICATION];
        c.onSelectNotification(picked('10050929'));
        await settle();
        expect(form()).toMatchObject({ maintenanceOrderType: 'ZCAL', mainWorkCenter: 'INST', equipment: '10002347' });
    });

    test('typed equipment fills plants, work center and location; the next equipment replaces them all', async () => {
        const { c, get, form } = openOrder();
        c.onEquipmentChange(change('10002347'));
        await settle();
        expect(form()).toMatchObject({ maintenancePlanningPlant: '1120', maintenancePlant: '1120', mainWorkCenter: 'MECH', functionalLocation: 'FL1' });
        expect(c._equipmentSearchPlant()).toBe('');
        c.onEquipmentChange(change('10002348'));
        expect(form()).toMatchObject({ mainWorkCenter: '', functionalLocation: '' });
        await settle();
        expect(form()).toMatchObject({ maintenancePlanningPlant: '1130', maintenancePlant: '1130', mainWorkCenter: 'ELEC', functionalLocation: '' });
        expect(get.mock.calls.some(([url]) => url.includes("getValueHelps(plant='1130')"))).toBe(true);
    });

    test('plant, work center and location the user entered stay when equipment is picked', async () => {
        const { c, model, form } = openOrder();
        Object.assign(form(), { maintenancePlanningPlant: '1110', maintenancePlant: '1110', mainWorkCenter: 'INST', functionalLocation: 'MINE' });
        model.data.equipmentSuggestions = [PUMP];
        c.onSelectEquipment(picked('10002347'));
        c.onEquipmentChange(change('10002347')); // UI5 also fires "change" after a pick
        await settle();
        expect(form()).toMatchObject({ equipment: '10002347', maintenancePlanningPlant: '1110', maintenancePlant: '1110', mainWorkCenter: 'INST', functionalLocation: 'MINE' });
        expect(c._equipmentSearchPlant()).toBe('1110');
    });

    test('a notification that is not found keeps the equipment the user picked', async () => {
        const { c, form } = openOrder({ searchNotifications: [] });
        c.onEquipmentChange(change('10002347'));
        await settle();
        c.onNotificationChange(change('999'));
        await settle();
        expect(form()).toMatchObject({ equipment: '10002347', mainWorkCenter: 'MECH' });
    });

    test('a failed read, or an answer after Reset, fills nothing', async () => {
        const failing = openOrder({ searchEquipment: () => Promise.reject(new Error('SAP is down')) });
        failing.c.onEquipmentChange(change('10002347'));
        await settle();
        expect(failing.form()).toMatchObject({ equipment: '10002347', mainWorkCenter: '' });
        const { c, form } = openOrder();
        c.onEquipmentChange(change('10002347'));
        c.onResetForm();
        await settle();
        expect(form()).toMatchObject({ equipment: '', mainWorkCenter: '', maintenancePlanningPlant: '' });
    });

    test('order types of a plant that changed meanwhile are ignored', async () => {
        const late = {};
        const { c, model, form } = openOrder({ getValueHelps: (url) => (url.includes("'1110'") ? new Promise((resolve) => { late.resolve = resolve; }) : { orderTypes: [{ code: 'ZBDN', name: '' }], priorities: [] }) });
        c._loadValueHelps('1110');
        form().maintenancePlanningPlant = '1120';
        c._loadValueHelps('1120');
        await settle();
        late.resolve({ orderTypes: [{ code: 'OLD', name: '' }], priorities: [] });
        await settle();
        expect(model.data.orderTypes.map((t) => t.code)).toEqual(['ZBDN']);
    });
});

describe('Create Maintenance Notification fills what SAP knows', () => {
    const openNotification = (answers = {}) => open('maintenance-notification/controller/CreateMaintenanceNotification.controller.js', 'pmCreateNotifView',
        (Base, client) => [Base, Model, { error: jest.fn() }, { show: jest.fn() }, {}, {}, {}, {}, {}, {}, () => 'id', client,
            { canCreateMaintenanceNotification: () => true }, { encodeODataString: (v) => `'${v}'` }],
        { searchEquipment: [PUMP, MOTOR], searchPlants: [{ code: '1120', name: 'Works' }, { code: '1130', name: 'Other' }], ...answers });

    test.each([
        [['CN', 'BD', 'M1'], 'BD'],
        [['CN', 'M1'], 'CN']
    ])('types %j: %s is proposed, also after Reset', async (codes, expected) => {
        const { c, form } = openNotification({ getValueHelps: { notificationTypes: codes.map((code) => ({ code, name: code })), priorities: [] } });
        await c._loadValueHelps();
        expect(form().notificationType).toBe(expected);
        form().notificationType = 'M1';
        c.onResetForm();
        expect(form().notificationType).toBe(expected);
    });

    test('equipment fills the plant, and the next equipment replaces it', async () => {
        const { c, model, get, form } = openNotification();
        c.onEquipmentChange(change('10002347'));
        await settle();
        expect(form()).toMatchObject({ equipment: '10002347', plant: '1120', functionalLocation: 'FL1' });
        expect(model.data.selectedPlantName).toBe('1120 — Works');
        c.onPlantChange(change('1120')); // the same plant does not clear the equipment it came from
        expect(form().equipment).toBe('10002347');
        c.onResetForm();
        c.onEquipmentChange(change('10002347'));
        await settle();
        c.onEquipmentChange(change('10002348'));
        expect(get.mock.calls.at(-1)[0]).toContain("plant=''");
        await settle();
        expect(form()).toMatchObject({ equipment: '10002348', plant: '1130' });
    });

    test('a plant the user entered limits the search and stays; another plant clears the equipment', async () => {
        const { c, get, form } = openNotification();
        c.onPlantChange(change('1110'));
        c.onEquipmentChange(change('10002347'));
        expect(get.mock.calls.at(-1)[0]).toContain("plant='1110'");
        await settle();
        expect(form()).toMatchObject({ equipment: '10002347', plant: '1110' });
        c.onPlantChange(change('1130'));
        expect(form()).toMatchObject({ equipment: '', plant: '1130' });
    });
});
