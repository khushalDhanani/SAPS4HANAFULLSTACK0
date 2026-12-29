'use strict';

// Create Maintenance Order: commit/rollback, missing number, unanswered commit, read-back and plant scope.
// Mocked RFC and OData only; no SAP call. Order numbers and plants are test fixtures, not real SAP data.

const { MaintenanceOrderAdapter } = require('../../../srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter');
const { assertCreatePlants } = require('../../../srv/pm/maintenance-order/service');

const INPUT = {
    maintenanceOrderType: 'pm01',
    maintenanceOrderDesc: 'Pump leaks',
    maintenancePlanningPlant: '1120',
    mainWorkCenter: 'wc01'
};

function setup({ maintain, commit, readBack = [{ MaintenanceOrder: '004000000001', MaintenanceOrderType: 'PM01', MaintenanceOrderDesc: 'Pump leaks' }] } = {}) {
    const calls = [];
    const call = jest.fn(async (fm, params) => {
        calls.push(fm);
        if (fm === 'BAPI_ALM_ORDER_MAINTAIN') return maintain ? maintain(params) : { RETURN: [], ET_NUMBERS: [{ AUFNR_NEW: '004000000001' }] };
        if (fm === 'BAPI_TRANSACTION_COMMIT') return commit ? commit() : { RETURN: [] };
        return {};
    });
    const rfc = { session: jest.fn(async (fn) => fn(call)) };
    const client = {
        get: jest.fn(async (url) => ({ data: { d: { results: decodeURIComponent(url).includes('MaintenanceOrder eq') ? readBack : [] } } }))
    };
    const adapter = new MaintenanceOrderAdapter({ client, rfc });
    return { adapter, call, calls, client, rfc };
}

describe('MaintenanceOrderAdapter.create', () => {
    test('saves, commits with WAIT and returns the read-back order', async () => {
        const { adapter, call, calls, client } = setup();
        const order = await adapter.create(INPUT);
        expect(calls).toEqual(['BAPI_ALM_ORDER_MAINTAIN', 'BAPI_TRANSACTION_COMMIT']);
        expect(call).toHaveBeenCalledWith('BAPI_TRANSACTION_COMMIT', { WAIT: 'X' });
        const header = call.mock.calls[0][1].IT_HEADER[0];
        expect(header).toMatchObject({ ORDER_TYPE: 'PM01', PLANPLANT: '1120', PLANT: '1120', MN_WK_CTR: 'WC01' });
        expect(client.get.mock.calls.map(([u]) => decodeURIComponent(u)).some((u) => u.includes("MaintenanceOrder eq '004000000001'") && u.includes('sap-language=EN'))).toBe(true);
        expect(order.maintenanceOrder).toBeTruthy();
    });

    test('a chosen notification is linked with CREATETONOTIF and its number in positions 13-24 of the key', async () => {
        const { adapter, call } = setup({ readBack: [{ MaintenanceOrder: '004000000001', MaintenanceNotification: '000010050929' }] });
        const order = await adapter.create({ ...INPUT, maintenanceNotification: '10050929' });
        const { IT_METHODS, IT_HEADER } = call.mock.calls[0][1];
        expect(IT_METHODS.map((m) => [m.OBJECTTYPE, m.METHOD, m.OBJECTKEY])).toEqual([
            ['HEADER', 'CREATETONOTIF', '%00000000001000010050929'],
            ['OPERATION', 'CREATE', '%000000000010010'],
            ['', 'SAVE', '%00000000001']
        ]);
        expect(IT_HEADER[0]).not.toHaveProperty('NOTIF_NO');
        expect(order.maintenanceNotification).toBe('10050929');
    });

    test('without a notification the order is a plain CREATE', async () => {
        const { adapter, call } = setup();
        await adapter.create(INPUT);
        expect(call.mock.calls[0][1].IT_METHODS[0]).toMatchObject({ METHOD: 'CREATE', OBJECTKEY: '%00000000001' });
    });

    test('runs as the signed-in user: no system credentials are requested', async () => {
        const { adapter, rfc } = setup();
        await adapter.create(INPUT);
        const options = rfc.session.mock.calls[0][1];
        expect(options && options.allowSystemCredentials).toBeFalsy();
    });

    test('rejects missing required fields, including the work center, before calling SAP', async () => {
        const { adapter, calls } = setup();
        await expect(adapter.create({ ...INPUT, mainWorkCenter: '' })).rejects.toMatchObject({ status: 400 });
        expect(calls).toEqual([]);
    });

    test('a BAPI error rolls back and does not commit', async () => {
        const { adapter, calls } = setup({ maintain: () => ({ RETURN: [{ TYPE: 'E', MESSAGE: 'Work center WC01 does not exist' }] }) });
        await expect(adapter.create(INPUT)).rejects.toMatchObject({ status: 400, message: 'Work center WC01 does not exist' });
        expect(calls).toEqual(['BAPI_ALM_ORDER_MAINTAIN', 'BAPI_TRANSACTION_ROLLBACK']);
    });

    test('no order number rolls back and never reports success', async () => {
        const { adapter, calls } = setup({ maintain: () => ({ RETURN: [], ET_NUMBERS: [] }) });
        await expect(adapter.create(INPUT)).rejects.toMatchObject({ status: 502, code: 'SAP_MISSING_ORDER_NO' });
        expect(calls).toEqual(['BAPI_ALM_ORDER_MAINTAIN', 'BAPI_TRANSACTION_ROLLBACK']);
    });

    test('an unanswered commit returns 504 naming the order, so the user does not create it twice', async () => {
        const timeout = Object.assign(new Error('RFC call to BAPI_TRANSACTION_COMMIT timed out'), { status: 504, code: 'RFC_TIMEOUT', timedOut: true });
        const { adapter } = setup({ commit: () => { throw timeout; } });
        await expect(adapter.create(INPUT)).rejects.toMatchObject({
            status: 504, code: 'SAP_WRITE_NOT_CONFIRMED', maintenanceOrder: '004000000001'
        });
    });

    test('a committed order that is not found on read-back is not reported as created', async () => {
        const { adapter } = setup({ readBack: [] });
        await expect(adapter.create(INPUT)).rejects.toMatchObject({ status: 502, code: 'SAP_READBACK_UNCONFIRMED', maintenanceOrder: '004000000001' });
    });
});

describe('createOrder plant scope', () => {
    const user = ({ admin = false, plants } = {}) => ({ is: (r) => admin && r === 'Admin', attr: plants ? { Plant: plants } : {} });

    test('allows plants in scope and any plant for Admin', () => {
        expect(() => assertCreatePlants(INPUT, user({ plants: ['1120'] }))).not.toThrow();
        expect(() => assertCreatePlants({ ...INPUT, maintenancePlant: '1130' }, user({ admin: true }))).not.toThrow();
    });

    test('refuses a planning or maintenance plant outside the scope with 403', () => {
        expect(() => assertCreatePlants(INPUT, user({ plants: ['1130'] }))).toThrow(expect.objectContaining({ status: 403 }));
        expect(() => assertCreatePlants({ ...INPUT, maintenancePlant: '1130' }, user({ plants: ['1120'] })))
            .toThrow(expect.objectContaining({ status: 403 }));
    });

    test('refuses a user with no plant scope', () => {
        expect(() => assertCreatePlants(INPUT, user())).toThrow(expect.objectContaining({ status: 403 }));
    });
});
