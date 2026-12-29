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
        Object.assign(c, {
            getView: () => ({ setModel: (m, name) => { models[name] = m; }, getModel: (name) => models[name] }),
            getOwnerComponent: () => ({ getRouter: () => ({ getRoute: () => null, navTo: jest.fn() }), getModel: () => null }),
            getText: (_k, _a, fallback) => fallback, blockSubmitIfNotConfirmed: realBlockSubmit()
        });
        c.onInit();
        const model = models.pmCreateNotifView;
        const fill = () => Object.assign(model.data.form, { notificationType: 'M1', description: 'Pump', plant: '1120', equipment: 'EQ1', reportedBy: 'E2E' });
        fill();
        return { c, model, post, fill };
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

    test('an equipment taken over from the equipment list survives the reset of a finished form', async () => {
        const { c, model } = open(jest.fn().mockResolvedValue({ notificationNumber: '10000001' }));
        await c.onSubmit();
        const store = { pmPrefillNotifEquip: JSON.stringify({ plant: '1130', equipment: 'EQ2', equipmentName: 'Motor' }) };
        global.window = { sessionStorage: { getItem: (k) => store[k], removeItem: (k) => { delete store[k]; } } };
        c._onRouteMatched();
        expect(model.data).toMatchObject({ selectedEquipName: 'EQ2 — Motor', form: { description: '', plant: '1130', equipment: 'EQ2' } });
    });

    test('Reset clears the block and the names of plant and equipment', () => {
        const { c, model } = open(jest.fn());
        Object.assign(model.data, { submitBlocked: true, selectedPlantName: '1120 — Plant', selectedEquipName: 'EQ1 — Pump' });
        c.onResetForm();
        expect(model.data).toMatchObject({ submitBlocked: false, selectedPlantName: '', selectedEquipName: '' });
    });
});
