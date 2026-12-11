'use strict';

// createPurchaseOrder: request-key claim before SAP, read-back after (M2 step 1, gap G-04). SAP is mocked; the
// TransactionAttempt table is real (in-memory SQLite).

jest.mock('../../../srv/integration/s4hana/mm/purchase-order/PurchaseOrderAdapter', () => ({
    readFsData: jest.fn(),
    createPurchaseOrder: jest.fn(),
    getDashboardMetrics: jest.fn()
}));
jest.mock('../../../srv/mm/purchase-order/validation/purchaseOrder.validation', () => ({
    validateCreatePurchaseOrderPayload: () => ({ isValid: true })
}));
jest.mock('../../../srv/mm/purchase-order/mapping/purchaseOrder.mapper', () => ({
    normalizePurchaseOrderData: (data) => data
}));
jest.mock('../../../srv/integration/s4hana/mm/purchase-order/PurchaseOrderMapper', () => ({
    mapToS4Payload: (header, items) => ({ header, items })
}));

const path = require('node:path');
const cds = require('@sap/cds');
const sqliteService = require('@cap-js/sqlite');
const adapter = require('../../../srv/integration/s4hana/mm/purchase-order/PurchaseOrderAdapter');
const registerPurchaseOrderHandlers = require('../../../srv/mm/purchase-order/handlers/purchaseOrder.handler');
const { ENTITY } = require('../../../srv/common/transactionAttempt');

const ROOT = path.resolve(__dirname, '../../..');
const handlers = {};
registerPurchaseOrderHandlers({ on: (event, ...args) => { handlers[event] = args[args.length - 1]; } });

function request(key, { user = 'BUYER1', data = { header: { Supplier: '17300001' }, items: [{ Material: 'M1' }] } } = {}) {
    const req = {
        data,
        user: { id: user },
        headers: key === undefined ? {} : { 'idempotency-key': key },
        error: jest.fn((...args) => { req.failed = typeof args[0] === 'object' ? args[0] : { status: args[0], message: args[1] }; })
    };
    return req;
}
const run = (req) => handlers.createPurchaseOrder(req);
const attempt = (key) => cds.db.run(cds.ql.SELECT.one.from(ENTITY).where({ idempotencyKey: key }));
const sapHas = (po) => adapter.readFsData.mockResolvedValue([{ PurchaseOrder: po }]);

