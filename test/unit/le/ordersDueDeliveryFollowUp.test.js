/**
 * Unit Tests for OrdersDueForDelivery Controller - Delivery Status, Billing Follow-Up & ETag Concurrency
 * (OrdersDueForDelivery.controller.js)
 */

const { setupOrdersDueEnvironment, flush } = require('./ordersDueTestHelper');

describe('OrdersDueForDelivery Controller - Follow-Up, Billing & ETag Concurrency', () => {
    let env;
    let controller;
    let mockView;
    let mockTable;
    let MockMessageBox;
    let MockOutboundDeliveryService;

    beforeAll(() => {
        env = setupOrdersDueEnvironment();
        MockMessageBox = env.MockMessageBox;
        MockOutboundDeliveryService = env.MockOutboundDeliveryService;
    });

    afterAll(() => {
        env.restore();
    });

    beforeEach(() => {
        jest.clearAllMocks();
        const ctx = env.createTestContext();
        controller = ctx.controller;
        mockView = ctx.mockView;
        mockTable = ctx.mockTable;
    });

    describe('_text fills message arguments', () => {
        test('uses the default text with {0} replaced when no i18n bundle is available', () => {
            expect(controller._text('missingKey', 'Sales Order {0} has a delivery block ({1}).', ['5000287', 'Z1']))
                .toBe('Sales Order 5000287 has a delivery block (Z1).');
        });

        test('passes the arguments to the i18n bundle', () => {
            const getText = jest.fn().mockReturnValue('from bundle');
            controller.getOwnerComponent = () => ({ getModel: () => ({ getResourceBundle: () => ({ hasText: () => true, getText }) }) });
            expect(controller._text('msgOrderRejected', 'x', ['5000287'])).toBe('from bundle');
            expect(getText).toHaveBeenCalledWith('msgOrderRejected', ['5000287']);
        });
    });

    describe('billing is offered only for billing status A or B', () => {
        test.each([['A', true], ['B', true], ['C', false], ['', false]])('billing status \'%s\' -> canBill %s', async (status, expected) => {
            controller.onInit();
            await flush();
            MockOutboundDeliveryService.getDeliveryStatus.mockResolvedValueOnce({
                DeliveryDocument: '80000085', DeliveryDocumentType: 'ZLF', SoldToParty: '10135',
                OverallPickingStatus: 'C', OverallGoodsMovementStatus: 'C', OverallDelivReltdBillgStatus: status
            });
            const fu = mockView.getModel('deliveryFollowUp');
            fu.setProperty('/delivery', '80000085');
            controller.byId = jest.fn((id) => (id === 'ordersDueTable' ? mockTable : null));
            await controller.onLoadDeliveryStatus();
            await flush();
            expect(fu.getProperty('/canBill')).toBe(expected);
        });
    });

    describe('Optimistic concurrency and ETag handling (Phase 4)', () => {
        test('onLoadDeliveryStatus keeps an @odata.etag if the status response carries one', async () => {
            controller.onInit();
            await flush();
            MockOutboundDeliveryService.getDeliveryStatus.mockResolvedValueOnce({
                DeliveryDocument: '80000085', DeliveryDocumentType: 'ZLF', SoldToParty: '10135',
                OverallPickingStatus: 'C', OverallGoodsMovementStatus: 'A', OverallDelivReltdBillgStatus: 'A',
                '@odata.etag': 'W/"20261028120000"'
            });
            const fu = mockView.getModel('deliveryFollowUp');
            fu.setProperty('/delivery', '80000085');
            controller.byId = jest.fn((id) => (id === 'ordersDueTable' ? mockTable : null));
            await controller.onLoadDeliveryStatus();
            await flush();

            expect(fu.getProperty('/etag')).toBe('W/"20261028120000"');
        });

        test('onCreateBillingDocument passes ETag to service and catches 409 STALE_DATA with reload guidance', async () => {
            controller.onInit();
            await flush();
            const fu = mockView.getModel('deliveryFollowUp');
            fu.setProperty('/delivery', '80000085');
            fu.setProperty('/billingType', 'F2');
            fu.setProperty('/etag', 'W/"20261028120000"');

            const staleErr = new Error('Precondition failed in S/4HANA');
            staleErr.status = 409;
            staleErr.code = 'STALE_DATA';
            MockOutboundDeliveryService.createBillingDocument.mockRejectedValueOnce(staleErr);

            let onCloseAction;
            MockMessageBox.confirm.mockImplementationOnce((msg, opts) => {
                opts.onClose(MockMessageBox.Action.OK);
            });
            MockMessageBox.error.mockImplementationOnce((msg, opts) => {
                if (opts && opts.onClose) onCloseAction = opts.onClose;
            });

            controller.onCreateBillingDocument();
            await flush();

            expect(MockOutboundDeliveryService.createBillingDocument).toHaveBeenCalledWith(
                expect.objectContaining({ delivery: '80000085', billingType: 'F2' }),
                { etag: 'W/"20261028120000"' }
            );
            expect(MockMessageBox.error).toHaveBeenCalledWith(
                expect.stringContaining('reload the latest delivery data from SAP'),
                expect.objectContaining({ title: expect.any(String) })
            );

            jest.spyOn(controller, 'onLoadDeliveryStatus');
            if (onCloseAction) onCloseAction();
            expect(controller.onLoadDeliveryStatus).toHaveBeenCalled();
        });
    });

    test('billing without a confirmed answer: nothing more is sent until the status is loaded again, then with a new key', async () => {
        controller.onInit();
        await flush();
        const fu = mockView.getModel('deliveryFollowUp');
        const send = MockOutboundDeliveryService.createBillingDocument;
        MockOutboundDeliveryService.getDeliveryStatus.mockResolvedValue({ DeliveryDocument: '80000085' });
        MockMessageBox.confirm.mockImplementation((_msg, opts) => opts.onClose(MockMessageBox.Action.OK));
        controller.byId = jest.fn((id) => (id === 'ordersDueTable' ? mockTable : null));
        fu.setProperty('/delivery', '80000085');
        // 409 is also the status of a repeated open request: it must not be shown as changed data.
        send.mockRejectedValue(Object.assign(new Error('The earlier send of this request is NOT confirmed'), { status: 409 }));

        await controller.onLoadDeliveryStatus();
        controller.onCreateBillingDocument();
        await flush();
        controller.onCreateBillingDocument();
        await flush();
        expect(send).toHaveBeenCalledTimes(1);
        expect(MockMessageBox.error).toHaveBeenCalledTimes(1);
        expect(MockMessageBox.error.mock.calls[0][0]).toContain('NOT confirmed');
        expect(MockMessageBox.error.mock.calls[0][0]).not.toContain('reload the latest delivery data');

        await controller.onLoadDeliveryStatus();
        controller.onCreateBillingDocument();
        await flush();
        const keys = send.mock.calls.map(([params]) => params.idempotencyKey);
        expect(keys).toEqual([expect.stringMatching(/^sd-bil-/), expect.stringMatching(/^sd-bil-/)]);
        expect(keys[1]).not.toBe(keys[0]);
        send.mockReset();
        MockMessageBox.confirm.mockReset();
    });
});
