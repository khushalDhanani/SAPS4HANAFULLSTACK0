/**
 * Unit Tests for OrdersDueForDelivery Controller - Delivery Creation & Approval / Block Guards
 * (OrdersDueForDelivery.controller.js)
 */

const { setupOrdersDueEnvironment } = require('./ordersDueTestHelper');

describe('OrdersDueForDelivery Controller - Delivery Creation & Approval / Block Guards', () => {
    let env;
    let controller;
    let mockView;
    let MockMessageBox;
    let MockOutboundDeliveryService;

    const rowEvent = (props) => ({
        getSource: () => ({
            getBindingContext: () => ({ getProperty: (p) => props[p] ?? null })
        })
    });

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
    });

    test('onCreateDeliveryPress extracts row properties and opens dialog', () => {
        controller.onInit();
        controller._openCreateDeliveryDialog = jest.fn();

        controller.onCreateDeliveryPress(rowEvent({ SalesOrder: '5000104', ShippingPoint: '1120', GoodsIssueDate: '2026-09-20' }));

        const dialogModel = mockView.getModel('deliveryDialog');
        expect(dialogModel.getProperty('/salesOrder')).toBe('5000104');
        expect(dialogModel.getProperty('/shippingPoint')).toBe('1120');
        expect(dialogModel.getProperty('/deliveryDate')).toBe('2026-09-20');
        expect(controller._openCreateDeliveryDialog).toHaveBeenCalled();
    });

    test('onCreateDeliveryPress leaves shippingPoint empty when row has no ShippingPoint', () => {
        controller.onInit();
        controller._openCreateDeliveryDialog = jest.fn();

        controller.onCreateDeliveryPress(rowEvent({ SalesOrder: '5000105', ShippingPoint: '' }));

        const dialogModel = mockView.getModel('deliveryDialog');
        expect(dialogModel.getProperty('/shippingPoint')).toBe('');
        expect(controller._openCreateDeliveryDialog).toHaveBeenCalled();
    });

    test('onCreateDeliveryPress warns and blocks when order approval status is unknown', () => {
        controller.onInit();
        controller._openCreateDeliveryDialog = jest.fn();

        controller.onCreateDeliveryPress(rowEvent({ SalesOrder: '5000104', SalesDocApprovalStatus: 'unknown' }));
        expect(MockMessageBox.warning).toHaveBeenCalledWith(expect.stringContaining('could not be verified'));
        expect(controller._openCreateDeliveryDialog).not.toHaveBeenCalled();
    });

    test('onCreateDeliveryPress warns and blocks when order is in approval (A)', () => {
        controller.onInit();
        controller._openCreateDeliveryDialog = jest.fn();

        controller.onCreateDeliveryPress(rowEvent({ SalesOrder: '5000461', SalesDocApprovalStatus: 'A' }));
        expect(MockMessageBox.warning).toHaveBeenCalledWith(expect.stringContaining('in approval'));
        expect(controller._openCreateDeliveryDialog).not.toHaveBeenCalled();
    });

    test('onCreateDeliveryPress warns and blocks when order is rejected (C)', () => {
        controller.onInit();
        controller._openCreateDeliveryDialog = jest.fn();

        controller.onCreateDeliveryPress(rowEvent({ SalesOrder: '5000013', SalesDocApprovalStatus: 'C' }));
        expect(MockMessageBox.warning).toHaveBeenCalledWith(expect.stringContaining('rejected'));
        expect(controller._openCreateDeliveryDialog).not.toHaveBeenCalled();
    });

    test('onCreateDeliveryPress warns and blocks when order is being reworked (D)', () => {
        controller.onInit();
        controller._openCreateDeliveryDialog = jest.fn();

        controller.onCreateDeliveryPress(rowEvent({ SalesOrder: '5000400', SalesDocApprovalStatus: 'D' }));
        expect(MockMessageBox.warning).toHaveBeenCalledWith(expect.stringContaining('reworked'));
        expect(controller._openCreateDeliveryDialog).not.toHaveBeenCalled();
    });

    test('onCreateDeliveryPress warns and blocks when order has delivery block', () => {
        controller.onInit();
        controller._openCreateDeliveryDialog = jest.fn();

        controller.onCreateDeliveryPress(rowEvent({ SalesOrder: '5000104', DelivBlockReasonForSchedLine: '01' }));
        expect(MockMessageBox.warning).toHaveBeenCalledWith(expect.stringContaining('delivery block'));
        expect(controller._openCreateDeliveryDialog).not.toHaveBeenCalled();
    });

    test('onCancelCreateDelivery closes dialog', () => {
        const mockDialog = { close: jest.fn() };
        controller._pCreateDeliveryDialog = Promise.resolve(mockDialog);
        controller.onCancelCreateDelivery();
        return controller._pCreateDeliveryDialog.then(() => {
            expect(mockDialog.close).toHaveBeenCalled();
        });
    });

    test('onConfirmCreateDelivery sends the dialog values, closes the dialog and shows the delivery number returned', async () => {
        controller.onInit();
        const dialogModel = mockView.getModel('deliveryDialog');
        dialogModel.setProperty('/salesOrder', '5000104');
        dialogModel.setProperty('/shippingPoint', '1120');
        dialogModel.setProperty('/deliveryDate', '2026-09-20');

        controller.onCancelCreateDelivery = jest.fn();
        controller.onRefresh = jest.fn();
        controller._setDialogBusy = jest.fn();

        await controller.onConfirmCreateDelivery();

        expect(MockOutboundDeliveryService.createOutboundDelivery).toHaveBeenCalledWith({
            salesOrder: '5000104', shippingPoint: '1120', deliveryDate: '2026-09-20'
        });
        expect(controller.onCancelCreateDelivery).toHaveBeenCalled();
        expect(MockMessageBox.success).toHaveBeenCalledWith(expect.stringContaining('13000526'), expect.any(Object));
    });

    describe('after a not-confirmed answer', () => {
        const notConfirmed = 'SAP did not answer this request, so the result is NOT confirmed: it may have been saved. Check it in SAP before trying again.';
        const openFor = (order) => {
            const dialogModel = mockView.getModel('deliveryDialog');
            dialogModel.setProperty('/salesOrder', order);
            dialogModel.setProperty('/shippingPoint', '1120');
            dialogModel.setProperty('/deliveryDate', '2026-09-20');
            return dialogModel;
        };
        const flushLocal = () => new Promise((resolve) => setTimeout(resolve, 0));

        beforeEach(() => {
            controller.onInit();
            controller._setDialogBusy = jest.fn();
            MockOutboundDeliveryService.createOutboundDelivery.mockClear();
            MockMessageBox.error.mockClear();
            MockMessageBox.warning.mockClear();
            MockOutboundDeliveryService.createOutboundDelivery.mockRejectedValueOnce(new Error(notConfirmed));
            openFor('5000104');
        });

        test('refuses a second create for that order, even if the dialog is reopened, and sends nothing', async () => {
            controller.onConfirmCreateDelivery();
            await flushLocal();
            expect(MockMessageBox.error.mock.calls[0][0]).toContain('Create is turned off');

            openFor('5000104');
            controller.onConfirmCreateDelivery();
            await flushLocal();

            expect(MockOutboundDeliveryService.createOutboundDelivery).toHaveBeenCalledTimes(1);
            expect(MockMessageBox.warning.mock.calls[0][0]).toContain(notConfirmed);
        });

        test('still allows another order', async () => {
            controller.onConfirmCreateDelivery();
            await flushLocal();
            controller.onCancelCreateDelivery = jest.fn();
            controller.onRefresh = jest.fn();

            openFor('5000105');
            controller.onConfirmCreateDelivery();
            await flushLocal();

            expect(MockOutboundDeliveryService.createOutboundDelivery).toHaveBeenCalledTimes(2);
        });

        test('allows that order again after a refresh, which re-reads SAP', async () => {
            controller.onConfirmCreateDelivery();
            await flushLocal();
            controller._getPlant = () => '';
            controller._loadForPlant = jest.fn();
            controller.onRefresh();
            controller.onCancelCreateDelivery = jest.fn();

            openFor('5000104');
            controller.onConfirmCreateDelivery();
            await flushLocal();

            expect(MockOutboundDeliveryService.createOutboundDelivery).toHaveBeenCalledTimes(2);
        });
    });

    test.each([[''], ['   ']])('onConfirmCreateDelivery rejects a blank shipping point (%j) without calling the service', (shippingPoint) => {
        controller.onInit();
        const dialogModel = mockView.getModel('deliveryDialog');
        dialogModel.setProperty('/salesOrder', '5000104');
        dialogModel.setProperty('/shippingPoint', shippingPoint);

        controller.onConfirmCreateDelivery();

        expect(dialogModel.getProperty('/shippingPointValueState')).toBe('Error');
        expect(MockMessageBox.error).toHaveBeenCalledWith(expect.stringContaining('Shipping Point is required'));
        expect(MockOutboundDeliveryService.createOutboundDelivery).not.toHaveBeenCalled();
    });

    test('onConfirmCreateDelivery rejects when sales order is missing', () => {
        controller.onInit();
        const dialogModel = mockView.getModel('deliveryDialog');
        dialogModel.setProperty('/salesOrder', '');

        controller.onConfirmCreateDelivery();
        expect(MockMessageBox.error).toHaveBeenCalledWith(expect.stringContaining('Sales Order is required'));
        expect(MockOutboundDeliveryService.createOutboundDelivery).not.toHaveBeenCalled();
    });

    test('onConfirmCreateDelivery shows warning to check VL03N when no delivery number returned', async () => {
        controller.onInit();
        const dialogModel = mockView.getModel('deliveryDialog');
        dialogModel.setProperty('/salesOrder', '5000104');
        dialogModel.setProperty('/shippingPoint', '1120');
        dialogModel.setProperty('/deliveryDate', '2026-09-20');

        MockOutboundDeliveryService.createOutboundDelivery.mockResolvedValueOnce('');
        controller.onCancelCreateDelivery = jest.fn();
        controller.onRefresh = jest.fn();
        controller._setDialogBusy = jest.fn();

        await controller.onConfirmCreateDelivery();

        expect(controller.onCancelCreateDelivery).toHaveBeenCalled();
        expect(MockMessageBox.warning).toHaveBeenCalledWith(expect.stringContaining('VL03N'), expect.any(Object));
    });
});
