'use strict';

const { realBlockSubmit } = require('../helpers/realBlockSubmit');

const FILE = '../../../app/fiori-app/webapp/modules/pm/maintenance-notification/controller/CreateMaintenanceNotification.controller.js';
const NOT_CONFIRMED = 'SAP may have saved notification 10000001, but it is NOT confirmed. Check it in SAP before creating it again.';

class Model {
    constructor(data) { this.data = data; }
    getProperty(path) { return path.split('/').slice(1).reduce((o, k) => (o === undefined || o === null ? undefined : o[k]), this.data); }
    setProperty(path, value) {
        const keys = path.split('/').slice(1);
        const last = keys.pop();
        keys.reduce((o, k) => o[k], this.data)[last] = value;
    }
}

describe('CreateMaintenanceNotification: one form creates one notification', () => {
    const box = { error: jest.fn() };
    let keys = 0;

    function open(post) {
        let Controller;
        const client = { get: jest.fn().mockResolvedValue({ value: [] }), post };
        const Base = { extend: (_name, proto) => function C() { Object.assign(this, proto); } };
        const doubles = [Base, Model, box, { show: jest.fn() }, {}, {}, {}, {}, {}, {}, () => `id-${keys += 1}`, client,
            { canCreateMaintenanceNotification: () => true }, { encodeODataString: (v) => `'${v}'` }];
        global.sap = { ui: { define: (_deps, factory) => { Controller = factory(...doubles); } } };
        jest.isolateModules(() => require(FILE));
        delete global.sap;
        const models = {};
        const c = new Controller();
        const navTo = jest.fn();
        Object.assign(c, {
            navTo,
            getView: () => ({ setModel: (m, name) => { models[name] = m; }, getModel: (name) => models[name] }),
            getOwnerComponent: () => ({ getRouter: () => ({ getRoute: () => null, navTo }), getModel: () => null }),
            getText: (_k, _a, fallback) => fallback, blockSubmitIfNotConfirmed: realBlockSubmit(), trackInput: jest.fn()
        });
        c.onInit();
        const model = models.pmCreateNotifView;
        const fill = () => Object.assign(model.data.form, { notificationType: 'M1', description: 'Pump', plant: '1120', equipment: 'EQ1', reportedBy: 'E2E' });
        fill();
        return { c, model, post, fill, client };
    }

    beforeEach(() => { box.error.mockClear(); });
    afterEach(() => { delete global.window; });

    test.each([
        ['a success', () => Promise.resolve({ notificationNumber: '10000001' })],
        ['a not confirmed answer', () => Promise.reject(new Error(NOT_CONFIRMED))]
    ])('after %s the form cannot be sent again; opening the page again gives an empty form', async (_name, answer) => {
        const { c, model, post, fill } = open(jest.fn(answer));
        const firstKey = model.data.form.requestKey;
        await c.onSubmit();
        expect(model.data.submitBlocked).toBe(true);
        await c.onSubmit();
        expect(post).toHaveBeenCalledTimes(1);

        c._onRouteMatched();
        expect(model.data).toMatchObject({ submitBlocked: false, form: { description: '', plant: '', equipment: '' } });
        expect(model.data.form.requestKey).not.toBe(firstKey);
        fill();
        await c.onSubmit();
        expect(post).toHaveBeenCalledTimes(2);
    });

    test.each([
        ['a refusal by SAP', Object.assign(new Error('Notification is locked'), { status: 400 })],
        ['a lost connection', new TypeError('Failed to fetch')]
    ])('after %s the input stays and the same key is sent again', async (_name, error) => {
        const { c, model, post } = open(jest.fn().mockRejectedValue(error));
        await c.onSubmit();
        c._onRouteMatched();
        await c.onSubmit();
        expect(model.data.form.description).toBe('Pump');
        expect(post.mock.calls[1][1].requestKey).toBe(post.mock.calls[0][1].requestKey);
        expect(box.error).toHaveBeenCalledWith(error.message);
    });

    const takeOver = (c) => {
        const store = { pmPrefillNotifEquip: JSON.stringify({ plant: '1130', equipment: 'EQ2', equipmentName: 'Motor' }) };
        global.window = { sessionStorage: { getItem: (k) => store[k], removeItem: (k) => { delete store[k]; } } };
        c._onRouteMatched();
    };

    test('an equipment taken over from the equipment list survives the reset of a finished form', async () => {
        const { c, model } = open(jest.fn().mockResolvedValue({ notificationNumber: '10000001' }));
        await c.onSubmit();
        takeOver(c);
        expect(model.data).toMatchObject({ selectedEquipName: 'EQ2 — Motor', form: { description: '', plant: '1130', equipment: 'EQ2' } });
    });

    test('after a lost connection, an equipment taken over starts an empty form with a new key', async () => {
        const { c, model } = open(jest.fn().mockRejectedValue(new TypeError('Failed to fetch')));
        const key = model.data.form.requestKey;
        model.data.form.functionalLocation = 'FL1';
        await c.onSubmit();
        takeOver(c);
        expect(model.data.form).toMatchObject({ description: '', equipment: 'EQ2', functionalLocation: '' });
        expect(model.data.form.requestKey).not.toBe(key);
    });

    test('a key the server used for another notification turns Create off', async () => {
        const { c, model } = open(jest.fn().mockRejectedValue(Object.assign(new Error('Already saved'), { status: 409, code: 'REQUEST_ALREADY_SAVED' })));
        await c.onSubmit();
        expect(model.data.submitBlocked).toBe(true);
    });

    test.each([
        ['success', (o) => o.resolve({ notificationNumber: '10000001' }), 0],
        ['not confirmed', (o) => o.reject(new Error(NOT_CONFIRMED)), 1]
    ])('a late answer (%s) does not touch the next form', async (_name, answer, boxes) => {
        const late = {};
        const { c, model } = open(jest.fn(() => new Promise((resolve, reject) => Object.assign(late, { resolve, reject }))));
        const sent = c.onSubmit();
        takeOver(c);
        model.data.form.description = 'Second';
        expect(model.data.busy).toBe(false);
        answer(late);
        await sent;
        expect(model.data).toMatchObject({ submitBlocked: false, errorText: '', successText: '', form: { description: 'Second', equipment: 'EQ2' } });
        expect(box.error).toHaveBeenCalledTimes(boxes);
        expect(c.navTo).not.toHaveBeenCalled();
    });

    test('a plant name that arrives after Reset is not shown', async () => {
        const { c, model, client } = open(jest.fn());
        client.get.mockResolvedValue({ value: [{ code: '1130', name: 'Plant' }] });
        takeOver(c);
        c.onResetForm();
        await new Promise((resolve) => setImmediate(resolve));
        expect(model.data.selectedPlantName).toBe('');
        takeOver(c);
        await new Promise((resolve) => setImmediate(resolve));
        expect(model.data.selectedPlantName).toBe('1130 — Plant');
    });

    test('Reset clears the block and the names of plant and equipment', () => {
        const { c, model } = open(jest.fn());
        Object.assign(model.data, { submitBlocked: true, selectedPlantName: '1120 — Plant', selectedEquipName: 'EQ1 — Pump' });
        c.onResetForm();
        expect(model.data).toMatchObject({ submitBlocked: false, selectedPlantName: '', selectedEquipName: '' });
    });
});