describe('createPurchaseOrder duplicate protection and read-back', () => {
    let db;
    beforeAll(async () => {
        const model = cds.linked(await cds.load(path.join(ROOT, 'db/tx/transaction-attempt.cds')));
        db = await cds.connect.to({ kind: 'sqlite', impl: sqliteService, model, credentials: { url: ':memory:' } });
        for (const ddl of cds.compile(model).to.sql({ dialect: 'sqlite' })) await db.run(ddl);
        cds.db = db;
    });
    afterAll(async () => { await db.disconnect(); cds.db = undefined; });
    beforeEach(() => { adapter.createPurchaseOrder.mockReset(); adapter.readFsData.mockReset(); });

    test('confirmed create: SAP called once, PO read back, a repeat with the same key returns the same PO without SAP', async () => {
        adapter.createPurchaseOrder.mockResolvedValue({ PurchaseOrder: '4500000100' });
        sapHas('4500000100');
        expect(await run(request('mm-po-key-0001'))).toBe('4500000100');
        expect(await attempt('mm-po-key-0001')).toMatchObject({ status: 'CONFIRMED', documentNumber: '4500000100', userId: 'BUYER1' });
        const query = adapter.readFsData.mock.calls[0][0];
        expect(JSON.stringify(query)).toContain('4500000100');

        expect(await run(request('mm-po-key-0001'))).toBe('4500000100');
        expect(adapter.createPurchaseOrder).toHaveBeenCalledTimes(1);
    });

    test('double click: two parallel submits with one key reach SAP once; the other gets 409', async () => {
        let release;
        adapter.createPurchaseOrder.mockImplementation(() => new Promise((r) => { release = () => r({ PurchaseOrder: '4500000200' }); }));
        sapHas('4500000200');
        const first = request('mm-po-key-0002');
        const second = request('mm-po-key-0002');
        const p1 = run(first);
        await new Promise((r) => setImmediate(r));
        await run(second);
        expect(second.failed).toMatchObject({ status: 409, code: 'REQUEST_IN_PROGRESS' });
        release();
        expect(await p1).toBe('4500000200');
        expect(adapter.createPurchaseOrder).toHaveBeenCalledTimes(1);
    });

    test('read-back failure: 502 not-confirmed (text kept), attempt UNCERTAIN, retry with the key is refused', async () => {
        adapter.createPurchaseOrder.mockResolvedValue({ PurchaseOrder: '4500000300' });
        adapter.readFsData.mockRejectedValue(new Error('read timeout'));
        await expect(run(request('mm-po-key-0003'))).rejects.toMatchObject({
            status: 502, code: 'PURCHASE_ORDER_CREATED_VERIFICATION_FAILED', $sanitize: false,
            message: expect.stringMatching(/4500000300.*NOT confirmed.*Check it in SAP before/)
        });
        expect(await attempt('mm-po-key-0003')).toMatchObject({ status: 'UNCERTAIN', documentNumber: '4500000300' });

        const retry = request('mm-po-key-0003');
        await run(retry);
        expect(retry.failed).toMatchObject({ status: 409, code: 'SAP_WRITE_NOT_CONFIRMED' });
        expect(adapter.createPurchaseOrder).toHaveBeenCalledTimes(1);

        adapter.createPurchaseOrder.mockResolvedValue({ PurchaseOrder: '4500000301' });
        adapter.readFsData.mockResolvedValue([]); // SAP answers, but without the PO
        await expect(run(request('mm-po-key-0004'))).rejects.toMatchObject({ code: 'PURCHASE_ORDER_CREATED_VERIFICATION_FAILED' });
    });

    test('unanswered SAP write (adapter flags $sanitize false) is UNCERTAIN and rethrown unchanged', async () => {
        const lost = Object.assign(new Error('SAP did not answer this request, so the result is NOT confirmed'), { status: 504, code: 'SAP_WRITE_NOT_CONFIRMED', $sanitize: false });
        adapter.createPurchaseOrder.mockRejectedValue(lost);
        await expect(run(request('mm-po-key-0005'))).rejects.toBe(lost);
        expect(await attempt('mm-po-key-0005')).toMatchObject({ status: 'UNCERTAIN' });
    });

    test('SAP rejection is REJECTED and the same key may be sent again after correction', async () => {
        adapter.createPurchaseOrder.mockRejectedValueOnce(Object.assign(new Error('Supplier blocked'), { status: 400 }));
        const req = request('mm-po-key-0006');
        await run(req);
        expect(req.failed.status).toBe(400);
        expect(await attempt('mm-po-key-0006')).toMatchObject({ status: 'REJECTED' });

        adapter.createPurchaseOrder.mockResolvedValue({ PurchaseOrder: '4500000600' });
        sapHas('4500000600');
        expect(await run(request('mm-po-key-0006'))).toBe('4500000600');
    });

    test('key reused by another user is 409; malformed key is 400; both before any SAP call', async () => {
        adapter.createPurchaseOrder.mockResolvedValue({ PurchaseOrder: '4500000700' });
        sapHas('4500000700');
        await run(request('mm-po-key-0007'));
        const other = request('mm-po-key-0007', { user: 'BUYER2' });
        await run(other);
        expect(other.failed).toMatchObject({ status: 409, code: 'IDEMPOTENCY_KEY_REUSED' });

        const bad = request("x'; --");
        await run(bad);
        expect(bad.failed.status).toBe(400);
        expect(adapter.createPurchaseOrder).toHaveBeenCalledTimes(1);
    });

    test('no key (warn-only release): create still works, with read-back, and nothing is recorded', async () => {
        adapter.createPurchaseOrder.mockResolvedValue({ PurchaseOrder: '4500000800' });
        sapHas('4500000800');
        expect(await run(request(undefined))).toBe('4500000800');
        expect(await cds.db.run(cds.ql.SELECT.one.from(ENTITY).where({ documentNumber: '4500000800' }))).toBeFalsy();
    });
});
