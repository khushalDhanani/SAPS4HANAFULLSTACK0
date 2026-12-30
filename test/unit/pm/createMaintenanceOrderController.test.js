'use strict';

const { realBlockSubmit } = require('../helpers/realBlockSubmit');

const NOT_CONFIRMED = 'SAP did not confirm saving the change to maintenance order 4000001, so it is NOT confirmed. Check it in SAP before trying again.';

describe('CreateMaintenanceOrder', () => {
    function openCreate(post, notification = '') {
        let Controller;
        const client = { get: jest.fn().mockResolvedValue({}), post };
        const toast = { show: jest.fn() };
        const box = { error: jest.fn(), warning: jest.fn() };
        const Base = { extend: (_name, proto) => function C() { Object.assign(this, proto); } };
        global.sap = { ui: { define: (_deps, factory) => { Controller = factory(Base, class {}, toast, {}, client, {}, box); } } };
        jest.isolateModules(() => require('../../../app/fiori-app/webapp/modules/pm/maintenance-order/controller/CreateMaintenanceOrder.controller.js'));
        delete global.sap;
        const data = { '/form': { maintenanceOrderType: 'ZBDN', maintenanceOrderDesc: 'x', maintenancePlanningPlant: '1120', mainWorkCenter: 'MECH', maintPriority: '2', maintenanceNotification: notification } };
        const model = { getProperty: (p) => data[p], setProperty: (p, v) => { data[p] = v; } };
        const c = new Controller();
        Object.assign(c, {
            getView: () => ({ getModel: () => model }), getOwnerComponent: () => null, getText: (_k, args, f) => f.replace(/\{(\d)\}/g, (_m, i) => args[i]),
            blockSubmitIfNotConfirmed: realBlockSubmit(), _canCreateOrder: () => true, trackInput: jest.fn(), _loadValueHelps: jest.fn()
        });
        return { c, data, toast, box };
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

    const takeOver = (c) => {
        c.getOwnerComponent = () => ({ getModel: () => ({ getData: () => ({ code: '10050930', name: 'Second', plant: '1120' }) }), setModel: jest.fn() });
        c._onRouteMatched();
    };

    test('after a lost connection, a notification taken over starts an empty form with a new key', async () => {
        const { c, data } = openCreate(jest.fn().mockRejectedValue(new TypeError('Failed to fetch')));
        c.onResetForm();
        Object.assign(data['/form'] || {}, { equipment: 'EQ1', functionalLocation: 'FL1' });
        const key = data['/idempotencyKey'];
        takeOver(c);
        expect(data['/idempotencyKey']).not.toBe(key);
        expect(data['/form']).toMatchObject({ equipment: '', functionalLocation: '' });
        expect(data['/form/maintenanceNotification']).toBe('10050930');
    });

    test.each([
        ['success', (o) => o.resolve({ maintenanceOrder: '4000001', maintenanceNotification: '' })],
        ['not confirmed', (o) => o.reject(new Error(NOT_CONFIRMED))]
    ])('a late answer (%s) does not touch the next form, and the user still sees it', async (_name, answer) => {
        const late = {};
        const { c, data, toast, box } = openCreate(jest.fn(() => new Promise((resolve, reject) => Object.assign(late, { resolve, reject }))), '10050929');
        c.onSubmit();
        takeOver(c);
        expect(data['/busy']).toBe(false);
        answer(late);
        await new Promise((resolve) => setImmediate(resolve));
        expect(data).toMatchObject({ '/submitBlocked': false, '/errorText': '', '/successText': '' });
        expect(toast.show.mock.calls.length + box.error.mock.calls.length).toBeGreaterThan(0);
    });

    test('Reset clears the names beside the codes', () => {
        const { c, data } = openCreate(jest.fn());
        Object.assign(data, { '/selectedEquipName': 'EQ1 — Pump', '/selectedFlName': 'FL1 — Hall', '/selectedWorkCenterName': 'MECH — Mechanics' });
        c.onResetForm();
        expect(data).toMatchObject({ '/selectedEquipName': '', '/selectedFlName': '', '/selectedWorkCenterName': '' });
    });
});
