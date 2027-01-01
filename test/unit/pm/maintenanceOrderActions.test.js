'use strict';

const { MaintenanceOrderAdapter } = require('../../../srv/integration/s4hana/pm/maintenance-order/MaintenanceOrderAdapter');
const { unansweredWrite } = require('../../../srv/integration/s4hana/S4HttpErrors');

const ORDER = '4000001';
const ORDER_KEY = '000004000001';
const results = (rows) => ({ data: { d: { results: rows } } });

/** SAP answers: order detail from `detail`, value helps from `rows`; BAPI answers from `bapi` / `commit`. */
function setup({ detail = { MaintenanceOrder: ORDER_KEY, CompanyCode: '1000' }, rows = [], bapi = { RETURN: [] }, commit = { RETURN: [] } } = {}) {
    const client = {
        get: jest.fn(async (url) => (/MaintenanceOrder\('/.test(url) ? { data: { d: detail } } : results(rows))),
        post: jest.fn().mockResolvedValue({})
    };
    const call = jest.fn(async (fm) => (fm === 'BAPI_ALM_ORDER_MAINTAIN' ? bapi : fm === 'BAPI_TRANSACTION_COMMIT' ? commit : {}));
    const rfc = { session: jest.fn((fn) => fn(call)), call: jest.fn().mockResolvedValue({ DATA: [] }) };
    return { client, call, rfc, adapter: new MaintenanceOrderAdapter({ client, rfc }) };
}
const calledFunctions = (call) => call.mock.calls.map(([fm]) => fm);
const lastUrl = (client) => decodeURIComponent(client.get.mock.calls.at(-1)[0]);

describe('MaintenanceOrderAdapter.getDetail', () => {
    test('maps header, operations and components, without leading zeros, and reads no partners', async () => {
        const { adapter, client } = setup({
            detail: {
                MaintenanceOrder: ORDER_KEY, MaintenancePlant: '1120', CostCenter: '0000101120', ControllingArea: '1000',
                to_MaintenanceOrderOperation: { results: [{
                    MaintenanceOrderOperation: '0010', OperationControlKey: 'PM01', WorkCenter: 'MECH ', Plant: '1120',
                    OperationDescription: 'Check pump', MaintOrderOperationDuration: '2.0', MaintOrdOperationDurationUnit: 'H',
                    ActualWorkQuantity: '1.5', SystemStatusText: 'REL',
                    to_MaintOrderOpComponent_2: { results: [{
                        MaintenanceOrderComponent: '0001', Product: 'SEAL-1', MaintOrdOpCompRequiredQuantity: '3', BaseUnit: 'EA',
                        QuantityWithdrawnInBaseUnit: '1', MaintOrderOpComponentPrice: '10.00', MaintOrdOpComponentCurrency: 'INR'
                    }] }
                }] },
                to_MaintenanceOrderPartner: { results: [{ PartnerFunction: 'VW', Partner: '77', PartnerName: 'Planner' }] }
            }
        });
        const out = await adapter.getDetail(ORDER_KEY);
        expect(client.get.mock.calls[0][0]).toContain(`MaintenanceOrder('${ORDER}')`);
        expect(client.get.mock.calls[0][0]).not.toContain('Partner');
        expect(client.get.mock.calls[0][0]).toContain('&sap-language=EN');
        expect(out).toMatchObject({ maintenanceOrder: ORDER, costCenter: '101120', controllingArea: '1000' });
        expect(out.operations).toEqual([expect.objectContaining({ operation: '0010', workCenter: 'MECH', duration: '2.0 H', actualWork: '1.5' })]);
        expect(out.components).toEqual([expect.objectContaining({
            operation: '0010', product: 'SEAL-1', requiredQuantity: '3 EA', withdrawnQuantity: '1 EA', price: '10.00 INR'
        })]);
        expect(out).not.toHaveProperty('partners');
    });

    test('an order without operations or components gives empty lists', async () => {
        const out = await setup().adapter.getDetail(ORDER);
        expect(out).toMatchObject({ operations: [], components: [] });
    });

    test.each([
        ['REL  MANC NMAT', true, true],
        ['CRTD MANC PREL', false, false],
        ['CRTD', false, false],
        ['TECO', false, false],
        ['CLSD', false, false],
        ['REL TECO', true, false],
        ['REL CLSD', true, false],
        ['REL LKD', true, false],
        ['REL DLFL', true, false],
        ['', false, false]
    ])('status "%s": released %s, components allowed %s', async (SystemStatusText, isReleased, componentsAllowed) => {
        const out = await setup({ detail: { MaintenanceOrder: ORDER_KEY, SystemStatusText } }).adapter.getDetail(ORDER);
        expect(out).toMatchObject({ isReleased, componentsAllowed });
    });

    test('an operation without quantities shows them empty, not "undefined"', async () => {
        const out = await setup({ detail: {
            MaintenanceOrder: ORDER_KEY,
            to_MaintenanceOrderOperation: { results: [{ to_MaintOrderOpComponent_2: { results: [{}] } }] }
        } }).adapter.getDetail(ORDER);
        expect(out.operations[0]).toMatchObject({ duration: '', actualWork: '' });
        expect(out.components[0]).toMatchObject({ requiredQuantity: '', withdrawnQuantity: '', price: '' });
    });

    test('refuses an empty number, reports an unknown order as 404 and keeps the SAP status', async () => {
        const empty = setup();
        await expect(empty.adapter.getDetail('000')).rejects.toMatchObject({ status: 400 });
        expect(empty.client.get).not.toHaveBeenCalled();
        await expect(setup({ detail: null }).adapter.getDetail(ORDER)).rejects.toMatchObject({ status: 404 });
        const down = setup();
        down.client.get.mockRejectedValue(Object.assign(new Error('no route'), { status: 503 }));
        await expect(down.adapter.getDetail(ORDER)).rejects.toMatchObject({ status: 503 });

        // The texts SAP Gateway sends with 404: an unknown key, and a service that is not active.
        down.client.get.mockRejectedValue(Object.assign(new Error("Resource not found for segment 'MaintenanceOrderType'"), { status: 404 }));
        await expect(down.adapter.getDetail(ORDER)).rejects.toMatchObject({ status: 404, message: `Maintenance Order ${ORDER} not found.` });
        down.client.get.mockRejectedValue(Object.assign(new Error('No service found for namespace'), { status: 404 }));
        await expect(down.adapter.getDetail(ORDER)).rejects.toMatchObject({ status: 404, message: expect.stringContaining('No service found') });
    });
});

describe('MaintenanceOrderAdapter changes through BAPI_ALM_ORDER_MAINTAIN', () => {
    const OPERATION = { maintenanceOrder: ORDER, operation: '20', controlKey: 'pm01', workCenter: 'mech', plant: '1120', description: 'x'.repeat(45) };
    const COMPONENT = { maintenanceOrder: ORDER, operation: '10', product: '4711', requiredQuantity: 2, unit: 'ea', plant: '1120', storageLocation: 'st01', itemCategory: 'l' };

    test('addOperation sends the padded keys, commits and returns the order read back from SAP', async () => {
        const { adapter, call, client } = setup();
        const out = await adapter.addOperation(OPERATION);
        expect(calledFunctions(call)).toEqual(['BAPI_ALM_ORDER_MAINTAIN', 'BAPI_TRANSACTION_COMMIT']);
        expect(call.mock.calls[0][1]).toEqual({
            IT_METHODS: [
                { REFNUMBER: '000001', OBJECTTYPE: 'OPERATION', METHOD: 'CREATE', OBJECTKEY: `${ORDER_KEY}0020` },
                { REFNUMBER: '000001', OBJECTTYPE: '', METHOD: 'SAVE', OBJECTKEY: ORDER_KEY }
            ],
            IT_OPERATION: [{ ACTIVITY: '0020', CONTROL_KEY: 'PM01', WORK_CNTR: 'MECH', PLANT: '1120', DESCRIPTION: 'x'.repeat(40) }]
        });
        expect(call.mock.calls[1][1]).toEqual({ WAIT: 'X' });
        expect(client.get).toHaveBeenCalled();
        expect(out.maintenanceOrder).toBe(ORDER);
    });

    test('addComponent pads a numeric material and sends the storage location only when given', async () => {
        const withStore = setup();
        await withStore.adapter.addComponent(COMPONENT);
        expect(withStore.call.mock.calls[0][1].IT_COMPONENT).toEqual([{
            ACTIVITY: '0010', MATERIAL: '000000000000004711', REQUIREMENT_QUANTITY: 2, REQUIREMENT_QUANTITY_UNIT: 'EA',
            PLANT: '1120', ITEM_CAT: 'L', STGE_LOC: 'ST01'
        }]);
        const without = setup();
        await without.adapter.addComponent({ ...COMPONENT, product: 'seal-1', storageLocation: '' });
        expect(without.call.mock.calls[0][1].IT_COMPONENT[0]).toMatchObject({ MATERIAL: 'SEAL-1' });
        expect(without.call.mock.calls[0][1].IT_COMPONENT[0]).not.toHaveProperty('STGE_LOC');
    });

    test.each(['1000', '2000'])('maintainAccountAssignment sets the cost center and one 100%% settlement rule in the company code of the order (%s)', async (companyCode) => {
        const { adapter, call } = setup({ detail: { MaintenanceOrder: ORDER_KEY, CompanyCode: companyCode } });
        await adapter.maintainAccountAssignment({ maintenanceOrder: ORDER, costCenter: '101120' });
        const payload = call.mock.calls[0][1];
        expect(payload.IT_HEADER).toEqual([{ ORDERID: ORDER_KEY, LOC_COMP_CODE: companyCode, COSTCENTER: '0000101120' }]);
        expect(payload.IT_SRULE).toEqual([{ SETTL_TYPE: 'FUL', PERCENTAGE: 100, COSTCENTER: '0000101120', COMP_CODE: companyCode }]);
    });

    test('maintainAccountAssignment writes nothing when SAP gives no company code or the read fails', async () => {
        const input = { maintenanceOrder: ORDER, costCenter: '101120' };
        const none = setup({ detail: { MaintenanceOrder: ORDER_KEY } });
        await expect(none.adapter.maintainAccountAssignment(input)).rejects.toMatchObject({ status: 502, message: expect.stringContaining('no company code') });
        expect(none.rfc.session).not.toHaveBeenCalled();
        const down = setup();
        down.client.get.mockRejectedValue(Object.assign(new Error('no route'), { status: 503 }));
        await expect(down.adapter.maintainAccountAssignment(input)).rejects.toMatchObject({ status: 503 });
        expect(down.rfc.session).not.toHaveBeenCalled();
    });

    test.each([
        ['addOperation', { ...OPERATION, operation: ' ' }],
        ['addOperation', { ...OPERATION, workCenter: '' }],
        ['addOperation', { ...OPERATION, controlKey: '' }],
        ['addOperation', { ...OPERATION, description: ' ' }],
        ['addComponent', { ...COMPONENT, requiredQuantity: 0 }],
        ['addComponent', { ...COMPONENT, requiredQuantity: 'abc' }],
        ['addComponent', { ...COMPONENT, product: '' }],
        ['addComponent', { ...COMPONENT, operation: '' }],
        ['addComponent', { ...COMPONENT, unit: '' }],
        ['addComponent', { ...COMPONENT, itemCategory: '' }],
        ['maintainAccountAssignment', { maintenanceOrder: ORDER, costCenter: '' }],
        ['maintainAccountAssignment', {}]
    ])('%s refuses incomplete input %j before calling SAP', async (method, input) => {
        const { adapter, rfc } = setup();
        await expect(adapter[method](input)).rejects.toMatchObject({ status: 400 });
        expect(rfc.session).not.toHaveBeenCalled();
    });

    test('a BAPI error rolls back, never commits and shows the SAP text', async () => {
        const { adapter, call } = setup({ bapi: { RETURN: [{ TYPE: 'E', MESSAGE: 'Order is locked' }] } });
        await expect(adapter.addOperation(OPERATION)).rejects.toMatchObject({ status: 400, message: 'Order is locked' });
        expect(calledFunctions(call)).toEqual(['BAPI_ALM_ORDER_MAINTAIN', 'BAPI_TRANSACTION_ROLLBACK']);
    });

    test('a failed rollback does not hide the SAP error', async () => {
        const { adapter, call } = setup({ bapi: { RETURN: [{ TYPE: 'E', MESSAGE: 'Order is locked' }] } });
        const answer = call.getMockImplementation();
        call.mockImplementation(async (fm) => { if (fm === 'BAPI_TRANSACTION_ROLLBACK') throw new Error('gone'); return answer(fm); });
        await expect(adapter.addOperation(OPERATION)).rejects.toThrow('Order is locked');
    });

    const NOT_CONFIRMED = { status: 504, code: 'SAP_WRITE_NOT_CONFIRMED', $sanitize: false, message: expect.stringMatching(/4000001.*NOT confirmed.*Check it in SAP before/) };

    test('a refused commit is reported as not confirmed', async () => {
        const { adapter, client } = setup({ commit: { RETURN: [{ TYPE: 'E', MESSAGE: 'no' }] } });
        await expect(adapter.addOperation(OPERATION)).rejects.toMatchObject(NOT_CONFIRMED);
        expect(client.get).not.toHaveBeenCalled();
    });

    test('a commit without an answer is not confirmed, but a timeout before the commit saved nothing', async () => {
        const timeoutOn = (name) => {
            const s = setup();
            const answer = s.call.getMockImplementation();
            s.call.mockImplementation(async (fm) => { if (fm === name) throw Object.assign(new Error('timed out'), { status: 504, code: 'RFC_TIMEOUT' }); return answer(fm); });
            return s.adapter;
        };
        await expect(timeoutOn('BAPI_TRANSACTION_COMMIT').addComponent(COMPONENT)).rejects.toMatchObject(NOT_CONFIRMED);
        await expect(timeoutOn('BAPI_ALM_ORDER_MAINTAIN').addComponent(COMPONENT)).rejects.toMatchObject({ message: 'timed out', code: 'RFC_TIMEOUT' });
    });

    test.each([
        ['addOperation', OPERATION],
        ['addComponent', COMPONENT],
        ['maintainAccountAssignment', { maintenanceOrder: ORDER, costCenter: '1' }],
        ['releaseOrder', ORDER]
    ])('%s says SAP saved the change when only the reload fails', async (method, input) => {
        const { adapter, client } = setup();
        if (method === 'maintainAccountAssignment') client.get.mockResolvedValueOnce({ data: { d: { CompanyCode: '1000' } } });
        client.get.mockRejectedValue(Object.assign(new Error('gateway down'), { status: 503 }));
        await expect(adapter[method](input)).rejects.toMatchObject({
            status: 502, code: 'SAP_READBACK_UNCONFIRMED', $sanitize: false, message: expect.stringMatching(/SAP saved the change.*Check it in SAP before/)
        });
    });
});

describe('MaintenanceOrderAdapter status changes', () => {
    test.each([
        ['releaseOrder', 'ReleaseMaintenanceOrder'],
        ['scheduleOrder', 'ScheduleMaintenanceOrder'],
        ['tecoOrder', 'SetMaintOrdToTechCompleted']
    ])('%s posts %s for the order and returns the order read back', async (method, functionImport) => {
        const { adapter, client } = setup();
        const out = await adapter[method](ORDER_KEY);
        expect(client.post).toHaveBeenCalledTimes(1);
        expect(decodeURIComponent(client.post.mock.calls[0][0])).toContain(`/${functionImport}?MaintenanceOrder='${ORDER}'`);
        expect(out.maintenanceOrder).toBe(ORDER);
    });

    test.each([
        ['000010050929', true],
        ['', false]
    ])('tecoOrder with linked notification "%s" asks SAP to complete it: %s', async (notification, asked) => {
        const { adapter, client } = setup();
        jest.spyOn(adapter, 'getDetail').mockResolvedValue({ maintenanceOrder: ORDER, maintenanceNotification: notification });
        await adapter.tecoOrder(ORDER);
        expect(client.post.mock.calls[0][0].includes('&AssignedMaintNotifIsToBeClosed=true&')).toBe(asked);
    });

    test('tecoOrder changes nothing in SAP when the order cannot be read first', async () => {
        const { adapter, client } = setup();
        jest.spyOn(adapter, 'getDetail').mockRejectedValue(Object.assign(new Error('gateway down'), { status: 503 }));
        await expect(adapter.tecoOrder(ORDER)).rejects.toMatchObject({ status: 503 });
        await expect(adapter.tecoOrder('')).rejects.toMatchObject({ status: 400 });
        expect(client.post).not.toHaveBeenCalled();
    });

    test('an empty number sends nothing, and an SAP refusal is passed on', async () => {
        const { adapter, client } = setup();
        await expect(adapter.releaseOrder('')).rejects.toMatchObject({ status: 400 });
        expect(client.post).not.toHaveBeenCalled();
        client.post.mockRejectedValue(Object.assign(new Error('not allowed'), { status: 403 }));
        await expect(adapter.releaseOrder(ORDER)).rejects.toMatchObject({ status: 403 });
        expect(client.get).not.toHaveBeenCalled();
    });

    test('an unanswered release keeps the "NOT confirmed" text', async () => {
        const { adapter, client } = setup();
        client.post.mockRejectedValue(unansweredWrite(Object.assign(new Error('timeout'), { code: 'ECONNABORTED' })));
        await expect(adapter.releaseOrder(ORDER)).rejects.toMatchObject({ code: 'SAP_WRITE_NOT_CONFIRMED', $sanitize: false, message: expect.stringContaining('NOT confirmed') });
    });
});

describe('MaintenanceOrderAdapter value helps', () => {
    test('priorities are the SAP texts of priority type PM, read once as the signed-in user', async () => {
        const { adapter, rfc } = setup();
        rfc.readTable = jest.fn().mockResolvedValue([{ PRIOK: '2', PRIOKX: '2-High' }, { PRIOK: '1', PRIOKX: '1-Very high' }, { PRIOK: '', PRIOKX: 'x' }]);
        const expected = [{ code: '1', name: 'Very high' }, { code: '2', name: 'High' }];
        expect((await adapter.getValueHelps('')).priorities).toEqual(expected);
        expect((await adapter.getValueHelps('')).priorities).toEqual(expected);
        expect(rfc.readTable.mock.calls).toEqual([['T356_T', ['PRIOK', 'PRIOKX'], ["SPRAS = 'E' AND ARTPR = 'PM'"]]]);
    });

    test('no invented priorities when SAP refuses the read; the other value helps stay', async () => {
        const { adapter, rfc } = setup({ rows: [{ MaintenanceOrderType: 'PM01' }] });
        rfc.readTable = jest.fn().mockRejectedValue(new Error('no authorization'));
        const vh = await adapter.getValueHelps('');
        expect(vh.priorities).toEqual([]);
        expect(vh.orderTypes).toHaveLength(1);
    });

    test('order types are limited to those of the plant, and stay complete when that read fails', async () => {
        const types = [{ MaintenanceOrderType: 'ZBDN', MaintenanceOrderTypeName: 'Breakdown' }, { MaintenanceOrderType: 'PM01' }];
        const limited = setup({ rows: types });
        limited.rfc.call.mockImplementation(async (fm, p) => ({ DATA: p.QUERY_TABLE === 'T399X' ? [{ WA: 'ZBDN' }] : [] }));
        expect((await limited.adapter.getValueHelps('1120')).orderTypes).toEqual([{ code: 'ZBDN', name: 'Breakdown' }]);
        const failing = setup({ rows: types });
        failing.rfc.call.mockRejectedValue(new Error('no RFC'));
        expect((await failing.adapter.getValueHelps('1120')).orderTypes.map((t) => t.code)).toEqual(['ZBDN', 'PM01']);
    });

    test.each([
        ['searchPlants', ["O'N"], { Plant: '1120', PlantName: 'Works' }, { code: '1120', name: 'Works' }, ["substringof('O''N',Plant)"]],
        ['searchWorkCenters', ['ME', '1120'], { WorkCenter: 'MECH', WorkCenter_Text: 'Mechanics', Plant: '1120' },
            { code: 'MECH', name: 'Mechanics', plant: '1120' }, ["Plant eq '1120'", "substringof('ME',WorkCenter)"]],
        ['searchEquipment', ['10', '1120'],
            { Equipment: '10001', TechnicalObjectDescription: 'Pump', MaintenancePlanningPlant: '1120', MainWorkCenter: 'MECH', MainWorkCenterPlant: '1120', SuperiorObjIsEquipOrFuncnlLoc: 'EAMS_FL', SuperiorTechnicalObjectLabel: 'FL-1', SuperiorTechnicalObjectName: 'Hall' },
            { code: '10001', name: 'Pump', plant: '1120', planningPlant: '1120', workCenter: 'MECH', workCenterPlant: '1120', functionalLocation: 'FL-1', functionalLocationName: 'Hall' }, ["'EAMS_EQUI'", "MaintenancePlant eq '1120'", "substringof('10',Equipment)"]],
        ['searchFunctionalLocations', ['FL', '1120'], { TechnicalObjectLabel: 'FL-1', TechnicalObjectDescription: 'Area', MaintenancePlant: '1120' },
            { code: 'FL-1', name: 'Area', plant: '1120' }, ["'EAMS_FL'", "MaintenancePlant eq '1120'", "substringof('FL',TechnicalObjectLabel)"]],
        ['searchNotifications', ['leak'], { MaintenanceNotification: '300', NotificationType: 'M1', NotificationText: 'Leak', MaintPriority: '2' },
            expect.objectContaining({ code: '300', notificationType: 'M1', name: 'Leak', priority: '2' }), ["substringof('leak',NotificationText)"]]
    ])('%s filters in SAP, maps the row and drops rows without a code', async (method, args, row, expected, filters) => {
        const { adapter, client } = setup({ rows: [row, {}] });
        expect(await adapter[method](...args)).toEqual([expected]);
        filters.forEach((f) => expect(lastUrl(client)).toContain(f));
    });

    test.each(['searchPlants', 'searchWorkCenters', 'searchNotifications'])('%s without input sends no filter', async (method) => {
        const { adapter, client } = setup();
        expect(await adapter[method]()).toEqual([]);
        expect(lastUrl(client)).not.toContain('$filter');
    });

    test('equipment installed under other equipment shows no functional location', async () => {
        const { adapter } = setup({ rows: [{ TechnicalObjectLabel: 'EQ-2', SuperiorObjIsEquipOrFuncnlLoc: 'EAMS_EQUI', SuperiorTechnicalObjectLabel: 'EQ-1' }] });
        expect(await adapter.searchEquipment()).toEqual([{ code: 'EQ-2', name: '', plant: '', planningPlant: '', workCenter: '', workCenterPlant: '', functionalLocation: '', functionalLocationName: '' }]);
    });

    test('a notification brings its work center and the order type SAP customizing names for its type', async () => {
        const { adapter, rfc } = setup({ rows: [{ MaintenanceNotification: '000000000300', NotificationType: 'BD', MainWorkCenter: 'MECH', MainWorkCenterPlant: '1120' }, { MaintenanceNotification: '301', NotificationType: 'I1' }] });
        rfc.readTable = jest.fn().mockResolvedValue([{ QMART: 'BD', AUART: 'ZBDN' }, { QMART: 'I1', AUART: '' }]);
        expect(await adapter.searchNotifications('30')).toEqual([
            expect.objectContaining({ code: '300', orderType: 'ZBDN', workCenter: 'MECH', workCenterPlant: '1120' }),
            expect.objectContaining({ code: '301', orderType: '', workCenter: '' })
        ]);
        await adapter.searchNotifications('30');
        expect(rfc.readTable).toHaveBeenCalledTimes(1);
        expect(rfc.readTable).toHaveBeenCalledWith('TQ80', ['QMART', 'AUART'], ["QMTYP = '01'"]);
    });

    test('a failed read of the customizing costs the order type, never the notifications', async () => {
        const { adapter, rfc } = setup({ rows: [{ MaintenanceNotification: '300', NotificationType: 'BD' }] });
        rfc.readTable = jest.fn().mockRejectedValue(new Error('no RFC'));
        expect(await adapter.searchNotifications()).toEqual([expect.objectContaining({ code: '300', orderType: '' })]);
    });
});
